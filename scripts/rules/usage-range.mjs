/**
 * @fileoverview 判定・攻撃の射程を段階で延ばす効果(AE `system.usageRange.stepUpTo.<上限の射程>`＝延ばす段階数)。
 *
 * 〈念動手〉「組み合わせた物理攻撃の射程を、1段階延長する（最大で遠）」
 * ＝ system.usageRange.stepUpTo.long[combined.invisible_hand==1;attack.category.physical==1] に 1。
 * 〈狙撃体勢〉「そのメインプロセスであなたが行なう〈射撃〉判定による射程を一段階上昇させ（最大で遠）」・
 * プロジェクトボール「カットの間、精神攻撃の射程に＋1段階する（最大で「射：遠」）」も同じキー。
 * 用途の射程(射程「武器」は使用武器の実射程へ解決済み)に、判定のときの効果を足して見せる(判定のダイアログ・結果カード)。
 */

import { checkContextConditionsMet, effectiveWeaponRange, parseEffectTargetKey } from "../data/item/helpers.mjs";

/** 射程の段階(短い順)。 */
export const RANGE_STEPS = Object.freeze(["close", "short", "middle", "long", "superLong"]);
const RANGE_LABELS = Object.freeze({ close: "至近", short: "近", middle: "中", long: "遠", superLong: "超遠",
  weapon: "武器", none: "なし", explanation: "解説参照" });

/**
 * この判定の射程を延ばす効果。
 * @param {Array<{name?:string, active?:boolean, changes?:Array<{key:string, value:*}>}>} buffs 正規形の効果
 * @param {?object} context 判定の文脈(TnxCheckFlow._checkContext)
 * @returns {Array<{name:string, value:number, max:string}>}
 */
export function usageRangeBonusesOf(buffs, context) {
  const out = [];
  for (const e of (buffs ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      const value = Math.trunc(Number(c?.value));
      if (p?.scope !== "usageRangeStep" || !Number.isFinite(value) || value <= 0) continue;
      if (!checkContextConditionsMet(c.key, e, context ?? {})) continue;
      out.push({ name: e.name ?? "", value, max: p.max });
    }
  }
  return out;
}

/**
 * 用途の射程が「武器」なら、攻撃に使う武器(最初の1つ)の射程(括弧内の射程・段階を反映したもの)にする。
 * 武器が無い・射程が「武器」でなければそのまま。
 * @param {{range:string, rangeMax?:string, rangeOther?:string}} range 用途の射程
 * @param {Array<{system?:{range?:{min?:string, max?:string}}}>} weapons 攻撃に使う武器
 * @returns {{range:string, rangeMax:string, rangeOther?:string}}
 */
export function weaponUsageRange(range, weapons) {
  const w = (weapons ?? []).find(x => x?.system?.range?.min);
  if (range?.range !== "weapon" || !w) return range;
  const { min, max } = effectiveWeaponRange(w.system);
  return { range: min, rangeMax: max || "none", rangeOther: "" };
}

/**
 * 射程を延ばす。段階の射程(至近〜超遠)だけ、上限まで延ばす。もとから上限以上なら変えない。幅のある射程は両端を延ばす。
 * @param {{range:string, rangeMax?:string}} range
 * @param {Array<{value:number, max:string}>} bonuses
 * @returns {{range:string, rangeMax:string}}
 */
export function shiftUsageRange(range, bonuses) {
  const shift = (key) => {
    let i = RANGE_STEPS.indexOf(key);
    if (i < 0) return key;
    for (const b of (bonuses ?? [])) {
      const cap = RANGE_STEPS.indexOf(b.max);
      if (cap < 0 || i >= cap) continue;
      i = Math.min(i + b.value, cap);
    }
    return RANGE_STEPS[i];
  };
  return { range: shift(range?.range), rangeMax: range?.rangeMax && range.rangeMax !== "none" ? shift(range.rangeMax) : "none" };
}

/**
 * 射程の表示(中・至近～遠・その他の文)。射程の無いもの(未設定)は空。
 * @param {{range?:string, rangeMax?:string, rangeOther?:string}} range
 * @returns {string}
 */
export function usageRangeText(range) {
  if (range?.range === "other") return String(range.rangeOther ?? "");
  const min = RANGE_LABELS[range?.range];
  if (!min) return "";
  const max = range?.rangeMax && range.rangeMax !== "none" && range.rangeMax !== range.range ? RANGE_LABELS[range.rangeMax] : "";
  return max ? `${min}～${max}` : min;
}
