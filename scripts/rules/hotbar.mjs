/**
 * @fileoverview HUD のホットバーの並べ方(列数・ページ・お気に入りの並び・使用可能スートの表示)。
 *
 * Foundry に触れない計算だけを置く。キャラクターから中身を組むのは ui/hotbar-view.mjs、
 * 描画と操作は app/tnx-hotbar.mjs。
 */

/** ホットバーのタブ(並び順)。神業は別のパネル(切り札の隣)に出す。 */
export const HOTBAR_TABS = Object.freeze([
    { key: "favorites", label: "お気に入り" },
    { key: "general",   label: "一般技能" },
    { key: "style",     label: "スタイル技能" },
    { key: "outfit",    label: "アウトフィット" },
    { key: "operation", label: "操作" },
]);

/** 段数。手札のパネルと同じ高さに収まる数(css の .hotbar-grid と対)。 */
const HOTBAR_ROWS = 3;
/** マスの幅と間(css の .hotbar-grid と対)。 */
const SLOT_WIDTH = 76;
const SLOT_GAP = 3;
const MIN_COLUMNS = 3;
const MAX_COLUMNS = 8;

/**
 * 置き場所と列数。ふだんは切り札の右隣に置き、最少の列数も入らない狭い画面では手札の1段上に置く
 * (右カラムの山札にかぶせない)。
 * @param {number} rowWidth 切り札の右隣で使える幅(px)
 * @param {number} aboveWidth 手札の1段上で使える幅(px)
 * @returns {{above: boolean, columns: number}}
 */
export function hotbarPlacement(rowWidth, aboveWidth) {
    const fit = width => Math.floor((width + SLOT_GAP) / (SLOT_WIDTH + SLOT_GAP));
    const above = fit(rowWidth) < MIN_COLUMNS;
    const columns = fit(above ? aboveWidth : rowWidth);
    return { above, columns: Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, columns)) };
}

/**
 * 1ページ分のマスを取り出す。足りない分は null(空のマス)で埋め、範囲外のページは端に丸める。
 * @param {Array} slots
 * @param {number} columns
 * @param {number} page 0 始まり
 * @returns {{slots: Array, page: number, pages: number}}
 */
export function hotbarPage(slots, columns, page) {
    const size = columns * HOTBAR_ROWS;
    const pages = Math.max(1, Math.ceil(slots.length / size));
    const current = Math.min(pages - 1, Math.max(0, page || 0));
    const shown = slots.slice(current * size, (current + 1) * size);
    return { slots: [...shown, ...Array(size - shown.length).fill(null)], page: current, pages };
}

/** お気に入りに足す・外す。 */
export function toggleFavorite(ids, id) {
    return ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id];
}

/** お気に入りを targetId の前(after なら後ろ)へ動かす。targetId が登録に無ければ末尾。 */
export function moveFavorite(ids, id, targetId, after) {
    if (id === targetId || !ids.includes(id)) return ids;
    const rest = ids.filter(x => x !== id);
    const index = rest.indexOf(targetId);
    rest.splice(index < 0 ? rest.length : index + Number(!!after), 0, id);
    return rest;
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
