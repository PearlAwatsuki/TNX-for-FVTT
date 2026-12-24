/**
 * @fileoverview 用途の設定の導出と上書き(Foundry 非依存・テスト対象)。
 *
 * 用途の詳細設定(タイミング・対象・射程・目標値・対決)は、組み合わせた技能・使用する武器から
 * ルールで導き、**用途の欄そのものに書き入れて保存する**。導くのは供給元が変化したときだけ
 * (用途シートの更新・技能の更新・使用武器の変更。判定中に組み合わせ技能を足したときは、その判定
 * 限りの値として導く)。表示や判定の起動では導かず、保存された値を読む。
 * 用途の側で決めたい項目は、項目ごとの上書きのフラグ(usage.overrides)を立てると、その項目は
 * 導出で書き換えない。
 *
 * 導出の一般則: **導出はそのパラメータが一意に決まるときだけ行い、
 * 決まらなければ「-」を入れる**(タイミングに限らず全パラメータ)。
 * - 優先度(Check_Rules「組み合わせ後の対象」「組み合わせ後の射程」・目標値は数値の最大)で勝者が
 *   一つに決まれば、それを入れる。同じ順位に異なる値が並んだら(「その他」の自由記入が違う等)「-」。
 * - タイミング・対象・射程・目標値の欄を持つのはスタイル技能だけ(一般技能は持たず寄与しない＝Usage_System)。
 *   スタイル技能が参加しない用途(〈白兵〉の攻撃・〈回避〉のドッジなど一般技能だけの用途)は、この4項目を
 *   導かず用途の値のまま残す(導く元が無いので「決まらない」ではない)。
 * - タイミング: 組み合わせる全技能のタイミングが一致することが組み合わせの条件(Check_Rules)。
 *   一般技能はタイミングを持たず、タイミング「-」の技能はどのタイミングとも組み合わせられるので、
 *   どちらも絞り込みに加わらない。参加スタイル技能のどれかにタイミングが複数設定されていたら、
 *   導出しない(「-」)。残る技能のタイミングが一つに揃えばそれ、揃わなければ「-」。
 * - 対決: 構成技能の対決欄の合算(和集合)で一つに決まる。用途に手で入れた行は残し、自動で入れた行に
 *   印(autoConfrontationRows)を付けて、外した技能の行だけを入れ替える(消費の autoConsumeItemIds と同じ考え方)。
 * - 上書きのフラグを持つのは上の5項目だけ。技能の寄与に用途の行を足して決まる項目(判定・ダメージ・
 *   受け値の修正、許可、ダメージ種別)はフラグを持たない。
 * - 消費は「消費先の設定そのもの」へ書き入れる(planAutoConsumeTargets)。実行時に消費を担保するのは
 *   保存された消費行だけ。
 * - 付ける効果も、組み合わせた技能の分を用途の「適用される効果」へ書き入れる(planAutoEffects)。どの効果を
 *   付けるかは用途だけが決め、技能の側に設定は無い。
 */

import { targetRank, rangeRank, RANGE_PHYSICAL } from "./usage-autofill.mjs";
import { isAttackType, attackCategoryOf, isReactionType, defaultConfrontationForType } from "./usage-types.mjs";
import { mergeConfrontationRows } from "./confrontation.mjs";
import { readFlag } from "../data/item/helpers.mjs";

/** 上書きのフラグを持つ項目(usage.overrides のキー)。 */
export const USAGE_OVERRIDE_FIELDS = Object.freeze(["timing", "target", "range", "targetValue", "confrontation"]);

const SKILL_TYPES = new Set(["generalSkill", "styleSkill"]);
const isFallback = v => v === "explanation" || v === "other";
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** 値が一つに揃っていればその値、揃っていなければ null。 */
const uniqueOf = values => (values.length && values.every(v => sameValue(v, values[0])) ? values[0] : null);

