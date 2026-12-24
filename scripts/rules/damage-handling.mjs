/**
 * @fileoverview ダメージの扱いを足す効果の純ロジック(一覧 B-12)。
 *
 * 効果のキー(解析は data/item/helpers.mjs の parseEffectTargetKey):
 * - 攻撃する側(ダメージのカードを出すときに読む): damage.dealtApplyAs.<系統>(黒死の書)・damage.dealtFinal(着色弾)・
 *   damage.dealtNoReductionSkill(ノベンバーレイン)・damage.dealtNoReduction(〈覚醒者〉)・damage.dealtAsCondition.<BS>(パルサー・煙々羅。対象ごと)・
 *   damage.dealtAsConditionOption.<状態>(〈点穴〉・鳥物。使うかはダメージの適用で選ぶ)
 * - 受ける側(ダメージの適用で選ぶ): damage.takenAsOption.<系統>(トランプ)・damage.takenChartShiftOption.<系統>(ハピネス)。
 *   アウトフィットの宣言の用途で、持続「次に受けるダメージまで」(nextDamageTaken)の効果として自分に付ける
 *   damage.takenType.<種別>(〈超硬質ボディ〉)は、防御力を引くときに読む
 * - ［ダメージ軽減技能］を使う人: damage.keepReductionSkill(〈障壁〉・〈アイアンヒーロー〉)
 * 技能の欄で書くもの(ショウアップ＝カードの入れ替え)の部品もここに置く。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { damageHandlingSource as sourceName, gatherDamageHandlingRows, parseEffectTargetKey } from "../data/item/helpers.mjs";
import { readEffectDuration } from "./time-boundary.mjs";
import { CONDITION_KINDS, applyConditionGrantContext, conditionDisplayName } from "./conditions.mjs";

const SUIT_SYMBOLS = { spade: "♠", club: "♣", heart: "♥", diamond: "♦" };
const CATEGORY_LABELS = { physical: "肉体", mental: "精神", social: "社会" };
const DAMAGE_CATEGORIES = Object.keys(CATEGORY_LABELS);
/** 強度をダメージの値にする印(damage.dealtAsCondition の値) */
export const DAMAGE_MAGNITUDE = "@damage";

const finiteNumber = (v) => {
    const n = Number(String(v ?? "").trim());
    return String(v ?? "").trim() !== "" && Number.isFinite(n) ? n : null;
};

/**
 * ダメージのカードを出すときに決まる扱い(全対象に共通)。攻撃する人の効果から、この攻撃の文脈で条件に合う行を読む。
 * @param {Array<object>} effects 攻撃する人の効果(collectActorEffectBuffs)
 * @param {string} category 攻撃の系統
 * @param {?object} context 攻撃の文脈(attackRecordContext)
 * @returns {{applyAs:?{category:string,by:string}, finalOverride:?{value:number,by:string}, noReductionSkill:?{by:string}, noReduction:?{by:string}, controlFail:?{by:string}}}
 */
export function damageRollHandling(effects, category, context = null) {
    const rows = (scope) => gatherDamageHandlingRows(effects, scope, context);
    const applyAsRow = rows("damageApplyAs").find(r => r.category === category && DAMAGE_CATEGORIES.includes(String(r.value).trim()));
    const finalRow = rows("damageFinal").find(r => finiteNumber(r.value) !== null);
    const noReductionRow = rows("damageNoReductionSkill")[0];
    const irreducibleRow = rows("damageNoReduction")[0];
    const controlFailRow = rows("damageControlFail")[0];
    return {
        applyAs: applyAsRow ? { category: String(applyAsRow.value).trim(), by: sourceName(applyAsRow) } : null,
        finalOverride: finalRow ? { value: Math.max(0, finiteNumber(finalRow.value)), by: sourceName(finalRow) } : null,
        noReductionSkill: noReductionRow ? { by: sourceName(noReductionRow) } : null,
        noReduction: irreducibleRow ? { by: sourceName(irreducibleRow) } : null,
        controlFail: controlFailRow ? { by: sourceName(controlFailRow) } : null,
    };
}

/**
 * ダメージの代わりに与える BS(対象ごと)。条件 target.* はこの対象で読む。
 * @param {Array<object>} effects 攻撃する人の効果
 * @param {?object} context この対象の文脈(attackRecordContext＋target)
 * @returns {?{kind:string, magnitude:number|string, by:string}} magnitude は数か {@link DAMAGE_MAGNITUDE}
 */
