/**
 * @fileoverview 括弧内の値(ルールブックの「攻：S+2（6）」「制：－2（0）」)。
 *
 * 括弧の中の値は、アウトフィットの「括弧内の値」の欄(system.brackets。1項目に1行)に持つ。説明タブの表記も、
 * 切り替えも、同じ行を読む。切り替えは、効果のキー `system.bracket.<項目>[条件]` で書く(元の値は変えない)。
 * 攻撃1回だけの切り替え(元力剣「〈元力〉を組み合わせて攻撃する場合」)は、武器の「ダメージ修正」の式に
 * `@override.bracket.attack[条件]` と書く(formula-overrides.mjs)。
 *
 * 隠匿値の括弧は、偽装しているときの値(Outfits.md)。切り替えるものではないので、表記だけに使う。
 * 「（20）」のように括弧の値しか無い隠匿値は、シートの「偽装」のチェックで表す。
 *
 * ほかのファイルを読み込まない(data/item/helpers.mjs が読む)。
 */

/** 括弧内の値を持てる項目。field=値の欄の名前(項目名と違うものだけ)。display=表記だけで、切り替えないもの */
export const BRACKET_PARAMS = Object.freeze({
    hide:              { label: "隠匿値", display: true },
    attack:            { label: "攻撃力" },
    guard:             { label: "受け値", field: "guardValue" },
    range:             { label: "射程" },
    appearancePenalty: { label: "危険値" },
    controlMod:        { label: "制御値修正" },
    speedFactor:       { label: "SF" },
    passenger:         { label: "乗員" },
    cycle:             { label: "サイクル" },
    combatSpeedMod:    { label: "CS修正" },
    preserveExp:       { label: "常備化経験点" },
});

const fieldOf = param => BRACKET_PARAMS[param]?.field ?? param;

/** 効果で切り替えられる項目か */
export const isSwitchableBracket = param => !!BRACKET_PARAMS[param] && !BRACKET_PARAMS[param].display;

/** 項目の「括弧内の値」の行。無ければ undefined */
export const bracketRowOf = (system, param) => (Array.isArray(system?.brackets) ? system.brackets : []).find(r => r?.param === param);

/** その項目が、いま括弧内の値になっているか */
export const isBracketOn = (system, param) => system?.bracketOn?.[param] === true;

/** 括弧内の値と、元の値の差(切り替えたときに変わる分)。括弧内の値が無い・数でない項目は 0 */
export function bracketDifference(system, param) {
    const row = bracketRowOf(system, param), field = system?.[fieldOf(param)];
    return row && field && param !== "range" ? (Number(row.value) || 0) - (Number(field.value) || 0) : 0;
}

/**
 * 項目を括弧内の値に切り替える。実効値(total)に差を足すので、改造やほかの効果の修正は、括弧内の値の上にも乗る。
 * 射程は書いてある値を変えず、読むときに置き換える(bracketedRange)。
 * @returns {boolean} 切り替えたか(行が無い・もう切り替わっているなら false)
 */
export function switchBracket(system, param) {
    if (!isSwitchableBracket(param) || !bracketRowOf(system, param) || isBracketOn(system, param)) return false;
    (system.bracketOn ??= {})[param] = true;
    const field = system[fieldOf(param)];
    if (field && param !== "range") field.total = (Number(field.total ?? field.value) || 0) + bracketDifference(system, param);
    return true;
}

/** いまの射程(切り替わっていれば括弧内の射程)。段階を足す効果は、このあとに重なる(effectiveWeaponRange) */
export function bracketedRange(system) {
    const row = isBracketOn(system, "range") ? bracketRowOf(system, "range") : null;
    return row ? { min: row.rangeMin || "none", max: row.rangeMax || "none" } : (system?.range ?? {});
}

/**
 * 元の値に添える「（6）」。括弧内の値が無い項目と、いま切り替わっている項目(切り替わった値だけを出す)は空。
 * @param {object} system
 * @param {string} param
 * @param {{number?:(n:number)=>string, range?:(range:{min:string,max:string})=>string}} [format] 数・射程の書き方
 */
export function bracketSuffix(system, param, { number = String, range = r => `${r.min}` } = {}) {
    const row = bracketRowOf(system, param);
    if (!row || isBracketOn(system, param)) return "";
    if (param === "range") {
        const min = row.rangeMin || "none", max = row.rangeMax || "none";
        // 「近～中（遠）」: 最低射程が同じなら、変わる最大射程だけを添える
        return `（${range(max !== "none" && min === system.range?.min ? { min: max, max: "none" } : { min, max })}）`;
    }
    const field = system[fieldOf(param)];
    const mods = field && field.mode !== "none" ? (Number(field.total ?? field.value) || 0) - (Number(field.value) || 0) : 0;
    return `（${number((Number(row.value) || 0) + mods)}）`;
}

/** 「括弧内の値」の空の行 */
export const BLANK_BRACKET = Object.freeze({ param: "", value: 0, rangeMin: "none", rangeMax: "none" });

/** シートの項目の選択肢: このアウトフィットが持つ項目だけ */
export function bracketParamChoices(system) {
    return Object.fromEntries(Object.entries(BRACKET_PARAMS).filter(([param]) => system?.[fieldOf(param)] && typeof system[fieldOf(param)] === "object")
        .map(([param, { label }]) => [param, label]));
}

/**
 * シートの「括弧内の値」の行。項目は、ほかの行で選んでいないものから選ぶ(1項目に1行)。1行も無ければ空の行を1つ出す。
 * @returns {Array<{index:number, param:string, value:number, isRange:boolean, params:Array<{value:string, label:string, selected:boolean}>}>}
 */
export function bracketEditorRows(system) {
    const rows = system?.brackets?.length ? system.brackets : [BLANK_BRACKET];
    const choices = bracketParamChoices(system);
    return rows.map((row, index) => ({ ...row, index, isRange: row.param === "range",
        params: Object.entries(row.param ? { ...choices, [row.param]: BRACKET_PARAMS[row.param]?.label ?? row.param } : choices)
            .filter(([param]) => param === row.param || !rows.some(r => r.param === param))
            .map(([value, label]) => ({ value, label, selected: value === row.param })) }));
}