/** 一意に決まらないときに入れる「-」。 */
export const BLANK_PARAMETERS = Object.freeze({
    timing:      Object.freeze({ value: "blank", actionName: "blank", processName: "blank", timingOther: "" }),
    target:      Object.freeze({ target: "blank", isFixedTarget: false, targetOther: "" }),
    range:       Object.freeze({ range: "blank", rangeMax: "none", isFixedRange: false, rangeOther: "" }),
    targetValue: Object.freeze({ targetValue: "blank", targetValueNumber: 0, targetValueOther: "" }),
});
const blank = field => structuredClone(BLANK_PARAMETERS[field]);
/** タイミング・対象・射程・目標値の欄を持つ参加者(スタイル技能)がいるか。 */
const hasParameterSupplier = skills => skills.some(s => s?.type === "styleSkill");
/** 欄を持つ参加者がいなくても導く項目(対決＝タイプ既定と手で入れた行を合わせる)。 */
const ALWAYS_DERIVED = new Set(["confrontation"]);

/**
 * 参加技能から導く上書きの対象項目(USAGE_OVERRIDE_FIELDS のうち)。スタイル技能が参加しなければ対決だけ。
 * @param {Array<{type:string}>} skills 参加技能
 * @returns {string[]}
 */
export function derivableUsageFields(skills) {
    const supplied = hasParameterSupplier(skills);
    return USAGE_OVERRIDE_FIELDS.filter(field => supplied || ALWAYS_DERIVED.has(field));
}

/** 技能のタイミング1行を用途の形へ(解説参照は「その他」へ。選んだ種別と無関係な副欄は落とす)。 */
function normalizeTiming(t) {
    const subst = v => (v === "explanation" ? "other" : (v || "blank"));
    const value = t.value === "explanation" ? "other" : t.value;
    return {
        value,
        actionName:  value === "action"  ? subst(t.actionName)  : "blank",
        processName: value === "process" ? subst(t.processName) : "blank",
        timingOther: value === "other" && t.value === "other" ? (t.timingOther ?? "") : "",
    };
}

/**
 * タイミング: 参加スタイル技能のタイミングが一つに揃うときだけ導く。「組み合わせた技能のタイミングを
 * 問わない」技能が参加すれば、組み合わせのタイミングはその技能のものになる(〈潜伏Ⅱ〉〈斥力〉)。
 */
export function deriveTiming(skills) {
    if (!hasParameterSupplier(skills)) return null;
    const styles = skills.filter(s => s.type === "styleSkill");
    const changers = styles.filter(s => s.system?.ignoresComboTiming === true);
    const lists = (changers.length ? changers : styles)
        .map(s => (s.system?.timing ?? []).filter(t => t?.value && t.value !== "blank"));
    if (lists.some(list => list.length > 1)) return blank("timing");
    return uniqueOf(lists.filter(list => list.length === 1).map(list => normalizeTiming(list[0]))) ?? blank("timing");
}

const OPEN_TIMING = new Set(["blank", "other", "explanation"]);
const REACTION_TIMING = "action|reaction";
/** 技能のタイミング1行の照合キー。決まっていない(「-」・その他・解説参照)なら null。 */
function timingKey(t) {
    if (!t?.value || OPEN_TIMING.has(t.value)) return null;
    const sub = t.value === "action" ? t.actionName : t.value === "process" ? t.processName : "";
    if (t.value === "action" || t.value === "process") return OPEN_TIMING.has(sub || "blank") ? null : `${t.value}|${sub}`;
    return t.value;
}

/**
 * 組み合わせの条件「全技能のタイミングが同じ」(Check_Rules)を確かめ、合わない技能の名前を返す
 * (合えば null)。一般技能と、タイミングが決まっていない(「-」・その他・解説参照)技能は加わらない。
 * タイミングを複数持つ技能は、その判定のタイミングを含めば合う。リアクションの判定はタイミングが
 * リアクションに決まる。それ以外はタイプからタイミングが決まらない(メジャーはリアクション以外の
 * すべての用途で行われうる)ので、技能どうしに共通のタイミングがあるかだけを見る。
 * 参加した技能のどれかが「組み合わせた技能のタイミングを問わない」(〈潜伏Ⅱ〉〈斥力〉など、組み合わせた
 * 技能のタイミングを変える技能)を持てば確かめない。
 * @param {Array<{type:string, name?:string, system?:object}>} skills 参加技能
 * @param {{reaction?: boolean}} [opts] reaction=リアクションの判定
 * @returns {?Array<string>}
 */
