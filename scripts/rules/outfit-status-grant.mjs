/**
 * @fileoverview 効果で、アウトフィットを［故障］／［破壊］にする。捕縛で、相手の武器を複数選ぶ。
 *
 * - ［故障］／［破壊］: 効果のキー `<分類・識別キー>.isMalfunction` / `isDestroyed`(オン)で書く。
 *   付けるとき、効果としては残さず、アウトフィットの［故障］／［破壊］のフラグを入れる。状態はフラグだけが持つので、
 *   修理・アクト終了・シートの切り替えは、フラグを消すだけで直る(残っている効果のオンの行は効かない・turnsOutfitStatusOn)。
 *   `malfunctionAtEnd` / `destroyedAtEnd` は、付けた効果が終わるときにフラグを入れる。
 *   自分に付ける効果は、キーに当てはまるものすべて。相手に付けるときは、当てはまるものから付ける人が複数選ぶ
 *   (どれを選んでよいかの制限はその場の判断に任せる)。
 * - ［BS：捕縛］: 付けるときに相手の武器(と生身)を複数選び、選んだ武器ごとに捕縛を付ける。
 *
 * rules 側は、行の読み分け・当てはまるアウトフィット・書き換えの内容だけを決める。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { CONDITION_KINDS, getConditionKinds } from "./conditions.mjs";
import { TNX_BOUNDARIES, planEffectExpiry, planItemGrantExpiry } from "./time-boundary.mjs";
import { isOutfitItem, isOutfitServiceImmune, itemChangeTargets, itemMeetsLandingConditions, parseBooleanFlagValue, parseEffectTargetKey } from "../data/item/helpers.mjs";

/** 種類 → 表示名と、書き換える項目・効果のパラメータ。 */
export const OUTFIT_STATUS_GRANTS = Object.freeze({
    malfunction: { label: "［故障］", field: "system.isMalfunction", param: "isMalfunction", atEndParam: "malfunctionAtEnd" },
    destroy:     { label: "［破壊］", field: "system.isDestroyed", param: "isDestroyed", atEndParam: "destroyedAtEnd" },
});

/** 効果のパラメータ → 種類と、効果が終わるときの行か */
const STATUS_PARAMS = new Map(Object.entries(OUTFIT_STATUS_GRANTS).flatMap(([kind, d]) => [
    [d.param, { kind, atEnd: false }], [d.atEndParam, { kind, atEnd: true }],
]));

/**
 * 効果の行を、アウトフィットを［故障］／［破壊］にする行と、ほかの行に分ける。値がオフの行(「［故障］しない」)は、
 * 効いている間だけ印を打ち消すふつうの効果なので、ほかの行に残す。
 * @param {Array<object>} changes
 * @returns {{marks:Array<{kind:string, atEnd:boolean, parsed:object}>, rest:Array<object>}}
 */
export function splitOutfitStatusChanges(changes) {
    const marks = [];
    const rest = [];
    for (const change of (changes ?? [])) {
        const parsed = parseEffectTargetKey(change?.key);
        const def = ["self", "skill", "category"].includes(parsed?.scope) ? STATUS_PARAMS.get(parsed.path) : null;
        if (def && parseBooleanFlagValue(change.value) === true) marks.push({ ...def, parsed });
        else rest.push(change);
    }
    return { marks, rest };
}

/**
 * ［故障］／［破壊］の行のどれかに当てはまるアウトフィット。故障・破壊しないもの(サービス)は出さない。
 * 素のキー(system.isMalfunction)の行は、どのアウトフィットにも当てはまる。
 * @param {Iterable<object>} items 付ける先のアイテム
 * @param {Array<{parsed:object}>} marks
 * @param {{sourceItem?:?object, usedIds?:string[]}} [context] 効果を持つアイテム・攻撃に使った武器(キーの条件)
 * @returns {Array<object>}
 */
export function outfitStatusTargets(items, marks, context = {}) {
    return [...(items ?? [])].filter(i => isOutfitItem(i) && !isOutfitServiceImmune(i.system)
        && (marks ?? []).some(({ parsed }) => (parsed.scope === "self" || itemChangeTargets({ ...parsed, path: "isMalfunction" }, i))
            && itemMeetsLandingConditions(i, parsed.conditions, context)));
}

/**
 * 効果が終わるときに［故障］／［破壊］にするアウトフィットを、id で指す行にする(付けた効果に残す)。
 * @param {string} kind "malfunction" | "destroy"
 * @param {string[]} itemIds
 * @returns {Array<{key:string, type:string, value:string}>}
 */
export function outfitStatusAtEndRows(kind, itemIds) {
    const def = OUTFIT_STATUS_GRANTS[kind];
    return def ? (itemIds ?? []).map(id => ({ key: `item.#${id}.system.${def.atEndParam}`, type: "override", value: "true" })) : [];
}

/**
 * 終わる効果の「終わるときに［故障］／［破壊］」の行から、アウトフィットの書き換えを組む。キャラクターに付いた効果は
 * id で指す行、アウトフィットに付いた効果は素のキーの行(そのアウトフィット自身)を読む。
 * 無効の効果と、もう持っていないアウトフィットは数えない。
 * @param {Iterable<object>} effects 終わる効果
 * @param {Iterable<object>} items
 * @returns {Array<object>} updateEmbeddedDocuments 用
 */
export function outfitStatusUpdatesOnEnd(effects, items) {
    const patches = new Map();
    const owned = new Set([...(items ?? [])].map(i => i.id));
    for (const effect of (effects ?? [])) {
        if (effect?.disabled === true) continue;
        for (const { kind, atEnd, parsed } of splitOutfitStatusChanges(effect?.system?.changes ?? effect?.changes).marks) {
            const id = parsed.scope === "self" ? (effect.parent?.documentName === "Item" ? effect.parent.id : "")
                : String(parsed.selector ?? "").startsWith("#") ? parsed.selector.slice(1) : "";
            if (!atEnd || !owned.has(id)) continue;
            patches.set(id, { ...(patches.get(id) ?? { _id: id }), [OUTFIT_STATUS_GRANTS[kind].field]: true });
        }
    }
    return [...patches.values()];
}

/**
 * 時間の区切りで終わる効果による書き換え。アクト終了は故障・破壊を解除する区切りなので、書き換えない。
 * アウトフィットに付いた効果も見る。
 * @param {Array<object>} effects キャラクターに付いている効果
 * @param {Iterable<object>} items
 * @param {string} boundary TNX_BOUNDARIES の値
 * @returns {Array<object>}
 */
export function planOutfitStatusAtEnd(effects, items, boundary) {
    if (boundary === TNX_BOUNDARIES.actEnd) return [];
    const owned = [...(items ?? [])];
    const ending = new Set(planEffectExpiry(effects, boundary));
    const onItems = planItemGrantExpiry(owned, boundary).flatMap(({ itemId, effectIds }) =>
        [...owned.find(i => i.id === itemId).effects].filter(e => effectIds.includes(e.id)));
    return outfitStatusUpdatesOnEnd([...(effects ?? []).filter(e => ending.has(e.id)), ...onItems], owned);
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
