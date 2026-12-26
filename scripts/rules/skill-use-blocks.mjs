/**
 * @fileoverview キャラクターの効果と、持っている技能・アイテムの効果から、使えない技能と報酬点を集める。
 *
 * 効果の「使用不可にする技能」(flags.blockedSkills)には、識別キー(末尾 * で始まりが同じもの)のほか、技能の絞り込み
 * (選択の欄の絞り込みと同じ書き方。「.」を含むもの)を書ける: 〈成駒〉「クグツのスタイル技能を使用できなくなる」＝style.kugutsu、
 * 〈多重人格〉「コモン以外のスタイル技能」＝style;!style.common、2MP「［ダメージ軽減技能］」＝unique.damageReduction。
 * 絞り込みは、持っている技能のうち当たるものの識別キーに直す。
 */
import { gatherConditionalUseBlocks } from "../data/item/helpers.mjs";
import { gatherEffectUseBlocks } from "./conditions.mjs";
import { skillMatchesFilter } from "./item-choices.mjs";

/**
 * @param {?Actor} actor
 * @param {{skillKeys?:?string[], skillsCanChange?:boolean}} [options] 判定の組み合わせ(gatherConditionalUseBlocks)
 * @returns {Array<{name:string, skills:string[], bounty:boolean}>} skills は識別キー(gatherSkillUseWarnings に渡す形)
 */
export function skillUseBlocks(actor, options = {}) {
    const keysOf = entry => (!entry.includes(".") ? [entry]
        : [...(actor?.items ?? [])].filter(i => skillMatchesFilter(i, entry)).map(i => i.system?.identificationKey).filter(Boolean));
    return [...gatherEffectUseBlocks(actor?.effects), ...gatherConditionalUseBlocks(actor, options)]
        .map(b => ({ ...b, skills: b.skills.flatMap(keysOf) }));
}
