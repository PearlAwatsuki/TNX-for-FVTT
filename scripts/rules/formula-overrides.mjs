/**
 * @fileoverview 「判定修正」「ダメージ修正」の式に書く上書き(@override.…)の意味。
 *
 * 組み合わせたその1回の判定・攻撃だけに働いて、終わればあとに何も残らないもののうち、数を足すのではないもの
 * (「バッドステータスの影響を無視する」「［ダメージ軽減技能］で軽減できない」など)を、数の修正と同じ欄に書く。
 * キーの名前・条件の書き方は AE のキーと同じ。続く効果は AE に書く。
 *
 * 修正の行は、組み合わせた技能と使った武器から用途に集まる(usage-skill-sync.mjs)。ここではその行を、効果を集めた
 * 結果(collectActorEffectBuffs)と同じ形にする。判定・ダメージの処理は、文脈の overrides から効果と一緒に読む。
 * 行の対象条件・適用系統・条件は、上書きにもそのまま働く。
 */
import { resolveItemNameByKey } from "../core/identification.mjs";
import { conditionTextReadable, parseEffectConditions, parseEffectTargetKey } from "../data/item/helpers.mjs";
import { CONDITION_KINDS, conditionDisplayName } from "./conditions.mjs";
import { splitFormulaOverrides } from "./formula-override-syntax.mjs";
import { choiceValues, substituteChoiceChanges } from "./item-choices.mjs";
import { hasTargetCondition } from "./target-condition.mjs";
import { buildFormulaData, styleSkillFormulaData } from "./tnx-formula.mjs";

const CATEGORY_LABELS = Object.freeze({ physical: "肉体", mental: "精神", social: "社会" });
const CATEGORIES = Object.keys(CATEGORY_LABELS);
const FORMULA_VALUE_LABELS = Object.freeze({ card: "［カードの数字］", "vehicle.speedFactor.value": "ヴィークルのSF" });
const IGNORED_MOD_LABELS = Object.freeze({ minus: "スタイル技能・アウトフィット・バッドステータスによるマイナスの修正", styleSkill: "スタイル技能による修正",
    styleSkillMinus: "スタイル技能によるマイナスの修正", bs: "バッドステータスによる修正" });

const stateLabel = kind => conditionDisplayName(kind, { quote: true });

function ignoreLabel(p) {
    const what = { all: "受けているすべての状態", group: "バッドステータス", kind: stateLabel(p.kind), recovering: "回復しようとしている状態",
        damage: `${CATEGORY_LABELS[p.category] ?? ""}ダメージで受けた状態` }[p.mode];
    return `${p.reactionOnly ? "リアクションの判定では、" : ""}${what}の影響を受けない`;
}

/** 上書きに使えるキー(parseEffectTargetKey の scope)。value=( ) に書くもの。label=内容の文。usable=使えるキーの絞り込み */
const KINDS = Object.freeze({
    ignore:                 { state: p => (p.mode === "kind" ? p.kind : null), label: ignoreLabel },
    ignoreCheckMods:        { label: p => `${IGNORED_MOD_LABELS[p.selector]}を受けない` },
    cardValue:              { value: "card", label: (p, v) => `判定に使用したカードの数字を${v}に変更する` },
    formulaValue:           { value: "formula", label: (p, v) => `スタイル技能の効果で参照する${FORMULA_VALUE_LABELS[p.selector] ?? `「@${p.selector}」`}を［${v}］にする` },
    damageNoReductionSkill: { label: () => "与えるダメージは［ダメージ軽減技能］で軽減できない" },
    damageNoReduction:      { label: () => "与えるダメージは軽減、減少できない" },
    damageControlFail:      { label: () => "与えるダメージによる対象の制御判定は自動的に失敗する" },
    damageAsConditionOption: { value: "points", state: p => p.kind, label: (p, v) => `最終ダメージが${v}点以上なら、ダメージの代わりに${stateLabel(p.kind)}を与えることを選べる` },
    damageApplyAs:          { value: "category", label: (p, v) => `与える${CATEGORY_LABELS[p.category]}ダメージは、${CATEGORY_LABELS[v]}ダメージチャートを参照する` },
    damageKeepReductionSkill: { label: () => "使用する［ダメージ軽減技能］は無効にされない" },
    meleeAsFlesh:           { label: () => "白兵武器を使用した物理攻撃とパリーを、“生身”を使用したものとしても扱う" },
    // 使う武器は攻撃を始める前に決めるので(attack-weapons.mjs)、条件のある行では使えない
    vehicleAsWeapon:        { unconditional: true, label: () => "準備しているヴィークルを武器とした物理攻撃を行なう。白兵武器を使用した攻撃として扱う" },
    // 武器の「ダメージ修正」に書く。攻撃1回だけの切り替えは攻撃力だけ(ほかの項目は、効果のキー system.bracket.<項目>)
    bracket:                { usable: p => p.selector === "attack", label: () => "この武器の攻撃力を、括弧内の値にする" },
    damageTag:              { value: "state", state: p => p.tag, label: (p, v) => `${stateLabel(p.tag)}を与える場合、${p.mode === "option" ? `${stateLabel(v)}に変更できる`
        : `${p.mode === "add" ? "同時に" : "代わりに"}${stateLabel(v)}を与える`}` },
});

