/**
 * @fileoverview ダメージのカードの「このダメージを修正する技能を使う」。
 *
 * 誰でも押せる。押した人が操作しているキャラクター(GM 権限なら選択中のトークン)の用途を、リアクションの
 * 一覧と同じく組み合わせも並べて出し、修正する対象を選ばせ、判定(または宣言)をする。判定が成立したら、
 * 組み合わせた技能のダメージ修正を、判定の修正・攻撃のダメージ修正と同じ規則で合算し(同じ式キーの重複は
 * 重複可でなければ不採用)、選んだ対象の修正行(targets[i].mods)へ積む。
 * 判定は通常の起動関数(activateItemCheck)で行い、完了継続 damageModify(check-continuations.mjs)が
 * completeDamageModify を呼ぶ。再判定では、その判定の行を置き換える。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { ChoiceButtonDialog, ListSelectionDialog, AmountInputDialog } from "../ui/tnx-dialog.mjs";
import { formatSkillCombination } from "../ui/skill-select.mjs";
import { usageParentName, deriveUsageAutoFill } from "../core/usage-derivation.mjs";
import { usageDisplayName, effectiveBaseSkillId } from "../rules/usage-types.mjs";
import { enumerateDamageSkillOptions, damageModifyTargetChoices, filterRowsByCategory, buildDamageModifyRows }
    from "../rules/damage-skill-use-logic.mjs";
import { resolveUsageSettings } from "../rules/usage-skill-sync.mjs";
import { evaluateBonusRows, createEffectBonusEvaluator } from "../rules/tnx-formula.mjs";
import { selectFormulaContributions } from "../rules/formula-duplicates.mjs";
import { collectActorEffectBuffs, gatherReductionSkillSources } from "../data/item/helpers.mjs";
import { resolveConsumeRowsForActor, promptConsumption, applyConsumptionPlan } from "./usage-consumption.mjs";
import { resolveUserIdentityActor } from "./attack-flow.mjs";
import { applyDamagePatch } from "./damage-flow.mjs";
import { reductionSkillBlockReason, rowsReadFumble, cardSwapChoices, selfDamageRollFlag } from "../rules/damage-handling.mjs";
import { evaluateSelfBonus } from "../rules/tnx-formula.mjs";

const SKILL_TYPES = ["generalSkill", "styleSkill"];
/** 用途の対象欄から、選び方を決める。自身=自分の行だけ・単体=1つ・それ以外=複数可 */
const targetModeOf = usage => (usage?.target === "self" ? "self" : usage?.target === "single" ? "single" : "multi");

/**
 * 「このダメージを修正する技能を使う」ボタン。
 * @param {ChatMessage} message ダメージのカード
 */
