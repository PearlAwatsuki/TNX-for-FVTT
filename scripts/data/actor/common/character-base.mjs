/**
 * @fileoverview CharacterBaseDataModel - キャラクター級 Actor の共通基底
 *
 * 使用 template: biography + attributes + actorBase
 * cast / guest が共有するフィールド(partSlots・報酬点・生身・weaponRefs・
 * handMaxSizeMod・outfitMod 等)と派生値パイプライン(prepareDerivedData・AE 適用・
 * アウトフィット集計・CS/AR 実効値)を持つ。
 * cast 固有＝セッション履歴クラスタ(ownerUserId / syncWithOwner / history / exp)と lifePath は
 * cast.mjs が追加する(ゲストが持たないのはこの2群のみ)。
 */

import { prepareShiki } from "../../../rules/shiki-deepening.mjs";
import { SYSTEM_ID } from "../../../constants.mjs";
import { isEnchantment, enchantmentAppliesToSelf } from "../../../rules/ae-kind.mjs";
import { ENCHANTMENT_ATTRIBUTES, enchantmentAttributeKey, isStructuralEffectKey } from "../../../rules/enchantment-attributes.mjs";
import { SystemDataModel } from "../../abstract.mjs";
import { BiographyTemplate } from "./biography.mjs";
import { AttributesTemplate } from "./attributes.mjs";
import { ActorBaseTemplate } from "./actor-base.mjs";
import { UsageTemplate } from "../../item/common/usage.mjs";
import { computeAttributeFinal, computeOutfitAggregates, resolveCombatSpeedDisplayTotal, isActorInStartedCombat } from "../../helpers.mjs";
import { ATTACK_DAMAGE_TYPES, parseEffectChangeTarget, resolveItemTotalPath, evalEffectConditions, effectAutoApplies, normalEffectSourceIsAvailable, itemChangeTargets, isOutfitItem, AE_FLAG_TOTAL_PATHS, ITEM_SELF_SCOPES, parseBooleanFlagValue, isOneTimeChange } from "../../item/helpers.mjs";
import { buildEffectivePartSlots } from "../../item/part-helpers.mjs";
import { planActorPartUnits } from "../../../rules/part-units.mjs";
import { resolvePreparedOutfits } from "../../../rules/option-hosts.mjs";
import { followAttachedHosts } from "../../../rules/attached-outfits.mjs";
import { computeUsesMaxTotalForActor, clampUsesMaxTotalForActor } from "../../item/uses.mjs";
import { getEffectiveConditions, gatherConditionControlPenalty, gatherPartSlotMods, countBadStatuses, countEffectBadStatuses } from "../../../rules/conditions.mjs";
import { parsePlainNumber, evaluateFormulaSync, buildFormulaData } from "../../../rules/tnx-formula.mjs";
import { changeTypeOf, changeTypePriority, isFinalChangeType } from "../../../rules/ae-change-types.mjs";
import { switchBracket } from "../../../rules/bracket-values.mjs";

/**
 * 修正の欄に着地するキーの着地先(キャラクターの system からのパス)。ここへのダウングレード・アップグレード・
 * 上書きは修正に効かせず、最後の値(【外界】＋修正、防具＋加算 等)に効く規則として残す。
 * @param {string} totalPath
 * @returns {boolean}
 */
export function isModifierTotalPath(totalPath) {
  const p = String(totalPath ?? "");
  return p === "bountyPreactMod" || p === "fleshGuard" || p === "combatSpeed.currentBuff"
    || p.startsWith("characterDefence.") || p.startsWith("partSlotDeltas.");
}

/** 能力値キー(♠理性 / ♣感情 / ♥生命 / ♦外界) */
export const ABILITY_KEYS = ["reason", "passion", "life", "mundane"];

