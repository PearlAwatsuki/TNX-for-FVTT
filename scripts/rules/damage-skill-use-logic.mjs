/**
 * @fileoverview ダメージのカードから技能を使うときの純ロジック。
 *
 * カードの「このダメージを修正する技能・アイテムを使う」は、押した人が操作しているキャラクターの用途を、リアクションの一覧と同じく組み合わせも
 * 並べて出し、修正する対象を選ばせ、判定(または宣言)の後に、組み合わせた技能のダメージ修正を合算して
 * その対象の修正行へ積む(flow/damage-skill-use.mjs)。ここは DOM・game に触れない部分。
 */

import { usageDeepeningAllowed } from "../rules/shiki-deepening.mjs";
import { getComboSuits } from "./tnx-check-engine.mjs";
import { timingConflict, comboRefusal } from "./usage-parameters.mjs";
import { executionFormOf, effectiveBaseSkillId } from "./usage-types.mjs";
import { usageProcesses } from "./once-process.mjs";
import { createEffectBonusEvaluator } from "./tnx-formula.mjs";
import { missingComboSkill } from "./skill-chain-resolution.mjs";
import { splitFormulaOverrides } from "./formula-override-syntax.mjs";
import { overrideBuffs, overrideRowsOf } from "./formula-overrides.mjs";
import { reductionSkillBlockReason, keepsReductionSkill } from "./damage-handling.mjs";
import { checkEffectBuffs, collectActorEffectBuffs, gatherReductionSkillSources } from "../data/item/helpers.mjs";

/** ダメージのカードが出ている間に使えるタイミング(適用の直後はカードが閉じているので含めない)。 */
export const DAMAGE_CARD_TIMINGS = Object.freeze(["preCalcDamge", "onCalcDmage", "postClacDamge", "preDamage"]);

const levelOk = item => Number(item.system?.levelTotal ?? item.system?.level) >= 1;
const normalize = item => ({ ...item.system, id: item.id, identificationKey: item.system?.identificationKey || item.id });
const inTiming = (item, timingKeys) => (item.system?.timing ?? []).some(t => timingKeys.includes(t?.value));
const usedAlone = item => (item.system?.comboSkill ?? []).some(r => r?.value === "single");
/** そのダメージだけを増減する処理(1回だけ行う処理)を、この用途で行うか。 */
const runsDamageModify = (item, usage) => usageProcesses(null, item, usage).some(e => e.process.kind === "damageModify");
const hasDamageModify = item => String(item.system?.damageBonusSelf ?? "").trim() !== "" || item.system?.damageBonusManual === true
    || (item.system?.processes ?? []).some(p => p.kind === "damageModify");
// タイミングが「説明」「その他」「空欄」の技能(〈烈火の如く〉〈免罪符〉〈ナイトホース〉など)は、ダメージ修正を持てば
// ダメージのカードから使える。組み合わせのタイミングの条件(timingConflict)でも、これらは制約を持たない
const OPEN_TIMINGS = new Set(["blank", "other", "explanation"]);
const openTiming = item => (item.system?.timing ?? []).some(t => OPEN_TIMINGS.has(t?.value || "blank"));
// 対象のダメージを代わりに受ける技能(〈セルフサクリファイス〉・タイミングは「ダメージ適用時」)と、対象が使ったカードを
// 入れ替える技能(〈ショウアップ〉・タイミングは「説明」)は、ダメージのカードから使うための技能なので、タイミングを問わない
const damageCardSkill = item => item.system?.takesDamageFor === true || item.system?.swapsCard === true;
const eligible = (item, timingKeys) => inTiming(item, timingKeys) || (openTiming(item) && hasDamageModify(item)) || damageCardSkill(item);
/** 上書き(@override.…)だけの式。splitFormulaOverrides が上書きを 0 に置き換えた残り */
const NO_VALUE = /^[\s0+]*$/;
/**
 * ダメージを増やすものか減らすものか。［ダメージ増加技能］［ダメージ軽減技能］は種類で、ほかは式の頭の符号で決める。
 * @param {{unique?:string, formula?:string, manual?:boolean}} modify
 * @returns {"increase"|"reduce"|null} 値を使うときに入力するもの・上書きだけの式・空の式は null
 */
