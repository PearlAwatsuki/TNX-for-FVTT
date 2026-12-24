/**
 * @fileoverview 「別の部位として準備できる」効果(レッグホルダー「部位：片腕の武器を部位：片脚として準備できる」・
 * Wアタッチメント「準備したヴィークルに部位：片手持ちの射撃武器を準備できる」)。
 *
 * 効果の行は候補を出すだけで、どちらで準備するかはプレイヤーがアイテムのシートで選ぶ(system.partAltChoice)。
 * 選んだときは、アイテムの準備の計算で部位の行がその候補に置き換わる(rules/enchantment-attributes.mjs)。使う部位の数・
 * 準備先・オプションかどうかは、置き換わった部位から、ほかのアウトフィットと同じ計算で決まる。
 */
import { formatPartDesignation, resolvePartRowsForDisplay } from "../data/item/part-helpers.mjs";

/**
 * 効果の行が身体部位の候補を出す行なら、その部位の行。
 * system.equip.alternative.<部位キー>(値＝使う数)と、前の綴り system.part.<部位キー>(値＝or・or:使う数)。
 * @param {?object} parsed parseEffectTargetKey の結果
 * @param {*} value 行の値
 * @returns {?Array<object>}
 */
export function alternativePartRows(parsed, value) {
    if (parsed?.scope !== "partAdd" || parsed.relation === "and") return null;
    const text = String(value ?? "").trim();
    const m = parsed.relation === "or" ? /^(\d+)$/.exec(text) : /^or(?::(\d+))?$/i.exec(text);
    const slots = m ? Number(m[1] ?? 1) : 0;
    return slots > 0 ? [{ kind: "bodyPart", partKey: parsed.selector, value: parsed.selector, slots }] : null;
}

/** 候補の名前(system.partAltChoice に保存する)。身体部位は部位キー、準備先のアウトフィットは識別キーか分類 */
export function partAlternativeId(rows) {
    return (rows ?? []).map(r => (r?.kind === "reference" ? r.refSubKind : r?.kind) === "option"
        ? `host:${r.hostKey || [r.hostMajor, r.hostMinor].filter(Boolean).join(".")}`
        : String(r?.partKey || r?.value || "")).filter(Boolean).join("+");
}

/** @returns {Array<{id:string, rows:Array<object>, source:string}>} このアイテムを準備できる別の部位 */
export const partAlternativesOf = (item) => item?._tnxPartAlternatives ?? [];

/** シートで選んである候補。選んでいない・その効果がもう無いなら undefined */
export const chosenPartAlternative = (item) => partAlternativesOf(item).find(a => a.id === String(item.system?.partAltChoice ?? "").trim());

/** 部位の表示に「、もしくは…」で添える行(system.partAdded の形)。選んだ後は、選んだ部位だけを出す */
export function offeredPartAdditions(item) {
    if (chosenPartAlternative(item)) return [];
    return partAlternativesOf(item).map(({ id, rows, source }) => ({ key: id, relation: "or", slots: rows[0]?.slots ?? 1, source, rows }));
}

/**
 * シートの「準備する部位」の選択肢。
 * @param {object} item
 * @param {Array} slots 部位スロット集合(部位名を引く)
 * @param {?(hostKey:string)=>string} [resolveHostName] 準備先の識別キー→名前
 * @returns {?Record<string,string>} 候補が無ければ null
 */
export function partAlternativeChoices(item, slots, resolveHostName = null) {
    const alternatives = partAlternativesOf(item);
    if (!alternatives.length) return null;
    const label = (rows, relation, optional) => formatPartDesignation(resolvePartRowsForDisplay(rows, slots, resolveHostName), relation, optional);
    return {
        "": `通常の部位（${label(item._tnxPartBase, item.system.partRelation, item.system.partOptional)}）`,
        ...Object.fromEntries(alternatives.map(a => [a.id, `${label(a.rows)}（${a.source}）`])),
    };
}
