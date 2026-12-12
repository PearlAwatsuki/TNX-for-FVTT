import { recheckBlockReason } from "./recheck-eligibility.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { commitToMessage, withOwnedActor, receiptPath } from "../core/authority-request.mjs";
import { runSerial } from "../core/serial-queue.mjs";
import { getEffectiveConditions, hasBountyBlock, gatherEffectUseBlocks } from "../rules/conditions.mjs";
import { comboUsesBounty } from "../rules/tnx-check-engine.mjs";

export function checkAllowsBounty(actor, ctx) {
    return ctx.type === "skillCheck" && (!!ctx.infoGathering ||
        comboUsesBounty((ctx.skillIds ?? []).map(id => actor.items.get(id)?.system).filter(Boolean)));
}

export function availableBounty(actor) {
    if (hasBountyBlock(getEffectiveConditions(actor).filter(c => !c.effectIgnored), gatherEffectUseBlocks(actor.effects))) return 0;
    return Math.max(0, (actor.system.bountyBase ?? 0) + (actor.system.bounty ?? 0));
}

const receiptsOf = actor => actor.getFlag(SYSTEM_ID, "resourceReceipts") ?? {};

/**
 * 未記帳の報酬点軽減（支払い済み・カード未反映）。対象行ごとに高々1件。
 * cardMods(カードのその対象行の mods)を渡すと、カードに載っている決済は未記帳と見なさない
 * (記帳の直後、アクター側の済みの印が立つ前に描かれたカードが「未記帳」と出し続けないように)。
 */
export function unpostedMitigation(actor, messageId, index, cardMods = null) {
    const onCard = new Set((cardMods ?? []).map(m => m?.paymentId).filter(Boolean));
    return Object.entries(receiptsOf(actor)).find(([id, r]) => r.kind === "mitigation"
        && r.messageId === messageId && r.index === index && !r.posted && !onCard.has(id)) ?? null;
}

/**
 * 対象行の未記帳の報酬点軽減を、払ったキャラクターを問わず探す(支払い元は押した人が操作している
 * キャラクター=対象とは限らない・2026-12-12)。candidates を先に見て、次にワールドのアクターを見る。
 * @returns {{actor:Actor, id:string, receipt:object}|null}
 */
export function findUnpostedMitigation(messageId, index, cardMods = null, candidates = []) {
    for (const actor of [...candidates, ...(game.actors?.values?.() ?? [])]) {
        const found = actor && unpostedMitigation(actor, messageId, index, cardMods);
        if (found) return { actor, id: found[0], receipt: found[1] };
    }
    return null;
}

/** 社会ダメージの対象行が報酬点軽減を受け付ける状態か(資格は確定時点で判定する)。
 *  リアクションの成立では出し分けない(2026-12-12 計画 タスク9)。 */
function mitigationOpen(roll, target, index) {
    return roll?.category === "social" && !roll.applied && !!target && !target.protectedBy
        && roll.applicationRows?.[index]?.status !== "done";
}

/**
 * 所有者が自分の Actor で報酬点を決済する。金額と領収記録は同じ Actor 更新で保存するため、
 * 同じ決済IDの再送は当時の確定額を返し、二重に減らさない。
 */
export function settleBounty(data, user) {
    const { uuid, requested, id, check, mitigation } = data;
    receiptPath(id);
    if (!Number.isSafeInteger(requested) || requested < 1) throw new Error("報酬点の使用量が不正です。");
    return withOwnedActor(uuid, user, async actor => {
        const context = JSON.stringify([requested, check ?? null, mitigation ?? null]);
        const existing = receiptsOf(actor)[id];
        if (existing) {
            if (existing.context !== context) throw new Error("決済IDが別の用途に使用されています。");
            return existing;
        }
        let eligible = !check || checkAllowsBounty(actor, check);
        if (eligible && check?.recheckMessageId) {
            const original = game.messages.get(check.recheckMessageId);
            eligible = !!original && !recheckBlockReason(original);
        }
        if (mitigation) {
            // 支払うのは押した人が操作しているキャラクター=対象とは限らない(2026-12-12)
            const roll = game.messages.get(mitigation.messageId)?.getFlag(SYSTEM_ID, "damageRoll");
            const target = roll?.targets?.[mitigation.index];
            if (!target || target.uuid !== mitigation.targetUuid) throw new Error("軽減対象が変更されました。");
            // 別の軽減を、既存の未記帳決済に重ねない。記帳の再開は対象行の操作で行う。
            if (unpostedMitigation(actor, mitigation.messageId, mitigation.index, target.mods))
                throw new Error("以前の報酬点軽減がカードに未記帳です。対象行の軽減をもう一度押して記帳してください。");
            eligible &&= mitigationOpen(roll, target, mitigation.index);
        }
        const amount = eligible ? Math.min(requested, availableBounty(actor)) : 0;
        const receipt = { context, amount, kind: mitigation ? "mitigation" : "bounty",
            ...(mitigation ? { messageId: mitigation.messageId, index: mitigation.index, posted: amount === 0 } : {}) };
        const update = { [receiptPath(id)]: receipt };
        if (amount) update["system.bounty"] = (actor.system.bounty ?? 0) - amount;
        await actor.update(update);
        const saved = receiptsOf(actor)[id];
        if (saved?.context !== context || saved.amount !== amount) throw new Error("報酬点の決済記録を確認できません。");
        return saved;
    });
}

