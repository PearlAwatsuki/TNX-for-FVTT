/**
 * @fileoverview SkillBaseTemplate - スキル共通フィールドを定義する template クラス
 *
 * 使用 Item type: generalSkill / styleSkill
 * SystemDataModel.mixin() の引数として各 Item DataModel に合成して使う。
 *
 * 準拠データ: template.json > Item.templates.skillBase
 * 設計方針: llm-wiki/02_System/Design_Review_Entries.md B-0「論点3: 共通 template の継承戦略」参照
 */

import { SystemDataModel } from "../../abstract.mjs";
import { computeFlagEffectiveValues } from "../helpers.mjs";

export class SkillBaseTemplate extends SystemDataModel {
  /** @override */
  static defineSchema() {
    const fields = foundry.data.fields;
    return {
      level: new fields.NumberField({ initial: 0 }),
      suits: new fields.SchemaField({
        spade:   new fields.BooleanField({ initial: false }),
        heart:   new fields.BooleanField({ initial: false }),
        diamond: new fields.BooleanField({ initial: false }),
        club:    new fields.BooleanField({ initial: false }),
      }),
      isAction: new fields.BooleanField({ initial: false }),
      actionQualifications: new fields.ArrayField(new fields.StringField({ initial: "" })),

      // 行動(設定タブ「行動」・2026-12-01 一般技能へ拡張): 用途へ導く技能の定義。
      // 攻撃: dealsDamage がオンのとき、この技能の判定は攻撃になる
      dealsDamage: new fields.BooleanField({ initial: false }),
      attackMethod: new fields.StringField({ initial: "physical", choices: ["physical", "mental", "social"] }),
      // 空欄は「武器に従う」。choices を持つ StringField は明示しないと空欄を拒否する。
      damageType: new fields.StringField({ initial: "", blank: true, choices: ["", "reference", "S", "P", "I", "X"] }),
      canStun: new fields.BooleanField({ initial: false }),
      // 未設定は従来の全系統への供給を維持する。攻撃方法とは独立した適用範囲。
      damageBonusCategories: new fields.SchemaField({
        physical: new fields.BooleanField({ initial: true }),
        mental: new fields.BooleanField({ initial: true }),
        social: new fields.BooleanField({ initial: true }),
      }),
      damageBonusSelf: new fields.StringField({ initial: "" }),
      damageBonusSelfStackable: new fields.BooleanField({ initial: false }),
      damageBonusSelfCondition: new fields.SchemaField({
        kind: new fields.StringField({ initial: "none" }),
        mode: new fields.StringField({ initial: "exclude" }),
        key: new fields.StringField({ initial: "" }),
      }),
      // リアクション・カバー・購入(2026-12-08): 攻撃(dealsDamage)と同じく、オンのときだけ中身を出す。
      // オフにすると中身は初期値へ戻る(rules/skill-hidden-fields.mjs)
      reacts: new fields.BooleanField({ initial: false }),
      covers: new fields.BooleanField({ initial: false }),
      purchases: new fields.BooleanField({ initial: false }),
      // リアクション: 勝利で判定を失敗させる・複数対象(選んだ他の対象それぞれへのリアクションとしても扱う)
      reactionFailsCheck: new fields.BooleanField({ initial: false }),
      reactionMultiTarget: new fields.BooleanField({ initial: false }),
      // リアクション: 対決不可の判定にもリアクションできる(2026-12-05 用途の設定から技能の許可へ)
      ignoresUnopposable: new fields.BooleanField({ initial: false }),
      // リアクション: 受けるダメージの軽減(適用系統=攻撃の系統)
      damageReductionCategories: new fields.SchemaField({
        physical: new fields.BooleanField({ initial: true }),
        mental: new fields.BooleanField({ initial: true }),
        social: new fields.BooleanField({ initial: true }),
      }),
      damageReductionSelf: new fields.StringField({ initial: "" }),
      // カバー: 代わりに受けられる攻撃の系統(2026-12-06・〈カバーリング〉=肉体・〈見えざる盾〉=精神・〈替え玉〉=社会)。
      // 参加技能すべてで可の系統だけ有効(usage-skill-sync.mjs)
      coverCategories: new fields.SchemaField({
        physical: new fields.BooleanField({ initial: true }),
        mental: new fields.BooleanField({ initial: true }),
        social: new fields.BooleanField({ initial: true }),
      }),
      damageReductionSelfStackable: new fields.BooleanField({ initial: false }),
      // リアクション: 参加したパリーへの受け値修正
      guardBonusSelf: new fields.StringField({ initial: "" }),
      guardBonusSelfStackable: new fields.BooleanField({ initial: false }),
      // 購入: 参加した購入でアウトフィットを改造して入手するときの改造値
      acquisitionModification: new fields.StringField({ initial: "" }),
      requiresVehicle: new fields.BooleanField({ initial: false }),
    };
  }

