/**
 * @fileoverview HUD のホットバーのマスの並びを読み書きする。お気に入りの登録も、お気に入りのタブのマスに置くこととして扱う。
 *
 * ホットバーのドラッグ、ホットバーとキャラクターシートの右クリックメニューが、同じ処理を使う。
 * 保存先はユーザーごと・キャラクターごと・タブごと(core/user-flag-schema.mjs)。並べ替えると、そのときに見えている
 * 並びをまるごと覚えるので、あとから何かが増えたり減ったりしても、ほかのマスの位置は動かない。
 */

import { CHARACTER_ACTOR_TYPES } from "../data/helpers.mjs";
import { getHotbarFavorites, getHotbarSlots, saveHotbarSlots } from "../core/user-flag-schema.mjs";
import { clearSlot, firstEmptySlot, keepHidden, placeSlot } from "../rules/hotbar.mjs";
import { buildHotbarSlots, comboEntries, favoriteError } from "./hotbar-view.mjs";

/** 覚えている並び。 */
function savedSlots(actor, tab) {
    const saved = getHotbarSlots(game.user, actor.id, tab);
    if (saved || tab !== "favorites") return saved ?? [];
    // 位置を覚えるようになる前の登録は、技能の組み合わせのうしろに続ける(そのころの並び方)
    return [...comboEntries(actor).map(entry => entry.usageId), ...getHotbarFavorites(game.user, actor.id)];
}

/** タブの中身のマス。空のマスは null。 */
export function hotbarSlots(actor, tab) {
    return buildHotbarSlots(actor, tab, savedSlots(actor, tab));
}

const slotIds = async (actor, tab) => (await hotbarSlots(actor, tab)).map(slot => slot?.id ?? null);

/**
 * 並びを覚える。覚えていたのに今は見えていないもの(用途が無くなったもの、同じキャラクターのほかのコマだけが持つもの)も、
 * その位置が空いたままなら残す。また見えるようになれば、元の位置に出る。
 * @param {Array<?string>} known 見えていたものと、これから外すもの
 */
function remember(actor, tab, known, slots) {
    const hidden = savedSlots(actor, tab).map(id => (known.includes(id) ? null : id));
    return saveHotbarSlots(game.user, actor.id, tab, keepHidden(slots, hidden));
}

/**
 * マスに置いて、並びを覚える。お気に入りでは、まだ登録していないアイテムの登録も兼ねる。
 * @param {Actor} actor
 * @param {string} tab
 * @param {string} id アイテムか、技能の組み合わせの id
 * @param {(ids: Array<?string>) => number} indexOf 今の並びから、置く位置を決める
 * @returns {Promise<number>} 置いた位置
 */
export async function putSlot(actor, tab, id, indexOf) {
    const ids = await slotIds(actor, tab);
    const index = indexOf(ids);
    if (ids[index] !== id) await remember(actor, tab, ids, placeSlot(ids, id, index));
    return index;
}

const isFavorite = item => savedSlots(item.actor, "favorites").includes(item.id);

/** 自分のホットバーに出せるキャラクターのアイテムか。 */
const isMine = item => item.isOwner && !item.pack && CHARACTER_ACTOR_TYPES.includes(item.actor?.type);

/**
 * お気に入りの登録と解除の、右クリックメニューの項目。技能とアウトフィットのメニューに付ける。登録したものは、最初の空のマスに入る。
 * @param {(target: HTMLElement) => ?Item} itemOf 右クリックした所のアイテム
 * @param {{onSheet?: boolean}} [options] シートのメニュー: 何のお気に入りかを名前に入れ、結果を知らせる(ホットバーが見えていないことがある)
 */
export function favoriteMenu(itemOf, { onSheet = false } = {}) {
    const place = onSheet ? "ホットバーのお気に入り" : "お気に入り";
    const tell = text => { if (onSheet) ui.notifications.info(text); };
    return [
        {
            label: `${place}に登録`,
            icon: '<i class="fas fa-star"></i>',
            visible: target => { const item = itemOf(target); return !!item && isMine(item) && !isFavorite(item); },
            onClick: async target => {
                const item = itemOf(target);
                const error = favoriteError(item);
                if (error) return ui.notifications.warn(error);
                await putSlot(item.actor, "favorites", item.id, firstEmptySlot);
                tell(`「${item.name}」を${place}に登録しました。`);
            },
        },
        {
            label: `${place}から外す`,
            icon: '<i class="far fa-star"></i>',
            visible: target => { const item = itemOf(target); return !!item && isFavorite(item); },
            onClick: async target => {
                const item = itemOf(target);
                const ids = await slotIds(item.actor, "favorites");
                await remember(item.actor, "favorites", [...ids, item.id], clearSlot(ids, item.id));
                tell(`「${item.name}」を${place}から外しました。`);
            },
        },
    ];
}
