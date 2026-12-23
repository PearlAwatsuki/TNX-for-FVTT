/**
 * @fileoverview 判定のカードのスートを変える効果(AE `check.suitChange`)。
 *
 * 使用回数のあるアウトフィット(オペトランク・奇跡の生還)は、宣言の用途で「次の判定まで」の効果を自分に付け、
 * その効果でスートを変える。使用回数は宣言したときに消費するので、ここでは見ない。
 * `check.suitChange.previous`(フォーリングスター)は、これから行う判定ではなく、宣言した時点で直前の判定を
 * 選んだスートで出し直す(flow/suit-replay.mjs)。
 */

import { checkContextConditionsMet, collectActorEffectBuffs, parseEffectTargetKey } from "../data/item/helpers.mjs";

/**
 * この判定でスートを変えられるか。
 * 行の条件はこの判定の文脈で読む(オペトランク＝〈スーパードクター〉を組み合わせた判定)。
 * `check.suitChange.control` は制御判定でだけ、ふつうの `check.suitChange` は制御判定以外でだけ使える。
 * @param {Array<{active?:boolean, changes?:Array<{key:string}>}>} buffs 正規形の効果
 * @param {{context?:?object, control?:boolean}} [options] context＝判定の文脈、control＝制御判定か
 * @returns {boolean}
 */
export function canChangeSuit(buffs, { context = null, control = false } = {}) {
  const applies = (c, e) => {
    const parsed = parseEffectTargetKey(c?.key);
    if (parsed?.scope !== "suitChange" || parsed.previous || !!parsed.control !== !!control) return false;
    return checkContextConditionsMet(c.key, e, context);
  };
  return (buffs ?? []).some(e => e?.active !== false && (e?.changes ?? []).some(c => applies(c, e)));
}

/**
 * 直前の判定のスートを変える行(check.suitChange.previous)を持つか。
 * @param {?Array<{key:string}>} changes 効果の行
 * @returns {boolean}
 */
export function changesPreviousSuit(changes) {
  return (changes ?? []).some(c => parseEffectTargetKey(c?.key)?.previous === true);
}

/**
 * キャラクターの効果で、この判定のスートを変えられるか。
 * @param {Actor} actor
 * @param {{context?:?object, control?:boolean}} [options]
 * @returns {boolean}
 */
export function actorCanChangeSuit(actor, options = {}) {
  return actor ? canChangeSuit(collectActorEffectBuffs(actor), options) : false;
}
