/**
 * @fileoverview 捕縛・故障・破壊で、相手のアウトフィットを複数選ぶ(2026-12-14 計画 タスク34)。
 *
 * ユーザー指示: 「選ぶ武器をその場の判断で制限すれば良く、自動化まではする必要が無い」「それを与えることの
 * できる攻撃を行った際に複数のアウトフィットを選択できるようになっていればそれで十分」。
 * - ［故障］／［破壊］: 攻撃の用途の設定。ダメージのカードの「効果を適用」で、相手ごとにアウトフィットを
 *   複数選んで書き換える(rules 側は候補と書き換えの内容だけを決める)。
 * - ［BS：捕縛］: 付けるときに相手の武器(と生身)を複数選び、選んだ武器ごとに捕縛を付ける。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { CONDITION_KINDS, getConditionKinds } from "./conditions.mjs";
import { isOutfitItem } from "../data/item/helpers.mjs";

/** 用途の設定値 → 書き換える項目。 */
export const OUTFIT_STATUS_GRANTS = Object.freeze({
    malfunction: { label: "［故障］", field: "system.isMalfunction" },
    destroy:     { label: "［破壊］", field: "system.isDestroyed" },
});

/** 用途の画面の選択肢。 */
export const OUTFIT_STATUS_OPTIONS = Object.freeze({
    "": "なし",
    malfunction: "［故障］にする",
    destroy: "［破壊］にする",
});

/**
 * 選べる相手のアウトフィット。
 * @param {Iterable<object>} items 相手のアイテム
 * @returns {Array<object>}
 */
export function outfitStatusCandidates(items) {
    return [...(items ?? [])].filter(i => isOutfitItem(i));
}

/**
 * 選んだアウトフィットごとの書き換え(updateEmbeddedDocuments 用)。
 * @param {string} kind "malfunction" | "destroy"
 * @param {string[]} itemIds
 * @returns {Array<object>}
 */
export function outfitStatusUpdates(kind, itemIds) {
    const def = OUTFIT_STATUS_GRANTS[kind];
    if (!def) return [];
    return (itemIds ?? []).map(id => ({ _id: id, [def.field]: true }));
}

/**
 * 武器を対象にする BS(捕縛)の効果か。
 * @param {object} data 効果データ
 * @returns {boolean}
 */
export function hasWeaponCondition(data) {
    return getConditionKinds(data).some(k => CONDITION_KINDS[k]?.weaponField === true);
}

/**
 * 捕縛の対象に選べるもの: 生身と相手の武器。
 * @param {Iterable<object>} items
 * @returns {Array<{id:string, name:string}>}
 */
export function captureWeaponChoices(items) {
    return [{ id: "", name: "生身" },
        ...[...(items ?? [])].filter(i => i.type === "weapon").map(i => ({ id: i.id, name: i.name }))];
}

/**
 * 選んだ武器ごとに、その武器を対象にした効果データを作る(元のデータは変えない)。
 * @param {object} data 効果データ
 * @param {string[]} weaponIds 生身は ""
 * @returns {Array<object>}
 */
export function captureGrantDataList(data, weaponIds) {
    const kinds = getConditionKinds(data).filter(k => CONDITION_KINDS[k]?.weaponField === true);
    return (weaponIds ?? []).map(id => {
        const copy = structuredClone(data);
        const f = copy.flags ??= {};
        const s = f[SYSTEM_ID] ??= {};
        const conds = s.conditions ??= {};
        for (const k of kinds) conds[k] = { ...(conds[k] ?? {}), targetWeapon: id };
        return copy;
    });
}
