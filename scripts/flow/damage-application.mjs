/**
 * @fileoverview ダメージの対象行ごとの適用。
 *
 * - 誰でも適用を押せる。押した人が持つ対象は手元で、持たない対象は RL が適用する
 *   (damage-flow の applyDelegatedDamageRow)。
 * - 効果は冪等にしてある: 負傷は適用ID(damageApplication)で一度だけ作られ、頭数は対象 Actor の
 *   領収記録、派生ドローはドロー記録で重ならない。だから途中で失敗・切断しても「もう一度押す」だけでよく、
 *   適用中／結果不明の状態は持たない。
 * - カードへの完了印(`applicationRows`)は作者か RL が書く(作者でなければ RL へ依頼)。印が書けなかった
 *   ときも効果は残る。再押下で効果を重ねずに印だけを書く。全対象の印が揃うとカードは適用済みになる。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { commitToMessage, receiptPath, withOwnedActor } from "../core/authority-request.mjs";
import { observeOperation, requireOperationEvidence } from "../core/operation-contract.mjs";
import { runSerial } from "../core/serial-queue.mjs";
import { findUnpostedMitigation } from "./bounty-spending.mjs";

/** 対象行の算出内容。ダイアログを開いた後に台帳が変わったかを見る(他の対象行の完了は含めない)。 */
export function damageRevision(roll, index) {
    const { applicationRows: _rows, appliedResult: _result, applied: _applied, targets, ...basis } = roll;
    return JSON.stringify([basis, targets[index]]);
}

/** カードに対象行の完了印を書く(作者か RL が実行。依頼された場合は要求者の所有権を確かめる)。 */
export function settleDamageRow({ messageId, index, targetUuid, result }, user) {
    return runSerial(`damageLedger:${messageId}`, async () => {
        const message = game.messages.get(messageId);
        const roll = message?.getFlag(SYSTEM_ID, "damageRoll");
        const target = roll?.targets?.[index];
        if (!Number.isSafeInteger(index) || !target || target.uuid !== targetUuid) throw new Error("ダメージの対象行が見つかりません。");
        // 代わりに受ける人(〈セルフサクリファイス〉)がいれば、その人の持ち主か RL が記帳できる
        const doc = await Promise.resolve(fromUuid(target.redirectTo?.uuid ?? target.uuid)).catch(() => null);
        const actor = doc?.actor ?? doc;
        if (actor?.documentName !== "Actor") {
            // 算出後に対象が削除された行は、RL だけが「適用なし」として閉じられる
            if (!(user.isGM && result?.missing === true)) throw new Error("ダメージの対象が見つかりません。");
        } else if (!user.isGM && !actor.testUserPermission(user, "OWNER")) throw new Error("この対象を操作する権限がありません。");
        if (roll.applied || target.protectedBy || roll.applicationRows?.[index]?.status === "done") return false;
        const prefix = `flags.${SYSTEM_ID}.damageRoll`;
        const row = { status: "done", user: user.id, targetUuid: target.uuid, result };
        const rows = { ...roll.applicationRows, [index]: row };
        const live = roll.targets.map((t, i) => t.protectedBy ? null : i).filter(i => i !== null);
        const updates = { [`${prefix}.applicationRows.${index}`]: row };
        if (live.every(i => rows[i]?.status === "done")) {
            updates[`${prefix}.applied`] = true;
            updates[`${prefix}.appliedResult`] = { targets: live.map(i => rows[i].result),
                ...(result?.alternateCategory ? { applyCategory: result.alternateCategory } : {}) };
        }
        await message.update(updates);
        if (message.getFlag(SYSTEM_ID, "damageRoll")?.applicationRows?.[index]?.status !== "done")
            throw new Error("ダメージ適用の記帳を確認できません。");
        return true;
    });
}

/**
 * 1対象行を適用する。apply は冪等な効果の適用(戻り値=カードに記録する結果)。
 * @returns {Promise<boolean>} カードへの記帳まで済んだか
 */
export function applyDamageRow(message, index, revision, input, apply) {
    return runSerial(`damageAttempt:${message.id}:${index}`, async () => {
        const roll = message.getFlag(SYSTEM_ID, "damageRoll");
        const target = roll?.targets?.[index];
        if (!target || roll.applied || target.protectedBy || roll.applicationRows?.[index]?.status === "done") return false;
        if (damageRevision(roll, index) !== revision) {
            ui.notifications.warn(`「${target.name}」のダメージが変更されました。適用をもう一度開いてください。`);
            return false;
        }
        const doc = await Promise.resolve(fromUuid(target.uuid)).catch(() => null);
        const actor = doc?.actor ?? doc;
        if (findUnpostedMitigation(message.id, index, target.mods, actor ? [actor] : [])) {
            ui.notifications.warn(`「${target.name}」の報酬点軽減がカードに未記帳です。対象行の軽減をもう一度押して記帳してから適用してください。`);
            return false;
        }
        let result;
        try { result = await apply(input); }
        catch (error) {
            console.error("TNX | ダメージの適用に失敗しました", error);
            ui.notifications.warn(`「${target.name}」への適用を完了できませんでした（${error?.message ?? error}）。`
                + "もう一度適用すると、適用済みの効果は重ねずに残りを処理します。");
            return false;
        }
        try {
            await commitToMessage(message, "damageRow", { messageId: message.id, index, targetUuid: target.uuid, result },
                settleDamageRow);
            return true;
        } catch (error) {
            ui.notifications.warn(`「${target.name}」への効果は適用済みです。カードへの記帳ができませんでした（${error?.message ?? error}）。`
                + "RLの接続後にもう一度適用すると、記帳だけを行います。");
            return false;
        }
    });
}

/**
 * 算出後に削除された対象の行を「適用なし」で閉じる(RL のみ)。閉じないとカードが部分適用のまま残る。
 * @returns {Promise<boolean>}
 */
export function closeMissingTarget(message, index) {
    if (!game.user.isGM) return Promise.resolve(false);
    const roll = message.getFlag(SYSTEM_ID, "damageRoll");
    const name = roll?.targets?.[index]?.name ?? "対象";
    return applyDamageRow(message, index, damageRevision(roll, index), null, async () => ({
        name, final: 0, applyText: "対象が見つかりません（適用なし）", applied: false, missing: true }));
}

/** トループの頭数を減らす。同じ処理IDの再適用は当時の結果を返し、二重に減らさない。 */
export function applyHeads(actor, amount, application) {
    const id = application ? `heads_${application.replaceAll(":", "_")}` : foundry.utils.randomID();
    const path = receiptPath(id);
    return withOwnedActor(actor.uuid, game.user, async owned => {
        if (owned.type !== "troop" || !Number.isFinite(amount) || amount < 0) throw new Error("頭数の適用量が不正です。");
        const previous = owned.getFlag(SYSTEM_ID, "resourceReceipts")?.[id];
        if (previous) {
            if (previous.kind !== "heads" || previous.amount !== amount) throw new Error("頭数の処理IDが別の適用に使用されています。");
            return previous;
        }
        const cur = owned.system.heads?.value ?? 0;
        const next = Math.max(0, cur - amount);
        const receipt = { kind: "heads", amount, cur, next };
        await observeOperation(() => owned.update({ "system.heads.value": next, [path]: receipt }),
            "頭数の更新結果を確認できません。");
        requireOperationEvidence(owned.system.heads?.value === next && owned.getFlag(SYSTEM_ID, "resourceReceipts")?.[id]?.next === next,
            "頭数の更新結果を確認できません。");
        return receipt;
    });
}