export async function openDamageSkillUse(message) {
    const f = message?.getFlag(SYSTEM_ID, "damageRoll");
    if (!f || f.applied || f.miracle) return;
    const actor = resolveUserIdentityActor();
    if (!actor) return;
    const skills = actor.items.filter(i => SKILL_TYPES.includes(i.type));
    const combos = actor.system.actions ?? [];
    const options = enumerateDamageSkillOptions({ skills, combos });
    if (!options.length) { ui.notifications.warn("使える技能がありません。"); return; }

    const option = await pickOption(actor, options);
    if (!option) return;
    const item = actor.items.get(option.itemId);
    if (!item) return;
    // 軽減、減少できないダメージ・［ダメージ軽減技能］を使えないダメージ(〈カミカゼ〉・ノベンバーレイン)
    const participants = option.skillIds.map(id => actor.items.get(id)).filter(Boolean);
    const blocked = reductionSkillBlockReason(f, participants);
    if (blocked) {
        const { TnxCheckFlow } = await import("./tnx-check-flow.mjs");
        await TnxCheckFlow.noticeBlocked(blocked);
        return;
    }
    // 対象のダメージを代わりに受ける(〈セルフサクリファイス〉)・対象が使ったカードを入れ替える(〈ショウアップ〉)
    const takesDamageFor = participants.some(p => p.system?.takesDamageFor === true);
    const swapsCard = participants.some(p => p.system?.swapsCard === true);
    const combo = option.comboId ? combos.find(u => u._id === option.comboId) : null;
    const chosen = await usageForOption(actor, item, option, combo);
    if (!chosen) return;
    const resolution = resolveUsageSettings(chosen.usage, combo ? actor : item, id => actor.items.get(id));
    const errors = resolution.diagnostics.filter(d => d.error);
    if (errors.length) { ui.notifications.warn(errors.map(d => d.message).join("\n")); return; }
    const effective = resolution.effective;

    let swap = null;
    if (swapsCard) {
        swap = await pickSwapCard(f);
        if (!swap) return;
    }
    const targetIndices = swapsCard ? [] : await pickTargets(f, actor, takesDamageFor ? "single" : targetModeOf(effective), { others: takesDamageFor });
    if (!targetIndices) return;
    const cc = { messageId: message.id, actorId: actor.id, sourceItemId: item.id, targetIndices, skillIds: option.skillIds,
        rows: foundry.utils.deepClone(effective.damageBonuses ?? []), ...(swap ? { swap } : {}) };

    if (option.executionForm === "declaration") {
        // 宣言: 判定を行わない。消費は使用時に確定する
        const rows = resolveConsumeRowsForActor(actor, item, effective.consumeTargets, { usage: effective });
        const plan = await promptConsumption(actor, rows, { name: item.name });
        if (plan === null) return;
        await applyConsumptionPlan(plan);
        await completeDamageModify(cc, null, { actorId: actor.id });
        return;
    }
    const { activateItemCheck } = await import("./item-activation.mjs");
    await activateItemCheck(actor, item, {
        ...(chosen.usageId ? { usageId: chosen.usageId } : {}),
        damageModify: { ...cc, ...(chosen.usageId ? {} : { usage: chosen.usage }) },
    });
}

/** 用途と組み合わせの一覧(リアクションの一覧と同じ見せ方)。 */
async function pickOption(actor, options) {
    if (options.length === 1) return options[0];
    const toOption = (option, index) => {
        const combo = option.comboId ? (actor.system.actions ?? []).find(u => u._id === option.comboId) : null;
        const skillsText = formatSkillCombination(option.skillIds.map(id => actor.items.get(id)).filter(Boolean));
        const body = (combo ? usageDisplayName(combo, usageParentName(actor, combo)) : skillsText)
            + (option.usageName ? `（${option.usageName}）` : "");
        return { value: String(index), body, tooltip: combo ? `${body}（${skillsText}）` : body };
    };
    const skillOptions = options.map(toOption).filter((_, i) => !options[i].comboId);
    const comboOptions = options.map(toOption).filter((_, i) => options[i].comboId);
    const picked = await ChoiceButtonDialog.prompt({
        title: "ダメージを修正する技能を選ぶ",
        groups: comboOptions.length
            ? [{ label: skillOptions.length ? "技能" : "", options: skillOptions }, { label: "技能の組み合わせ", options: comboOptions }]
            : [{ label: "", options: skillOptions }],
        width: 360,
    });
    return picked === null ? null : options[Number(picked)] ?? null;
}

/**
 * 一覧で選んだ組み合わせで起動する用途。用途の構成どおりならその用途 id、違えば構成を書き入れた
 * 保存しない用途を作る(リアクションの一覧と同じ作り方。消費・効果は参加技能から導く)。
 */
async function usageForOption(actor, item, option, combo) {
    const stored = combo ?? (item.system.actions ?? []).find(u => u._id === option.usageId);
    if (!stored) return null;
    const own = [effectiveBaseSkillId(stored, combo ? actor : item) || item.id, item.id, ...(stored.skillRefs ?? []).map(r => r.itemId)];
    const same = new Set(own).size === option.skillIds.length && option.skillIds.every(id => own.includes(id));
    if (same) return { usageId: stored._id, usage: stored };
    const skillRefs = option.skillIds.filter(id => id !== option.baseId && id !== item.id).map(itemId => ({ itemId }));
    const entry = { ...foundry.utils.deepClone(stored), _id: foundry.utils.randomID(), skillRefs };
    foundry.utils.mergeObject(entry, await deriveUsageAutoFill(combo ? actor : item, entry));
    return { usageId: null, usage: entry };
}

