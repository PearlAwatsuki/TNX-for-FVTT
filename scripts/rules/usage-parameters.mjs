/**
 * @fileoverview 用途の設定の導出と上書き(Foundry 非依存・テスト対象)。
 *
 * 用途の詳細設定(タイミング・対象・射程・目標値・対決)は、組み合わせた技能・使用する武器から
 * ルールで導き、**用途の欄そのものに書き入れて保存する**。導くのは供給元が変化したときだけ
 * (用途シートの更新・技能の更新・使用武器の変更。判定中に組み合わせ技能を足したときは、その判定
 * 限りの値として導く)。表示や判定の起動では導かず、保存された値を読む。
 * 用途の側で決めたい項目は、項目ごとの上書きのフラグ(usage.overrides)を立てると、その項目は
 * 導出で書き換えない(2026-11-28 ユーザー裁定「項目ごとにおいてください」)。
 *
 * 導出の一般則(2026-11-29 ユーザー裁定): **導出はそのパラメータが一意に決まるときだけ行い、
 * 決まらなければ「-」を入れる**(タイミングに限らず全パラメータ)。
 * - 優先度(Check_Rules「組み合わせ後の対象」「組み合わせ後の射程」・目標値は数値の最大)で勝者が
 *   一つに決まれば、それを入れる。同じ順位に異なる値が並んだら(「その他」の自由記入が違う等)「-」。
 * - タイミング: 組み合わせる全技能のタイミングが一致することが組み合わせの条件(Check_Rules)。
 *   一般技能はタイミングを持たず、タイミング「-」の技能はどのタイミングとも組み合わせられるので、
 *   どちらも絞り込みに加わらない。参加スタイル技能のどれかにタイミングが複数設定されていたら、
 *   導出しない(「-」)。残る技能のタイミングが一つに揃えばそれ、揃わなければ「-」。
 * - 対決: 構成技能の対決欄の合算(和集合)で一つに決まる。用途に手で入れた行は残し、自動で入れた行に
 *   印(autoConfrontationRows)を付けて、外した技能の行だけを入れ替える(消費の autoConsumeItemIds と同じ考え方)。
 * - 上書きのフラグを持つのは上の5項目だけ。技能の寄与に用途の行を足して決まる項目(判定・ダメージ・
 *   受け値の修正、許可、ダメージ種別)はフラグを持たない(2026-11-28 ユーザー裁定)。
 * - 消費は「消費先の設定そのもの」へ書き入れる(planAutoConsumeTargets)。実行時に消費を担保するのは
 *   保存された消費行だけ(2026-11-28 ユーザー裁定)。
 */

import { targetRank, rangeRank, RANGE_PHYSICAL } from "./usage-autofill.mjs";
import { isAttackType, attackCategoryOf, isReactionType, defaultConfrontationForType } from "./usage-types.mjs";
import { mergeConfrontationRows } from "./confrontation.mjs";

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

/** 技能のタイミング1行を用途の形へ(解説参照は「その他」へ・KI-033。選んだ種別と無関係な副欄は落とす)。 */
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
 * すべての用途で行われうる・2026-11-29 裁定)ので、技能どうしに共通のタイミングがあるかだけを見る。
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

/** 対象: 優先度の最上位が一つの値に決まるときだけ導く。 */
export function deriveTarget(skills) {
    const entries = skills.map(s => ({ target: s.system?.target, isFixed: !!s.system?.isFixedTarget, otherText: s.system?.targetOther ?? "" }));
    const best = Math.max(0, ...entries.map(e => targetRank(e.target, e.isFixed)));
    if (best <= 0) return blank("target");
    const top = entries.filter(e => targetRank(e.target, e.isFixed) === best).map(e => isFallback(e.target)
        ? { target: "other", isFixedTarget: e.isFixed, targetOther: e.target === "other" ? e.otherText : "" }
        : { target: e.target, isFixedTarget: e.isFixed, targetOther: "" });
    return uniqueOf(top) ?? blank("target");
}

/**
 * 射程: 優先度の最上位が一つの値に決まるときだけ導く。変更不可(※)が複数なら、その中で最も短い射程
 * (Check_Rules)。精神攻撃・社会攻撃は武器を持たないため「射程：武器」を候補から除く(2026-07-18)。
 * 「武器」が勝てば、使用武器の実射程(幅のある武器は幅のまま)へ解決する(resolveWeaponRange)。
 */