export function targetAsCondition(effects, context = null) {
    const row = gatherDamageHandlingRows(effects, "damageAsCondition", context).find(r => CONDITION_KINDS[r.kind]);
    if (!row) {
        // ダメージの代わりに、選んだアイテムを使ったのと同じ効果を与える(グラスBEE)。値はアイテムの id(まだ選んでいなければ何もしない)
        const itemRow = gatherDamageHandlingRows(effects, "damageAsItem", context)
            .find(r => String(r.value ?? "").trim() && !String(r.value).includes("{"));
        return itemRow ? { item: { id: String(itemRow.value).trim() }, by: sourceName(itemRow) } : null;
    }
    const raw = String(row.value ?? "").trim();
    const magnitude = raw === DAMAGE_MAGNITUDE ? DAMAGE_MAGNITUDE : (finiteNumber(raw) ?? 0);
    return { kind: row.kind, magnitude, by: sourceName(row) };
}

/**
 * ダメージの代わりに与える BS の効果のデータ。ダメージが0なら与えない。
 * @param {{kind:string, magnitude:number|string, by:string}} spec
 * @param {number} final 適用する前のダメージの値
 * @param {{granterUuid?:?string}} [options] ダメージを与えた人(萎縮・憎悪の対象になる)
 * @returns {?object} createEmbeddedDocuments("ActiveEffect") 用
 */
export function asConditionEffectData(spec, final, { granterUuid = null } = {}) {
    if (spec?.item) return null; // アイテムの効果は付ける処理(damage-flow)が作る
    const def = CONDITION_KINDS[spec?.kind];
    if (!def || !(Number(final) > 0)) return null;
    const magnitude = spec.magnitude === DAMAGE_MAGNITUDE ? Number(final) : Number(spec.magnitude) || 0;
    const cond = def.magnitudeField && magnitude ? { [spec.kind]: { magnitude } } : null;
    return applyConditionGrantContext({
        name: conditionDisplayName(spec.kind),
        img: def.img ?? "icons/svg/aura.svg",
        statuses: [spec.kind],
        flags: { [SYSTEM_ID]: { conditionKind: spec.kind, ...(cond ? { conditions: cond } : {}), damageInstead: spec.by ?? "" } },
    }, { granterUuid });
}

/**
 * ダメージの代わりに与えるものの表示。BS は［電子妨害8］、アイテムは「鉄鬼」の効果。
 * @param {object} spec targetAsCondition の結果(アイテムは item.name を足したもの)
 * @param {?number} [final]
 * @returns {string}
 */
export function asConditionText(spec, final = null) {
    if (!spec) return "";
    if (spec.item) return `「${spec.item.name ?? "?"}」の効果`;
    const label = asConditionLabel(spec, final);
    return label.startsWith("［") ? label : `［${label}］`; // 戦闘不能の表示名は、はじめから ［］ つき
}

/** BS の表示名(強度つき) */
function asConditionLabel(spec, final = null) {
    if (!spec) return "";
    const n = spec.magnitude === DAMAGE_MAGNITUDE ? (final ?? "n") : spec.magnitude;
    const name = conditionDisplayName(spec.kind);
    return CONDITION_KINDS[spec.kind]?.magnitudeField && n ? `${name}${n}` : name;
}

/**
 * 受けるダメージを変える効果のうち、このダメージで選べるもの(ダメージの適用のダイアログで選ぶ)。
 * @param {Array<object>} effects 受ける人の効果
 * @param {string} category このダメージの系統
 * @param {number} final 今の最終ダメージ(チャートの端では、はみ出す向きを出さない)
 * @returns {Array<{value:string, label:string, mode:string, to?:string, delta?:number, by:string}>}
 */
export function damageTakenOptions(effects, category, final) {
    const out = [];
    const stage = Math.min(21, Math.max(0, Math.trunc(Number(final) || 0)));
    for (const [i, r] of gatherDamageHandlingRows(effects, "damageTakenOption", null).entries()) {
        if (r.category !== category) continue;
        const by = sourceName(r);
        if (r.mode === "category") {
            const to = String(r.value ?? "").trim();
            if (!DAMAGE_CATEGORIES.includes(to) || to === category) continue;
            out.push({ value: `${i}:category`, label: `${by}（${CATEGORY_LABELS[to]}ダメージとして受ける）`, mode: "category", to, by });
            continue;
        }
        if (stage < 21) out.push({ value: `${i}:up`, label: `${by}（${CATEGORY_LABELS[category]}ダメージチャートをひとつ上に）`, mode: "chartShift", delta: 1, by });
        if (stage > 1) out.push({ value: `${i}:down`, label: `${by}（${CATEGORY_LABELS[category]}ダメージチャートをひとつ下に）`, mode: "chartShift", delta: -1, by });
    }
    return out;
}

