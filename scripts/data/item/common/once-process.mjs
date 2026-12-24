/**
 * @fileoverview 「1回だけ行う処理」のデータ(技能・アウトフィットの system.processes)。決まりは rules/once-process.mjs。
 * 用途は _id を「適用される効果」(effects・damageEffects)の effectId に入れて参照する。
 */
import { ONCE_PROCESS_OPTIONS } from "../../../rules/once-process.mjs";

/** @returns {foundry.data.fields.ArrayField} */
export function onceProcessesField() {
  const fields = foundry.data.fields;
  const pick = (key, initial) => new fields.StringField({ initial, blank: initial === "", choices: Object.keys(ONCE_PROCESS_OPTIONS[key]) });
  return new fields.ArrayField(new fields.SchemaField({
    _id:         new fields.StringField({ initial: () => foundry.utils.randomID() }),
    // 空なら設定から作った文(「対象のアウトフィットを［故障］にする」)を出す。いつ行うかを書いてもよい(「シーン終了時に［故障］」)
    name:        new fields.StringField({ initial: "" }),
    kind:        pick("kind", "outfitStatus"),
    target:      pick("target", "target"),
    // ［故障］［破壊］にする
    status:      pick("status", "malfunction"),
    outfits:     pick("outfits", ""),
    // 【AR】・報酬点を増減する / ダメージを与える / そのダメージだけを増減する: 値の式
    resource:    pick("resource", "ar"),
    formula:     new fields.StringField({ initial: "" }),
    // 技能の使用回数を回復する: 選べる技能の絞り込み(選択項目の絞り込みと同じ書き方。空ならすべて)
    skills:      new fields.StringField({ initial: "" }),
    // ダメージを与える: 系統・足すカードの枚数(山札から引く)・軽減、減少できない
    category:    pick("category", "physical"),
    draws:       new fields.NumberField({ initial: 0, integer: true, min: 0 }),
    irreducible: new fields.BooleanField({ initial: false }),
    // そのダメージだけを増減する: 働く系統
    categories:  new fields.SchemaField({
      physical: new fields.BooleanField({ initial: true }),
      mental:   new fields.BooleanField({ initial: true }),
      social:   new fields.BooleanField({ initial: true }),
    }),
    // 行える攻撃の条件(効果のキーの条件と同じ書き方。weapon.flesh==1 など)
    condition:   new fields.StringField({ initial: "" }),
  }), { initial: [] });
}
