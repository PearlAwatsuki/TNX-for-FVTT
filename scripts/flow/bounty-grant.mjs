/**
 * @fileoverview 報酬点の配布カード(フェーズ12・2026-07-20)。
 *
 * ルール上の「前金」(RL から依頼の対価として付与される)の実装 → Bounty_Points.md「RL による配布」。
 * 判定要求と同じアクター登録方式で、カードの対象行のボタンを押して受け取る。ボタンは誰でも押せる
 * (2026-12-12)。押した人がそのアクターを持っていれば自分で更新し、持っていなければ RL に依頼する。
 * カードのフラグ更新だけは非作者なら GM へ委譲する(applyMessagePatch)。
 *
 * 二重受け取りの防止(KI-076・2026-11-27): 受け取りの印を**対象アクターの同じ更新**に入れる
 * (`resourceReceipts.bountyGrant_<メッセージID>`)。カードへの記帳が失敗・欠落してボタンが残っても、
 * 再押下はアクターの印を見て加算せず、記帳だけをやり直す。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { receiptPath, requestAuthority, withOwnedActor } from "../core/authority-request.mjs";
import { TnxSocketHandler } from "../core/tnx-socket-handler.mjs";
import { nextBountyValue, markBountyReceived, isBountyReceived } from "../rules/bounty-grant.mjs";


/**
 * 配布カードのライブ描画。対象行に「受け取る」ボタン(誰でも)または受け取り済みを出す。
 * @param {ChatMessage} message
 * @param {HTMLElement|jQuery} html
 */
export function renderBountyGrantCard(message, html) {
    const root = html instanceof HTMLElement ? html : html?.[0];
    const f = message.getFlag(SYSTEM_ID, "bountyGrant");
    if (!root || !f) return;

    for (const row of root.querySelectorAll(".tnx-card__target")) {
        const uuid = row.dataset.uuid;
        const status = row.querySelector(".tnx-card__target-status");
        if (!status) continue;
        status.innerHTML = "";

        if (isBountyReceived(f, uuid)) {
            // 結果表示は判定要求の対象行と同じ意匠(tnx-card__target-result + cr-inline-success)
            const done = document.createElement("div");
            done.className = "tnx-card__target-result";
            done.innerHTML = `<span class="cr-inline-success"><i class="fas fa-check"></i> ${f.amount < 0 ? "支払い済み" : "受け取り済み"}</span>`;
            status.appendChild(done);
            continue;
        }

        // 誰でも押せる(2026-12-12)。持たないキャラクターの分は RL が足す
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tnx-chat-btn";
        btn.innerHTML = `<i class="fas fa-coins"></i> ${f.amount < 0 ? "支払う" : "受け取る"}`;
        btn.addEventListener("click", () => receiveBounty(message, uuid));
        status.appendChild(btn);
    }
}

/**
 * 配布カードの報酬点をそのキャラクターに足す(持ち主か RL が実行。誰でも押せるため、依頼された RL は
 * 要求者の所有権を問わず、自分の権限で書く)。二重に足さないよう、アクターの受け取り印を同じ更新に入れる。
 * @param {{messageId:string, uuid:string}} data
 */
export async function settleBountyGrant({ messageId, uuid }, _user) {
    const f = game.messages.get(messageId)?.getFlag(SYSTEM_ID, "bountyGrant");
    if (!f) throw new Error("報酬点の配布カードが見つかりません。");
    if (!(f.targets ?? []).some(t => t.uuid === uuid)) throw new Error("配布の対象ではありません。");
    const key = `bountyGrant_${messageId}`;
    await withOwnedActor(uuid, game.user, async owned => {
        if (owned.getFlag(SYSTEM_ID, "resourceReceipts")?.[key]) return; // 受け取り済み(カードの記帳だけ残っている)
        const next = nextBountyValue({
            bountyBase: owned.system?.bountyBase ?? 0,
            bounty:     owned.system?.bounty ?? 0,
            amount:     f.amount,
        });
        await owned.update({ "system.bounty": next, [receiptPath(key)]: { kind: "bountyGrant", amount: f.amount } });
    });
}

/**
 * 報酬点を受け取る(=`system.bounty` に加算。`bountyBase` は変えない)。
 * 二重受け取りはアクターの受け取り印で防ぐ(カードの印は表示用)。
 * @param {ChatMessage} message
 * @param {string} uuid 対象アクターの uuid
 */
export async function receiveBounty(message, uuid) {
    const f = message.getFlag(SYSTEM_ID, "bountyGrant");
    if (!f || isBountyReceived(f, uuid)) return;

    const actor = await fromUuid(uuid);
    if (!actor) return void ui.notifications.warn("対象のキャストが見つかりません。");

    if (game.user.isGM || actor.isOwner) await settleBountyGrant({ messageId: message.id, uuid: actor.uuid });
    else {
        try {
            await requestAuthority("bountyGrant", { messageId: message.id, uuid: actor.uuid }, settleBountyGrant);
        } catch (error) {
            return void ui.notifications.warn(`報酬点の受け渡しを依頼できませんでした（${error?.message ?? error}）。`);
        }
    }

    // 他の対象の受け取りと重なっても消し合わないよう、記帳の直前の印に足す
    const latest = message.getFlag(SYSTEM_ID, "bountyGrant") ?? f;
    if (isBountyReceived(latest, uuid)) return;
    const patched = markBountyReceived(latest, uuid);
    await TnxSocketHandler.applyMessagePatch(message, { received: patched.received }, "bountyGrant");
}