/**
 * 攻撃した側の効果で、チャートが付ける状態を変えるかどうかを選べるもの(不殺・〈急所外し〉「もし組み合わせた攻撃で
 * ［仮死］［完全死亡］を与えた場合、［気絶］に変更してもよい」)。受けるダメージを変える効果と同じところで選ぶ。
 * @param {?{options?: Array<{by:string, replace:Object<string,string>}>}} tagMods ダメージのカードの tagMods(gatherDamageTagMods)
 * @returns {Array<{value:string, label:string, mode:"tag", replace:Object<string,string>, by:string}>}
 */
export function dealtTagOptions(tagMods) {
    const quote = kind => conditionDisplayName(kind, { quote: true });
    return (tagMods?.options ?? []).map(({ by, replace }, i) => {
        const byResult = {};
        for (const [from, to] of Object.entries(replace)) (byResult[to] ??= []).push(quote(from));
        const text = Object.entries(byResult).map(([to, list]) => `${list.join("")}を${quote(to)}に変更`).join("・");
        return { value: `tag:${i}`, label: `${by}（${text}）`, mode: "tag", replace, by };
    });
}

/**
 * ダメージの代わりに状態を与えることを選べる効果(〈点穴〉・鳥物)を、攻撃する人の効果からこの攻撃の文脈で集める。
 * 値は、選べるようになる最終ダメージ(書いていなければ1点)。ダメージのカードのフラグに入れる。
 * @param {Array<object>} effects 攻撃する人の効果
 * @param {?object} context 攻撃の文脈(attackRecordContext)
 * @returns {Array<{kind:string, min:number, by:string}>}
 */
export function gatherConditionChoices(effects, context = null) {
    return gatherDamageHandlingRows(effects, "damageAsConditionOption", context).filter(r => CONDITION_KINDS[r.kind])
        .map(r => ({ kind: r.kind, min: Math.max(1, finiteNumber(r.value) ?? 1), by: sourceName(r) }));
}

/**
 * 集めたもの({@link gatherConditionChoices})のうち、この最終ダメージで選べるもの。受けるダメージを変える効果と同じところで選ぶ。
 * @param {?Array<{kind:string, min:number, by:string}>} choices
 * @param {number} final 最終ダメージ
 * @returns {Array<{value:string, label:string, mode:"condition", asCondition:object, by:string}>}
 */
export function dealtConditionOptions(choices, final) {
    return (choices ?? []).flatMap(({ kind, min, by }, i) => (Number(final) >= min
        ? [{ value: `as:${i}`, label: `${by}（ダメージの代わりに${conditionDisplayName(kind, { quote: true })}を与える）`, mode: "condition",
            asCondition: { kind, magnitude: 0, by }, by }] : []));
}

/**
 * ダメージを適用する画面の「ダメージを変える」に並べるもの。選べるかどうかは最終ダメージで決まるので、
 * 手動の状況軽減で最終ダメージが変わるたびに作り直す。
 * @param {object} f ダメージのカードのフラグ
 * @param {Array<object>} effects 受ける人の効果
 * @param {string} category このダメージの系統
 * @param {number} final 今の最終ダメージ
 */
export function damageChangeOptions(f, effects, category, final) {
    return [...dealtTagOptions(f?.tagMods), ...dealtConditionOptions(f?.conditionChoices, final), ...damageTakenOptions(effects, category, final)];
}

/**
 * 負傷の印に渡す、状態の置き換え・追加。必ず変わる分に、選んだ分(dealtTagOptions の1つ)を合わせる。
 * @param {?{replace?:Object<string,string>, add?:Object<string,string[]>}} tagMods ダメージのカードの tagMods
 * @param {?{replace:Object<string,string>}} option 選んだもの(選ばなければ null)
 * @returns {?{replace:Object<string,string>, add:Object<string,string[]>}} 変えるものが無ければ null
 */
export function chosenTagMods(tagMods, option) {
    const replace = { ...(tagMods?.replace ?? {}), ...(option?.replace ?? {}) }, add = tagMods?.add ?? {};
    return Object.keys(replace).length || Object.keys(add).length ? { replace, add } : null;
}