export function timingConflict(skills, { reaction = false } = {}) {
    if (skills.some(s => s?.system?.ignoresComboTiming === true)) return null;
    const constrained = [];
    for (const skill of skills) {
        if (skill?.type !== "styleSkill") continue;
        const keys = (skill.system?.timing ?? []).map(timingKey);
        if (!keys.length || keys.some(key => key === null)) continue;
        if (!constrained.some(e => e.skill === skill)) constrained.push({ skill, keys: new Set(keys) });
    }
    if (!constrained.length) return null;
    const names = list => list.map(e => e.skill.name ?? "");
    if (reaction) {
        const off = constrained.filter(e => !e.keys.has(REACTION_TIMING));
        return off.length ? names(off) : null;
    }
    const common = [...constrained[0].keys].filter(key => constrained.every(e => e.keys.has(key)));
    return common.length ? null : names(constrained);
}

/** timingConflict の結果を知らせる文。 */
export const timingConflictMessage = names =>
    `タイミングが合わない技能は組み合わせられません（${names.map(n => `〈${n}〉`).join("")}）。`;

/** 技能欄が「宣言」の技能。宣言だけで使い、判定をしない。 */
export const isDeclarationSkill = skill => (skill?.system?.comboSkill ?? []).some(row => row?.value === "declaration");

/**
 * ほかの技能と組み合わせられない技能か: 「技能：宣言」の技能と、「組み合わせ不可」の技能(単独の判定だけに使う)。
 * 技能欄が「単独」の技能は、組み合わせられると書かれた技能があるので、ここでは断らない。
 */
export const neverCombines = skill => isDeclarationSkill(skill) || skill?.system?.noCombo === true;

/**
 * 組み合わせに、ほかの技能と組み合わせられない技能が入っていれば、断る理由の文を返す(無ければ null)。
 * @param {Array<{id:string, name?:string, system?:object}>} skills 参加技能
 * @returns {?string}
 */
export function comboRefusal(skills) {
    const members = [...new Map(skills.filter(Boolean).map(s => [s.id, s])).values()];
    if (members.length < 2) return null;
    const names = list => list.map(s => `〈${s.name ?? ""}〉`).join("");
    const declared = members.filter(isDeclarationSkill);
    if (declared.length) return `「技能：宣言」の技能は判定をしないので、組み合わせられません（${names(declared)}）。`;
    const alone = members.filter(neverCombines);
    return alone.length ? `組み合わせ不可の技能は、ほかの技能と組み合わせられません（${names(alone)}）。` : null;
}

/** 対象: 優先度の最上位が一つの値に決まるときだけ導く。 */
export function deriveTarget(skills) {
    if (!hasParameterSupplier(skills)) return null;
    const entries = skills.map(s => ({ target: s.system?.targetTotal || s.system?.target, isFixed: readFlag(s.system, "isFixedTarget"), otherText: s.system?.targetOther ?? "" }));
    const best = Math.max(0, ...entries.map(e => targetRank(e.target, e.isFixed)));
    if (best <= 0) return blank("target");
    const top = entries.filter(e => targetRank(e.target, e.isFixed) === best).map(e => isFallback(e.target)
        ? { target: "other", isFixedTarget: e.isFixed, targetOther: e.target === "other" ? e.otherText : "" }
        : { target: e.target, isFixedTarget: e.isFixed, targetOther: "" });
    return uniqueOf(top) ?? blank("target");
}

/**
 * 射程: 優先度の最上位が一つの値に決まるときだけ導く。変更不可(※)が複数なら、その中で最も短い射程
 * (Check_Rules)。精神攻撃・社会攻撃は武器を持たないため「射程：武器」を候補から除く。
 * 「武器」が勝てば、使用武器の実射程(幅のある武器は幅のまま)へ解決する(resolveWeaponRange)。
 */