export function modifyDirection({ unique = "", formula = "", manual = false } = {}) {
    if (unique === "damageIncrease") return "increase";
    if (unique === "damageReduction") return "reduce";
    const { formula: rest } = splitFormulaOverrides(formula);
    if (manual || NO_VALUE.test(rest)) return null;
    return rest.trim().startsWith("-") ? "reduce" : "increase";
}
const skillDirection = item => modifyDirection({ unique: item.system?.unique, formula: item.system?.damageBonusSelf, manual: item.system?.damageBonusManual === true });
/** ダメージ種別を変える用途か(〈腐敗の指先〉「ダメージ種別をXに変更する」) */
export const changedDamageType = usage => (["S", "P", "I", "X"].includes(usage?.damageType) ? usage.damageType : "");

/**
 * 実効の用途(組み合わせた技能を入れて解決したもの)が決める、ダメージのカードへ積む行と、変えるダメージ種別
 * (種別があるのは肉体ダメージだけ)。判定の画面で技能を足し外ししたときも、これで作り直す。
 * @param {object} effective
 * @param {string} category ダメージの系統
 * @returns {{rows:Array<object>, damageType:string}}
 */
export const damageModifyOf = (effective, category) => ({ rows: structuredClone(effective?.damageBonuses ?? []),
    damageType: category === "physical" ? changedDamageType(effective) : "" });

/**
 * ダメージのカードから、この組み合わせで［ダメージ軽減技能］を使えない理由(〈カミカゼ〉・ノベンバーレイン)。使えるなら null。
 * @param {object} f ダメージのカードのフラグ
 * @param {Actor} actor 使う人
 * @param {Array<Item>} skills 組み合わせた技能
 * @param {Array<object>} rows 積む行(無効にされない上書きを読む)
 * @param {object} context 攻撃の文脈
 * @returns {?string}
 */
export function damageModifyBlockReason(f, actor, skills, rows, context) {
    const overrides = overrideBuffs(overrideRowsOf(filterRowsByCategory(rows, f?.category || "physical")), actor);
    return reductionSkillBlockReason(f, skills, { keep: keepsReductionSkill(checkEffectBuffs(actor, { overrides }), context) });
}

/**
 * カードのどの行を直すか。
 * - self: 使う人自身の行(対象：自身で減らすもの)
 * - dealt: 自分が与えるダメージのすべての行(対象：自身で増やすもの。〈カミカゼ〉)
 * - attacker: ダメージの算出を行なう人を対象にするもののすべての行(ほかの人が与えるダメージを増やす〈戦女神〉・ダメージ種別を変える〈腐敗の指先〉)
 * - single・multi: 直す行を選ぶ(1つ・いくつでも)
 * @param {object} usage 実効の用途
 * @param {object[]} participants 使う技能・アウトフィット
 * @param {Array<{formula?:string, manual?:boolean}>} rows ダメージ修正の行
 * @returns {"self"|"dealt"|"attacker"|"single"|"multi"}
 */
export function damageRowMode(usage, participants, rows) {
    const directions = (rows ?? []).map(r => modifyDirection(r)).filter(Boolean);
    const increases = (participants ?? []).some(p => p.system?.unique === "damageIncrease")
        || (directions.length > 0 && directions.every(d => d === "increase"));
    if (usage?.target === "self") return increases ? "dealt" : "self";
    if (increases || changedDamageType(usage)) return "attacker";
    return usage?.target === "single" ? "single" : "multi";
}

/** カードから使える用途: 判定・宣言(攻撃・リアクションなど行動の用途は含めない)。一覧から隠した用途は除く */
const usable = usage => ["check", "declaration"].includes(usage?.type) && !usage.hideFromUsageSelection;

/** 組み合わせの検証(リアクションと同じ規則): 組み合わせられない技能・タイミング・判定なら共通のスート。 */
function validCombination(participants, usage) {
    if (comboRefusal(participants)) return false;
    if (timingConflict(participants)) return false;
    if (executionFormOf(usage) === "check" && !getComboSuits(participants.map(normalize)).length) return false;
    return true;
}