/**
 * 選んだ「受けるダメージを変える効果」を当てる。チャートをずらすときは、参照する項目(21 で頭打ち)からずらす。
 * 状態を変えるもの(dealtTagOptions)と、代わりに状態を与えるもの(dealtConditionOptions)は、ダメージの値も系統も変えない。
 * @param {{applyCategory:string, final:number, stage:number}} current
 * @param {?{mode:string, to?:string, delta?:number}} option
 */
export function applyTakenOption(current, option) {
    if (!option || option.mode === "tag" || option.mode === "condition") return { ...current };
    if (option.mode === "category") return { ...current, applyCategory: option.to };
    const final = Math.min(21, Math.max(0, Math.min(21, current.stage) + (option.delta ?? 0)));
    return { ...current, final, stage: final };
}

/**
 * 使う［ダメージ軽減技能］が、スタイル技能やアウトフィットの効果で無効にされないか(〈障壁〉の式の上書き・〈アイアンヒーロー〉の効果)。
 * @param {Array<object>} effects 使う人の効果と、この使用の上書き(checkEffectBuffs)
 * @param {?object} context このダメージの文脈(attackRecordContext)
 * @returns {boolean}
 */
export const keepsReductionSkill = (effects, context = null) => gatherDamageHandlingRows(effects, "damageKeepReductionSkill", context).length > 0;

/**
 * その種別のダメージを受けるときに、代わりに使える防御力の種別(〈超硬質ボディ〉「Xではなく Pとして防御力を使用できる」)。
 * @param {Array<object>} effects 受ける人の効果
 * @param {string} damageType ダメージの種別
 * @param {?object} context 受ける側の文脈(攻撃した人・攻撃の武器)
 * @returns {string[]}
 */
export function takenDamageTypes(effects, damageType, context = null) {
    return gatherDamageHandlingRows(effects, "damageTakenType", context).filter(r => r.damageType === damageType)
        .map(r => String(r.value ?? "").trim()).filter(type => ["S", "P", "I"].includes(type));
}

/**
 * ダメージのカードから、［ダメージ軽減技能］を使えない理由。使えるなら null。
 * @param {{noReductionSkill?:{by:string}, noReduction?:{by:string}}} f ダメージのカードのフラグ
 * @param {Array<{name?:string, system?:object}>} skills 使おうとした技能
 * @param {{keep?:boolean}} [options] keep=無効にされない({@link keepsReductionSkill})
 * @returns {?string}
 */
export function reductionSkillBlockReason(f, skills, { keep = false } = {}) {
    const by = f?.noReduction?.by ?? f?.noReductionSkill?.by;
    if (!by || keep) return null;
    const reduction = (skills ?? []).filter(s => s?.system?.unique === "damageReduction");
    if (!reduction.length) return null;
    return f.noReduction
        ? `「${by}」のダメージは軽減、減少できません。〈${reduction.map(s => s.name).join("〉〈")}〉は使用できません。`
        : `「${by}」による攻撃のダメージには［ダメージ軽減技能］を使用できません。〈${reduction.map(s => s.name).join("〉〈")}〉は使用できません。`;
}

/** ダメージのカードから使った技能も決められる、カード全体の扱い(damageRollHandling の結果の名前) */
const LATE_HANDLING = Object.freeze(["applyAs", "finalOverride", "noReductionSkill", "noReduction", "controlFail"]);
/**
 * ダメージのカードから使った技能が決める、カード全体の扱いの書き込み(〈戦女神Ⅱ〉［ダメージ軽減技能］で軽減できない・
 * 〈腐敗の指先〉ダメージ種別を変える)。checkMessageId は、再判定で成立しなくなったときに、その判定が書いた分だけを戻すための印。
 * 攻撃や、先に使った技能がすでに決めている扱いは変えない。
 * @param {object} f ダメージのカードのフラグ
 * @param {{handling?:object, damageType?:string, by?:string}} use handling=damageRollHandling の結果・damageType=変えた後の種別
 *   (変えなければ空)・by=種別を変えた技能の名前
 * @param {?string} [checkMessageId]
 * @returns {object} damageRoll へ書く分。変えるものが無ければ空
 */
