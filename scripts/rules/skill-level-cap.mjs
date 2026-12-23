/**
 * @fileoverview スタイル技能の「上限」の実効値。
 *
 * 上限の欄(maxLevel)は「数字」「SL」「解説参照」「その他」の文字で持つ。キャラクターが持つ技能では、
 * 素の上限を数にして `maxLevelTotal` に置き(`maxLevelKnown`＝数にできたか)、効果のキー
 * `item.<識別キー>.system.maxLevel` で変える(〈二刀流Ⅱ〉「〈二刀流〉の「上限」に＋［レベル］する」)。
 * 上限と比べるのは素のレベル(level)。効果で上げたレベル(levelTotal)は比べない
 * (〈超テク〉〈禁固術式〉「「上限」を超えてよい」)。
 */

/**
 * キャラクターが持つスタイルのレベル。
 * @param {?object} actor
 * @param {string} styleKey スタイルの識別キー
 * @returns {?number} 持っていなければ null
 */
export function styleLevelOf(actor, styleKey) {
    const style = [...(actor?.items ?? [])].find(i => i?.type === "style" && i.system?.identificationKey === styleKey);
    if (!style) return null;
    const n = Number(style.system?.level);
    return Number.isFinite(n) ? n : null;
}

/**
 * 素の上限。「数字」はその数、「SL」はその技能のスタイルのレベル、「その他」の「SL＋N」は SL＋N、数だけならその数。
 * @param {object} system スタイル技能の system
 * @param {(styleKey:string) => ?number} slOf スタイルのレベルを引く
 * @returns {?number} 数にできなければ null(「-」「解説参照」)
 */
export function baseMaxLevel(system, slOf) {
    const kind = system?.maxLevel;
    if (kind === "number") {
        const n = Number(system.maxLevelNumber);
        return Number.isFinite(n) ? n : null;
    }
    if (kind === "sl") return slOf(system.style) ?? null;
    if (kind === "other") {
        const text = String(system.maxLevelOther ?? "").trim().replace(/＋/g, "+").replace(/[－−]/g, "-").replace(/\s/g, "");
        if (/^\d+$/.test(text)) return Number(text);
        const m = text.match(/^SL(?:([+-])(\d+))?$/i);
        if (!m) return null;
        const sl = slOf(system.style);
        if (sl === null || sl === undefined) return null;
        return sl + (m[1] ? (m[1] === "-" ? -1 : 1) * Number(m[2]) : 0);
    }
    return null;
}

/**
 * 素のレベルと上限を比べる。
 * @param {object} system スタイル技能の system(maxLevelKnown・maxLevelTotal を派生済み)
 * @returns {{known:boolean, cap:?number, over:boolean, atMax:boolean}} over＝上限を越えている、atMax＝上限まで取得している
 */
export function skillCapState(system) {
    if (system?.maxLevelKnown !== true) return { known: false, cap: null, over: false, atMax: false };
    const cap = Number(system.maxLevelTotal) || 0;
    const level = Number(system.level) || 0;
    return { known: true, cap, over: level > cap, atMax: level >= cap };
}

/**
 * 技能のレベルを変えて上限を越えたときの知らせ。変更は止めない(レベルを上げる効果・RL の許可があるため)。
 * @param {object} item 更新したアイテム(派生済み)
 * @param {object} changes 更新の差分
 * @returns {?string} 知らせる文(知らせないときは null)
 */
export function overCapMessage(item, changes) {
    if (item?.type !== "styleSkill" || !item.actor) return null;
    const changed = changes?.system?.level !== undefined || changes?.["system.level"] !== undefined;
    if (!changed) return null;
    const cap = skillCapState(item.system);
    if (!cap.over) return null;
    return `〈${item.name}〉のレベル（${Number(item.system.level) || 0}）が上限（${cap.cap}）を越えています。`;
}