/**
 * カードから使える用途と組み合わせの一覧。
 * - ベース: タイミングが timingKeys に入るレベル1以上の技能の、判定・宣言の用途(用途の無い技能は並べない)。
 * - 足す技能: 同じタイミングの非アクションのスタイル技能で、ダメージ修正(式または手入力)を持ち、技能欄が
 *   「単独」でないもの。技能欄に技能名があれば、その技能にだけ足す(〈緊急特番Ⅱ〉)。増やす技能と減らす技能は混ぜない。
 *   検証は組み合わせ不可・タイミング・共通スート。同じ構成は1件にまとめる。
 * - 保存した技能の組み合わせ(アクター内用途)は、その構成で別に並べる。
 * - アウトフィットは、そのダメージだけを増減する処理を行う宣言の用途(鎧皮)だけを並べる(outfit が真)。技能とは組み合わせない。
 * @param {{skills: object[], combos?: object[], outfits?: object[], timingKeys?: string[]}} args
 * @returns {Array<{itemId:string, baseId:string, skillIds:string[], usageId:?string, comboId:?string, usageName:string,
 *   executionForm:"check"|"declaration", outfit?:boolean}>} skillIds はベースが先頭
 */
export function enumerateDamageSkillOptions({ skills, combos = [], outfits = [], timingKeys = DAMAGE_CARD_TIMINGS }) {
    const owned = (skills ?? []).filter(levelOk);
    const byId = id => owned.find(s => s.id === id);
    const extras = owned.filter(s => s.type === "styleSkill" && s.system?.isAction !== true && !usedAlone(s)
        && eligible(s, timingKeys) && hasDamageModify(s));
    const joins = (extra, participants) => {
        const direction = skillDirection(extra);
        if (direction && participants.some(p => ![null, direction].includes(skillDirection(p)))) return false;
        return !missingComboSkill(normalize(extra), [...participants, extra].map(normalize));
    };
    const options = [];
    const seen = new Set();
    const push = (option, participants, usage) => {
        if (!validCombination(participants, usage)) return;
        const key = `${option.comboId ?? ""}:${option.usageName ? option.usageId : ""}:${[...option.skillIds].sort().join("|")}`;
        if (seen.has(key)) return;
        seen.add(key);
        options.push({ ...option, executionForm: executionFormOf(usage) });
    };
    for (const owner of owned) {
        if (!eligible(owner, timingKeys)) continue;
        const usages = (owner.system?.actions ?? []).filter(usable);
        for (const usage of usages) {
            const base = byId(effectiveBaseSkillId(usage, owner)) ?? owner;
            const initial = [...new Set([base.id, owner.id, ...(usage.skillRefs ?? []).map(r => r.itemId)])].filter(Boolean);
            const participants = initial.map(byId);
            if (participants.some(p => !p)) continue;
            const usageName = usages.length > 1 ? (usage.name ?? "") : "";
            const option = { itemId: owner.id, baseId: base.id, usageId: usage._id ?? null, comboId: null, usageName };
            push({ ...option, skillIds: initial }, participants, usage);
            for (const extra of extras) {
                if (initial.includes(extra.id) || !joins(extra, participants)) continue;
                push({ ...option, skillIds: [...initial, extra.id] }, [...participants, extra], usage);
            }
        }
    }
    for (const combo of combos ?? []) {
        if (!usable(combo)) continue;
        const ids = [combo.baseSkillRef?.itemId, ...(combo.skillRefs ?? []).map(r => r.itemId)].filter(Boolean);
        const participants = ids.map(byId);
        if (!participants.length || participants.some(p => !p) || !participants.some(p => eligible(p, timingKeys))) continue;
        push({ itemId: ids[0], baseId: ids[0], skillIds: ids, usageId: combo._id ?? null, comboId: combo._id ?? null, usageName: "" },
            participants, combo);
    }
    for (const outfit of outfits ?? []) {
        const usages = (outfit.system?.actions ?? []).filter(u => usageDeepeningAllowed(outfit, u) && usable(u) && executionFormOf(u) === "declaration" && runsDamageModify(outfit, u));
        for (const usage of usages) {
            options.push({ itemId: outfit.id, baseId: outfit.id, skillIds: [outfit.id], usageId: usage._id ?? null, comboId: null,
                usageName: usages.length > 1 ? (usage.name ?? "") : "", executionForm: "declaration", outfit: true });
        }
    }
    return options;
}

