/**
 * @fileoverview 数を数える・値を読む式の参照(2026-12-13 計画 タスク31)。tnx-formula の buildFormulaData が載せる。
 *
 * - `@prepared.key.<識別キー>`: 準備している、その識別キーのアウトフィットの数(連慶・連磁刀・ジョイントシールド 等)
 * - `@prepared.category.<分類>`: 準備している、その大分類／小分類のアウトフィットの数(〈勝負眼〉〈ファッションリーダー〉)
 * - `@part.<部位キー>`: 部位の数(実効・〈アタックアーム〉「部位：片腕」の数)
 * - `@styleSkills.<スタイル識別キー>`: そのスタイルのスタイル技能の数(〈信念の剣〉)
 * - `@wound.<系統>.max`: 受けているもっとも高いダメージ(〈献身〉)。
 *   `@target.wound.*` は対象の(エグゼキューター・オメガブレイド)
 * 準備していないアウトフィット・［破壊］されたアウトフィットは数えない。無いキーは0。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { OUTFIT_TYPES } from "../data/item/outfit-categories.mjs";
import { DAMAGE_CATEGORIES } from "../data/damage-chart.mjs";
import { getConditionKinds, woundChartValue } from "./conditions.mjs";

/** 無いキーを0で返す数の表(式で未所持のキーを読んでも評価できる)。 */
function countTable(entries) {
    const map = new Map(entries);
    // Foundry の参照の解決は `in` で有無を見てから読むので、無いキーも「ある」と答える
    return new Proxy(Object.fromEntries(map), {
        get: (o, k) => (typeof k === "string" ? (map.get(k) ?? 0) : o[k]),
        has: (o, k) => typeof k === "string" || k in o,
    });
}

function tally(keys) {
    const counts = new Map();
    for (const k of keys) if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    return counts;
}

/**
 * 準備しているアウトフィットの数(識別キーごと・分類ごと)。
 * @param {Iterable<Item>} items
 * @returns {{key: object, category: object}}
 */
export function preparedFormulaData(items) {
    const prepared = [...(items ?? [])].filter(i => OUTFIT_TYPES.has(i?.type) && i.system?.isPrepared === true && i.system?.isDestroyed !== true);
    return {
        key: countTable(tally(prepared.map(i => i.system.identificationKey))),
        category: countTable(tally(prepared.flatMap(i => [...new Set([i.system.majorCategory, i.system.minorCategory])]))),
    };
}

/**
 * 部位の数(実効部位スロット)。占有エイリアス(両手持ち 等)は数えない。
 * @param {Array<{key:string, count:number, occupiesOther?:boolean}>} slots
 */
export function partFormulaData(slots) {
    const counts = new Map();
    for (const s of slots ?? []) {
        if (!s?.key || s.occupiesOther) continue;
        counts.set(s.key, (counts.get(s.key) ?? 0) + (Number(s.count) || 0));
    }
    return countTable(counts);
}

/** スタイルごとのスタイル技能の数。 */
export function styleSkillFormulaData(items) {
    return countTable(tally([...(items ?? [])].filter(i => i?.type === "styleSkill").map(i => i.system?.style)));
}

const PREFIX_CATEGORY = { phys: "physical", ment: "mental", soc: "social" };

/**
 * 受けているもっとも高いダメージ(系統ごと)。
 * @param {Iterable<ActiveEffect|object>} effects
 * @returns {Record<string, {max:number}>}
 */
export function woundFormulaData(effects) {
    const out = Object.fromEntries(DAMAGE_CATEGORIES.map(c => [c, { max: 0 }]));
    for (const e of effects ?? []) {
        const value = woundChartValue(e);
        if (!(value > 0)) continue;
        const kind = getConditionKinds(e)[0] ?? "";
        const category = e.flags?.[SYSTEM_ID]?.woundCategory ?? PREFIX_CATEGORY[kind.split("-")[0]];
        if (out[category]) out[category].max = Math.max(out[category].max, value);
    }
    return out;
}
