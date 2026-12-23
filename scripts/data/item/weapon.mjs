/**
 * @fileoverview WeaponDataModel - 武器 Item の DataModel
 *
 * 使用 template: base + outfitBase + extensible + usage
 * 固有フィールド: attack / guardValue / range / attackArea / isLaser /
 *               isFullAuto / FAValue / ammo / identificationKey
 *
 * - 消費アイテムの概念は outfitBase の isConsumption / quantity が持つ。
 * - attackArea(攻撃範囲): 設定時、判定アイテムで武器攻撃の用途を設定する際に
 *   範囲を上書きできる(none = 上書きしない)。
 * - range(射程、略号「射」)は最低/最大の {min, max} 構造。
 *   最低射程が「なし」のとき最長射程は非表示(単点でも範囲でもない「射程なし」)。
 *   最低射程が値のとき最長射程が「なし」なら単点表記、値があれば「近～超遠」形式。
 *   最長射程の選択肢から「至近」を除く(最低射程でのみ意味を持つため)。
 * - guardValue は受け値(略号「受」)。パリィ失敗時にダメージから引かれる値。
 *   「なし / 数値」の {mode,value} 構造。
 * - isFullAuto: フルオート射撃可能。FAValue が FAn の n。**FA 値の自動加算はしない**——
 *   ダメージに乗せたいときは用途のダメージボーナス式で @item.<識別キー>.system.FAValueTotal を手動参照。
 * - ammo(残弾): 弾数のカウンター。**使用回数(uses)とは別の資源**であり、両立する
 *  ——「武器を使用して攻撃する」で減る弾数と、「アウトフィットを使用する」
 *   で減る使用回数はルール上まったく別の行為のため、1つの武器が両方の制限を同時に持ちうる。
 *   両者の共存を考慮し、残弾を使用回数に含めない。
 *   形は uses と揃える({isLimit, max, spent}・残弾 = max − spent)。
 *   同型にして消費・回復(リロード=負値消費)を uses と同じ経路で処理する。
 *   自動給弾の武器は isLimit=false(残弾を管理しない)で表す。
 */

import { SystemDataModel } from "../abstract.mjs";
import { BaseTemplate } from "./common/base.mjs";
import { OutfitBaseTemplate } from "./common/outfit-base.mjs";
import { UsageTemplate } from "./common/usage.mjs";
import { ExtensibleTemplate } from "./common/extensible.mjs";
import { attackField, modeValueField } from "./helpers.mjs";

/**
 * 武器の射程の選択肢。
 * @type {Readonly<Record<string, string>>}
 */
export const WEAPON_RANGES = Object.freeze({
  close:     "至近",
  short:     "近",
  middle:    "中",
  long:      "遠",
  superLong: "超遠",
});

/**
 * 最低射程の選択肢(WEAPON_RANGES に「なし」を加えたもの)。
 * @type {Readonly<Record<string, string>>}
 */
export const WEAPON_RANGE_MIN_OPTIONS = Object.freeze({
  reference: "解説参照",
  none:      "なし",
  close:     "至近",
  short:     "近",
  middle:    "中",
  long:      "遠",
  superLong: "超遠",
});

/**
 * 最長射程の選択肢(「なし」+ 近/中/遠/超遠。至近を除く)。
 * @type {Readonly<Record<string, string>>}
 */
export const WEAPON_RANGE_MAX_OPTIONS = Object.freeze({
  reference: "解説参照",
  none:      "なし",
  short:     "近",
  middle:    "中",
  long:      "遠",
  superLong: "超遠",
});

/**
 * 攻撃範囲の選択肢。
 * none(-)は「判定の用途で範囲を上書きしない」を表す。
 * @type {Readonly<Record<string, string>>}
 */
export const WEAPON_ATTACK_AREAS = Object.freeze({
  reference: "解説参照",
  none:        "-",
  area:        "範囲",
  areaSelect:  "範囲（選択）",
  scene:       "シーン",
  sceneSelect: "シーン（選択）",
});