export function deriveRange(usage, skills, resolveWeaponRange = null) {
    if (!hasParameterSupplier(skills)) return null;
    const nonPhysicalAttack = isAttackType(usage.type) && attackCategoryOf(usage.type) !== "physical";
    const valid = skills.map(s => ({ range: s.system?.rangeTotal || s.system?.range, isFixed: readFlag(s.system, "isFixedRange"), otherText: s.system?.rangeOther ?? "" }))
        .filter(e => !(nonPhysicalAttack && e.range === "weapon"))
        .filter(e => rangeRank(e.range, e.isFixed) > 0);
    if (!valid.length) return blank("range");
    const fixed = valid.filter(e => e.isFixed);
    let top;
    if (fixed.length >= 2) {
        const dist = e => RANGE_PHYSICAL[e.range] ?? 99;
        const shortest = Math.min(...fixed.map(dist));
        top = fixed.filter(e => dist(e) === shortest);
    } else {
        const best = Math.max(...valid.map(e => rangeRank(e.range, e.isFixed)));
        top = valid.filter(e => rangeRank(e.range, e.isFixed) === best);
    }
    const out = uniqueOf(top.map(e => isFallback(e.range)
        ? { range: "other", rangeMax: "none", isFixedRange: fixed.length >= 2 || e.isFixed, rangeOther: e.range === "other" ? e.otherText : "" }
        : { range: e.range, rangeMax: "none", isFixedRange: fixed.length >= 2 || e.isFixed, rangeOther: "" }));
    if (!out) return blank("range");
    if (out.range === "weapon" && resolveWeaponRange) {
        const span = resolveWeaponRange(usage);
        if (span) Object.assign(out, { range: span.range, rangeMax: span.rangeMax ?? "none" });
    }
    return out;
}

/**
 * 目標値: 最も高いもの。数字と、「その他」「解説参照」に @ で書いた式(〈スーパードクター〉＝治療する肉体ダメージ)を比べる
 * (式の値は判定のときに決まるので、max(…) の式にする)。どちらも無ければ、実値・「その他」の文・「なし」の順に、
 * 一つに決まるときだけ導く。
 */
export function deriveTargetValue(skills) {
    if (!hasParameterSupplier(skills)) return null;
    const entries = skills.map(s => ({ targetValue: s.system?.targetValue, number: s.system?.targetValueNumber, otherText: s.system?.targetValueOther ?? "" }));
    const numbers = entries.filter(e => e.targetValue === "number").map(e => e.number ?? 0);
    const highest = numbers.length ? [Math.max(...numbers)] : [];
    const formulas = [...new Set(entries.filter(e => isFallback(e.targetValue) && e.otherText.includes("@")).map(e => e.otherText.trim()))];
    if (formulas.length) {
        const parts = [...highest, ...formulas];
        return { targetValue: "other", targetValueNumber: 0, targetValueOther: parts.length > 1 ? `max(${parts.join(", ")})` : parts[0] };
    }
    if (highest.length) return { targetValue: "number", targetValueNumber: highest[0], targetValueOther: "" };
    const real = entries.filter(e => e.targetValue && !["blank", "none"].includes(e.targetValue) && !isFallback(e.targetValue));
    if (real.length) return uniqueOf(real.map(e => ({ targetValue: e.targetValue, targetValueNumber: 0, targetValueOther: "" }))) ?? blank("targetValue");
    const fallbacks = entries.filter(e => isFallback(e.targetValue));
    if (fallbacks.length) return uniqueOf(fallbacks.map(e => ({ targetValue: "other", targetValueNumber: 0,
        targetValueOther: e.otherText }))) ?? blank("targetValue");
    if (entries.some(e => e.targetValue === "none")) return { targetValue: "none", targetValueNumber: 0, targetValueOther: "" };
    return blank("targetValue");
}

/** 対決の行の同一性(自動で入れた行の印に使う)。 */
export const confrontationRowKey = row => `${row?.value ?? "blank"}|${row?.name ?? ""}`;

