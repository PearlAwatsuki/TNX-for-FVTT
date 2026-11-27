/**
 * @fileoverview 書込み結果の確認(2026-11-27 縮小)。
 *
 * Document の update/create が例外なく戻っても、実際に保存されたとは限らない(preUpdate の拒否・
 * 空の作成結果など)。ここの道具は「保存された内容を読み返して確かめ、違えば成功扱いにしない」ことだけを
 * 担う。分散ロックや結果不明の管理はしない——効果を冪等にしてあるので、失敗したら同じ操作をもう一度行えばよい。
 */

/** JSON 相当のデータを、キーの順序に依らず比較する。 */
function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort()
        .filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])]));
    return value;
}

export function sameOperationData(a, b) {
    return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** 保存の確認に失敗したら例外にする(成功扱いにしない)。 */
export function requireOperationEvidence(condition, message) {
    if (!condition) throw new Error(message);
}

/** 書込みの例外に、何の書込みだったかを添える。 */
export async function observeOperation(task, message) {
    try { return await task(); }
    catch (cause) { throw new Error(`${message} (${cause?.message ?? String(cause)})`, { cause }); }
}

/** 1つのパスへ書き込み、読み返した記録が一致することを確かめる。 */
export async function persistOperation(document, path, next, read, message) {
    await observeOperation(() => document.update({ [path]: next }), message);
    const saved = read();
    requireOperationEvidence(sameOperationData(saved, next), message);
    return saved;
}