export class CharacterBaseDataModel extends SystemDataModel.mixin(
  // UsageTemplate: 技能の組み合わせ(アクター内用途=system.actions)。用途の形はアイテムの用途と同じ
  BiographyTemplate, AttributesTemplate, ActorBaseTemplate, UsageTemplate
) {
  /** 基礎ランクを保持し、ID剥奪が有効な間だけ実効ランクを変更する。 */
  get effectiveCitizenRank() {
    const wound = getEffectiveConditions(this.parent).find(c =>
      c.active && !c.effectIgnored && !c.pendingScene && c.def?.citizenRankOverride);
    return wound?.def.citizenRankOverride ?? this.citizenRank;
  }

  /** @override */
  static defineSchema() {
    const fields = foundry.data.fields;
    return {
      ...super.defineSchema(),
      // 部位スロット集合。ゲーム設定のプリセットを新規キャストへ流し込む。
      // 占有計算の母数。value=部位ラベル、count=保有スロット数。キャスト側で追加/削除可。
      // key=部位キー: AE(system.partSlot.<キー>)・アイテム part 行(partKey)・
      //   エイリアス(targetKey)からの安定参照。表示は常にラベルへ逆引きする。
      //   既存データへの付与は migratePartSlotKeys(ready 一回)が行う。
      // occupiesOther=「指定部位を複数占有」エイリアス(両手持ち=片手持ち×2 等)。
      //   true のとき、この部位を占有すると targetKey(後方互換: targetPart ラベル)を
      //   targetCount だけ消費する(count は無視)。排他部位やルール追加にもユーザー設定で対応できる。
      partSlots: new fields.ArrayField(
        new fields.SchemaField({
          key:           new fields.StringField({ initial: "" }),
          value:         new fields.StringField({ initial: "" }),
          count:         new fields.NumberField({ initial: 1, min: 0, integer: true }),
          occupiesOther: new fields.BooleanField({ initial: false }),
          targetPart:    new fields.StringField({ initial: "" }),
          targetKey:     new fields.StringField({ initial: "" }),
          targetCount:   new fields.NumberField({ initial: 1, min: 0, integer: true }),
        })
      ),
      isGhost:    new fields.BooleanField({ initial: false }),
      // 宿主(カゲムシャ): スタイル説明「カゲムシャはアクトごとに“宿主”を決定する。これは RL が決定する。
      // もし適切なゲストがいない場合、キャストから選択してもよい」。キャラクターの関係(アクト中の状態)なので
      // 神業やスタイルではなくアクターに置く(カゲムシャのスタイルを持つキャスト/ゲスト)。RL がシートで設定し、
      // アクト終了の境界で消える。name は削除済みアクターのフォールバック表示のみ(表示はライブ解決)。
      // 《神出鬼没》が読む
      host: new fields.SchemaField({
        uuid: new fields.StringField({ initial: "" }),
        name: new fields.StringField({ initial: "" }),
      }),
      bounty:     new fields.NumberField({ initial: 0, integer: true }),
      bountyBase: new fields.NumberField({ initial: 0, integer: true }),
      // 生身のデータ。生身はアイテムとして
      // 用意しない(部位「-」=準備不可のため)——攻撃力 I+0・受け値 0 をアクターのデータとして保持する。
      // 全身義体・生身変更装備(isFleshChange)はこの生身を「書き換える」(正本 Outfits.md「全身義体・生身変更装備による生身の変更」)。
      // 防御 0 は防具・義体なしの合計 0 で自然に表現される(baseDefence は種別ごとの素の防御値で、既定は 0)。
      baseAttack: new fields.SchemaField({
        damageType: new fields.StringField({
          required: true,
          blank: true,
          initial: "I",
          choices: ATTACK_DAMAGE_TYPES,
        }),
        value: new fields.NumberField({ initial: 0 }),
        mod:   new fields.NumberField({ initial: 0 }),
      }),
      baseDefence: new fields.SchemaField({
        S_defence: new fields.NumberField({ initial: 0 }),
        P_defence: new fields.NumberField({ initial: 0 }),
        I_defence: new fields.NumberField({ initial: 0 }),
      }),
      baseGuard: new fields.SchemaField({
        value: new fields.NumberField({ initial: 0 }),
        mod:   new fields.NumberField({ initial: 0 }),
      }),
      appearanceModifier: new fields.NumberField({ initial: 0, integer: true }),
      // 戦闘タブの「攻撃で使用」「パリーで使用」。
      // 攻撃用とパリー用で別々に、準備済みの武器/全身義体/生身変更装備を選べる。
      // 空文字=未変更の生身(baseAttack/baseGuard)が既定。
      // **attackItemId は攻撃の使用武器の一本目**:
      // 攻撃フロー・用途シートの表示・射程「武器」の解決が読む(attack-weapons.mjs)。
      // 用途の weaponRefs は2本目以降の追加分(複数武器合算能力)。
      weaponRefs: new fields.SchemaField({
        attackItemId: new fields.StringField({ initial: "" }),
        parryItemId:  new fields.StringField({ initial: "" }),
      }),
      // 手札上限への AE 修正(層③)。手札上限の権威は User flag にあるが User は
      // DataModel/AE を持てないため、所有 cast の AE がここに着地し(ADD)、
      // resolveEffectiveHandMaxSize が所有ユーザーの cast から合算する。
      handMaxSizeOverride: new fields.NumberField({ initial: null, nullable: true, integer: true, min: 0 }),
      handMaxSizeMod: new fields.NumberField({ initial: 0, integer: true }),
      outfitMod: new fields.SchemaField({
        control:     new fields.NumberField({ initial: 0, integer: true }),
        reason:      new fields.NumberField({ initial: 0, integer: true }),
        passion:     new fields.NumberField({ initial: 0, integer: true }),
        life:        new fields.NumberField({ initial: 0, integer: true }),
        mundane:     new fields.NumberField({ initial: 0, integer: true }),
        combatSpeed: new fields.NumberField({ initial: 0, integer: true }),
      }),
    };
  }

  /**
   * @override
   * 能力値・制御値の最終実効値(total / totalControl)を派生計算で求める。
   * シート表示・判定・mundane 算出は同じ式を再計算せず、ここを単一の真実とする。各消費箇所は system.<key>.total / .totalControl を読む。
   *
   * outfitMod / appearanceModifier は DB に書き戻さず、ここで
   * 携帯中アウトフィットから都度算出する。能力値 total が outfitMod を読むため先に計算する。
   * 値バフ(AE)は _applyEffectBuffs が total へ直接適用する。
   */
  prepareDerivedData() {
    super.prepareDerivedData?.();
    followAttachedHosts(this.parent?.items); // 付属するアウトフィットの携帯・準備は、付属先に合わせる
    prepareShiki(this.parent);
    this._prepareOutfitAggregates();
    this._prepareOptionPreparedGate();
    this._prepareCombatSpeedTotals();
    const styleItems = this.parent?.items?.filter(i => i.type === "style") ?? [];
    this._prepareAbilityTotals(styleItems);
    // バフ(ActiveEffect)を total へ直接適用 → コンディション(衰弱・酩酊)の全制御値減 → 0clamp
    // 生身のダメージ種別の実効値: 既定=素値。上書き AE はこの後の適用パスで乗る
    if (this.baseAttack) this.baseAttack.damageTypeTotal = this.baseAttack.damageType || "I";
    // 部位スロットの AE デルタ(system.partSlot.<部位キー>)。適用パスが積む
    this.partSlotDeltas = {};
    // キャラクターの防御力への加算(system.characterDefence.<S|P|I>)。適用パスが積む
    this.characterDefence = { S: 0, P: 0, I: 0 };
    // “生身”の受け値への加算(system.fleshGuard)。適用パスが積む
    this.fleshGuard = 0;
    // プレアクトで獲得する報酬点への修正(system.bounty.preact)。適用パスが積む
    this.bountyPreactMod = 0;
    // 上の修正の欄に着地するキーの、ダウングレード・アップグレード・上書き(着地先ごとの規則の配列)。
    // 修正には効かせず、最後の値を出すところ(buildPreActInit 等)で applyChangeOps する
    this.finalValueRules = {};
    // 使用回数の最大値(式可)をアクター文脈で確定してから AE を乗せる。**順序が意味を持つ**:
    // 式は AE 適用前の値を読む(「レベル回」は AE でレベルが上がっても増えない)。
    // AE(system.uses.max)は下の適用パスで実効値 uses.maxTotal へ着地する
    computeUsesMaxTotalForActor(this.parent);
    this._applyEffectBuffs();
    this._settleOutfitAggregates();
    this._applyConditionControlPenalty();
    for (const key of ABILITY_KEYS) {
      this[key].total        = Math.max(0, this[key].total);
      this[key].totalControl = Math.max(0, this[key].totalControl);
      this[key].totalControlReaction = Math.max(0, this[key].totalControlReaction ?? this[key].totalControl);
    }
    // 実効部位スロット: base + AE デルタ + 負傷 partSlotMod。占有計算・装備先候補が読む。
    // 負傷の合成もここで行う(base の partSlots は編集用に不変)。
    // 無視ゲート済み(effectIgnored)の負傷の partSlotMod は効かない=getEffectiveConditions 経由。
    const conditions = getEffectiveConditions(this.parent);
    this.partSlotsEffective = buildEffectivePartSlots(this.partSlots, this.partSlotDeltas, gatherPartSlotMods(conditions), this.finalValueRules);
    // 部位の置き換え・増えた分と、準備しているアウトフィットがどの部位を使っているか(装備先の選択肢・
    // 「このアイテムが置き換えた部位に準備したもの」への効果の適用が読む)
    this.partUnits = planActorPartUnits(this.parent);
    // 受けているバッドステータスの数(修正の行の条件 bs.self が読む)。バッドステータスとして数える効果(〈破砕剣〉)も足す
    this.badStatusCount = countBadStatuses(conditions) + countEffectBadStatuses(this.parent);
    // 表示中の CS(自動制御: カット進行中=カレント/それ以外=CS)。AE(cs.*)適用後に確定する。
    this.combatSpeed.inCombat     = isActorInStartedCombat(this.parent);
    this.combatSpeed.displayTotal = resolveCombatSpeedDisplayTotal(this.combatSpeed, this.combatSpeed.inCombat);
    // AR 実効付与値の 0clamp(AE(ar.max)適用後に確定)。表示はカット進行中のみ現在AR・
    // それ以外は「なし」(付与型のためカット進行外は値を持たない)——
    // 表示分岐はテンプレート側(inCombat)で行う。
    this.actionRank.maxTotal = Math.max(0, this.actionRank.maxTotal);
    this.actionRank.inCombat = this.combatSpeed.inCombat;
    // 使用回数の最大値の 0clamp・整数化(AE の減算/乗算で負値・端数が生じうる)
    clampUsesMaxTotalForActor(this.parent);
  }

  /**
   * 能力値・制御値の実効値(total / totalControl)を書き込む(AE 適用前の base 合計)。
   * 既定はキャスト式: growth + Σ(スタイル基本値×レベル) + mod + outfitMod。
   * トループは「スタイル基本値＋トループレベル」式でオーバーライドする(troop.mjs)。
   */
  _prepareAbilityTotals(styleItems) {
    const outfitMod = this.outfitMod ?? {};
    for (const key of ABILITY_KEYS) {
      const styles = styleItems.map(s => ({
        value:   s.system[key]?.value,
        control: s.system[key]?.control,
        level:   s.system.level,
      }));
      const { total, totalControl } = computeAttributeFinal(
        this[key], styles, outfitMod[key] ?? 0, outfitMod.control ?? 0
      );
      this[key].total        = total;
      this[key].totalControl = totalControl;
    }
  }

  /**
   * コンディション(BS)による全制御値の減少を totalControl に適用する。
   * 衰弱・酩酊。アクター自身＋全所有アイテムの effects から condition を読む。0clamp は呼び出し側。
   */
  _applyConditionControlPenalty() {
    const actor = this.parent;
    if (!actor) return;
    // 実効コンディション(無視ゲート済み=effectIgnored を除く。使用時付与ペイロード・無効も除外済み)。
    // 衰弱(数字なし)=対応1能力値のみ、衰弱(-数字)・酩酊=全制御値。
    const conditions = getEffectiveConditions(actor).filter(c => !c.effectIgnored);
    const { all, byAbility } = gatherConditionControlPenalty(conditions);
    // リアクションの判定での制御値(ignore.bs.<種別>.reaction で無視するBSを除く)。判定フローが読む
    const reactionPenalty = gatherConditionControlPenalty(
      getEffectiveConditions(actor, { reaction: true }).filter(c => !c.effectIgnored));
    for (const key of ABILITY_KEYS) {
      const base = this[key].totalControl;
      const p = all + (byAbility[key] ?? 0);
      if (p) this[key].totalControl -= p;
      this[key].totalControlReaction = base - reactionPenalty.all - (reactionPenalty.byAbility[key] ?? 0);
    }
  }

  /**
   * 値バフ(ActiveEffect)を v2 キー文法で解決して**実効値 total へ直接適用**する。
   * 対象スコープ: ability/control(キャラ値)・self(素のパラメータキー=効果が乗るアイテム自身)。
   *   category/skill(アイテム狙い)は物理転送が担い、ここでは適用しない。条件 [path op value] も評価する。
   * モード(ADD/OVERRIDE/MULTIPLY 等)は effect.apply でネイティブ処理し、priority 順に適用。
   *
   * - **判定バフ(check./controlCheck.)・ダメージ対象バフ(damage.vs*)は実行時に評価する別系統**の
   *   ためここでは扱わない(対象が見えないため値バフとして焼き込めない)。
   * - アクター自身＋全所有アイテムの effects を走査。**自動適用ゲート**:
   *   「効果を対象に自動適用」オフのアイテム上の効果=使用時付与用ペイロードは収集しない
   *   (effectAutoApplies)。「準備先(親アイテム)に適用」の効果は準備先への転送コピーが担うため
   *   供給元自身は適用しない。アイテム/能力値の base→total は既に算出済みで、ここで total を
   *   改変する(base は不変)。0clamp は呼び出し側で適用後に行う。
   */
  _applyEffectBuffs() {
    const actor = this.parent;
    // 効果で増やした部位と、増やしたアイテム(装備先の表記「片腕（アイテム名）」・rules/part-units.mjs)
    this.partSlotSources = [];
    if (!actor?.items) return;
    // 実行時評価の別系統(判定バフ・ダメージバフ)は値バフの適用対象外
    const CHECK_SCOPES = new Set(["abilityCheck", "controlCheck", "controlAutoSuccess", "controlAutoFail", "unopposable", "usageRangeStep", "npcAcquireHeads", "skillCheck", "anyCheck", "withAbilityCheck", "usageCheck", "timingCheck", "specialCheck", "damageVs", "damageDealt", "damageTaken", "damageFrom", "damageReductionSkill", "suitChange", "damageTag", "cardValue", "parryGuard", "conditionDealt", "conditionTaken", "conditionModifier", "chartEntry", "usesFree", "bountyCost", "extraSuit", "opposingControl", "controlAgainst", "checkTargetValue", "reactionAgainst", "formulaValue", "ignore", "ignoreCheckMods",
      "damageApplyAs", "damageFinal", "damageNoReductionSkill", "damageNoReduction", "damageControlFail", "damageAsCondition", "damageTakenOption",
      "damageAsItem", "grantWith", "grantWithItem", "damageKeepReductionSkill", "damageTakenType", "meleeAsFlesh", "vehicleAsWeapon"]);
    // 文字列フィールドの上書きパス(数値の加算でなく値の置き換え)。
    // 文字列に加算モードは意味を成さないため、設定モードに関わらず**常に上書き(OVERRIDE)**で適用する
    const STRING_OVERRIDE_PATHS = new Set(["attack.damageType", "attack.damageTypeTotal", "uses.type", "uses.typeTotal", "range.stepMax", "range.stepMaxTotal", "target", "targetTotal", "range", "rangeTotal"]);
    const isStringScope = (parsed) => parsed.scope === "baseAttackType" || STRING_OVERRIDE_PATHS.has(parsed.path ?? "");

    // 準備していないアウトフィットの効果は働かない。「準備していない場合」の括弧内の値(プルートー「危険値：-1（0）」)だけは別
    const worksUnprepared = (parsed) => parsed.scope === "bracket"
      && parsed.conditions.some(c => c.path === "prepared" && c.op === "==" && c.value === 0);

    const entries = [];
    const collect = (effects, bearer) => {
      for (const effect of (effects ?? [])) {
        if (!effect.active) continue;
        if (!effectAutoApplies(effect)) continue;
        const available = normalEffectSourceIsAvailable(effect, bearer);
        if (!enchantmentAppliesToSelf(effect, bearer)) continue;
        // 準備先(親アイテム)に適用: 供給元の素のキーは準備先ホスト上の転送コピーが適用する
        if (effect.flags?.[SYSTEM_ID]?.applyToParent === true && bearer?.documentName === "Item") continue;
        for (const change of (effect.changes ?? [])) {
          // 射程・分類など選択肢で決まる欄は、アイテムの準備のときに差し替え済み(applyEnchantmentAttributes)
          if (isEnchantment(effect) ? ENCHANTMENT_ATTRIBUTES[enchantmentAttributeKey(change.key)] : (isOutfitItem(bearer) && isStructuralEffectKey(change.key))) continue;
          const parsed = parseEffectChangeTarget(change);
          if (!parsed || CHECK_SCOPES.has(parsed.scope) || isOneTimeChange(parsed.path, change.value)) continue;
          if (!available && !worksUnprepared(parsed)) continue;
          if (isEnchantment(effect) && !ITEM_SELF_SCOPES.includes(parsed.scope)) continue;
          entries.push({ effect, change, parsed, bearer });
        }
      }
    };
    collect(actor.effects, actor);
    for (const item of actor.items) collect(item.effects, item);
    if (!entries.length) return;

    // 適用先へ展開(条件評価込み)。値はまだ評価しない(bearer を持ち回る)
    const apps = [];
    const nameApps = [];     // 名前装飾(キー name)
    const partAddApps = [];  // 部位行の追加(system.part.<部位キー>)
    const bracketApps = [];  // 括弧内の値への切り替え(system.bracket.<項目>)
    for (const { effect, change, parsed, bearer } of entries) {
      const flags     = effect.flags?.[SYSTEM_ID] ?? {};
      // 重複しない群(flags.stackGroup)は、別の効果でもひとつの効果として扱う
      const identity  = flags.stackGroup ? `group:${flags.stackGroup}` : (flags.effectId || effect.id);
      const stackable = flags.stackable === true;
      // 名前装飾: 効果が乗るアイテム自身の名前を実行時に飾る(in-memory・source 不変)。
      // total パスへの着地ではないため通常の適用フェーズとは別に末尾で適用する
      if (parsed.scope === "itemName") {
        if (bearer?.documentName !== "Item") continue;
        if (!evalEffectConditions(bearer.system, parsed.conditions)) continue;
        nameApps.push({ effect, change, doc: bearer, identity, stackable });
        continue;
      }
      // 部位行の追加: 効果が乗るアイテムの実効 part(partAdded)へ積む。値=and/or[:消費数]
      if (parsed.scope === "partAdd") {
        if (bearer?.documentName !== "Item" || !Array.isArray(bearer.system?.partAdded)) continue;
        if (!evalEffectConditions(bearer.system, parsed.conditions)) continue;
        partAddApps.push({ effect, change, doc: bearer, selector: parsed.selector, relation: parsed.relation, identity, stackable });
        continue;
      }
      if (parsed.scope === "bracket") {
        if (bearer?.documentName === "Item") bracketApps.push({ change, parsed, bearer });
        continue;
      }
      for (const { doc, totalPath } of this._resolveBuffApplications(parsed, bearer)) {
        if (!totalPath) continue;
        if (!evalEffectConditions(doc.system, parsed.conditions)) continue;
        apps.push({ effect, change, doc, totalPath, identity, stackable, bearer,
            isString: isStringScope(parsed) });
      }
    }

    // 値の式参照: change.value がリテラル数値でなく式(@system.*・@item.<識別キー>.*・
    // 相対 @item.self/@item.parent)なら評価する。式値はリテラル値の AE 適用後の total を参照するため
    // 「リテラル先→式後」の2フェーズで適用する(式値どうしは相互参照しない・順不同で確定)。
    const literalApps = [];
    const formulaApps = [];
    const stringApps = [];
    for (const app of apps) {
      // 特性フラグ: 着地が <フラグ>Total ならオン/オフの上書き。値は真偽として解釈し、
      // モード不問で常に上書き(数値評価・式は通さない)。解釈不能な値は無視
      if (!app.isString && AE_FLAG_TOTAL_PATHS.has(app.totalPath)) {
        const b = parseBooleanFlagValue(app.change.value);
        if (b !== null) { app.isBoolean = true; app.value = b; stringApps.push(app); }
        continue;
      }
      // 文字列上書き(attack.damageType 等): 値は生文字列(空は無視)。数値評価は通さない
      if (app.isString) {
        const v = String(app.change.value ?? "").trim();
        if (v) { app.value = v; stringApps.push(app); }
        continue;
      }
      const lit = parsePlainNumber(app.change.value);
      if (lit !== null) { app.value = lit; literalApps.push(app); }
      else formulaApps.push(app);
    }

    // 修正の欄に着地するキーのダウングレード・アップグレード・上書きは、修正に効かせず規則として残す
    // (最後の値を出すところで効かせる・isModifierTotalPath)
    const recordFinalRule = (app) => {
      const sys = app.doc.system ??= {};
      const rules = (sys.finalValueRules ??= {});
      (rules[app.totalPath] ??= []).push({ type: changeTypeOf(app.change), value: app.value, priority: changeTypePriority(app.change) });
    };
    const isFinalRuleApp = (app) => app.doc?.documentName === "Actor" && isModifierTotalPath(app.totalPath)
      && isFinalChangeType(changeTypeOf(app.change));

    // 重ねたときの上限(flags.stackMax・数字か式): 同じ効果の、同じ値への修正の合計の大きさを上限で止める(〈アップグレード〉)
    const stackedSize = new Map();
    const withinStackMax = (app) => {
      const raw = String(app.effect.flags?.[SYSTEM_ID]?.stackMax ?? "").trim();
      if (!raw || typeof app.value !== "number" || !["add", "subtract"].includes(changeTypeOf(app.change))) return app;
      const cap = parsePlainNumber(raw) ?? evaluateFormulaSync(raw, buildFormulaData(actor, null, app.bearer));
      if (!Number.isFinite(cap)) return app;
      const key = `${app.doc.id}|${app.totalPath}|${app.identity}`;
      const used = stackedSize.get(key) ?? 0;
      const size = Math.min(Math.abs(app.value), Math.max(0, Math.abs(cap) - used));
      stackedSize.set(key, used + size);
      return size ? { ...app, value: Math.sign(app.value) * size } : null;
    };

    const applyPhase = (phaseApps) => {
      // 同一効果の重複適用不可: 非 stackable は (対象, パス, モード, identity)ごとに最大値1つだけ。
      const best = new Map();
      const finalApps = [];
      for (const app of phaseApps) {
        if (app.stackable) {
          const kept = withinStackMax(app);
          if (kept) finalApps.push(kept);
          continue;
        }
        const k = `${app.doc.id}|${app.totalPath}|${app.change.type ?? app.change.mode}|${app.identity}`;
        const prev = best.get(k);
        // 文字列上書きは大小比較しない(同一効果内の重複は先勝ち)
        const better = !prev || (typeof app.value === "number" && typeof prev.value === "number"
            && app.value > prev.value);
        if (better) best.set(k, app);
      }
      for (const app of best.values()) finalApps.push(app);
      // Foundry 既定の優先度(追加・減算20・ダウングレード30・アップグレード40・上書き50)で安定適用する
      finalApps.sort((a, b) => changeTypePriority(a.change) - changeTypePriority(b.change));
      for (const app of finalApps) {
        const { change, doc, totalPath, value } = app;
        if (!app.isBoolean && !app.isString && isFinalRuleApp(app)) { recordFinalRule(app); continue; }
        // 特性フラグは真偽値を直接代入(実効フィールドはスキーマ外・常に上書き)
        if (app.isBoolean) {
          foundry.utils.setProperty(doc, `system.${totalPath}`, value === true);
          continue;
        }
        // 文字列の上書き(ダメージ種別等)は effect.apply を経由せず直接代入する:
        // 実効フィールドはスキーマ外のためコアの型キャストに乗らず、モードも常に上書き
        // (加算は意味を成さない)ため(「AE が効かない」報告への対処)
        if (app.isString) {
          foundry.utils.setProperty(doc, `system.${totalPath}`, String(value));
          continue;
        }
        // 数値の適用: 実効フィールドはスキーマ外のため、V14対応では
        // app.effect.apply を呼び出して適用します。
        const mappedChange = { ...change, key: `system.${totalPath}`, value: String(value) };
        if (change.type !== undefined) mappedChange.type = change.type;
        app.effect.apply(doc, mappedChange);
        if (totalPath.startsWith("partSlotDeltas.") && app.bearer?.documentName === "Item"
            && changeTypeOf(change) === "add" && value > 0) {
          this.partSlotSources.push({ key: totalPath.slice("partSlotDeltas.".length), itemId: app.bearer.id, amount: value });
        }
      }
    };

    // 種類は Foundry 既定の優先度の順に効かせる(追加・減算 → ダウングレード → アップグレード → 上書き)。
    // 式の値は数字の値を適用した後の total を読むため、優先度20以下(乗算・追加・減算)は「数字→式」の2段、
    // 優先度20を超えるもの(ダウングレード・アップグレード・上書き・手で後ろにした行)は数字・式を合わせて
    // その後に優先度の順で効かせる(上書きの後に式の加算が乗らないように)
    const isLate = (app) => changeTypePriority(app.change) > 20;
    // フェーズ1: 優先度20以下のリテラル値を適用(base→total を確定)
    applyPhase(literalApps.filter(a => !isLate(a)));
    // 文字列上書き(ダメージ種別等)はリテラルと同段で適用(式は数値のみ=文字列は式評価を通さない)
    applyPhase(stringApps);
    // 括弧内の値への切り替え。ここまでの効果を当てたあとの状態(技能のレベル・能力値など)で条件を見る。元の値との差を
    // 足すので、先に乗った修正はそのまま残る(rules/bracket-values.mjs)。値はオン・オフか、0 以外で切り替わる式
    for (const { change, parsed, bearer } of bracketApps) {
      if (!evalEffectConditions(bearer.system, parsed.conditions)) continue;
      if (parseBooleanFlagValue(change.value) ?? !!evaluateFormulaSync(change.value, buildFormulaData(actor, null, bearer))) {
        switchBracket(bearer.system, parsed.selector);
      }
    }
    // フェーズ2: リテラル適用後の total を参照して式値を評価 → 優先度20以下を適用(評価不能・非数は 0)
    for (const app of formulaApps) {
      const v = evaluateFormulaSync(app.change.value, buildFormulaData(actor, null, app.bearer));
      app.value = Number.isFinite(v) ? v : 0;
    }
    applyPhase(formulaApps.filter(a => !isLate(a)));
    // フェーズ3: 優先度20を超えるもの(数字・式とも)を優先度の順に
    applyPhase([...literalApps, ...formulaApps].filter(isLate));

    const byPriority = (a, b) => changeTypePriority(a.change) - changeTypePriority(b.change);

    // 部位行の追加: 値=and/or[:消費数](数省略=1)。非 stackable は
    // (アイテム, 部位キー, 関係, identity)ごとに1回。実効 part(partAdded)へ積む(base 不変)
    const seenPartAdd = new Set();
    for (const app of partAddApps.sort(byPriority)) {
      const m = String(app.change.value ?? "").trim().match(/^(and|or)(?::(\d+))?$/i);
      if (!m && !app.relation) continue;
      const relation = app.relation ?? m[1].toLowerCase();
      if (relation === "or") continue; // 別の部位として準備できる候補は、アイテムの準備で決まっている(rules/part-alternatives.mjs)
      const slots = app.relation
        ? evaluateFormulaSync(app.change.value, buildFormulaData(actor, null, app.doc))
        : m[2] !== undefined ? Math.max(0, Number(m[2])) : 1;
      if (!Number.isInteger(slots) || slots < 0) continue;
      if (!slots) continue;
      if (!app.stackable) {
        const k = `${app.doc.id}|${app.selector}|${relation}|${app.identity}`;
        if (seenPartAdd.has(k)) continue;
        seenPartAdd.add(k);
      }
      app.doc.system.partAdded.push({ key: app.selector, relation, slots, source: app.effect.name });
    }

    // 名前装飾: priority 順に順次適用。値の {} は現在の名前(直前の結果)に置換、
    // 含まなければそのまま上書き。非 stackable は (アイテム, identity)ごとに1回(先勝ち)。
    // in-memory のみ=シートの名前入力欄は _source.name を編集するため焼き込まれない
    const seenName = new Set();
    for (const app of nameApps.sort(byPriority)) {
      const v = String(app.change.value ?? "");
      if (!v.trim()) continue;
      if (!app.stackable) {
        const k = `${app.doc.id}|${app.identity}`;
        if (seenName.has(k)) continue;
        seenName.add(k);
      }
      app.doc.name = v.includes("{}") ? v.replaceAll("{}", app.doc.name ?? "") : v;
    }
  }

  /** v2 セレクタを {適用先ドキュメント, total系systemパス} の配列へ解決する。 */
  _resolveBuffApplications(parsed, bearer) {
    const actor = this.parent;
    const items = actor?.items;
    if (!items) return [];
    const itemApp = (item) => ({ doc: item, totalPath: resolveItemTotalPath(parsed.path, item.system) });
    switch (parsed.scope) {
      case "ability": return [{ doc: actor, totalPath: `${parsed.path}.total` }];
      case "control": return [{ doc: actor, totalPath: `${parsed.path}.totalControl` }];
      case "cs": {
        // CS 3層。仮想名前空間 system.cs.* → combatSpeed の実効値へ。
        // cs.current(CSカレントへのバフ=セットアップ起動のバフ)だけは currentTotal でなく
        // currentBuff へ蓄積する。CSカレントは決定時(セットアップ末)に current へ焼き込んで凍結し、
        // 以後 AE を毎回足さない(メジャー後0/待機1 が AE で変更されない)。
        const map = { base: "combatSpeed.baseTotal", value: "combatSpeed.valueTotal", current: "combatSpeed.currentBuff" };
        return map[parsed.path] ? [{ doc: actor, totalPath: map[parsed.path] }] : [];
      }
      case "ar":
        // AR。仮想名前空間 system.ar.max → 実効付与値へ。
        return [{ doc: actor, totalPath: "actionRank.maxTotal" }];
      case "partSlot": {
        // 部位スロット増減。仮想名前空間 system.partSlot.<部位キー> →
        // 非スキーマの partSlotDeltas.<キー> へネイティブのモードで効かせ、
        // prepareDerivedData 末尾の buildEffectivePartSlots が base と合成する。
        this.partSlotDeltas ??= {};
        if (!(parsed.selector in this.partSlotDeltas)) this.partSlotDeltas[parsed.selector] = 0;
        return [{ doc: actor, totalPath: `partSlotDeltas.${parsed.selector}` }];
      }
      case "characterDefence":
        // キャラクターの防御力への加算。防具の合計に足す(rules/damage.mjs addCharacterDefence)
        this.characterDefence ??= { S: 0, P: 0, I: 0 };
        return [{ doc: actor, totalPath: `characterDefence.${parsed.selector}` }];
      case "fleshGuard":
        // “生身”の受け値への加算。生身のパリーの受け値(rules/parry-weapons.mjs)に足す
        this.fleshGuard ??= 0;
        return [{ doc: actor, totalPath: "fleshGuard" }];
      case "bountyPreact":
        // プレアクトで獲得する報酬点への修正。rules/session.mjs buildPreActInit が【外界】に足す
        this.bountyPreactMod ??= 0;
        return [{ doc: actor, totalPath: "bountyPreactMod" }];
      case "baseAttackFormula":
        return [{ doc: actor, totalPath: "baseAttack.value" }];
      case "baseAttackType":
        // 生身のダメージ種別上書き。実効フィールドへ(素値は不変)
        return [{ doc: actor, totalPath: "baseAttack.damageTypeTotal" }];
      case "self":
        // 素のパラメータキー: 効果が乗るアイテム自身。転送/付与コピーもこの
        // スコープで着地する(コピーは対象アイテム上にあるため bearer=対象)
        if (bearer?.documentName === "Item") return [itemApp(bearer)];
        // キャラクターに付いた効果で【CSカレント】を変える: 用途の「適用される効果」で対象に付ける持続「カット中」の
        // 上書き AE。実データのキーで書き、実効値 currentTotal へ着地する(効果がある間、保存値より優先)
        if (bearer === actor && parsed.path === "combatSpeed.current") return [{ doc: actor, totalPath: "combatSpeed.currentTotal" }];
        return [];
      // 識別キー/分類狙いは**乗り先の種別で経路が分かれる**:
      // - モノ(アウトフィット)=**物理転送**(materializeItemTransfers・素のパラメータキーに
      //   書き換えた実体コピー)が担う。ここで遠隔適用すると転送コピーと二重になるため触らない
      // - キャラクターの一部を表すアイテム(技能・神業)=転送せず**ここで遠隔適用**する。
      //   技能のレベルは「キャラクターが持つ技能のレベル」であってモノの性能ではないため、
      //   効果はキャラクター側に置いたまま実効値(levelTotal 等)へ届かせる
      case "category":
      case "skill": {
        const out = [];
        for (const item of items) {
          if (isOutfitItem(item)) continue;
          if (!itemChangeTargets(parsed, item)) continue;
          out.push(itemApp(item));
        }
        return out;
      }
      default:
        return [];
    }
  }

  /**
   * 携帯中アウトフィットから outfitMod(制御値修正・CS修正)・appearanceModifier(危険値合計)を
   * 派生算出する。派生値は永続化せず prepareDerivedData で都度算出する。
   * 能力値の reason/passion/life/mundane への outfitMod は常に 0(現行ルール上、
   * アウトフィットは制御値・CS のみ修正する)。
   */
  _prepareOutfitAggregates() {
    const { control, combatSpeed, combatSpeedGhostIgnorable, appearance } =
      computeOutfitAggregates(this.parent?.items ?? []);
    this.outfitMod.control     = control;
    this.outfitMod.combatSpeed = combatSpeed;
    // フラグON(携帯起点)のCS修正合算。ゴースト登場中の読み飛ばしとバッジ表示に使う(非スキーマ派生)。
    this.outfitMod.combatSpeedGhostIgnorable = combatSpeedGhostIgnorable;
    this.outfitMod.reason  = 0;
    this.outfitMod.passion = 0;
    this.outfitMod.life    = 0;
    this.outfitMod.mundane = 0;
    this.appearanceModifier = appearance;
  }

  /**
   * 効果を当てたあとで、アウトフィットの合計を数え直す。アウトフィットの制・CS 修正・危険値を変える効果
   * (マイティシルエット・メンテナンスピット・社支給武器など)は、効果を当てる段(_applyEffectBuffs)で
   * アイテムの total に乗るため、その前に数えた合計(_prepareOutfitAggregates)には入っていない。
   * 増えた分・減った分だけを、合計と、それを足した能力値の制御値・CS へ足す。
   */
  _settleOutfitAggregates() {
    const before = { ...this.outfitMod };
    this._prepareOutfitAggregates();
    const dControl = (this.outfitMod.control ?? 0) - (before.control ?? 0);
    if (dControl) for (const key of ABILITY_KEYS) this[key].totalControl += dControl;
    const dCombatSpeed = ((this.outfitMod.combatSpeed ?? 0) + (this.outfitMod.combatSpeedGhostIgnorable ?? 0))
      - ((before.combatSpeed ?? 0) + (before.combatSpeedGhostIgnorable ?? 0));
    if (this.combatSpeed) {
      if (dCombatSpeed) this.combatSpeed.baseTotal = (this.combatSpeed.baseTotal ?? 0) + dCombatSpeed;
      if ("ghostIgnorable" in this.combatSpeed) this.combatSpeed.ghostIgnorable = this.outfitMod.combatSpeedGhostIgnorable ?? 0;
    }
  }

  /**
   * オプションの**実効準備フラグ** isPreparedEffective を派生算出する。
   * ルール: オプションは装備先(親アイテム parentItemId)が準備済みでなければ準備できない
   * (Outfits.md「オプションの準備ゲート」)。
   * = 保存 isPrepared かつ 装備先が存在し(実効で)準備済み。非オプションは isPrepared と同値。
   * トグルのゲート/連動解除(シート側)に加え、AE・削除など非トグル経路でも状態が古くならないための
   * 派生の安全網。占有計算・入れ子表示・戦闘の使用可否はこの実効値を読む。
   */
  _prepareOptionPreparedGate() {
    const items = this.parent?.items;
    if (!items) return;
    const prepared = resolvePreparedOutfits(items);
    for (const item of items) {
      if (!item.system || !("isPrepared" in item.system)) continue; // アウトフィットのみ(isPrepared を持つ型)
      item.system.isPreparedEffective = prepared.get(item.id) === true;
    }
  }

  /**
   * CS 3層の実効値を派生算出する(正本 Combat_Flow.md「実装表現の原則」)。
   * base/value は「決定値(保存)＋修正値(AE ライブ)」で実効値 baseTotal/valueTotal を都度組み立てる
   * (AE(system.cs.base|value)は _applyEffectBuffs が実効値へ直接効かせる)。
   * **CSカレントは「一度計算して凍結」モデル**: currentTotal は保存 current の
   * みで、AE を毎回足さない。cs.current の AE は currentBuff へ蓄積し、決定時(セットアップ末)に
   * `current ← valueTotal + currentBuff` として焼き込む。これによりメジャー後0/待機1 が AE で
   * 変更されず、CS を変える効果は次セットアップの再決定まで CSカレントに出ない。
   * 「読み飛ばし」＝修正項の条件付き除外: フラグON(携帯起点)のタップ修正はゴースト登場中に外す。
   * 0clamp はしない(CS は負になりうる)。
   */
  _prepareCombatSpeedTotals() {
    const cs = this.combatSpeed;
    const ignorable = this.outfitMod.combatSpeedGhostIgnorable ?? 0;
    cs.ghostIgnorable = ignorable; // 次回のCS決定で保存する現在の修正項
    // CS決定は登場方法に依存させず、常に通常登場用の全修正を含める。
    cs.baseTotal = (cs.base ?? 0) + (cs.freeMod ?? 0) + (this.outfitMod.combatSpeed ?? 0) + ignorable;
    // isGhost は登場方法そのもの。古い不正データも未登場ならゴースト扱いしない。
    const ghostAppearance = this.isGhost
      && this.parent?.getFlag?.(SYSTEM_ID, "appearing") === true;
    cs.valueTotal = (cs.value ?? 0) - (ghostAppearance ? (cs.ghostIgnorableSnapshot ?? 0) : 0);
    cs.currentTotal = cs.current ?? 0;
    cs.currentBuff  = 0; // CSカレントへのバフ(cs.current の AE)の蓄積先。currentTotal には足さない。
  }
}