  /**
   * @override 旧用途の「改造して入手」(acquireModified)を、技能の入手時の改造値へ移す。
   * 用途の型の移行(UsageTemplate)の後に呼ばれるが、acquireModified はそこで保たれる。
   */
  static migrateData(source) {
    if (source.acquisitionModification === undefined && source.actions?.some(a => a.acquireModified === true)) {
      source.acquisitionModification = "@item.self.system.levelTotal";
    }
    // リアクション・カバー・購入の切り替え(2026-12-08)の前からある技能: 中身に値があればオンにする。
    // 更新の差分にもかかるので、オンにするだけで、オフには決してしない
    const filled = v => String(v ?? "").trim() !== "";
    const narrowed = cats => !!cats && Object.values(cats).some(v => v === false);
    const turnOn = (key, has) => { if (source[key] === undefined && has) source[key] = true; };
    turnOn("reacts", (source.actionQualifications ?? []).some(filled)
      || ["reactionFailsCheck", "reactionMultiTarget", "ignoresUnopposable", "damageReductionSelfStackable", "guardBonusSelfStackable"].some(k => source[k] === true)
      || filled(source.damageReductionSelf) || filled(source.guardBonusSelf) || narrowed(source.damageReductionCategories));
    turnOn("covers", narrowed(source.coverCategories));
    turnOn("purchases", filled(source.acquisitionModification));
    return source;
  }

  /**
   * @override 用途を書き換える更新に、行動資格を必ず載せる(2026-12-09)。
   * 保存データに資格が無い技能(保存し直していない辞典の技能・古いワールドの技能)は、読み込みのたびに
   * 旧タイプの用途(ドッジ…)から資格を導いている(migrateReactionUsages)。用途を書き換えると用途は
   * 新しいタイプ(リアクション)で保存されるが、資格は手元の値と変わらないので Foundry の差分で落ちて
   * 保存されない。次の読み込みで資格がリアクション用途から導かれ「リアクション（すべて）」に化けていた。
   * 差分を取らずに送ると、手元の資格が用途と一緒に保存される。
   */
  async _preUpdate(changes, options, user) {
    const allowed = await super._preUpdate?.(changes, options, user);
    if (allowed === false) return false;
    const system = changes?.system;
    const qualifications = this._source?.actionQualifications;
    if (system && Object.hasOwn(system, "actions") && !Object.hasOwn(system, "actionQualifications")
      && Array.isArray(qualifications)) {
      system.actionQualifications = [...qualifications];
      options.diff = false;
    }
    return allowed;
  }

  /**
   * @override
   * 技能レベルの実効値 `levelTotal` を base(level)で派生算出する(フェーズ9-3 v2)。
   * バフはアクターの適用パスが total へ直接効かせる。level(base)は書き換えない。
   */
  prepareDerivedData() {
    super.prepareDerivedData?.();
    this.levelTotal = this.level ?? 0;
    // 特性フラグの実効値(フェーズ12): suits.*Total / isActionTotal / usesBountyTotal / noComboTotal 等。
    // AE のオン/オフ上書きはアクターの適用パスが実効側へ効かせる(base 不変)
    computeFlagEffectiveValues(this);
  }
}
