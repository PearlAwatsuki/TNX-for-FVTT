/**
 * @fileoverview 判定の種類(2026-12-13 計画 タスク28)。
 *
 * ルールにある判定の名前だけ: 正体を看破する判定・正体を隠す判定・住宅オプションを解除する判定。
 * 用途の判定の設定と RL の判定要求で選ぶ。購入の判定は用途の種類(購入)で分かるので選ばない
 * (達成値への修正は用途の種類のキー check.purchase)。
 * - system.check.kind.<種類>: その種類の判定の達成値に足す
 * - system.control.<種類>: その種類の判定で、自分の制御値が目標値になるときに足す
 */

import { collectActorEffectBuffs, gatherControlKindSources } from "../data/item/helpers.mjs";
import { createEffectBonusEvaluator } from "./tnx-formula.mjs";
import { isAttackType } from "./usage-types.mjs";
import { isOpposedConfrontation } from "./confrontation.mjs";

export const CHECK_KINDS = Object.freeze({
    unmask:        "正体を看破する判定",
    disguise:      "正体を隠す判定",
    housingOption: "住宅オプションを解除する判定",
});

/**
 * 用途の判定の種類。購入の用途は種類を持たない(用途の種類で分かる)。
 * @param {object} usage
 * @returns {string|null}
 */
export function usageCheckKind(usage) {
    if (!usage || usage.type === "purchase") return null;
    return Object.hasOwn(CHECK_KINDS, usage.checkKind ?? "") ? usage.checkKind : null;
}

/**
 * 判定の目標値になる制御値。対象の能力値の制御値に、その種類の判定への加算(system.control.<種類>)を足す。
 * @param {Actor} actor 目標値になる制御値を持つキャラクター
 * @param {string} ability 判定のスートの能力値
 * @param {string|null} kind 判定の種類
 * @returns {{value:number, sources:Array<{name:string, value:number}>}}
 */
export function controlTargetValue(actor, ability, kind) {
    const base = Number(actor?.system?.[ability]?.totalControl) || 0;
    const sources = kind && actor ? gatherControlKindSources(collectActorEffectBuffs(actor), kind, createEffectBonusEvaluator(actor)) : [];
    return { value: base + sources.reduce((s, r) => s + (Number(r.value) || 0), 0), sources };
}

/**
 * 目標値「制御値」が、対象の制御値に決まる用途の、その対象。攻撃(命中の確定で対象ごとに制御値を読む)と
 * 対決(相手の達成値と比べる)の用途は除く。対象が1体のときだけ決まる(目標値は1つ)。
 * @param {object} usage
 * @param {Array<{uuid:string, name:string}>} targetRefs 判定の対象
 * @returns {{uuid:string, name:string}|null}
 */
export function controlTargetRef(usage, targetRefs) {
    if (usage?.targetValue !== "control" || isAttackType(usage.type) || isOpposedConfrontation(usage.confrontation)) return null;
    return (targetRefs ?? []).length === 1 ? targetRefs[0] : null;
}
