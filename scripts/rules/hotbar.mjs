/**
 * @fileoverview HUD のホットバーの並べ方(長さ・ページ・マスの並び・使用可能スートの表示)。
 *
 * Foundry に触れない計算だけを置く。キャラクターから中身を組むのは ui/hotbar-view.mjs、並びの読み書きは
 * ui/hotbar-slots.mjs、ドラッグは ui/hotbar-drag.mjs、描画と操作は app/tnx-hotbar.mjs。
 */

/** ホットバーのタブ(並び順)。神業は別のパネル(参加者・アクセスカードと同じ段)に出す。 */
export const HOTBAR_TABS = Object.freeze([
    { key: "favorites", label: "お気に入り" },
    { key: "general",   label: "一般技能" },
    { key: "style",     label: "スタイル技能" },
    { key: "outfit",    label: "アウトフィット" },
    { key: "operation", label: "操作" },
]);

/** 段数。手札のパネルと同じ高さに収まる数(css の .hotbar-grid と対)。 */
const HOTBAR_ROWS = 3;
/** マスの最小の幅と間、パネルの左右の余白(css の .hotbar-grid・.hud-panel と対)。 */
const SLOT_WIDTH = 76;
const SLOT_GAP = 3;
const PANEL_PADDING = 22;
const MIN_COLUMNS = 3;

/** ホットバーのパネルの幅(px)に入る列数。余りはマスを広げて埋める(css)。 */
export function hotbarColumns(width) {
    return Math.max(MIN_COLUMNS, Math.floor((width - PANEL_PADDING + SLOT_GAP) / (SLOT_WIDTH + SLOT_GAP)));
}

/** 1ページのマスの数。 */
export const hotbarPageSize = columns => columns * HOTBAR_ROWS;

/**
 * 1ページ分のマスを取り出す。足りない分は null(空のマス)で埋め、範囲外のページは端に丸める。
 * @param {Array} slots
 * @param {number} columns
 * @param {number} page 0 始まり
 * @param {{spare?: boolean}} [options] spare=最後に空のページを1枚足す(ドラッグで、次のページへ動かせるように)
 * @returns {{slots: Array, start: number, page: number, pages: number}} start=先頭のマスの位置
 */
export function hotbarPage(slots, columns, page, { spare = false } = {}) {
    const size = hotbarPageSize(columns);
    const pages = Math.max(1, Math.ceil(slots.length / size)) + Number(spare);
    const current = Math.min(pages - 1, Math.max(0, page || 0));
    const start = current * size;
    const shown = slots.slice(start, start + size);
    return { slots: [...shown, ...Array(size - shown.length).fill(null)], start, page: current, pages };
}

// ─── マスの並び(添字＝マスの位置、中身＝アイテムか技能の組み合わせの id。空のマスは null) ──────

/** 抜けている所を空のマスにし、末尾の空のマスを落とす。 */
function tidySlots(slots) {
    const tidy = Array.from(slots, id => id ?? null);
    while (tidy.length && tidy.at(-1) === null) tidy.pop();
    return tidy;
}

/** from 以降で最初の空のマスの位置。 */
export function firstEmptySlot(slots, from = 0) {
    let index = from;
    while (slots[index]) index++;
    return index;
}

/**
 * 並べるものを、覚えている位置に置く。位置の決まっていないものは、空いているマスへ前から順に置く。
 * @param {Array<?string>} saved 覚えている並び。もう無いものがあった所は空のマスになる
 * @param {string[]} ids 並べるもの(位置の決まっていないものは、この順に置く)
 * @returns {Array<?string>}
 */
export function arrangeSlots(saved, ids) {
    const rest = new Set(ids);
    const slots = saved.map(id => (rest.delete(id) ? id : null));
    for (const id of rest) slots[firstEmptySlot(slots)] = id;
    return tidySlots(slots);
}

/**
 * id を index のマスに置く。並びの中から動かしたときは、置いた先と中身を入れ替える(空のマスなら移るだけ)。
 * 新しく置いたときは、そこにあったものを次の空のマスへ移す。
 */
export function placeSlot(slots, id, index) {
    const next = [...slots];
    const from = next.indexOf(id);
    const there = next[index] ?? null;
    if (there === id) return slots;
    next[index] = id;
    if (from >= 0) next[from] = there;
    else if (there) next[firstEmptySlot(next, index)] = there;
    return tidySlots(next);
}

/** id のマスを空ける。ほかのマスの位置は変えない。 */
export function clearSlot(slots, id) {
    return tidySlots(slots.map(there => (there === id ? null : there)));
}

/**
 * 今は見えていないものの位置を、そこが空いたままなら並びに残す。
 * @param {Array<?string>} slots
 * @param {Array<?string>} hidden 見えていないものの位置(ほかの所は null)
 */
export function keepHidden(slots, hidden) {
    return tidySlots(Array.from({ length: Math.max(slots.length, hidden.length) }, (_, i) => slots[i] ?? hidden[i]));
}

/**
 * 用途から決まる、マスに出す使用可能スート。用途ごとに違うときは何も出さず、カーソルを合わせたときの内訳に任せる。
 * @param {Array<?string[]>} perUsage 用途ごとの使用可能スート(判定をしない用途は null)
 * @returns {{suits: string[], note: string}}
 */
export function slotSuits(perUsage) {
    const checks = perUsage.filter(Boolean);
    if (!checks.length) return { suits: [], note: "判定なし" };
    const same = checks.every(suits => suits.join() === checks[0].join());
    return { suits: same ? checks[0] : [], note: "" };
}