export function lateHandlingPatch(f, { handling = {}, damageType = "", by = "" } = {}, checkMessageId = null) {
    const patch = {};
    const mine = mark => !!checkMessageId && mark?.checkMessageId === checkMessageId;
    for (const key of LATE_HANDLING) {
        if (handling[key]) { if (!f?.[key]) patch[key] = { ...handling[key], checkMessageId }; }
        else if (mine(f?.[key])) patch[key] = null;
    }
    const change = f?.damageTypeChange;
    if (damageType) {
        if (damageType !== f?.damageType) Object.assign(patch, { damageType, damageTypeChange: { by, from: change?.from ?? f?.damageType ?? "", checkMessageId } });
    } else if (mine(change)) Object.assign(patch, { damageType: change.from, damageTypeChange: null });
    return patch;
}

/**
 * カバーの判定に組み合わせた［ダメージ軽減技能］の軽減(reductionSkill の印の行)を、カード全体の扱いに合わせて外す・戻す。
 * 外した行は対象の行に控え、その扱いを決めた判定が再判定で成立しなくなったら戻す。
 * @param {Array<object>} targets ダメージのカードの対象の行(書き換える)
 * @param {object} f ダメージのカードのフラグ(書き込む前)
 * @param {object} late これから書き込む扱い({@link lateHandlingPatch})
 * @returns {boolean} 変えたか
 */
export function syncCoverReduction(targets, f, late) {
    const now = { ...f, ...late };
    const blocked = !!(now.noReductionSkill || now.noReduction);
    let changed = false;
    for (const t of targets) {
        const move = blocked ? (t.mods ?? []).filter(m => m.reductionSkill) : t.withheldMods ?? [];
        if (!t.coveringFor || !move.length) continue;
        if (blocked) {
            t.mods = t.mods.filter(m => !m.reductionSkill);
            t.withheldMods = [...(t.withheldMods ?? []), ...move];
        } else {
            t.mods = [...move, ...(t.mods ?? [])];
            delete t.withheldMods;
        }
        changed = true;
    }
    return changed;
}

/** ダメージの修正の行が、判定のファンブル(@check.fumble)を読むか(〈ラッキーストライク〉＝ファンブルでも修正を積む) */
export function rowsReadFumble(rows) {
    return (rows ?? []).some(r => /@check\.fumble\b/.test(String(r?.formula ?? "")));
}

/**
 * 〈ショウアップ〉で入れ替えられるカード: ダメージカードと、ダメージを修正した判定のカード。
 * @param {{cards?:Array<object>, modChecks?:Object<string,object>}} f ダメージのカードのフラグ
 * @returns {Array<{value:string, label:string}>}
 */
export function cardSwapChoices(f) {
    const mark = (c) => `${SUIT_SYMBOLS[c.suit] ?? ""}${c.name}`;
    const out = (f?.cards ?? []).map((c, i) => ({ value: `card:${i}`, label: `ダメージカード${(f.cards.length > 1) ? ` ${i + 1}` : ""}（${mark(c)}）` }));
    for (const [id, m] of Object.entries(f?.modChecks ?? {})) {
        if (!m?.card) continue;
        out.push({ value: `check:${id}`, label: `〈${m.skillName}〉の判定（${mark(m.card)}）` });
    }
    return out;
}

/**
 * ダメージを決まった値に変える効果(着色弾)を、最終ダメージに当てる。
 * @param {{final:number, stage:number}} totals
 * @param {{finalOverride?:{value:number}}} f
 */
export function damageOverrideTotals(totals, f) {
    const v = f?.finalOverride?.value;
    if (!Number.isFinite(v)) return { final: totals.final, stage: totals.stage };
    const final = Math.max(0, v);
    return { final, stage: Math.min(final, 21) };
}

/**
 * ダメージを受けたときに消える「次に受けるダメージまで」の効果(トランプ・ハピネスを宣言して付けた効果)。
 * 受けるダメージの系統を書いた行を持つ効果は、その系統のダメージで消える。系統を持たない効果は、どのダメージでも消える。
 * アイテムから移した効果(定義)は消さない。
 * @param {Iterable<object>} effects 受けた人が持つ効果
 * @param {string} category 受けたダメージの系統(変える前)
 * @returns {string[]} 消す効果の id
 */
export function damageTakenExpiryIds(effects, category) {
    const out = [];
    for (const e of (effects ?? [])) {
        if (readEffectDuration(e) !== "nextDamageTaken" || e.transfer === true || e.flags?.[SYSTEM_ID]?.transferredFrom) continue;
        const categories = (e.changes ?? e.system?.changes ?? [])
            .map(c => parseEffectTargetKey(c?.key)).filter(p => p?.scope === "damageTakenOption").map(p => p.category);
        if (!categories.length || categories.includes(category)) out.push(e.id);
    }
    return out;
}