/**
 * 修正する対象の選択肢。適用済み・神業で防がれた対象は選べない。対象：自分の技能では、使う人自身の行だけを選べる。
 * dealt=自分が与えるダメージを増やす技能(対象：自身の［ダメージ増加技能］)では、自分の攻撃のダメージだけを選べる。
 * attacker=ほかの人が与えるダメージを増やす技能(〈戦女神〉)で、「自身に適用できない」もの(cannotTargetSelf)は、自分の攻撃のダメージを選べない。
 * others=対象のダメージを代わりに受ける技能(〈セルフサクリファイス〉)では、使う人自身の行は選べない。
 * @param {{targets?: object[], applicationRows?: object, attackerUuid?: string}} f ダメージのカードのフラグ
 * @param {{actorUuid?: string, targetMode?: string, others?: boolean, cannotTargetSelf?: boolean}} options
 * @returns {Array<{index:number, label:string, selectable:boolean, reason:string}>}
 */
export function damageModifyTargetChoices(f, { actorUuid = "", targetMode = "", others = false, cannotTargetSelf = false } = {}) {
    const targets = f?.targets ?? [];
    const self = targetMode === "self";
    const present = self && targets.some(t => t?.uuid === actorUuid);
    const notDealt = targetMode === "dealt" && f?.attackerUuid !== actorUuid;
    const ownDealt = targetMode === "attacker" && cannotTargetSelf && !!actorUuid && f?.attackerUuid === actorUuid;
    return targets.map((t, index) => {
        let reason = "";
        if (f?.applicationRows?.[index]?.status === "done") reason = "適用済みです";
        else if (t?.protectedBy) reason = `《${t.protectedBy.name ?? "神業"}》で防がれています`;
        else if (notDealt) reason = "あなたが与えるダメージではありません";
        else if (ownDealt) reason = "あなた自身が与えるダメージには使えません";
        else if (self && !present) reason = "あなたはこのダメージの対象ではありません";
        else if (self && t?.uuid !== actorUuid) reason = "対象：自分の技能です";
        else if (others && t?.uuid === actorUuid) reason = "あなた自身の行です";
        return { index, label: t?.name ?? "", selectable: !reason, reason };
    });
}

/** 行の適用系統(categories)が、ダメージの系統に合うものだけを残す。系統を持たない行は残す。 */
export function filterRowsByCategory(rows, category) {
    return (rows ?? []).filter(row => row?.categories?.[category] !== false);
}

/**
 * ［ダメージ軽減技能］の軽減量を増やす効果(system.damage.reductionSkill。〈鉄の筋肉〉)の合計と、その出どころ。
 * 1回の使用につき1回足す。
 * @param {Actor} actor 技能を使う人
 * @param {{category:string, skillKeys:string[], self:boolean, result?:?object, context?:?object}} use
 *   skillKeys=使った［ダメージ軽減技能］の識別キー・self=使う人自身が受けるダメージを軽減する(条件 reduction.self)
 * @returns {{bonus:number, bonusLabel:string}}
 */
export function reductionSkillBonus(actor, { category, skillKeys, self, result = null, context = null }) {
    const sources = gatherReductionSkillSources(collectActorEffectBuffs(actor), { category, skillKeys },
        createEffectBonusEvaluator(actor, { result, context }), { reductionSelf: self });
    return { bonus: sources.reduce((sum, s) => sum + (Number(s.value) || 0), 0), bonusLabel: sources.map(s => s.name).join("・") };
}

/**
 * 対象の修正行(targets[i].mods)へ積む行。採用された各行を1行ずつ(重複で不採用になった行は出さない)、
 * ［ダメージ軽減技能］の上乗せがあれば軽減を増やす行を足す。checkMessageId は再判定で行を置き換えるための印、
 * inCalc は増やす行の印(防御側の修正と10上限の前に足す・damage.mjs の splitDamageMods)。
 * @param {{sources: Array<{name:string, value:number, note?:string}>, bonus?: number, bonusLabel?: string, checkMessageId?: ?string}} args
 * @returns {Array<{label:string, value:number, checkMessageId:?string, inCalc?:boolean}>}
 */
export function buildDamageModifyRows({ sources, bonus = 0, bonusLabel = "", checkMessageId = null }) {
    const rows = (sources ?? []).filter(s => !s.note && Number.isFinite(Number(s.value)))
        .map(s => ({ label: s.name, value: Number(s.value), checkMessageId, ...(Number(s.value) > 0 ? { inCalc: true } : {}) }));
    if (bonus) rows.push({ label: bonusLabel, value: -bonus, checkMessageId });
    return rows;
}