function countKeys(keys) {
    const counts = new Map();
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
    return counts;
}
function takeKey(counts, key) {
    if (!(counts.get(key) > 0)) return false;
    counts.set(key, counts.get(key) - 1);
    return true;
}

/**
 * 用途の対決行を、手で入れた行と導出が自動で入れた行(autoConfrontationRows)に分ける。
 * @returns {{manual: Array<object>, auto: Array<object>}}
 */
export function splitConfrontationRows(usage) {
    const auto = countKeys(usage.autoConfrontationRows ?? []);
    const out = { manual: [], auto: [] };
    for (const row of usage.confrontation ?? []) (takeKey(auto, confrontationRowKey(row)) ? out.auto : out.manual).push(row);
    return out;
}

/**
 * 対決: タイプの系統既定＋参加スタイル技能の対決行を、用途に手で入れた行へ合算する(和集合・吸収)。
 * 自動で入れた行は印(autoConfrontationRows)で見分け、合算のやり直しで入れ替える。リアクション系は
 * 「なし」(リアクションされる側にならない)で、参加技能の行を合算しない=導出しない(null)。
 */
export function deriveConfrontation(usage, skills, skillHasReactionQualification = () => false) {
    if (isReactionType(usage.type)) return null;
    const { manual } = splitConfrontationRows(usage);
    const incoming = [
        ...defaultConfrontationForType(usage.type),
        ...skills.filter(s => s.type === "styleSkill").flatMap(s => s.system?.confrontation ?? []),
    ];
    const rows = mergeConfrontationRows(manual, incoming, { skillHasReactionQualification });
    const manualCounts = countKeys(manual.map(confrontationRowKey));
    const autoKeys = rows.map(confrontationRowKey).filter(key => !takeKey(manualCounts, key));
    return { confrontation: rows, autoConfrontationRows: autoKeys };
}

/** 効果の行の同一性(親の効果は itemId 空で表す=アクターへ取り込んで親の ID が変わっても保たれる)。 */
const effectRowKey = (ref, parentId) =>
    `${ref?.itemId && ref.itemId !== parentId ? ref.itemId : ""}:${ref?.effectId ?? ""}`;

/** 用途の「適用される効果」の一覧と、技能から書き入れを済ませた行の記録。ダメージ時は攻撃だけが持つ。 */
const EFFECT_LISTS = Object.freeze([
    { list: "effects", auto: "autoEffects", attackOnly: false },
    { list: "damageEffects", auto: "autoDamageEffects", attackOnly: true },
]);

/**
 * 技能を使ったときに付ける効果と、行う処理(エフェクト・「1回だけ行う処理」の ID)。どの効果をいつ付けるかは用途だけが決めるので、その技能自身の
 * 用途のうち自分の行を持つ最初のものと同じ分け方をする。用途に行が無ければ「用途で付ける」効果
 * (transfer が false)と処理を、すべて一般の一覧に置く。
 * @param {{id:string, system?:object, effects?:Iterable<object>}} skill
 * @returns {{effects: string[], damageEffects: string[]}}
 */
function skillGrantLists(skill) {
    const own = rows => (rows ?? []).filter(ref => ref?.effectId && (!ref.itemId || ref.itemId === skill.id)).map(ref => ref.effectId);
    for (const usage of skill?.system?.actions ?? []) {
        const lists = { effects: own(usage?.effects), damageEffects: own(usage?.damageEffects) };
        if (lists.effects.length || lists.damageEffects.length) return lists;
    }
    return { effects: [...[...(skill?.effects ?? [])].filter(e => e?.transfer === false).map(e => e.id),
        ...(skill?.system?.processes ?? []).map(p => p._id)], damageEffects: [] };
}

