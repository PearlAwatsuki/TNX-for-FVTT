/**
 * @fileoverview 判定のカードの右クリックメニュー「この判定の達成値を修正する技能を使う」(2026-12-13)。
 *
 * 〈声援〉「“あなた以外の対象がなんらかの判定を行なった時”に使用する。その判定の達成値に＋［レベル×2］する」の
 * ように、出た判定の達成値を後から修正する技能を使う。ダメージのカードの「このダメージを修正する技能を使う」と同じく誰でも使え、押した人が
 * 操作しているキャラクターの技能から選ぶ。値はその技能の判定の修正(式)を使う人のデータで出し、評価できなければ
 * 手入力。修正の適用・消費・成否の出し直しは「達成値を修正」と同じ処理(_applyCheckModify)。
 * 判定の用途(技能：単独。その技能だけで判定する)は、判定した人を対象にその判定をし(消費は判定の流れで行う)、
 * 成立したら完了継続 checkModify(check-continuations.mjs)が completeCheckModify で元の判定に積む。
 * その技能の判定には、その技能自身の判定の修正は入れない(元の判定へ積む値のため)。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { ChoiceButtonDialog } from "../ui/tnx-dialog.mjs";
import { enumerateCheckSkillOptions, isOwnCheckModifyRow } from "../rules/check-skill-use-logic.mjs";
import { resolveUsageSettings } from "../rules/usage-skill-sync.mjs";
import { evaluateBonusRows } from "../rules/tnx-formula.mjs";
import { itemDisplayName } from "../core/identification.mjs";
import { resolveConsumeRowsForActor, promptConsumption } from "./usage-consumption.mjs";
import { resolveUserIdentityActor } from "./attack-flow.mjs";
import { TnxCheckFlow } from "./tnx-check-flow.mjs";

/**
 * メニューに出すか。「達成値を修正（手動）」と同じ条件(スート不一致・21固定は修正できない)。
 * @param {ChatMessage|null} message
 */
export function canUseSkillOnCheck(message) {
    if (!TnxCheckFlow.canManageCheckResult(message) || TnxCheckFlow.suitMismatchLocked(message)) return false;
    return !message.getFlag(SYSTEM_ID, "checkResult")?.result?.fixedAt21;
}

/**
 * 「この判定の達成値を修正する技能を使う」。
 * @param {ChatMessage} message 判定のカード
 */
export async function openCheckSkillUse(message) {
    const checkF = message?.getFlag(SYSTEM_ID, "checkResult");
    if (!checkF && !message?.getFlag(SYSTEM_ID, "attackCheck")) return;
    const actor = resolveUserIdentityActor();
    if (!actor) return;
    const options = enumerateCheckSkillOptions([...actor.items]);
    if (!options.length) { ui.notifications.warn("使える技能がありません。"); return; }
    const option = options.length === 1 ? options[0] : await pickOption(actor, options);
    if (!option) return;
    const item = actor.items.get(option.itemId);
    const usage = (item?.system?.actions ?? []).find(u => u._id === option.usageId);
    if (!usage) return;
    if (option.executionForm === "check") {
        const { activateItemCheck } = await import("./item-activation.mjs");
        await activateItemCheck(actor, item, { usageId: usage._id,
            checkModify: { messageId: message.id, actorId: actor.id, sourceItemId: item.id, usageId: usage._id } });
        return;
    }
    const effective = resolveUsageSettings(usage, item, id => actor.items.get(id)).effective;
    const rows = resolveConsumeRowsForActor(actor, item, effective.consumeTargets);
    const plan = await promptConsumption(actor, rows, { name: item.name });
    if (plan === null) return;
    const { total } = await evaluateBonusRows(effective.checkBonuses ?? [], actor, checkF?.result ?? null, null, null, item);
    await TnxCheckFlow._applyCheckModify(message, { actor, skill: item, usageId: usage._id, consumeUses: plan,
        provided: { mod: total, label: item.name } });
}

/**
 * 完了継続 checkModify: 技能の判定が成立したら、その技能の判定の修正を元の判定に積む。消費は判定の流れで済んでいる。
 * @param {{messageId:string, actorId:string, sourceItemId:string, usageId:string}} cc
 * @param {object} result 技能の判定の結果
 * @param {{suitMismatch?: boolean, actorId?: ?string}} [env]
 */
export async function completeCheckModify(cc, result, { suitMismatch = false, actorId = null } = {}) {
    if (!result || result.fumble || suitMismatch || result.suitMismatch || result.success === false) return;
    const target = game.messages.get(cc?.messageId);
    const actor = game.actors.get(actorId ?? cc?.actorId);
    const item = actor?.items?.get?.(cc?.sourceItemId);
    const usage = (item?.system?.actions ?? []).find(u => u._id === cc?.usageId);
    if (!target || !usage) return;
    const effective = resolveUsageSettings(usage, item, id => actor.items.get(id)).effective;
    const rows = (effective.checkBonuses ?? []).filter(r => isOwnCheckModifyRow(r, item.id));
    const checkF = target.getFlag(SYSTEM_ID, "checkResult");
    const { total } = await evaluateBonusRows(rows, actor, checkF?.result ?? null, null, null, item);
    await TnxCheckFlow._applyCheckModify(target, { actor, skill: item, usageId: usage._id, consumeUses: [],
        provided: { mod: total, label: item.name } });
}

async function pickOption(actor, options) {
    const picked = await ChoiceButtonDialog.prompt({
        title: "達成値を修正する技能を選ぶ",
        groups: [{ label: "", options: options.map((o, i) => {
            const body = itemDisplayName(actor.items.get(o.itemId)) + (o.usageName ? `（${o.usageName}）` : "");
            return { value: String(i), body, tooltip: body };
        }) }],
        width: 360,
    });
    return picked === null ? null : options[Number(picked)] ?? null;
}
