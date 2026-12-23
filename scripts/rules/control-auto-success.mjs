/**
 * @fileoverview 制御判定に自動成功する効果(AE `system.controlCheck.autoSuccess.<能力値>`)と、自動的に失敗する効果
 * (`system.controlCheck.autoFail.<能力値>`。クロックアッパー・〈乱気〉・〈フォールンエンジェル〉)の出どころ。
 *
 * ブラックシープ「シーンの間、【感情】の制御判定に自動成功する。ただし、この効果を受けるたびに［BS：衰弱］を受ける」
 * ＝ flags.autoSuccessStatus に、自動成功のたびに自分が受ける BS の種別を書く。
 * スタミナシード・ハードパッション(次の制御判定だけ)は、次の判定まで効く効果として付ける。
 * ギガントバトル(巨人血の効果中、肉体・精神ダメージによる制御判定)は条件 effect.giant_blood・control.fromDamage で絞る。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { checkContextConditionsMet, gatherDamageHandlingRows, parseEffectTargetKey } from "../data/item/helpers.mjs";

/**
 * この能力値の制御判定に自動成功させる効果。
 * @param {Array<{name?:string, active?:boolean, flags?:object, changes?:Array<{key:string}>, bearer?:object}>} buffs 正規形の効果
 * @param {string} ability 能力値(reason/passion/life/mundane)
 * @param {?object} context 判定の文脈(TnxCheckFlow._checkContext)
 * @returns {Array<{name:string, status:string}>} status＝自動成功のたびに受ける BS の種別(無ければ "")
 */
export function controlAutoSuccessSources(buffs, ability, context) {
  const out = [];
  for (const e of (buffs ?? [])) {
    if (e?.active === false) continue;
    const hit = (e?.changes ?? []).some(c => {
      const p = parseEffectTargetKey(c?.key);
      return p?.scope === "controlAutoSuccess" && p.ability === ability && checkContextConditionsMet(c.key, e, context ?? {});
    });
    if (hit) out.push({ name: e.name ?? "", status: String(e.flags?.[SYSTEM_ID]?.autoSuccessStatus ?? "") });
  }
  return out;
}

/**
 * この能力値の制御判定に自動的に失敗させる効果。
 * @param {Array<object>} buffs 正規形の効果
 * @param {string} ability 能力値(reason/passion/life/mundane)
 * @param {?object} context 判定の文脈(TnxCheckFlow._checkContext)
 * @returns {Array<{name:string}>}
 */
export function controlAutoFailSources(buffs, ability, context) {
  return gatherDamageHandlingRows(buffs, "controlAutoFail", context).filter(r => r.ability === ability).map(r => ({ name: r.name }));
}
