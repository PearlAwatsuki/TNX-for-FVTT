/**
 * @fileoverview アウトフィットを［故障］／［破壊］にする書き換えと、捕縛の対象の武器。
 *
 * - ［故障］／［破壊］: 状態はアウトフィットのフラグだけが持つ。だれが何をするかは、技能・アウトフィットの
 *   「1回だけ行う処理」(rules/once-process.mjs)・神業・修理が決め、ここは書き換えの内容だけを作る。
 * - ［BS：捕縛］: 付けるときに相手の武器(と生身)を複数選び、選んだ武器ごとに捕縛を付ける。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { CONDITION_KINDS, getConditionKinds } from "./conditions.mjs";

/** 種類 → 表示名と、書き換える項目・フラグの名前。 */
export const OUTFIT_STATUS_GRANTS = Object.freeze({
    malfunction: { label: "［故障］", field: "system.isMalfunction", param: "isMalfunction" },
    destroy:     { label: "［破壊］", field: "system.isDestroyed", param: "isDestroyed" },
});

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
