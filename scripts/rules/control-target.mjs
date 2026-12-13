/**
 * @fileoverview 目標値「制御値」の用途で、対象の制御値を目標値にする(2026-12-13)。
 *
 * ユーザー指示: 「対象としたキャラクターの制御値を目標値とする判定は攻撃に限らないはずです」。
 * 攻撃(命中の確定で対象ごとに制御値を読む)と対決(相手の達成値と比べる)以外の用途で、対象が1体のとき、
 * カードを出した時点で、出したスートの能力値の対象の制御値を目標値にする。
 */
import { isAttackType } from "./usage-types.mjs";
import { isOpposedConfrontation } from "./confrontation.mjs";

/**
 * 判定の目標値になる制御値(対象の、その能力値の制御値)。
 * @param {Actor} actor 目標値になる制御値を持つキャラクター
 * @param {string} ability 判定のスートの能力値
 * @returns {number}
 */
export function controlTargetValue(actor, ability) {
    return Number(actor?.system?.[ability]?.totalControl) || 0;
}

/**
 * 目標値「制御値」が、対象の制御値に決まる用途の、その対象。攻撃と対決の用途は除く。対象が1体のときだけ決まる。
 * @param {object} usage
 * @param {Array<{uuid:string, name:string}>} targetRefs 判定の対象
 * @returns {{uuid:string, name:string}|null}
 */
export function controlTargetRef(usage, targetRefs) {
    if (usage?.targetValue !== "control" || isAttackType(usage.type) || isOpposedConfrontation(usage.confrontation)) return null;
    return (targetRefs ?? []).length === 1 ? targetRefs[0] : null;
}