/**
 * 組み合わせに合わせて、「適用される効果」へ書き入れる行を計画する(冪等・消費行の planAutoConsumeTargets と同じ考え方)。
 * autoEffects・autoDamageEffects は「書き入れを済ませた行」の記録で、
 * - 新たに加わった技能は、その技能の効果の行を足す
 * - 外れた技能は、書き入れた行を外す
 * - 記録済みの行は触らない(用途で外した行を戻さない)
 * 用途の親の効果は用途の一覧で決めるので、用途を作るとき(withParent)だけ入れ、以後は触らない。
 * @param {object} usage 用途(平データ)
 * @param {Array<{id:string, type:string}>} participants 参加者(親・ベース・組み合わせ)。技能以外は無視する
 * @param {string} parentId 用途の親の ID(親の効果は itemId 空で入れる)
 * @param {{withParent?: boolean}} [options]
 * @returns {{effects: object[], autoEffects: string[], damageEffects: object[], autoDamageEffects: string[], changed: boolean}}
 */
export function planAutoEffects(usage, participants, parentId, { withParent = false } = {}) {
    const skills = (participants ?? []).filter(s => SKILL_TYPES.has(s?.type) && (withParent || s.id !== parentId));
    const present = new Set(skills.map(s => s.id));
    const ownerOf = key => key.slice(0, key.indexOf(":"));
    const plan = { changed: false };
    for (const { list, auto, attackOnly } of EFFECT_LISTS) {
        const before = usage[auto] ?? [];
        const record = before.filter(key => present.has(ownerOf(key)));
        const gone = new Set(before.filter(key => ownerOf(key) && !present.has(ownerOf(key))));
        const rows = (usage[list] ?? []).filter(ref => !gone.has(effectRowKey(ref, parentId))).map(ref => structuredClone(ref));
        const have = new Set(rows.map(ref => effectRowKey(ref, parentId)));
        for (const skill of !attackOnly || isAttackType(usage.type) ? skills : []) {
            for (const effectId of skillGrantLists(skill)[list]) {
                const ref = { itemId: skill.id === parentId ? "" : skill.id, effectId };
                const key = effectRowKey(ref, parentId);
                if (record.includes(key)) continue;
                if (ref.itemId) record.push(key);
                if (have.has(key)) continue;
                have.add(key);
                rows.push(ref);
            }
        }
        plan[list] = rows;
        plan[auto] = record;
        plan.changed ||= !sameValue(usage[list] ?? [], rows) || !sameValue(before, record);
    }
    return plan;
}

/**
 * 削除した効果の行を用途から外す。
 * @param {Array<object>} actions 用途の配列(平データ)
 * @param {string} parentId 用途の親の ID
 * @param {string} itemId 効果を持っていたアイテムの ID
 * @param {string} effectId
 * @returns {?Array<object>} 書き換えた配列。参照している行が無ければ null
 */
export function withoutEffectRows(actions, parentId, itemId, effectId) {
    const key = effectRowKey({ itemId, effectId }, parentId);
    const stays = ref => effectRowKey(ref, parentId) !== key;
    if ((actions ?? []).every(usage => EFFECT_LISTS.every(({ list }) => (usage[list] ?? []).every(stays)))) return null;
    return actions.map(usage => ({ ...usage,
        ...Object.fromEntries(EFFECT_LISTS.map(({ list }) => [list, (usage[list] ?? []).filter(stays)])) }));
}

/**
 * 参加技能から、上書きのフラグを持つ各項目の導出値を求める(導出しない項目は null)。
 * @param {object} usage 用途(平データ)
 * @param {object} args
 * @param {Array<{id:string, type:string, system:object}>} args.skills 参加技能(親・ベース・組み合わせ。技能以外は無視)
 * @param {(usage: object) => ({range:string, rangeMax:string}|null)} [args.resolveWeaponRange] 射程「武器」の実射程
 * @param {(key: string, method: string) => boolean} [args.skillHasReactionQualification] 対決行の吸収判定
 */
export function deriveUsageParameters(usage, { skills = [], resolveWeaponRange = null,
    skillHasReactionQualification = () => false } = {}) {
    const skillItems = skills.filter(s => s && SKILL_TYPES.has(s.type));
    return {
        timing:        deriveTiming(skillItems),
        target:        deriveTarget(skillItems),
        range:         deriveRange(usage, skillItems, resolveWeaponRange),
        // NPC取得の目標値はモードで確定する(トループ/エニグマ=なし・分身=10固定)ため導出しない
        targetValue:   usage.type === "npcAcquire" ? null : deriveTargetValue(skillItems),
        confrontation: deriveConfrontation(usage, skillItems, skillHasReactionQualification),
    };
}