/** 〈ショウアップ〉で入れ替えるカードを選ぶ。 */
async function pickSwapCard(f) {
    const choices = cardSwapChoices(f);
    if (!choices.length) { ui.notifications.warn("入れ替えられるカードがありません。"); return null; }
    if (choices.length === 1) return choices[0].value;
    return ChoiceButtonDialog.prompt({ title: "入れ替えるカードを選ぶ",
        groups: [{ label: "", options: choices.map(c => ({ value: c.value, body: c.label })) }], width: 360 });
}

/** 修正する対象を選ぶ。選べるものが1つだけなら選ばせない。 */
async function pickTargets(f, actor, targetMode, { others = false } = {}) {
    const choices = damageModifyTargetChoices(f, { actorUuid: actor.uuid, targetMode, others });
    const selectable = choices.filter(c => c.selectable);
    if (!selectable.length) {
        ui.notifications.warn(choices.find(c => c.reason)?.reason || "修正できる対象がありません。");
        return null;
    }
    if (selectable.length === 1) return [selectable[0].index];
    const multi = targetMode === "multi";
    const picked = await ListSelectionDialog.prompt({
        title: "ダメージを修正する対象を選ぶ",
        options: choices.map(c => ({ value: String(c.index), label: c.label, ...(c.selectable ? {} : { disabled: c.reason }) })),
        multi, min: 1,
    });
    if (picked === null || picked === undefined) return null;
    return (Array.isArray(picked) ? picked : [picked]).map(Number);
}

/**
 * 判定(または宣言)の後に、組み合わせた技能のダメージ修正を合算して、選んだ対象の修正行へ積む。
 * 判定が成立したとき(ファンブル・スート不一致・失敗でない。判定の無い宣言は成立扱い)だけ積む。
 * 再判定(rerun)では、同じ判定の行を取り除いてから積み直す(不成立になったら取り除くだけ)。
 * 読み直した時点で適用済み・神業で防がれた対象には積まずに知らせる。
 * @param {{messageId:string, actorId?:string, sourceItemId?:string, targetIndices:number[], rows:Array<object>}} cc
 * @param {?object} result 判定の結果(宣言は null)
 * @param {{suitMismatch?: boolean, messageId?: ?string, actorId?: ?string, rerun?: boolean}} [env]
 */