const VALUES = Object.freeze({
    card:    { name: "カードの数字（A・2〜10・J・Q・K）", ok: v => /^(?:[2-9]|10|[AJQK])$/.test(v) },
    formula: { name: "変えたあとの数の式", ok: v => !splitFormulaOverrides(v).overrides.length },
    state:   { name: "状態のキー", ok: v => !!CONDITION_KINDS[v] },
    category: { name: "系統（physical＝肉体・mental＝精神・social＝社会）", ok: v => CATEGORIES.includes(v) },
    points:  { name: "選べるようになる最終ダメージ（1以上の整数）", ok: v => /^[1-9]\d*$/.test(v) },
});

/**
 * 上書き1つを読む。読めなければ problem に理由の文を入れる。
 * @param {{key:string, conditions:string, value:?string, broken:boolean, text:string}} override splitFormulaOverrides の結果
 * @returns {{problem:string}|{parsed:object, kind:object, value:string}}
 */
function readOverride(override) {
    const name = `「@override.${override.key}」`;
    if (override.broken) return { problem: `「${override.text}」の書き方を読めません（括弧が閉じているか確かめてください）。` };
    const parsed = parseEffectTargetKey(`system.${override.key}`);
    const kind = KINDS[parsed?.scope];
    if (!kind || kind.usable?.(parsed) === false) return { problem: `${name}は、修正の式の上書きには使えません。` };
    if (!conditionTextReadable(override.conditions)) return { problem: `「${override.text}」の条件を読めません。` };
    if (kind.unconditional && override.conditions) return { problem: `${name}には、条件を書けません。` };
    const state = kind.state?.(parsed);
    if (state && !CONDITION_KINDS[state]) return { problem: `${name}の「${state}」という状態はありません。` };
    const spec = VALUES[kind.value];
    const value = kind.value === "card" ? String(override.value ?? "").toUpperCase() : String(override.value ?? "");
    if (!spec) return override.value === null ? { parsed, kind, value: "" } : { problem: `${name}に（ ）は要りません。` };
    if (!value) return { problem: `${name}には、（ ）の中に${spec.name}を書いてください。` };
    if (!spec.ok(value)) return { problem: `${name}の（ ）の中の「${value}」は、${spec.name}ではありません。` };
    return { parsed, kind, value };
}

const NEGATED = Object.freeze({ "==": "!=", "!=": "==", ">=": "<", "<": ">=", "<=": ">", ">": "<=" });

/** 行の対象条件を、キーの [ ] に書く条件にする。書き表せなければ null([ ] には「||」(または)を書けない) */
function targetConditionText(cond) {
    if (!hasTargetCondition(cond)) return "";
    const only = cond.mode === "only";
    if (cond.kind === "wet") return `target.wet==${only ? 1 : 0}`;
    if (cond.kind !== "condition") return `target.${cond.kind}.${cond.key}==${only ? 1 : 0}`;
    if (String(cond.key).includes("||")) return null;
    if (only) return String(cond.key);
    const list = parseEffectConditions(String(cond.key));
    return list.length === 1 ? `${list[0].path}${NEGATED[list[0].op]}${list[0].value}` : null;
}

/** 行の適用系統を、キーの [ ] に書く条件にする。系統を持たない行・すべての系統の行は空 */
function categoryText(categories) {
    if (!categories) return "";
    const on = CATEGORIES.filter(k => categories[k] !== false);
    return on.length === CATEGORIES.length ? "" : `attack.category.${on.join("|") || "none"}==1`;
}

/**
 * 行に書いた上書きのうち、働かないものの理由。
 * @param {{formula?:string, targetCondition?:object}} row 修正の行
 * @returns {string[]}
 */
export function overrideProblems(row) {
    const { overrides } = splitFormulaOverrides(row?.formula);
    const out = overrides.map(o => readOverride(o).problem).filter(Boolean);
    if (overrides.length && targetConditionText(row?.targetCondition) === null)
        out.push("対象条件の「条件」に「||」を書いた行と、2つ以上の条件を書いて除外にした行では、上書きを使えません。上書きの後ろの [ ] に条件を書いてください。");
    else if (hasTargetCondition(row?.targetCondition)) out.push(...overrides.filter(o => readOverride(o).kind?.unconditional)
        .map(o => `「@override.${o.key}」は、対象条件のある行では使えません。`));
    return out;
}

/**
 * 行に書いた上書きの内容の文(読めないものは overrideProblems が知らせる)。
 * @param {{formula?:string}} row
 * @returns {Array<{text:string, conditions:string}>} conditions=[ ] に書いた条件
 */
