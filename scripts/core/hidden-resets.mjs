/**
 * @fileoverview 非表示になる項目を初期値へ戻す更新データを作る(2026-12-06 共通化)。
 *
 * ユーザー方針(2026-12-01・2026-12-06「非表示になる項目はリセットしてください。例外はありません」
 * 「このシステム全体の方針です」)。アイテムシート(TokyoNovaItemSheet)とアクターシート
 * (TnxCharacterSheetBase)が、更新データに変更後の状態で非表示になる項目の初期値を足すのに使う。
 * どの項目がいつ非表示かは各シートの表(rules/*-hidden-fields.mjs)が持つ。
 */

/**
 * 更新データに、変更後の状態で非表示になる項目の初期値を足して返す。
 * フラットなキー("system.x")でも入れ子でも受け、リセットが無ければ受け取った形のまま返す。
 * @param {object} update document.update に渡す更新データ
 * @param {object} doc 文書(_source.system とスキーマを読む)
 * @param {(after: object) => Array<{path: string, value?: *}>} hiddenFieldsOf 変更後の system(素の値)から、
 *   非表示の項目(system からの相対パス)を返す。value が無い項目はスキーマの初期値へ戻す(その型に無い項目は飛ばす)
 * @param {(after: object, flat: object) => boolean} [extra] 表とは別の戻し(行の配列など)。flat を書き換え、変えたら true
 * @returns {object}
 */
export function withHiddenResets(update, doc, hiddenFieldsOf, extra) {
    const source = doc?._source?.system;
    const schema = doc?.system?.schema;
    if (!source || !schema) return update;
    const { deepClone, flattenObject, expandObject, setProperty, getProperty, objectsEqual } = foundry.utils;
    const flat = flattenObject(update);
    const after = deepClone(source);
    for (const [key, value] of Object.entries(flat)) {
        if (key.startsWith("system.")) setProperty(after, key.slice("system.".length), value);
    }
    let changed = extra ? extra(after, flat) === true : false;
    for (const { path, value } of hiddenFieldsOf(after)) {
        const initial = value !== undefined ? value : schema.getField(path)?.getInitialValue({});
        if (initial === undefined) continue;
        const current = getProperty(after, path);
        const same = (initial !== null && typeof initial === "object")
            ? objectsEqual(current ?? null, initial) : current === initial;
        if (same) continue;
        // まとまりごと戻すときは、フォームから来た中の項目のキーを消して衝突させない
        for (const key of Object.keys(flat)) if (key.startsWith(`system.${path}.`)) delete flat[key];
        flat[`system.${path}`] = deepClone(initial);
        changed = true;
    }
    if (!changed) return update;
    return Object.keys(update).some(k => k.includes(".")) ? flat : expandObject(flat);
}
