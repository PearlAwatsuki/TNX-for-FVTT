/**
 * @fileoverview 判定のカードのスートを変える効果(AE `check.suitChange`)の出どころ。
 *
 * 効果を持つアイテムに使用回数の制限があれば、スートを変えるのはそのアイテムを使うことになる:
 * 残りがあるときだけ変えられ、実際に変えたときにそのアイテムの使用回数を1消費する
 * (フォーリングスター「判定したカードを任意のスートに変更する。1アクトに1回使用可能」)。
 * 制限の無いアイテム・キャラクターの効果は、今までどおり何度でも変えられ、何も消費しない。
 */

import { collectActorEffectBuffs, parseEffectTargetKey } from "../data/item/helpers.mjs";
import { usesRemainingOf } from "../data/item/uses.mjs";

/**
 * スートを変えられるか、変えたときにどのアイテムの使用回数を消費するか。
 * 制限の無い出どころがあればそれを使う(何も消費しない)。
 * @param {Array<{active?:boolean, changes?:Array<{key:string}>, bearer?:object}>} buffs 正規形の効果
 * @returns {{consumeItemId: string|null}|null} 変えられなければ null
 */
export function suitChangeSourceOf(buffs) {
  let limited = null;
  for (const e of (buffs ?? [])) {
    if (e?.active === false) continue;
    if (!(e?.changes ?? []).some(c => parseEffectTargetKey(c?.key)?.scope === "suitChange")) continue;
    const remaining = e.bearer?.documentName === "Item" ? usesRemainingOf(e.bearer.system) : null;
    if (!remaining) return { consumeItemId: null };
    if (remaining.remaining > 0 && !limited) limited = { consumeItemId: e.bearer.id };
  }
  return limited;
}

/**
 * キャラクターの効果から、スートを変える効果の出どころを求める。
 * @param {Actor} actor
 * @returns {{consumeItemId: string|null}|null}
 */
export function actorSuitChangeSource(actor) {
  return actor ? suitChangeSourceOf(collectActorEffectBuffs(actor)) : null;
}
