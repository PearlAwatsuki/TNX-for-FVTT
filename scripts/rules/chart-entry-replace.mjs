/**
 * ダメージチャートの項目を番号で置き換える(案10・2026-12-14)。
 * 例: 剣龍「受ける肉体ダメージの 17 腰部損傷を［BS：衰弱］を受けるに変更」= damage.replaceEntry.physical.17 = weakness。
 * ゲシュペンスト「この武器を使用した物理攻撃では 19 が［完全死亡］」= 武器の効果 damage.dealtReplaceEntry.physical.19 = dead。
 * 置き換えるのはその項目が付ける状態(inflicts)。負傷そのもの(番号・治療)は残る。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { parseEffectTargetKey, effectAutoApplies } from "../data/item/helpers.mjs";
import { CONDITION_KINDS, conditionDisplayName } from "./conditions.mjs";

/**
 * 効果の一覧から、置き換えのキーを集める(純関数)。同じ項目は先のものを使う。
 * @param {Array<{active?:boolean, changes?:Array<{key:string, value:any}>}>} effects
 * @param {"taken"|"dealt"} side 受ける側 / 攻撃する側
 * @returns {Object<string, string[]>} "<チャート>-<番号>"(フラグに保存するため「.」を使わない) → 状態のキー
 */
export function gatherChartEntryReplacements(effects, side) {
  const out = {};
  for (const e of (effects ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      if (p?.scope !== "chartEntry" || p.side !== side) continue;
      const kinds = String(c.value ?? "").split(",").map(s => s.trim()).filter(k => CONDITION_KINDS[k]);
      const at = `${p.category}-${p.number}`;
      if (kinds.length && !out[at]) out[at] = kinds;
    }
  }
  return out;
}

/**
 * 攻撃に使った武器(と準備したオプション)の効果のうち、置き換えを読むもの。
 * 無効の効果と、使ったときに付ける元の効果(自動適用オフ)は読まない(付けた後のコピーを読む)。
 * @param {Iterable<{effects?:Iterable<object>}>} items
 * @returns {object[]}
 */
export function weaponChartEntryEffects(items) {
  return [...(items ?? [])].flatMap(w => Array.from(w?.effects ?? []).filter(e => !e.disabled && effectAutoApplies(e)));
}

/**
 * そのダメージで当たる項目に置き換えがあれば、置き換えた後の状態のキーを返す(純関数)。攻撃する側を先に見る。
 * @param {string} category チャート
 * @param {number} value ダメージの値(21 を超えれば 21 の項目)
 * @param {{dealt?:Object<string,string[]>, taken?:Object<string,string[]>}} maps
 * @returns {?string[]}
 */
export function resolveChartEntryReplacement(category, value, { dealt = {}, taken = {} } = {}) {
  const number = Math.max(0, Math.min(21, Math.trunc(Number(value) || 0)));
  if (!number) return null;
  const at = `${category}-${number}`;
  return dealt?.[at] ?? taken?.[at] ?? null;
}

/**
 * 置き換えた状態の付与データ(buildInflictedEffectsData と同じ形)。
 * @param {string[]} kinds
 * @param {{hidden?:boolean}} [opts]
 * @returns {Array<object>}
 */
export function buildReplacedEntryEffectsData(kinds, { hidden = true } = {}) {
  return (kinds ?? []).filter(k => CONDITION_KINDS[k]).map(k => ({
    name:     conditionDisplayName(k),
    img:      CONDITION_KINDS[k].img ?? "icons/svg/aura.svg",
    statuses: [k],
    flags:    { [SYSTEM_ID]: { conditionKind: k, hideFromList: hidden } },
  }));
}