/**
 * 支払い済みの報酬点軽減を社会ダメージのカードへ記帳する(RL か作者が実行。作者でない所有者は依頼)。
 * 金額は依頼者の申告でなく、払った Actor(payerUuid・旧依頼は対象)の領収記録から読む。
 * 同じ決済IDの再記帳は何もしない。
 */
export function postMitigationLedger({ messageId, index, targetUuid, paymentId, payerUuid = null }, user) {
    receiptPath(paymentId);
    return runSerial(`damageLedger:${messageId}`, async () => {
        const message = game.messages.get(messageId);
        const roll = message?.getFlag(SYSTEM_ID, "damageRoll");
        const target = roll?.targets?.[index];
        if (!Number.isSafeInteger(index) || !target || target.uuid !== targetUuid) throw new Error("軽減対象が変更されました。");
        const doc = await fromUuid(payerUuid ?? target.uuid);
        const actor = doc?.actor ?? doc;
        if (actor?.documentName !== "Actor" || (!user.isGM && !actor.testUserPermission(user, "OWNER")))
            throw new Error("報酬点を払ったキャラクターを操作する権限がありません。");
        const receipt = receiptsOf(actor)[paymentId];
        if (receipt?.kind !== "mitigation" || receipt.messageId !== messageId || receipt.index !== index)
            throw new Error("報酬点軽減の支払い記録が見つかりません。");
        if (target.mods?.some(m => m.paymentId === paymentId)) return receipt.amount;
        if (!mitigationOpen(roll, target, index))
            throw new Error("支払い後にダメージが適用されました。RLが報酬点を戻すか、軽減を手動で反映してください。");
        const targets = foundry.utils.deepClone(roll.targets);
        targets[index].mods = [...(target.mods ?? []),
            { label: "報酬点による軽減", value: -receipt.amount, bounty: true, paymentId }];
        await message.update({ [`flags.${SYSTEM_ID}.damageRoll.targets`]: targets });
        const saved = message.getFlag(SYSTEM_ID, "damageRoll")?.targets?.[index];
        if (!saved?.mods?.some(m => m.paymentId === paymentId && m.value === -receipt.amount))
            throw new Error("報酬点軽減のカード記帳を確認できません。");
        return receipt.amount;
    });
}

/**
 * 報酬点を使う。実際に支払った点数を返す(確定時の資格・残高で減ることがある)。
 * 社会ダメージの軽減はカードへの記帳まで行い、記帳できなかった支払いは未記帳として残す
 * (対象行の軽減をもう一度押すと記帳だけを行う)。
 */
export async function spendBounty(actor, requested, { id = foundry.utils.randomID(), check, mitigation } = {}) {
    if (!Number.isSafeInteger(requested) || requested <= 0) return 0;
    const spend = async () => {
        const receipt = await settleBounty({ uuid: actor.uuid, requested, id, check, mitigation }, game.user);
        if (receipt.amount < requested) ui.notifications.warn(`使用可能な報酬点が変わったため、使用量は${receipt.amount}点です。`);
        if (mitigation && receipt.amount && !receipt.posted) await postMitigation(actor, id, mitigation);
        return receipt.amount;
    };
    // 同じ対象行の軽減は「支払い→記帳」を1組ずつ進める(続けて押した2件目は、1件目の記帳後の残高で払う)
    return mitigation ? runSerial(`mitigation:${actor.uuid}:${mitigation.messageId}:${mitigation.index}`, spend) : spend();
}

/** 支払い済み・未記帳の報酬点軽減をカードへ記帳する。記帳できたら領収記録に済みの印を付ける。 */
export async function postMitigation(actor, id, mitigation) {
    const amount = receiptsOf(actor)[id]?.amount ?? 0;
    const message = game.messages.get(mitigation.messageId);
    try {
        if (!message) throw new Error("ダメージのカードが見つかりません。");
        await commitToMessage(message, "bountyLedger", { ...mitigation, paymentId: id, payerUuid: actor.uuid }, postMitigationLedger);
        await withOwnedActor(actor.uuid, game.user, a => a.update({ [`${receiptPath(id)}.posted`]: true }));
        return true;
    } catch (error) {
        ui.notifications.warn(`報酬点${amount}点は支払い済みです。カードへの記帳ができませんでした（${error.message}）。`
            + "RLの接続後に対象行の軽減をもう一度押すと、記帳だけを行います。");
        // カードは更新されていないので自動では描き直されない。手元の表示に「未記帳」を出す
        if (message) await ui.chat?.updateMessage?.(message);
        return false;
    }
}
