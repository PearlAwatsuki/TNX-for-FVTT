/**
 * ダメージチャートの項目を番号で置き換える。
 * 例: 剣龍「受ける肉体ダメージの 17 腰部損傷を［BS：衰弱］を受けるに変更」= damage.replaceEntry.physical.17 = weakness。
 * ゲシュペンスト「この武器を使用した物理攻撃では 19 が［完全死亡］」= 武器の効果 damage.dealtReplaceEntry.physical.19 = dead。
 * 置き換えるのはその項目が付ける状態(inflicts)。負傷そのもの(番号・治療)は残る。
 * 値 none は「無傷 行動に支障なし」(エリミネイター＝負傷そのものを付けない)。
 * キーの条件 [target.wet==0] / [target.wet==1] で、ダメージを受ける対象がウェットでない / ウェットのときだけに
 * 限れる(キルナイン「ウェットには効果がない」)。集めるときは項目に印(@notWet / @wet)を付け、適用で選ぶ。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { parseEffectTargetKey, effectAutoApplies } from "../data/item/helpers.mjs";
import { CONDITION_KINDS, conditionDisplayName } from "./conditions.mjs";

/** 置き換えの値「無傷 行動に支障なし」(負傷そのものを付けない) */
const NO_WOUND = "none";

/**
 * 置き換えが「無傷 行動に支障なし」か(エリミネイター)。
 * @param {?string[]} kinds {@link resolveChartEntryReplacement} の結果
 * @returns {boolean}
 */
export function isNoWoundReplacement(kinds) {
  return Array.isArray(kinds) && kinds.includes(NO_WOUND);
}

/**
 * 効果の一覧から、置き換えのキーを集める(純関数)。同じ項目は先のものを使う。
 * @param {Array<{active?:boolean, changes?:Array<{key:string, value:any}>}>} effects
 * @param {"taken"|"dealt"} side 受ける側 / 攻撃する側
 * @returns {Object<string, string[]>} "<チャート>-<番号>[@notWet|@wet]"(フラグに保存するため「.」を使わない) → 状態のキー
 */
export function gatherChartEntryReplacements(effects, side) {
  const out = {};
  for (const e of (effects ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      if (p?.scope !== "chartEntry" || p.side !== side) continue;
      // none＝「無傷 行動に支障なし」(エリミネイター。負傷を付けない)
      const kinds = String(c.value ?? "").split(",").map(s => s.trim()).filter(k => CONDITION_KINDS[k] || k === NO_WOUND);
      const wet = (p.conditions ?? []).find(cd => cd.path === "target.wet" && cd.op === "==");
      const at = `${p.category}-${p.number}${wet ? (wet.value === 1 ? "@wet" : "@notWet") : ""}`;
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
 * @param {{dealt?:Object<string,string[]>, taken?:Object<string,string[]>, isWet?:boolean}} maps
 *   isWet=ダメージを受ける対象がウェットか(条件付きの置き換えを選ぶ)
 * @returns {?string[]}
 */
export function resolveChartEntryReplacement(category, value, { dealt = {}, taken = {}, isWet = false } = {}) {
  const number = Math.max(0, Math.min(21, Math.trunc(Number(value) || 0)));
  if (!number) return null;
  const at = `${category}-${number}`;
  const pick = (map) => map?.[at] ?? map?.[`${at}@${isWet ? "wet" : "notWet"}`];
  return pick(dealt) ?? pick(taken) ?? null;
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