export async function completeDamageModify(cc, result, { suitMismatch = false, messageId = null, actorId = null, rerun = false, cardName = "" } = {}) {
    const message = game.messages.get(cc?.messageId);
    const f = message?.getFlag(SYSTEM_ID, "damageRoll");
    if (!f) return;
    const checkMessageId = messageId ?? null;
    // ファンブルを読む修正(〈ラッキーストライク〉「ファンブルした場合、逆にダメージに－［カードの数字］」)は、ファンブルでも積む
    const fumbleCounts = result?.fumble === true && rowsReadFumble(cc.rows);
    const established = !result || ((!result.fumble || fumbleCounts) && !suitMismatch && !result.suitMismatch
        && (result.success !== false || fumbleCounts));
    if (!established && !(rerun && checkMessageId)) return;
    if (f.applied || f.miracle) { ui.notifications.info("このダメージは適用済みのため、修正を積めません。"); return; }

    const actor = game.actors.get(actorId ?? cc.actorId) ?? null;
    const parentItem = actor?.items?.get?.(cc.sourceItemId) ?? null;
    const rows = established ? filterRowsByCategory(cc.rows ?? [], f.category || "physical") : [];
    // 値を使うときに入力する技能: 値を入力させる(中止なら何も積まない)
    const manual = [];
    for (const row of rows.filter(r => r.manual === true)) {
        const input = await AmountInputDialog.prompt({ title: `ダメージの修正: ${row.label ?? ""}`,
            label: "ダメージへの修正値（軽減は負の値）", initialValue: 0, min: -99, max: 99, okLabel: "適用" });
        const value = typeof input === "object" && input !== null ? input.value : input;
        if (!Number.isFinite(value)) return;
        if (value) manual.push({ name: row.label ?? "", value, stackable: true });
    }
    const formulaRows = rows.filter(r => r.manual !== true && String(r.formula ?? "").trim());
    const reductionKeys = rows.filter(r => r.skillKind === "reduction").map(r => r.source).filter(Boolean);
    const reductionSkill = rows.some(r => r.skillKind === "reduction");

    const added = new Map();
    const refused = [];
    for (const index of cc.targetIndices ?? []) {
        const t = f.targets?.[index];
        if (!t) continue;
        if (!established) { added.set(index, []); continue; }
        const resolved = await fromUuid(t.uuid).catch(() => null);
        const targetActor = resolved?.actor ?? resolved ?? null;
        const { sources } = await evaluateBonusRows(formulaRows, actor, result, null, targetActor, parentItem,
            { withReferences: true, context: { skillKeys: formulaRows.map(r => r.source).filter(Boolean) } });
        // 軽減(負の値)どうしの重複では、軽減の大きいほうが有利
        const reducing = sources.some(s => s.value < 0) && !sources.some(s => s.value > 0);
        const selected = selectFormulaContributions([...sources, ...manual], { pick: reducing ? "min" : "max" });
        let bonus = 0;
        let bonusLabel = "";
        // ［ダメージ軽減技能］が参加し、合計が軽減(負)のときだけ、軽減量を増やす AE を1回足す
        if (reductionSkill && selected.total < 0 && actor) {
            const bonusSources = gatherReductionSkillSources(collectActorEffectBuffs(actor),
                { category: f.category || "physical", skillKeys: reductionKeys }, createEffectBonusEvaluator(actor, { result }),
                { reductionSelf: !!targetActor && (targetActor === actor || targetActor.uuid === actor.uuid) });
            bonus = bonusSources.reduce((sum, s) => sum + (Number(s.value) || 0), 0);
            bonusLabel = bonusSources.map(s => s.name).join("・");
        }
        // 軽減、減少できないダメージ(〈カミカゼ〉)は減らせない
        if (f.noReduction && selected.total + (bonus ? -bonus : 0) < 0) { refused.push(t.name); added.set(index, []); continue; }
        added.set(index, buildDamageModifyRows({ sources: selected.sources, bonus, bonusLabel, checkMessageId }));
    }
    if (refused.length) {
        const { TnxCheckFlow } = await import("./tnx-check-flow.mjs");
        await TnxCheckFlow.noticeBlocked(`「${f.noReduction.by}」のダメージは軽減、減少できません（「${refused.join("」「")}」）。`);
    }

    const latest = message.getFlag(SYSTEM_ID, "damageRoll");
    const targets = foundry.utils.deepClone(latest?.targets ?? []);
    const skipped = [];
    let changed = false;
    for (const [index, next] of added) {
        const original = f.targets[index];
        const t = targets[index];
        if (!t || t.uuid !== original.uuid) continue;
        if (latest.applicationRows?.[index]?.status === "done" || t.protectedBy) {
            if (next.length) skipped.push(t.name);
            continue;
        }
        const kept = (t.mods ?? []).filter(m => !(checkMessageId && m.checkMessageId === checkMessageId));
        if (!next.length && kept.length === (t.mods ?? []).length) continue;
        t.mods = [...kept, ...next];
        changed = true;
    }
    if (skipped.length) ui.notifications.info(`「${skipped.join("」「")}」は適用済みのため、修正を積みませんでした。`);
    // 〈ショウアップ〉で入れ替えられるよう、ダメージを修正した判定のカードと、そのときの計算の材料を控える
    const modCheck = checkMessageId && result && !cc.swap
        ? { [checkMessageId]: { skillName: actor?.items?.get?.(cc.sourceItemId)?.name ?? "", actorId: actor?.id ?? null,
            cc: foundry.utils.deepClone(cc), card: { name: cardName || cardLabel(result), suit: result.suit ?? "", value: Number(result.cardValue) || 0 },
            result: { achievement: result.achievement ?? null, diff: result.diff ?? null, cardValue: result.cardValue ?? null,
                consumed: result.consumed ?? {}, fumble: result.fumble === true, success: result.success, suit: result.suit ?? "" } } }
        : null;
    if (changed || modCheck) await applyDamagePatch(message, { ...(changed ? { targets } : {}),
        ...(modCheck ? { modChecks: { ...(latest?.modChecks ?? {}), ...modCheck } } : {}) });
    if (!established || rerun || !actor) return;
    await afterDamageSkill(message, cc, result, actor, cardName);
}

