/**
 * @fileoverview SkillBaseTemplate - スキル共通フィールドを定義する template クラス
 *
 * 使用 Item type: generalSkill / styleSkill
 * SystemDataModel.mixin() の引数として各 Item DataModel に合成して使う。
 *
 */

import { SystemDataModel } from "../../abstract.mjs";
import { computeFlagEffectiveValues } from "../helpers.mjs";
import { qualificationFlags, QUALIFICATION_FLAG_ROOT, VEHICLE_SWITCHED_ACTIONS } from "../../../rules/action-qualifications.mjs";

const OLD_REDUCTION_KEYS = ["damageReductionSelf", "damageReductionCategories", "damageReductionSelfStackable"];

/**
 * リアクションの「ダメージ軽減」(〜)を、ダメージ修正の欄へ負の式で移す。
 * 両方に値があるときは、タイミングがリアクションなら旧軽減を、それ以外は今のダメージ修正を採る。
 * @param {object} source 技能の system(更新の差分でもよい)
 */
function migrateDamageReduction(source) {
  if (!OLD_REDUCTION_KEYS.some(key => Object.hasOwn(source, key))) return;
  const reduction = String(source.damageReductionSelf ?? "").trim();
  const hasBonus = String(source.damageBonusSelf ?? "").trim() !== "";
  const reacts = (source.timing ?? []).some(t => t?.value === "action" && t?.actionName === "reaction");
  if (reduction && (!hasBonus || reacts)) {
    source.damageBonusSelf = `-(${reduction})`;
    if (source.damageReductionCategories) source.damageBonusCategories = { ...source.damageReductionCategories };
    if (source.damageReductionSelfStackable !== undefined) source.damageBonusSelfStackable = source.damageReductionSelfStackable === true;
  }
  for (const key of OLD_REDUCTION_KEYS) delete source[key];
}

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

      // 行動(設定タブ「行動」): この技能で行える行動(行動資格のみを持つ)。
      // 組み合わせて達成値やダメージを増やすだけの技能は資格を持たない。その修正は「判定」の側に置く。
      // 「組み合わせた判定で○○を行う(行える)」技能は、その技能が資格を持つ(ベースでも組み合わせた側でも)。
      // 攻撃: この技能で攻撃を行える。攻撃方法は資格の一部(〈白兵〉物理・〈心理〉精神・〈圧力〉社会)
      dealsDamage: new fields.BooleanField({ initial: false }),
      attackMethod: new fields.StringField({ initial: "physical", choices: ["physical", "mental", "social"] }),
      // 移動・離脱・治療・修理。改造とNPC取得は［改造技能］［トループ取得技能］の分類が担う
      moves: new fields.BooleanField({ initial: false }),
      escapes: new fields.BooleanField({ initial: false }),
      treats: new fields.BooleanField({ initial: false }),
      repairs: new fields.BooleanField({ initial: false }),
      // ヴィークル準備時: 移動・離脱・ドッジ・移動妨害・離脱妨害へのリアクションのうち、ヴィークルを
      // 準備しているときに行うもの(VEHICLE_SWITCHED_ACTIONS)。一般技能だけを絞る(action-qualifications.mjs)
      vehicleActions: new fields.ArrayField(new fields.StringField({ initial: "" })),
      // 以下は「判定」に置く、組み合わせた判定への修正(資格とは別)
      // ダメージ: 攻撃の判定に加わったときのダメージ修正。種別・スタンは物理攻撃のときに効く
      // 空欄は「武器に従う」。choices を持つ StringField は明示しないと空欄を拒否する。
      damageType: new fields.StringField({ initial: "", blank: true, choices: ["", "reference", "S", "P", "I", "X"] }),
      canStun: new fields.BooleanField({ initial: false }),
      // ダメージ修正(1つの欄にまとめた): 増加は正・軽減は負の式。どこで効くかは技能が加わった用途の
      // 種類で決まる(攻撃=与えるダメージ・ダメージのカードから使う判定/宣言=そのダメージ・リアクション=成立時の軽減)。
      // 適用系統は未設定なら全系統。攻撃方法とは独立した適用範囲。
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
      // 値を使うときに入力する(装備で値が決まる技能など)。オンなら式・重複可・対象条件は持たない
      damageBonusManual: new fields.BooleanField({ initial: false }),
      // ダメージのカードから使ったときに起きること(一覧 B-12・flow/damage-skill-use.mjs):
      // selfDamage=使った人が受けるダメージ(式。〈カミカゼ〉「追加したカードの数字と同じだけの肉体ダメージをあなたに適用する。
      // 軽減、減少できない」)。系統は selfDamageCategory。判定が成立したとき、軽減、減少できないダメージのカードを出す
      selfDamage: new fields.StringField({ initial: "" }),
      selfDamageCategory: new fields.StringField({ initial: "physical", choices: ["physical", "mental", "social"] }),
      // 対象が受けるダメージを、対象ではなく使った人に適用する(〈セルフサクリファイス〉)。系統は「適用系統」
      takesDamageFor: new fields.BooleanField({ initial: false }),
      // 判定に使ったカードを、対象が効果に使ったカード(ダメージカード・ダメージを修正した判定のカード)と入れ替える(〈ショウアップ〉)
      swapsCard: new fields.BooleanField({ initial: false }),
      // リアクション・カバー・購入の資格。リアクションは手段ごとの行動資格、カバーは系統を持つ
      reacts: new fields.BooleanField({ initial: false }),
      covers: new fields.BooleanField({ initial: false }),
      purchases: new fields.BooleanField({ initial: false }),
      // リアクションの修正(資格とは別): 勝利で判定を失敗させる・複数対象(選んだ他の対象それぞれへの
      // リアクションとしても扱う)
      reactionFailsCheck: new fields.BooleanField({ initial: false }),
      reactionMultiTarget: new fields.BooleanField({ initial: false }),
      // リアクション: 対決不可の判定にもリアクションできる(用途の設定から技能の許可へ)
      ignoresUnopposable: new fields.BooleanField({ initial: false }),
      // カバー: 代わりに受けられる攻撃の系統(〈カバーリング〉=肉体・〈見えざる盾〉=精神・〈替え玉〉=社会)。
      // 参加技能すべてで可の系統だけ有効(usage-skill-sync.mjs)
      coverCategories: new fields.SchemaField({
        physical: new fields.BooleanField({ initial: true }),
        mental: new fields.BooleanField({ initial: true }),
        social: new fields.BooleanField({ initial: true }),
      }),
      // リアクション: 参加したパリーへの受け値修正
      guardBonusSelf: new fields.StringField({ initial: "" }),
      guardBonusSelfStackable: new fields.BooleanField({ initial: false }),
      // 攻撃の相手への修正: この技能が攻撃に参加したとき、相手のパリーの受け値・ドッジの達成値・
      // 対象の防御力に加える(rules/opposing-mods.mjs)。防御力はヴィークルの防御力だけにもできる
      opposingParryGuardBonus: new fields.StringField({ initial: "" }),
      opposingDodgeBonus: new fields.StringField({ initial: "" }),
      targetDefenceBonus: new fields.StringField({ initial: "" }),
      targetDefenceVehicleOnly: new fields.BooleanField({ initial: false }),
      // 購入の修正: 参加した購入でアウトフィットを改造して入手するときの改造値
      acquisitionModification: new fields.StringField({ initial: "" }),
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
    // リアクション・カバーの切り替えの前からある技能: 資格に値があればオンにする。
    // 修正(受け値・軽減・判定失敗・複数対象・対決不可・改造値)は資格ではないので見ない。
    // 更新の差分にもかかるので、オンにするだけで、オフには決してしない
    const filled = v => String(v ?? "").trim() !== "";
    const narrowed = cats => !!cats && Object.values(cats).some(v => v === false);
    const turnOn = (key, has) => { if (source[key] === undefined && has) source[key] = true; };
    turnOn("reacts", (source.actionQualifications ?? []).some(filled));
    turnOn("covers", narrowed(source.coverCategories));
    // 技能の「ヴィークル準備時」(〜・技能の判定の用途すべてにヴィークルを求めた)は、行動ごとの印へ
    if (source.requiresVehicle === true && source.vehicleActions === undefined) {
      source.vehicleActions = [...VEHICLE_SWITCHED_ACTIONS];
    }
    migrateDamageReduction(source);
    return source;
  }

  /**
   * @override 用途を書き換える更新に、行動資格を必ず載せる。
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
   * 技能レベルの実効値 `levelTotal` を base(level)で派生算出する。
   * バフはアクターの適用パスが total へ直接効かせる。level(base)は書き換えない。
   */
  prepareDerivedData() {
    super.prepareDerivedData?.();
    this.levelTotal = this.level ?? 0;
    // 行動資格の真偽フラグ: 素の値を行動資格から導く。AE の資格フラグはこの実効値へ着地する
    this[QUALIFICATION_FLAG_ROOT] = qualificationFlags(this);
    // 特性フラグの実効値: suits.*Total / isActionTotal / usesBountyTotal / noComboTotal 等。
    // AE のオン/オフ上書きはアクターの適用パスが実効側へ効かせる(base 不変)
    computeFlagEffectiveValues(this);
  }
}