export function overrideLabels(row) {
    return splitFormulaOverrides(row?.formula).overrides.map(o => ({ read: readOverride(o), conditions: o.conditions }))
        .filter(({ read }) => !read.problem)
        .map(({ read, conditions }) => ({ text: read.kind.label(read.parsed, read.value), conditions }));
}

/**
 * シートに出す文: 上書きの内容(条件つき)と、読めないものの理由。
 * @param {{formula?:string, targetCondition?:object}} row 修正の行
 * @returns {?{labels:string[], problems:string[]}} 上書きを書いていなければ null
 */
export function overrideNotes(row) {
    if (!splitFormulaOverrides(row?.formula).overrides.length) return null;
    return { labels: overrideLabels(row).map(({ text, conditions }) => (conditions ? `${text}（条件: ${conditions}）` : text)),
        problems: overrideProblems(row) };
}

/** 技能・武器の修正の欄ごとの {@link overrideNotes}(シートの欄の下に出す) */
export function overrideFieldNotes(system) {
    return { check: overrideNotes({ formula: system?.checkBonusSelf }), guard: overrideNotes({ formula: system?.guardBonusSelf }),
        damage: overrideNotes({ formula: system?.damageBonusSelf, targetCondition: system?.damageBonusSelfCondition }) };
}

/**
 * 上書きを書いた行だけを、カードに記録する形で返す(判定のあとの、ダメージ・効果の付与でも読む)。
 * @param {Array<object>} rows 修正の行
 * @returns {Array<{formula:string, source:string, label:string, origin:{itemId:string}, targetCondition?:object, when?:string, categories?:object}>}
 */
export function overrideRowsOf(rows) {
    return (rows ?? []).filter(r => splitFormulaOverrides(r?.formula).overrides.length).map(r => ({
        formula: r.formula, source: r.source ?? "", label: r.label ?? "", origin: { itemId: r.origin?.itemId ?? "" },
        ...(hasTargetCondition(r.targetCondition) ? { targetCondition: r.targetCondition } : {}),
        ...(r.when ? { when: r.when } : {}),
        ...(r.categories ? { categories: r.categories } : {}),
    }));
}

/**
 * 行の上書きを、効果を集めた結果と同じ形にする。式の値(formula.*)は、変えたあとの数から元の数を引いた「増える分」にする
 * (いくつもの技能が同じ値を増やすとき、増える分どうしが足される)。
 * @param {Array<object>} rows 修正の行(overrideRowsOf の結果でもよい)
 * @param {?Actor} actor 判定・攻撃をする人
 * @returns {Array<object>}
 */
export function overrideBuffs(rows, actor) {
    const out = [];
    for (const [index, row] of (rows ?? []).entries()) {
        const { overrides } = splitFormulaOverrides(row?.formula);
        const target = targetConditionText(row?.targetCondition);
        if (!overrides.length || target === null) continue;
        const item = actor?.items?.get?.(row.origin?.itemId)
            ?? (row.source ? [...(actor?.items ?? [])].find(i => i?.system?.identificationKey === row.source) : null) ?? null;
        const changes = overrides.flatMap(o => {
            const { problem, parsed, value } = readOverride(o);
            if (problem) return [];
            const conditions = [row.when, target, categoryText(row.categories), o.conditions].map(t => String(t ?? "").trim()).filter(Boolean).join(";");
            return [{ key: `system.${o.key}${conditions ? `[${conditions}]` : ""}`, type: parsed.scope === "cardValue" ? "override" : "add",
                value: parsed.scope === "formulaValue" ? `(${value}) - @${parsed.selector}` : value || "1" }];
        });
        const filled = substituteChoiceChanges(changes, choiceValues(item)); // 選択項目(選んでいなければ働かない)
        if (!filled.length) continue;
        out.push({ identity: `override:${row.source || row.origin?.itemId || ""}:${row.formula}`, instance: `override:${index}`,
            name: row.label || item?.name || resolveItemNameByKey(actor, row.source, null) || "用途", stackable: false, active: true,
            changes: filled, bearer: item ?? actor ?? null, grantedFrom: "", flags: {}, stackMax: "" });
    }
    return out;
}

/**
 * 判定の結果を読む式(付ける効果の強度・1回だけ行う処理・解決後の消費)の評価データ。スタイル技能の式には、式の値を変える
 * 効果と、判定の結果に残した上書きを足す。
 * @param {?Actor} actor 使った人
 * @param {?{overrideRows?:Array}} result 判定の結果
 * @param {?Item} bearer 式を持つアイテム
 * @param {?Actor} [target] 処理を受ける人(`@target.*`)
 * @returns {object}
 */
export function resolvedFormulaData(actor, result, bearer, target = null) {
    const data = buildFormulaData(actor, result, bearer, target);
    return bearer?.type === "styleSkill" ? styleSkillFormulaData(data, actor, { overrides: overrideBuffs(result?.overrideRows, actor) }) : data;
}