/** 判定に使ったカードの表示名(カードの名前が無いとき。スートの印は表示する側が付ける) */
function cardLabel(result) {
    return String(result?.cardValue ?? "");
}

/**
 * ダメージのカードから使った技能の、修正のほかに起きること(一覧 B-12)。判定が成立した初回だけ。
 * - 使った人が受けるダメージ(〈カミカゼ〉): 軽減、減少できないダメージのカードを出す
 * - 対象のダメージを代わりに受ける(〈セルフサクリファイス〉): 選んだ対象の行を、使った人が受けるようにする
 * - カードの入れ替え(〈ショウアップ〉): 選んだカードを、この判定のカードと入れ替える
 */
async function afterDamageSkill(message, cc, result, actor, cardName) {
    const skills = (cc.skillIds ?? [cc.sourceItemId]).map(id => actor.items.get(id)).filter(Boolean);
    for (const skill of skills) {
        const formula = String(skill.system?.selfDamage ?? "").trim();
        if (!formula) continue;
        const value = (await evaluateSelfBonus(formula, actor, result, null, skill, null, {}))?.value ?? 0;
        if (!(value > 0)) continue;
        const damageRoll = selfDamageRollFlag({ actor, value, category: skill.system.selfDamageCategory || "physical", by: skill.name });
        await ChatMessage.create({
            content: await foundry.applications.handlebars.renderTemplate("systems/tokyo-nova-axleration/templates/chat/damage-card.hbs",
                { categoryLabel: { physical: "肉体", mental: "精神", social: "社会" }[damageRoll.category] }),
            speaker: ChatMessage.getSpeaker({ actor }),
            flags: { [SYSTEM_ID]: { damageRoll } },
        });
    }
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f || f.applied) return;
    const taker = skills.find(s => s.system?.takesDamageFor === true);
    if (taker) {
        const category = f.category || "physical";
        if (taker.system.damageBonusCategories?.[category] === false) {
            const { TnxCheckFlow } = await import("./tnx-check-flow.mjs");
            await TnxCheckFlow.noticeBlocked(`〈${taker.name}〉は${{ physical: "肉体", mental: "精神", social: "社会" }[category]}ダメージを代わりに受けられません。`);
            return;
        }
        const targets = foundry.utils.deepClone(f.targets ?? []);
        for (const i of cc.targetIndices ?? []) {
            if (!targets[i] || f.applicationRows?.[i]?.status === "done") continue;
            targets[i].redirectTo = { uuid: actor.uuid, name: actor.name, by: taker.name };
        }
        await applyDamagePatch(message, { targets });
    }
    if (cc.swap) await swapDamageCard(message, cc.swap, result, cardName, skills.find(s => s.system?.swapsCard === true)?.name ?? "");
}

/**
 * 〈ショウアップ〉: 対象が効果に使ったカードを、この判定のカードと入れ替える。ダメージカードはそのまま入れ替え、
 * ダメージを修正した判定のカードは、そのカードで修正を計算し直す(判定の達成値・成否は変えない)。
 */
async function swapDamageCard(message, swap, result, cardName, by) {
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f || f.applied) return;
    const card = { name: cardName || cardLabel(result), suit: result.suit ?? "", value: Number(result.cardValue) || 0, swappedBy: by };
    const [kind, key] = String(swap).split(":");
    if (kind === "card") {
        const cards = foundry.utils.deepClone(f.cards ?? []);
        const i = Number(key);
        if (!cards[i]) return;
        cards[i] = card;
        await applyDamagePatch(message, { cards });
        return;
    }
    const m = f.modChecks?.[key];
    if (!m) return;
    await completeDamageModify(m.cc, { ...m.result, cardValue: card.value, suit: card.suit },
        { messageId: key, actorId: m.actorId, rerun: true, cardName: card.name });
    const latest = message.getFlag(SYSTEM_ID, "damageRoll");
    if (latest?.modChecks?.[key]) {
        await applyDamagePatch(message, { modChecks: { ...latest.modChecks, [key]: { ...latest.modChecks[key], card } } });
    }
}
