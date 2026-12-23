/**
 * @fileoverview ヴィークル操縦移動の純ロジック(Foundry 非依存・テスト対象)。
 * 正本: Outfits.md「ヴィークル操縦移動」・Combat_Flow.md。
 *
 * 操縦中はメジャーアクションでも移動でき、対応する〈操縦〉で判定する。
 * その達成値÷10(切り捨て)段階の移動が可能(端数切り捨て)。
 */

import { parseEffectTargetKey } from "../data/item/helpers.mjs";

/**
 * 達成値から移動段階数を求める(達成値÷10・切り捨て)。
 * 0 以下・非数は 0(移動なし。ファンブル/スート不一致は達成値 0 として渡す)。
 * @param {number} achievement 操縦判定の達成値
 * @returns {number} 移動できる段階数
 */
export function movementStagesFromAchievement(achievement) {
  const n = Number(achievement);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n / 10);
}

/**
 * 移動の距離に足す段階(AE `system.movement.stagesUpTo.<上限>`＝足す段階数)を効果から集める。
 * Bウィドウ「移動を行なう直前に使用することで、直後に行なう移動の距離に＋1段階する（最大で3段階分の移動まで）」
 * ＝ system.movement.stagesUpTo.3 に 1 を、次の判定まで効く効果として自分に付ける。
 * @param {Array<{name?:string, active?:boolean, changes?:Array<{key:string, value:*}>}>} buffs 正規形の効果
 * @returns {Array<{name:string, value:number, max:number}>}
 */
export function movementStageBonusesOf(buffs) {
  const out = [];
  for (const e of (buffs ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      const value = Number(c?.value);
      if (p?.scope !== "movementStages" || !Number.isFinite(value) || value === 0) continue;
      out.push({ name: e.name ?? "", value, max: p.max });
    }
  }
  return out;
}

/**
 * 移動の段階数に、足す段階を上限まで足す。もとから上限以上なら足さない。0段階(移動失敗)には足さない。
 * @param {number} stages もとの段階数
 * @param {Array<{value:number, max:number}>} bonuses movementStageBonusesOf の結果
 * @returns {number}
 */
export function applyMovementStageBonus(stages, bonuses) {
  let n = Number(stages) || 0;
  if (n <= 0) return 0;
  for (const b of (bonuses ?? [])) {
    if (n >= b.max) continue;
    n = Math.max(0, Math.min(n + b.value, b.max));
  }
  return n;
}
