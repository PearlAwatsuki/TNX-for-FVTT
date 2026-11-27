/**
 * @fileoverview 文書の書込み権限の境界(2026-11-27 資源整合性の是正計画)。
 *
 * 原則: **自分が書ける文書は自分で書き、同じ文書に領収記録を残して冪等にする。書けない文書
 * (作者でないチャットカード)だけを RL に依頼し、結果を待つ。**
 *
 * - 報酬点・用途コスト・頭数・派生ドローの記録は所有者が直接書く(`withOwnedActor`)。RL は不要
 *   (2026-11-27 ユーザー裁定「RL不在でも使える形にしましょう」)。
 * - 依頼は User 文書のフラグで送る(`requestAuthority`)。updateUser フックの authorId は Foundry が
 *   付けるため、要求者を偽れない(システムソケットの userId は自己申告)。応答を待てるので、
 *   「依頼した」と「記帳された」を区別できる。
 * - 依頼と応答の中身は JSON 文字列で運ぶ。Document の更新はキーの「.」を入れ子に展開するため、
 *   `flags.<scope>.x` のような更新パスや uuid をキーに持つ中身がそのままでは壊れる(v14.369 実機で
 *   messagePatch の更新パスが展開され、RL 側で全て捨てられていた・2026-11-27)。
 * - Foundry v14 にはサーバー側の排他・原子的な加減算が無い。別クライアントが同じ Actor を同時に
 *   書く競合は防がない(KI-072 の残存事項)。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { setForcedDeletion } from "./forced-deletion.mjs";
import { runSerial } from "./serial-queue.mjs";

const waiting = new Map();
const operations = new Map();
const validId = id => typeof id === "string" && /^[A-Za-z0-9_-]{1,96}$/.test(id) && !Object.hasOwn(Object.prototype, id);

// updateUser の差分はネスト形式を基本とする。フラットな更新パスも受理する。
function changedPackets(changes, key) {
    const entries = new Map(Object.entries(changes?.flags?.[SYSTEM_ID]?.[key] ?? {}));
    const prefix = `flags.${SYSTEM_ID}.${key}.`;
    for (const [path, value] of Object.entries(changes ?? {})) {
        if (path.startsWith(prefix) && validId(path.slice(prefix.length))) entries.set(path.slice(prefix.length), value);
    }
    return entries;
}

const inFlight = new Set();
export function registerAuthorityRequests(handlers) {
    for (const [name, handler] of Object.entries(handlers)) operations.set(name, handler);
    Hooks.on("updateUser", async (user, changes, _options, authorId) => {
        for (const [id, reply] of changedPackets(changes, "operationReplies")) {
            const pending = waiting.get(id);
            if (user.id === game.user.id && pending && pending.gm === authorId
                && (reply?.ok === true || reply?.ok === false)) pending.finish(reply);
        }
        if (user.id !== authorId || game.user.id !== game.users.activeGM?.id) return;
        for (const [id, request] of changedPackets(changes, "operationRequests")) {
            if (!validId(id) || !request || request.gm !== game.user.id || typeof request.payload !== "string") continue;
            const handler = operations.get(request.kind);
            if (!handler) continue;
            const key = `${user.id}:${id}`;
            if (inFlight.has(key)) continue;
            inFlight.add(key);
            try {
                let reply;
                try {
                    const result = await handler(JSON.parse(request.payload), user);
                    reply = { ok: true, payload: JSON.stringify(result ?? null) };
                } catch (error) {
                    reply = { ok: false, error: error?.message ?? String(error) };
                }
                // v14: 旧 -=key 構文ではなくプロジェクト共通の強制削除 API を使う。
                const update = { flags: { [SYSTEM_ID]: { operationReplies: { [id]: reply } } } };
                setForcedDeletion(update, `flags.${SYSTEM_ID}.operationRequests.${id}`);
                await user.update(update);
            } catch (error) {
                // Foundry のフックは async の完了を待たない。未処理 rejection にしない。
                console.error(`TokyoNOVA | 記帳依頼への応答の保存失敗 (${id})`, error);
            } finally {
                inFlight.delete(key);
            }
        }
    });
}

/** RL に処理を依頼して結果を待つ。自分が RL なら手元で実行する。 */
export async function requestAuthority(kind, data, localHandler) {
    const gm = game.users?.activeGM;
    if (!gm) throw new Error("記帳を依頼できるRLが接続していません。");
    if (gm.id === game.user.id) return localHandler(data, game.user);
    const id = foundry.utils.randomID();
    return new Promise((resolve, reject) => {
        const finish = reply => {
            if (!waiting.has(id)) return;
            clearTimeout(timer);
            waiting.delete(id);
            if (reply.ok) resolve(typeof reply.payload === "string" ? JSON.parse(reply.payload) : null);
            else reject(new Error(reply.error));
        };
        const timer = setTimeout(() => finish({ ok: false,
            error: "RLからの応答がありません。少し待ってからもう一度操作してください。" }), 20000);
        waiting.set(id, { gm: gm.id, finish: reply => {
            finish(reply);
            void game.user.unsetFlag(SYSTEM_ID, `operationReplies.${id}`).catch(console.warn);
        } });
        Promise.resolve().then(() => game.user.update({ [`flags.${SYSTEM_ID}.operationRequests.${id}`]: { gm: gm.id, kind, payload: JSON.stringify(data) } }))
            .catch(error => finish({ ok: false, error: error?.message ?? String(error) }));
    });
}

/**
 * チャットカードへの書込み。RL か作者なら手元で、それ以外は RL へ依頼する。
 * handler は `(data, user)` を受け、RL 側では要求者として user を検証する。
 */
export function commitToMessage(message, kind, data, handler) {
    if (game.user.isGM || message.isAuthor) return handler(data, game.user);
    return requestAuthority(kind, data, handler);
}

/** 所有する Actor の資源を同一クライアント内で直列に読み書きする。 */
export function withOwnedActor(uuid, user, task) {
    return runSerial(`resource:${uuid}`, async () => {
        const actor = uuid.startsWith("Actor.") && uuid.split(".").length === 2
            ? game.actors.get(uuid.slice(6)) : await fromUuid(uuid);
        if (!actor || actor.documentName !== "Actor"
            || (!user.isGM && !actor.testUserPermission(user, "OWNER"))) throw new Error("対象の操作権限がありません。");
        return task(actor);
    });
}

export function receiptPath(id) {
    if (!validId(id)) throw new Error("処理IDが不正です。");
    return `flags.${SYSTEM_ID}.resourceReceipts.${id}`;
}