/**
 * 導出値を用途へ書き入れる(上書きのフラグが立っている項目・導出しない項目には触れない)。
 * @param {object} usage 用途(平データ・その場で書き換える)
 * @param {ReturnType<typeof deriveUsageParameters>} derived
 * @returns {boolean} 書き換えたか
 */
export function applyUsageParameters(usage, derived) {
    let changed = false;
    for (const field of USAGE_OVERRIDE_FIELDS) {
        const value = derived[field];
        if (usage.overrides?.[field] === true || value === null || value === undefined) continue;
        if (field === "timing") {
            const next = { ...(usage.timing ?? {}), ...value };
            if (!sameValue(next, usage.timing)) { usage.timing = next; changed = true; }
            continue;
        }
        for (const [key, v] of Object.entries(value)) {
            if (sameValue(usage[key] ?? null, v)) continue;
            usage[key] = structuredClone(v);
            changed = true;
        }
    }
    return changed;
}

/**
 * 消費行の自動の書き入れに使う参加技能(使用回数に制限があるか)。
 * @param {{id:string, system?:object}} item 参加技能
 * @param {string} parentId 用途の親の ID(親自身の key は "")
 * @returns {{key: string, isLimit: boolean}}
 */
export function consumeParticipant(item, parentId) {
    return { key: item?.id === parentId ? "" : (item?.id ?? ""), isLimit: item?.system?.uses?.isLimit === true };
}

/**
 * 組み合わせに合わせて、消費先の設定へ書き入れる消費行を計画する(冪等)。
 * 導出規則は「使用回数に制限のある参加技能 ×1」(deriveConsumeTargets)。
 * autoConsumeItemIds は「システムが書き入れを済ませた参加技能」の記録で、組み合わせの必須技能の
 * 自動補完(autoRequiredSkillIds)と同じ考え方をとる:
 * - 新たに加わった制限つき技能は、その技能の消費行が無ければ足す
 * - 外れた技能は、システムが入れた形(消費数 1)のままの行だけ外す(手で量を変えた行は残す)
 * - 記録済みの技能は触らない(手で消した行を戻さない・手で変えた量を戻さない)
 * AR・報酬点の消費は用途に手で入れる(技能の記載から書き入れない)。
 * @param {{consumeTargets?: Array<object>, autoConsumeItemIds?: string[]}} usage
 * @param {Array<{key: string, isLimit: boolean}>} participants 参加技能(key: 親自身は ""・他はアイテム ID。consumeParticipant で作る)
 * @returns {{consumeTargets: Array<object>, autoConsumeItemIds: string[], changed: boolean}}
 */
export function planAutoConsumeTargets(usage, participants) {
    const rows = structuredClone(usage.consumeTargets ?? []);
    const tracked = new Set(usage.autoConsumeItemIds ?? []);
    const desired = [...new Set((participants ?? []).filter(p => p?.isLimit).map(p => p.key ?? ""))];
    const isRowFor = (row, key) => (row?.type ?? "item") === "item" && (row?.itemId ?? "") === key
        && (row?.resource ?? "uses") === "uses";
    let changed = false;
    for (const key of tracked) {
        if (desired.includes(key)) continue;
        const idx = rows.findIndex(row => isRowFor(row, key) && (row.amount ?? 1) === 1);
        if (idx >= 0) { rows.splice(idx, 1); changed = true; }
    }
    for (const key of desired) {
        if (tracked.has(key) || rows.some(row => isRowFor(row, key))) continue;
        rows.push({ type: "item", itemId: key, resource: "uses", amount: 1 });
        changed = true;
    }
    const before = [...(usage.autoConsumeItemIds ?? [])];
    if (before.length !== desired.length || before.some((k, i) => k !== desired[i])) changed = true;
    return { consumeTargets: rows, autoConsumeItemIds: desired, changed };
}
