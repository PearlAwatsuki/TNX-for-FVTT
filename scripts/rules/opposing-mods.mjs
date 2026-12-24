/**
 * 攻撃する側から、相手のパリーの受け値・ドッジの達成値・対象の防御力を変える修正。
 *
 * 技能・武器の欄(opposingParryGuardBonus / opposingDodgeBonus / targetDefenceBonus)を、攻撃の用途の
 * 解決(rules/usage-skill-sync.mjs)が行に集める。行は攻撃の判定のときに攻撃する側で数値にし
 * (evaluateOpposingMods)、攻撃の記録(attackCheck.opposingMods)に載せる。受け手の側はその数値を読む:
 * パリーの受け値(attack-flow)・ドッジの判定(tnx-check-flow)・ダメージ算出の防御力(damage-flow)。
 */

import { evaluateBonusRows } from "./tnx-formula.mjs";
import { SYSTEM_ID } from "../constants.mjs";

const sum = rows => (rows ?? []).reduce((s, r) => s + (Number(r?.value) || 0), 0);

/**
 * 攻撃の行を攻撃する側で評価する。
 * @param {{opposingParryGuardBonuses?:Array, opposingDodgeBonuses?:Array, targetDefenceBonuses?:Array}} attack
 * @param {Actor} actor 攻撃する側
 * @param {object} result 攻撃の判定の結果
 * @param {?Item} bearer 用途の親(式の @item.self)
 * @param {?object} context この攻撃の文脈(スタイル技能の式の値を変える効果・上書き)
 * @returns {Promise<{parryGuard:Array<{name:string,value:number}>, dodge:Array, defence:Array, vehicleDefence:Array}>}
 */
export async function evaluateOpposingMods(attack, actor, result, bearer = null, context = null) {
    const evaluate = async rows => rows?.length
        ? (await evaluateBonusRows(rows, actor, result, null, null, bearer, { context })).sources.map(({ name, value }) => ({ name, value }))
        : [];
    const defenceRows = attack?.targetDefenceBonuses ?? [];
    return {
        parryGuard: await evaluate(attack?.opposingParryGuardBonuses),
        dodge: await evaluate(attack?.opposingDodgeBonuses),
        defence: await evaluate(defenceRows.filter(r => r.vehicleOnly !== true)),
        vehicleDefence: await evaluate(defenceRows.filter(r => r.vehicleOnly === true)),
    };
}

/**
 * 攻撃の目標値になる対象の制御値に、攻撃する側の修正(system.opposingControl)を加える。結果は最低0。
 * @param {number} control 対象の制御値
 * @param {Array<{value:number}>|undefined} rows 攻撃の記録の opposingMods.control
 * @returns {number}
 */
export function opposingControlValue(control, rows) {
    return Math.max(0, (Number(control) || 0) + sum(rows));
}

/**
 * 相手のパリーの受け値に攻撃の修正を加える。結果は最低0。
 * @param {number} guard パリーの受け値
 * @param {Array<{value:number}>} rows 攻撃の記録の opposingMods.parryGuard
 * @returns {number}
 */
export function opposingParryGuard(guard, rows) {
    return Math.max(0, (Number(guard) || 0) + sum(rows));
}

/**
 * ドッジの判定に加える攻撃の修正行。ドッジ(対象のない対決で手段にドッジを選んだときを含む)だけ。
 * @param {?object} attackFlags 攻撃の記録(attackCheck)
 * @param {?{mode?:string, selectionMode?:string}} reaction リアクションの文脈
 * @returns {Array<{name:string, value:number}>}
 */
export function opposingDodgeSources(attackFlags, reaction) {
    if (!reaction || (reaction.mode !== "dodge" && reaction.selectionMode !== "dodge")) return [];
    return (attackFlags?.opposingMods?.dodge ?? []).map(({ name, value }) => ({ name, value }));
}

/**
 * リアクションした判定をしたキャラクター(判定のカードから。攻撃なら攻撃した人、ほかは判定した人)。
 * @param {?object} message リアクションした判定のカード
 * @returns {?string} キャラクターの uuid
 */
export function reactionOriginUuid(message) {
    if (!message) return null;
    const attacker = message.getFlag?.(SYSTEM_ID, "attackCheck")?.attackerUuid;
    if (attacker) return attacker;
    const actorId = message.getFlag?.(SYSTEM_ID, "checkResult")?.actorId;
    return actorId ? `Actor.${actorId}` : null;
}
