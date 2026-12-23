/**
 * @fileoverview 「組み合わせた1回に働く効果」のデータ(スタイル技能の system.combinedRules)。決まりは rules/combined-rules.mjs。
 */
import { COMBINED_RULE_OPTIONS } from "../../../rules/combined-rules.mjs";

/** @returns {foundry.data.fields.ArrayField} */
export function combinedRulesField() {
  const fields = foundry.data.fields;
  const text = () => new fields.StringField({ initial: "" });
  const pick = (key, initial) => new fields.StringField({ initial, blank: initial === "", choices: Object.keys(COMBINED_RULE_OPTIONS[key]) });
  return new fields.ArrayField(new fields.SchemaField({
    _id:        new fields.StringField({ initial: () => foundry.utils.randomID() }),
    kind:       pick("kind", "noReductionSkill"),
    // 働くダメージ・攻撃の系統
    categories: new fields.SchemaField({
      physical: new fields.BooleanField({ initial: true }),
      mental:   new fields.BooleanField({ initial: true }),
      social:   new fields.BooleanField({ initial: true }),
    }),
    skill:      text(),               // 相手の技能の識別キー
    formula:    text(),
    cardValue:  new fields.StringField({ initial: "A", choices: COMBINED_RULE_OPTIONS.cardValue.map(o => o.value) }),
    range:      pick("range", "long"), // 延ばせる上限の射程
    // 与える状態を変える: 元の状態・変え方・与える状態・神業にも働くか
    from:       text(),
    to:         text(),
    mode:       pick("mode", "replace"),
    miracle:    pick("miracle", ""),
    choice:     text(),               // 選択項目のキー
    condition:  text(),               // 効果のキーの条件と同じ書き方
  }), { initial: [] });
}