export function deriveRange(usage, skills, resolveWeaponRange = null) {
    const nonPhysicalAttack = isAttackType(usage.type) && attackCategoryOf(usage.type) !== "physical";
    const valid = skills.map(s => ({ range: s.system?.range, isFixed: !!s.system?.isFixedRange, otherText: s.system?.rangeOther ?? "" }))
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

/** 目標値: 数値があれば最大。数値が無ければ、実値・「その他」・「なし」の順に、一つに決まるときだけ導く。 */
export function deriveTargetValue(skills) {
    const entries = skills.map(s => ({ targetValue: s.system?.targetValue, number: s.system?.targetValueNumber, otherText: s.system?.targetValueOther ?? "" }));
    const numbers = entries.filter(e => e.targetValue === "number");
    if (numbers.length) return { targetValue: "number", targetValueNumber: Math.max(...numbers.map(e => e.number ?? 0)), targetValueOther: "" };
    const real = entries.filter(e => e.targetValue && !["blank", "none"].includes(e.targetValue) && !isFallback(e.targetValue));
    if (real.length) return uniqueOf(real.map(e => ({ targetValue: e.targetValue, targetValueNumber: 0, targetValueOther: "" }))) ?? blank("targetValue");
    const fallbacks = entries.filter(e => isFallback(e.targetValue));
    if (fallbacks.length) return uniqueOf(fallbacks.map(e => ({ targetValue: "other", targetValueNumber: 0,
        targetValueOther: e.targetValue === "other" ? e.otherText : "" }))) ?? blank("targetValue");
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
 * 「なし」(リアクションされる側にならない・2026-07-18)で、参加技能の行を合算しない=導出しない(null)。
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

/** 導出する効果の一覧: 用途の一覧・自動の印・技能の一覧。ダメージ時は攻撃だけが持つ。 */
const GRANT_EFFECT_LISTS = Object.freeze([
    { list: "effects", auto: "autoEffects", skillField: "grantEffects", attackOnly: false },
    { list: "damageEffects", auto: "autoDamageEffects", skillField: "grantDamageEffects", attackOnly: true },
]);

/**
 * 適用される効果(2026-12-07・ロードマップ 4-2): 参加スタイル技能の「適用される効果」を、用途の
 * 効果の一覧(一般・ダメージ時)へ導く。用途に手で入れた行は残し、自動で入れた行に印
 * (autoEffects・autoDamageEffects)を付けて、外した技能の行だけを入れ替える(対決行と同じ形)。
 * 手で入れた行と同じ効果は二重に入れない。ダメージ時の一覧は攻撃の用途だけが持つ。
 * 技能の効果は技能が持つので、上書きのフラグは持たない(2026-11-28 ユーザー裁定)。
 * @param {object} usage 用途(平データ)
 * @param {Array<{id:string, type:string, system:object}>} skills 参加技能
 * @param {string} parentId 用途の親の ID(親の効果は itemId 空で入れる)
 * @returns {object} 用途へ入れる値(effects・autoEffects・damageEffects・autoDamageEffects)
 */
export function deriveGrantEffects(usage, skills, parentId) {
    const out = {};
    for (const { list, auto, skillField, attackOnly } of GRANT_EFFECT_LISTS) {
        const autoCounts = countKeys(usage[auto] ?? []);
        const manual = (usage[list] ?? []).filter(ref => !takeKey(autoCounts, effectRowKey(ref, parentId)));
        const rows = manual.map(ref => structuredClone(ref));
        const have = new Set(rows.map(ref => effectRowKey(ref, parentId)));
        const autoKeys = [];
        if (!attackOnly || isAttackType(usage.type)) {
            for (const skill of skills.filter(s => s?.type === "styleSkill")) {
                for (const effectId of (skill.system?.[skillField] ?? []).filter(Boolean)) {
                    const ref = { itemId: skill.id === parentId ? "" : skill.id, effectId };
                    const key = effectRowKey(ref, parentId);
                    if (have.has(key)) continue;
                    have.add(key);
                    rows.push(ref);
                    autoKeys.push(key);
                }
            }
        }
        out[list] = rows;
        out[auto] = autoKeys;
    }
    return out;
}

/**
 * 参加技能から、上書きのフラグを持つ各項目の導出値を求める(導出しない項目は null)。
 * @param {object} usage 用途(平データ)
 * @param {object} args
 * @param {Array<{id:string, type:string, system:object}>} args.skills 参加技能(親・ベース・組み合わせ。技能以外は無視)
 * @param {(usage: object) => ({range:string, rangeMax:string}|null)} [args.resolveWeaponRange] 射程「武器」の実射程
 * @param {(key: string, method: string) => boolean} [args.skillHasReactionQualification] 対決行の吸収判定
 * @param {string} [args.parentId] 用途の親の ID(適用される効果の導出に使う)
 */
export function deriveUsageParameters(usage, { skills = [], resolveWeaponRange = null,
    skillHasReactionQualification = () => false, parentId = "" } = {}) {
    const skillItems = skills.filter(s => s && SKILL_TYPES.has(s.type));
    return {
        // 上書きのフラグを持たない項目(applyUsageParameters が常に書き入れる)
        grantEffects:  deriveGrantEffects(usage, skillItems, parentId),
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
    for (const [key, v] of Object.entries(derived.grantEffects ?? {})) {
        if (sameValue(usage[key] ?? [], v)) continue;
        usage[key] = structuredClone(v);
        changed = true;
    }
    return changed;
}

/** 自動で書き入れた AR の行の記録(autoConsumeItemIds の中の印)。 */
export const AUTO_AR_MARK = "@ar";
/** 自動で書き入れた報酬点の行の記録。後ろに書き入れた量を付ける(「@bounty:3」)。 */
export const AUTO_BOUNTY_MARK = "@bounty:";

/**
 * 消費行の自動の書き入れに使う、参加技能の記載(2026-12-06 に AR・報酬点を足した)。
 * @param {{id:string, system?:object}} item 参加技能
 * @param {string} parentId 用途の親の ID(親自身の key は "")
 */
export function consumeParticipant(item, parentId) {
    const s = item?.system ?? {};
    return {
        key: item?.id === parentId ? "" : (item?.id ?? ""),
        isLimit: s.uses?.isLimit === true,
        consumesAr: s.consumesAr === true,
        waivesAr: s.waivesAr === true,
        bountyCost: Math.max(0, Math.trunc(Number(s.bountyCost) || 0)),
    };
}

/**
 * 組み合わせに合わせて、消費先の設定へ書き入れる消費行を計画する(冪等)。
 * 導出規則は従来の自動入力と同じ「使用回数に制限のある参加技能 ×1」(deriveConsumeTargets)。
 * autoConsumeItemIds は「システムが書き入れを済ませた参加技能」の記録で、組み合わせの必須技能の
 * 自動補完(autoRequiredSkillIds)と同じ考え方をとる:
 * - 新たに加わった制限つき技能は、その技能の消費行が無ければ足す
 * - 外れた技能は、システムが入れた形(消費数 1)のままの行だけ外す(手で量を変えた行は残す)
 * - 記録済みの技能は触らない(手で消した行を戻さない・手で変えた量を戻さない)
 * AR・報酬点(2026-12-06): 技能の記載「【AR】を消費する」「報酬点を N 点消費する」から書き入れる。
 * - AR は、AR を消費する参加技能があり、その消費を無くす参加技能(「組み合わせて行なう判定では【AR】を
 *   消費せず」)が無いときに 1 行(1 プロセスに消費できる AR は 1)。記録は AUTO_AR_MARK
 * - 報酬点は参加技能の量の合計を 1 行(報酬点の行はどの技能の分かを持たない)。記録は AUTO_BOUNTY_MARK＋量。
 *   書き入れた量のままの行だけ、量を直したり外したりする
 * - パリーの代償の AR は技能の記載ではないので書き入れない(用途に手で入れる・2026-12-06 ユーザー裁定)
 * @param {{consumeTargets?: Array<object>, autoConsumeItemIds?: string[]}} usage
 * @param {Array<{key: string, isLimit: boolean, consumesAr?: boolean, waivesAr?: boolean, bountyCost?: number}>} participants
 *        参加技能(key: 親自身は ""・他はアイテム ID。consumeParticipant で作る)
 * @returns {{consumeTargets: Array<object>, autoConsumeItemIds: string[], changed: boolean}}
 */
export function planAutoConsumeTargets(usage, participants) {
    const rows = structuredClone(usage.consumeTargets ?? []);
    const recorded = usage.autoConsumeItemIds ?? [];
    const isMark = key => key.startsWith("@");
    const tracked = new Set(recorded.filter(key => !isMark(key)));
    const list = (participants ?? []).filter(Boolean);
    const desired = [...new Set(list.filter(p => p.isLimit).map(p => p.key ?? ""))];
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
    const marks = [];

    const isAr = row => row?.type === "actionRank";
    const wantsAr = list.some(p => p.consumesAr) && !list.some(p => p.waivesAr);
    if (recorded.includes(AUTO_AR_MARK)) {
        if (wantsAr) marks.push(AUTO_AR_MARK);
        else {
            const idx = rows.findIndex(row => isAr(row) && (row.amount ?? 1) === 1);
            if (idx >= 0) { rows.splice(idx, 1); changed = true; }
        }
    } else if (wantsAr && !rows.some(isAr)) {
        rows.push({ type: "actionRank", itemId: "", resource: "uses", amount: 1 });
        marks.push(AUTO_AR_MARK);
        changed = true;
    }

    const isBounty = row => row?.type === "bounty";
    const total = list.reduce((sum, p) => sum + (p.bountyCost ?? 0), 0);
    const prevMark = recorded.find(key => key.startsWith(AUTO_BOUNTY_MARK));
    if (prevMark) {
        const prev = Number(prevMark.slice(AUTO_BOUNTY_MARK.length));
        const idx = rows.findIndex(row => isBounty(row) && (row.amount ?? 1) === prev);
        if (idx < 0) { if (total > 0) marks.push(prevMark); }
        else if (total > 0) {
            if (prev !== total) { rows[idx] = { ...rows[idx], amount: total }; changed = true; }
            marks.push(`${AUTO_BOUNTY_MARK}${total}`);
        } else { rows.splice(idx, 1); changed = true; }
    } else if (total > 0 && !rows.some(isBounty)) {
        rows.push({ type: "bounty", itemId: "", resource: "uses", amount: total });
        marks.push(`${AUTO_BOUNTY_MARK}${total}`);
        changed = true;
    }

    const next = [...desired, ...marks];
    if (recorded.length !== next.length || recorded.some((k, i) => k !== next[i])) changed = true;
    return { consumeTargets: rows, autoConsumeItemIds: next, changed };
}