export class WeaponDataModel extends SystemDataModel.mixin(
  BaseTemplate, OutfitBaseTemplate, ExtensibleTemplate, UsageTemplate
) {
  /** @override */
  static defineSchema() {
    const fields = foundry.data.fields;
    return {
      ...super.defineSchema(),
      attack:     attackField(),
      guardValue: modeValueField(["none", "value"]),
      range: new fields.SchemaField({
        min: new fields.StringField({
          required: true, blank: false, initial: "none",
          choices: WEAPON_RANGE_MIN_OPTIONS,
        }),
        max: new fields.StringField({
          required: true, blank: false, initial: "none",
          choices: WEAPON_RANGE_MAX_OPTIONS,
        }),
      }),
      // 攻撃に使うたびに使用回数を消費する(「この武器は1アクトに3回使用可能」の龍咆など)。使用回数が攻撃と
      // 別の使い方の回数(弾倉交換・深化効果の用途など)の武器はオフ。消費は flow/usage-consumption.mjs withAttackWeaponUses
      consumeUsesOnAttack: new fields.BooleanField({ initial: false }),
      attackArea: new fields.StringField({
        required: true,
        blank: false,
        initial: "none",
        choices: WEAPON_ATTACK_AREAS,
      }),
      isLaser:     new fields.BooleanField({ initial: false }),
      isFullAuto:  new fields.BooleanField({ initial: false }),
      // スタン可能: この武器でスタン攻撃を宣言できる(物理攻撃の能力ゲート)。
      // 攻撃に使う武器のいずれかが true なら、判定ダイアログに「スタン攻撃として実行」チェックが出る。
      // 用途の canStun(スタイル技能の効果によるスタン付与)・生身(武器なし)も可否に含める。
      canStun:     new fields.BooleanField({ initial: false }),
      FAValue:     new fields.NumberField({ initial: 0 }),
      // 残弾(射撃武器・搭載兵器): 使用回数と同型のカウンター。
      //   isLimit = 残弾を管理する(オフ=自動給弾・弾数無制限)
      //   max     = 装弾数 / spent = 撃った数 / 残弾 = max − spent
      // 消費・回復(リロード=負値消費)は用途の消費設定からのみ発生する(自動消費はしない)。
      ammo: new fields.SchemaField({
        isLimit: new fields.BooleanField({ initial: false }),
        max:     new fields.NumberField({ initial: 0, min: 0, integer: true }),
        maxTotal: new fields.NumberField({ required: false, nullable: true }),
        spent:   new fields.NumberField({ initial: 0, min: 0, integer: true }),
      }),
      // 生身変更装備: 生身(武器)のデータ——攻撃力と受け値——を
      // 書き換える装備。書き換え結果は「生身」として扱われ、生身は単一のため複数準備でも
      // 〈二刀流〉等で相互に合算参照できない(正本 Outfits.md「全身義体・生身変更装備による生身の変更」)。
      // 戦闘タブの書き換え元候補(攻撃用/パリー用で別選択可)の抽出に使う。
      isFleshChange: new fields.BooleanField({ initial: false }),
      // この武器による攻撃を“生身”によるものとして扱う(ジャイロボーラー)。条件 weapon.flesh が当てはまる
      attackAsFlesh: new fields.BooleanField({ initial: false }),
      identificationKey: new fields.StringField({ initial: "" }),
      // 判定修正・ダメージ修正: この武器が用途の使用武器のとき、用途の修正行として加わる
      // (rules/usage-skill-sync.mjs resolveUsageSettings)。判定修正は攻撃の判定に(パリーの判定には
      // checkBonusSelfParry の武器だけ)、ダメージ修正は攻撃だけに乗る。技能の欄と同じ名前・同じ形。
      // 武器のダメージは物理攻撃なので適用系統は持たない
      checkBonusSelf: new fields.StringField({ initial: "" }),
      checkBonusSelfStackable: new fields.BooleanField({ initial: false }),
      checkBonusSelfParry: new fields.BooleanField({ initial: false }),
      // 条件: 効果のキーの [ ] の中と同じ書き方(ナイトフォースE／NM＝attack.fullAuto==1)。判定・ダメージの文脈で
      // 確かめ、当てはまらなければ乗らない(rules/tnx-formula.mjs evaluateBonusRows の when)
      checkBonusSelfWhen: new fields.StringField({ initial: "" }),
      damageBonusSelf: new fields.StringField({ initial: "" }),
      damageBonusSelfStackable: new fields.BooleanField({ initial: false }),
      damageBonusSelfWhen: new fields.StringField({ initial: "" }),
      damageBonusSelfCondition: new fields.SchemaField({
        kind: new fields.StringField({ initial: "none" }),
        mode: new fields.StringField({ initial: "exclude" }),
        key: new fields.StringField({ initial: "" }),
      }),
      // 攻撃の相手への修正: この武器が攻撃に参加したとき、相手のパリーの受け値・ドッジの達成値・
      // 対象の防御力に加える(rules/opposing-mods.mjs)。防御力はヴィークルの防御力だけにもできる
      opposingParryGuardBonus: new fields.StringField({ initial: "" }),
      opposingDodgeBonus: new fields.StringField({ initial: "" }),
      targetDefenceBonus: new fields.StringField({ initial: "" }),
      targetDefenceVehicleOnly: new fields.BooleanField({ initial: false }),
    };
  }

  /** @override — 旧フォーマットからの移行 */
  static migrateData(source) {
    if (typeof source.guardValue === "number") {
      const n = source.guardValue;
      source.guardValue = n === 0 ? { mode: "none", value: 0 } : { mode: "value", value: n };
    }
    if (source.range) {
      // 旧: min/max が同値 → 最長を「なし」に変換
      if (source.range.min === source.range.max && source.range.min !== undefined) {
        source.range.max = "none";
      }
      // 旧: max が "close"(新スキーマに存在しない) → "none" に変換
      if (source.range.max === "close") source.range.max = "none";
    }
    return super.migrateData(source);
  }
}
