/**
 * @fileoverview コンディション(BS・戦闘不能)の kind レジストリと適用ヘルパー。
 *
 * 設計正本: llm-wiki/01_Wiki/Game_Mechanics/Conditions.md
 *
 * condition は自己完結する実体: 同一性(status id / conditionKind / 回復) ＋ 可変効果値
 * (condition 専用フラグ)。効果値は汎用 changes でなく condition 専用フィールドで設定し、
 * **コードが kind ＋効果値を読んで適用**する(アイテムバフ v2 とは別系統)。
 *
 * 本モジュールは純粋関数(Foundry 非依存)に徹し、actor / item / targets の解決は呼び出し側で行う。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { buildDamageStates, getDamageChartValue } from "../data/damage-chart.mjs";
import { parseEffectTargetKey, checkEffectBuffs, effectAutoApplies, gatherConditionMagnitudeSources, effectRowConditionsMet,
  WET_IDENT_KEY, isWetIdentKey, isWetActor } from "../data/item/helpers.mjs";
import { conditionNeedsDraw } from "./condition-resolution.mjs";
import { SUIT_TO_ABILITY } from "./tnx-check-engine.mjs";
import { applyChangeOps } from "./ae-change-types.mjs";
import { combinedValueItems } from "./combine-values.mjs";
import { outfitClassifications } from "../data/item/outfit-categories.mjs";


/**
 * condition の効果型。
 * - numeric:      数値修正(コードが派生値/判定に加算)。酩酊・衰弱
 * - block:        行動制限(数値でない遮断)。恐慌・重圧・捕縛・気絶 等
 * - computed:     計算型(所持物等から算出)。電子妨害
 * - continuous:   継続ダメージ(クリンナップで rules/time-boundary.mjs が扱う)。邪毒
 * - attackTarget: 条件付き攻撃判定デバフ(対象UUID照合)。萎縮・憎悪
 * - terminal:     終端マーカー(キャラロスト)。完全死亡 等
 * - wound:        負傷(ダメージチャート)。直接効果は持たず inflicts/notes で表す
 *
 * group(ドロップダウンのグルーピング): "bs" / "incapacitation" / "physical" / "mental" / "social"。
 */
// キーは CONFIG.statusEffects の id と一致(conditionKind = status id)。Bad_Status.md 準拠。
// 効果値は「固定(fixedMagnitude=欄なし)」と「可変(magnitudeField/abilityField/targetField/
// weaponField=詳細タブ)」を区別。重複可否(stackable)は BS ごとにルール固定(切替不可)。
// apply: "checkAndControl" / "control"。inflicts: 付与時に自動付与する別状態(汎用カスケード)。
// 統合順: BS → 戦闘不能 → 肉体 → 精神 → 社会。
const BS_AND_INCAPACITATION = {
  // --- バッドステータス(group: "bs") ---
  "panic":        { label: "恐慌",     group: "bs", img: "icons/svg/silenced.svg",    type: "block", block: "reaction",     stackable: false, resolveAt: "ownMainStart" },
  "poison":       { label: "邪毒",     group: "bs", img: "icons/svg/poison.svg",     type: "continuous", magnitudeField: true, stackable: false, resolveAt: "action", payment: "minorMajorAbandon" },
  // 重圧: 能力値は指定/未指定(受ける際に引く)あり。abilityField 空欄可(空欄=指定なし=カードで決定)。
  "pressure":     { label: "重圧",     group: "bs", img: "icons/svg/down.svg",       type: "block", block: "abilityCheck", abilityField: "optional", abilityBlankLabel: "指定なし（カードで決定）", stackable: false, resolveAt: "action", payment: "minorUse" },
  // 衰弱: 数字なし=引いたスート1つの制御値を引いた数字分/ (-数字)=全制御値。通常は引いて決まるが、
  // 手動編集(効果編集ダイアログ)で対象制御値も指定できるよう abilityField 追加(空=全制御値)。
  // 適用側は targetAbility 指定=その制御値のみ/未指定=全制御値を既に扱う(conditions.mjs §3①)。
  "weakness":     { label: "衰弱",     group: "bs", img: "icons/svg/degen.svg",      type: "numeric", apply: "control", magnitudeField: true, abilityField: "optional", stackable: true },
  "capture":      { label: "捕縛",     group: "bs", img: "icons/svg/net.svg",        type: "block", block: "attackWith", weaponField: true, stackable: true, resolveAt: "action", payment: "majorAbandon" },
  // 酩酊: 減少量は固定(小-2 / 大-5)。小↔大は別BSで重なる。
  "doped-major":  { label: "酩酊(大)", group: "bs", img: "icons/svg/daze.svg",       type: "numeric", apply: "checkAndControl", fixedMagnitude: 5, stackable: false, resolveAt: "cleanup", becomes: "doped-minor" },
  "doped-minor":  { label: "酩酊(小)", group: "bs", img: "icons/svg/sleep.svg",      type: "numeric", apply: "checkAndControl", fixedMagnitude: 2, stackable: false, resolveAt: "cleanup" },
  // 萎縮/憎悪: -5 固定。対象(targetUuid)のみ可変。萎縮=対象ごと重複、憎悪=非重複。
  "fear":         { label: "萎縮",     group: "bs", img: "icons/svg/terror.svg",     type: "attackTarget", targetMode: "include", penalty: 5, targetField: true, stackable: true, resolveAt: "ownMainEnd" },
  "hatred":       { label: "憎悪",     group: "bs", img: "icons/svg/fire.svg",       type: "attackTarget", targetMode: "exclude", penalty: 5, targetField: true, stackable: false, resolveAt: "ownMainEnd" },
  "interference": { label: "電子妨害", group: "bs", img: "icons/svg/lightning.svg",  type: "computed", magnitudeField: true, stackable: false, resolveAt: "cleanup" },
  // 狼狽: ムーブアクション不可(moveActionBlockedBy)＋メジャーアクションの判定の達成値 -10
  // (majorCheckPenalty・gatherConditionCheckSources)。回復=マイナーアクションの使用(重圧と同型)。正本 Bad_Status「狼狽」
  "confusion":    { label: "狼狽",     group: "bs", img: "icons/svg/trap.svg",  type: "block", block: "move", majorCheckPenalty: 10, stackable: false, resolveAt: "action", payment: "minorUse" },
  // --- 戦闘不能(group: "incapacitation"。メインプロセス不可は blocksMainProcess で判定。効果値なし・非重複) ---
  // アイコンの使い分け: 髑髏=死そのもの(完全死亡)。気絶/失神=hazard
  // 共用・仮死/昏睡=unconscious 共用(段階の近い2種は共用の作法)。抹殺=cancel(社会的抹消)。
  // 負傷の既定(damage-chart: 肉体=blood/精神=sun/社会=padlock)と被るアイコンは避ける
  "faint":      { label: "気絶",     group: "incapacitation", img: "icons/svg/hazard.svg", type: "block", block: "mainProcess", stackable: false, resolveAt: "cutProgressionEnd" },
  "swoon":      { label: "失神",     group: "incapacitation", img: "icons/svg/hazard.svg", type: "block", block: "mainProcess", stackable: false, resolveAt: "cutProgressionEnd" },
  // 仮死/昏睡: **シーン終了(=退場)までに治療されなければ完全死亡**(Damage_Rules)。becomes は
  // 回復に限らない——同じ機構で悪化(死亡)も表す。昏睡も表記どおり完全死亡(精神崩壊ではない)
  "coma":       { label: "仮死",     group: "incapacitation", img: "icons/svg/unconscious.svg",       type: "block", block: "mainProcess", terminalPending: true, stackable: false, resolveAt: "exit", becomes: "dead" },
  "stupor":     { label: "昏睡",     group: "incapacitation", img: "icons/svg/unconscious.svg",       type: "block", block: "mainProcess", terminalPending: true, stackable: false, resolveAt: "exit", becomes: "dead" },
  "dead":       { label: "完全死亡", group: "incapacitation", img: "icons/svg/skull.svg",       type: "terminal", stackable: false },
  "mind-break": { label: "精神崩壊", group: "incapacitation", img: "icons/svg/stoned.svg",      type: "terminal", stackable: false },
  // 抹殺(社会): アクト終了時に残っていた場合、社会的に抹殺され闇に葬られる(死亡する)効果。
  // 適用はアクト終了時(ポストアクト・正本 Damage_Rules/Time_Management)＝**アクト中は行動できる**
  // (applyAtActEnd。blocksMainProcess の対象外)
  "erased":     { label: "抹殺",     group: "incapacitation", img: "icons/svg/cancel.svg",   type: "terminal", applyAtActEnd: true, stackable: false },
  // 行動不可(正本 Damage_Rules): 仮死/昏睡を治療した後の**2シーン**。
  // 「シーンへの登場も舞台裏判定も何もできない」——具体的には**登場判定が自動失敗**になり、
  // **舞台裏の手番が回らない**。期限はシーン番号(治療したシーン+2 から行動可)で、
  // 効果側の conditions.incapable.actableFromScene に持つ(シーン開始で解除)
  "incapable":  { label: "行動不可", group: "incapacitation", img: "icons/svg/pill.svg", type: "block", block: "mainProcess", blocksAppearance: true, blocksBackstage: true, stackable: false },
  // 支配: 特殊な精神ダメージのタグ。支配されたキャラクターは RL 操作に
  // なる=自動化なしで運用できる範囲(type なし=行動ブロックもロスト処理も持たないマーカー)。
  // 付与は、攻撃した人の効果(damage.dealtReplaceTag/dealtAddTag)経由: 昏睡/精神崩壊の置き換え・抹殺への追加。
  // 解除: 上書き由来=昏睡と同じ(治療目標値20・replacedFrom フラグが根拠)/追加由来=追加元の
  // チャートの治療と同時(woundSource 紐づきで除去)。
  "dominated":  { label: "支配",     group: "incapacitation", img: "icons/svg/paralysis.svg",     stackable: false },
};

/**
 * 全コンディション(BS → 戦闘不能 → 肉体 → 精神 → 社会)の統合レジストリ。
 * 負傷状態(肉体/精神/社会)は damage-chart.mjs から取り込む(buildDamageStates)。
 */
export const CONDITION_KINDS = Object.freeze({ ...BS_AND_INCAPACITATION, ...buildDamageStates() });

/**
 * 状態を受けたシーン(flags.receivedScene = {act: アクトのジャーナルの ID, number})の表示。回復対象の選択で出す。
 * アクトは名前で出す。アクトが見つからなければ ID は出さず、シーンの番号だけにする。
 * @param {?{act?:string, number?:?number}} scene
 * @param {{get:(id:string)=>?{name:string}}} journal アクトを引く先(game.journal)
 * @returns {string} 番号が無ければ空
 */
export function receivedSceneLabel(scene, journal) {
  if (scene?.number === undefined || scene?.number === null) return "";
  const actName = scene.act ? journal?.get?.(scene.act)?.name ?? "" : "";
  return actName ? `（受けたシーン: ${actName} / シーン${scene.number}）` : `（受けたシーン: シーン${scene.number}）`;
}

/**
 * 状態の表示名。**戦闘不能のタグはルールブックの表記どおり ［］ でくくる**——［完全死亡］［精神崩壊］
 * ［抹殺］［気絶］［仮死］［支配］等。
 * BS・負傷(ダメージそのもの)は名前のまま。`quote` は文中で名前を区切る既存の書式(「恐慌」を付与 等)で、
 * 戦闘不能は ［］ が区切りを兼ねるので付けない。**状態を名前で出す箇所は必ずこの関数を通す**。
 * @param {string} kind 状態キー(CONDITION_KINDS のキー)
 * @param {{quote?: boolean}} [opts] quote=文中で 「」 でくくる(戦闘不能は ［］ のまま)
 * @returns {string}
 */
export function conditionDisplayName(kind, { quote = false } = {}) {
    const def = CONDITION_KINDS[kind];
    const label = def?.label ?? String(kind ?? "");
    if (def?.group === "incapacitation") return `［${label}］`;
    return quote ? `「${label}」` : label;
}

/** 状態キー → 表示ラベル。効果の要約表示など、状態を名前で出す箇所で使う。 */
export function conditionStatusLabels() {
    return Object.fromEntries(Object.keys(CONDITION_KINDS).map(kind => [kind, conditionDisplayName(kind)]));
}

/** group キー → 表示ラベル(ドロップダウンのグループ見出し)。 */
export const CONDITION_GROUP_LABELS = Object.freeze({
  bs:             "バッドステータス",
  incapacitation: "戦闘不能",
  physical:       "肉体ダメージ",
  mental:         "精神ダメージ",
  social:         "社会ダメージ",
});

/**
 * AE が持つ condition 種別を**すべて**返す。1 つの ActiveEffect は複数の状態(statuses)を
 * 持てるため、該当する status id を漏れなく集める。`flags…conditionKind` は
 * フォールバック。CONFIG.statusEffects の独自 flags が付与時に伝播しない環境でも status id から得る。
 * @param {object} effect ActiveEffect(statuses / flags)
 * @returns {string[]} CONDITION_KINDS のキー配列
 */
export function getConditionKinds(effect) {
  if (effect?.type === "enchantment") return [];
  const out = [];
  const st = effect?.statuses;
  const ids = st instanceof Set ? [...st] : (Array.isArray(st) ? st : []);
  for (const id of ids) if (CONDITION_KINDS[id] && !out.includes(id)) out.push(id);
  const flagKind = effect?.flags?.[SYSTEM_ID]?.conditionKind;
  if (flagKind && CONDITION_KINDS[flagKind] && !out.includes(flagKind)) out.push(flagKind);
  return out;
}

/** AE の代表 condition 種別(先頭)。複数判定が不要な箇所の簡便用。 */
export function getConditionKind(effect) {
  return getConditionKinds(effect)[0] ?? null;
}

/**
 * ActiveEffect が持つ condition 設定を**配列**で返す(状態1つにつき1要素)。
 * 効果値は **kind 別キー** `flags.tokyo-nova-axleration.conditions[<kind>]` に保持する
 * (複数状態を1 AE に載せても各々別に設定できる)。旧フラットフラグはフォールバックで読む。
 * @param {object} effect ActiveEffect(name / active / statuses / flags / id)
 * @returns {Array<object>}
 */
/**
 * 項目を置き換えた負傷(entryReplacedBy)の定義: その項目の効果(付ける状態・負傷そのものの効果)を外し、
 * 名前と分類だけ残す。効果は置き換えた状態が担う。
 * @param {?object} def
 * @param {?string[]} replacedBy
 * @returns {?object}
 */
export function entryReplacedDef(def, replacedBy) {
  if (!def || def.type !== "wound" || !replacedBy?.length) return def;
  return { label: def.label, group: def.group, img: def.img, type: def.type };
}

export function readConditions(effect) {
  const f = effect?.flags?.[SYSTEM_ID] ?? {};
  const perKind = f.conditions ?? {};
  return getConditionKinds(effect).map(kind => {
    const def = entryReplacedDef(CONDITION_KINDS[kind] ?? null, f.entryReplacedBy);
    const v = perKind[kind] ?? {};
    // 効果量: 固定(fixedMagnitude)があればそれ。無ければ可変フラグ。
    const magnitude = def?.fixedMagnitude !== undefined
      ? def.fixedMagnitude
      : (Number(v.magnitude ?? f.magnitude ?? 0) || 0);
    return {
      kind,
      label:         def?.label ?? kind,
      def,
      name:          effect.name || conditionDisplayName(kind) || "(無名効果)",
      identity:      `${effect.id ?? ""}:${kind}`,
      active:        effect.active !== false,
      stackable:     def?.stackable === true, // BS ごとにルール固定(切替不可)
      magnitude,
      // メジャーアクションの判定の達成値への修正の大きさ(狼狽=10)。無い種別は0
      majorCheckPenalty: Number(def?.majorCheckPenalty) || 0,
      targetAbility: v.targetAbility || f.targetAbility || null,
      targetUuid:    v.targetUuid || f.targetUuid || null,
      targetWeapon:  v.targetWeapon || f.targetWeapon || null,
      // 負傷が使用不可/ペナルティにする「特定技能」の選択結果(社会/コネの付与時確定・識別キー)。
      // 固定技能(知覚/信用)は def 側に持つため、ここは選択型のみ埋まる。
      targetSkill:   v.targetSkill || f.targetSkill || null,
      // 次シーン発火の休眠: sceneDeferred な負傷は発火(シーン開始の境界処理が sceneFired を立てる)まで休眠。
      // 付与経路に依らず def から導出する(instance フラグの設定漏れを避ける)。
      pendingScene:  def?.sceneDeferred === true && (v.sceneFired ?? f.sceneFired) !== true,
      targetMode:    def?.targetMode ?? null,
      durationUnit:  v.durationUnit ?? f.durationUnit ?? null,
    };
  });
}

/**
 * 付ける状態の強度に、与える側(system.condition.dealt.<種別>)と受ける側(system.condition.taken.<種別>)の
 * 加算を足したデータを返す。強度の欄がある種別だけ。結果は0未満にしない。
 * ダウングレード・アップグレード・上書きの行は、もとの強度に加算を足した後の値に効く
 * (PPスキン「邪毒の強度に－1(最低1)」＝加算 -1 とアップグレード 1)。
 * 数字がまだ決まっていない状態(カードを引いて決める衰弱)には足さない。元のデータは書き換えない。
 * @param {object} data 付ける効果のデータ
 * @param {{dealt?:Array<object>, taken?:Array<object>, evaluateDealt?:Function, evaluateTaken?:Function, context?:object}} buffs
 *   使用者・付与先の効果一覧(collectActorEffectBuffs)と、それぞれの値の評価。context は付ける場面
 *   (攻撃の武器・grantFromStyleSkill)で、修正の行の条件を読む(Lポイズン)
 * @returns {object}
 */
export function applyConditionMagnitudeMods(data, { dealt = [], taken = [], evaluateDealt = Number, evaluateTaken = Number, context = null } = {}) {
  const sum = rows => rows.reduce((s, r) => s + (r.finalRule ? 0 : (Number(r.value) || 0)), 0);
  let copy = null;
  for (const kind of getConditionKinds(data)) {
    const def = CONDITION_KINDS[kind];
    if (!def?.magnitudeField || def.fixedMagnitude !== undefined) continue;
    const rows = [...gatherConditionMagnitudeSources(dealt, "conditionDealt", kind, evaluateDealt, context),
      ...gatherConditionMagnitudeSources(taken, "conditionTaken", kind, evaluateTaken, context)];
    const delta = sum(rows);
    const finalRules = rows.filter(r => r.finalRule).map(r => r.finalRule);
    if (!delta && !finalRules.length) continue;
    const f = data.flags?.[SYSTEM_ID] ?? {};
    const v = f.conditions?.[kind] ?? {};
    const base = Number(v.magnitude ?? f.magnitude ?? 0) || 0;
    if (conditionNeedsDraw(kind, { targetAbility: v.targetAbility || f.targetAbility || null, magnitude: base })) continue;
    copy ??= (globalThis.foundry?.utils?.deepClone ?? structuredClone)(data);
    copy.flags ??= {};
    const cf = copy.flags[SYSTEM_ID] ??= {};
    cf.conditions = { ...(cf.conditions ?? {}), [kind]: { ...(cf.conditions?.[kind] ?? {}),
      magnitude: Math.max(0, applyChangeOps(base + delta, finalRules)) } };
  }
  return copy ?? data;
}

const cloneData = (data) => (globalThis.foundry?.utils?.deepClone ?? structuredClone)(data);

/**
 * 付けるときに決まるBSの値を入れたデータを返す(元のデータは書き換えない)。
 * - `cardFrom: "check"`: 付けたカードの判定のカードで決める(大音声「この［BS：衰弱］のカードは、このスタイル技能に
 *   判定したカード」)。スートで制御値、衰弱は数字で強度。判定のカードが分からなければそのまま(山札から引く)
 * - `durationNote: "治療まで"` を、ダメージのカードから付けたとき: そのカードを記録する(凶刃「〈凶刃〉を組み合わせて
 *   与えたダメージを治療するまで回復しない」。そのカードの負傷が残っている間は回復しない＝time-boundary)
 * - 持続「与えたダメージを治療するまで」の効果にも、同じくカードを記録する(〈アタッチメント〉)
 * - 萎縮・憎悪の対象: 効果に書いていなければ、付けた人(触れえざる者「この［BS：萎縮］の対象はあなたとなる」)
 * @param {object} data 付ける効果のデータ
 * @param {{result?:?{suit?:string, cardValue?:number}, damageMessageId?:?string, granterUuid?:?string}} context
 *   granterUuid は付けた人(自分に付けるときは渡さない)
 * @returns {object}
 */
export function applyConditionGrantContext(data, { result = null, damageMessageId = null, granterUuid = null } = {}) {
  const conds = data?.flags?.[SYSTEM_ID]?.conditions ?? {};
  const fromCheck = Object.keys(conds).filter(k => conds[k]?.cardFrom === "check" && SUIT_TO_ABILITY[result?.suit]);
  const untreated = !!damageMessageId && (data?.flags?.[SYSTEM_ID]?.tnxDuration === "damageTreated"
    || Object.values(conds).some(v => v?.durationNote === "治療まで"));
  const aimed = granterUuid ? [...(data?.statuses ?? [])]
    .filter(k => CONDITION_KINDS[k]?.targetField === true && !conds[k]?.targetUuid) : [];
  if (!fromCheck.length && !untreated && !aimed.length) return data;
  const copy = cloneData(data);
  const f = ((copy.flags ??= {})[SYSTEM_ID] ??= {});
  for (const kind of aimed) (f.conditions ??= {})[kind] = { ...(f.conditions[kind] ?? {}), targetUuid: granterUuid };
  for (const kind of fromCheck) {
    const v = f.conditions[kind];
    v.targetAbility = SUIT_TO_ABILITY[result.suit];
    if (kind === "weakness") v.magnitude = Number(result.cardValue) || 0;
    delete v.cardFrom;
  }
  if (untreated) f.untreatedDamage = damageMessageId;
  return copy;
}

/**
 * 付ける人が制御値を指定するBS(`abilityChoice`。剣気放出「あなたが指定したスート」・ダーティファイト「あなたが
 * 指定した制御値」)。`abilityChoiceWhen` は指定してよい条件(キーの [ ] の中と同じ書き方。付ける人の状態で読む)。
 * 制御値が決まっているものは除く。
 * @param {object} data
 * @returns {Array<{kind:string, when:string}>}
 */
export function conditionAbilityChoices(data) {
  const conds = data?.flags?.[SYSTEM_ID]?.conditions ?? {};
  return Object.entries(conds).filter(([, v]) => v?.abilityChoice === true && !v.targetAbility)
    .map(([kind, v]) => ({ kind, when: String(v.abilityChoiceWhen ?? "").trim() }));
}

/**
 * BSの制御値を入れたデータを返す(指定の印は残さない。元のデータは書き換えない)。
 * @param {object} data
 * @param {string} kind
 * @param {string} ability reason / passion / life / mundane
 * @returns {object}
 */
export function setConditionAbility(data, kind, ability) {
  const copy = cloneData(data);
  const v = copy.flags[SYSTEM_ID].conditions[kind];
  v.targetAbility = ability;
  delete v.abilityChoice;
  delete v.abilityChoiceWhen;
  return copy;
}

/** AE の代表 condition(先頭)。後方互換・単一前提の簡便用。 */
export function readCondition(effect) {
  return readConditions(effect)[0] ?? null;
}

/**
 * 適用中の負傷(等)が持つ部位スロット修正(partSlotMod)を集計する。
 * 例: 肉体7「腕部損傷」= 片手持ち −1(適用中のみ・治療で負傷が消えれば戻る)。
 * 同種の負傷が複数あれば加算する(両腕損傷=−2 等)。
 * 入力は **実効コンディション行**(`getEffectiveConditions` の出力)。無効(active=false)・
 * **無視ゲート済み(effectIgnored)** の行は集計しない。合成は partSlotsEffective(character-base →
 * buildEffectivePartSlots)が行う。
 * @param {Array<object>} conditions readConditions + effectIgnored 済みの行(getEffectiveConditions)
 * @returns {Map<string, number>} 部位キー(旧データはラベル) → デルタ(負値)。照合はキー優先・ラベル後方互換
 */
export function gatherPartSlotMods(conditions) {
  const mods = new Map();
  for (const c of (conditions ?? [])) {
    if (!c || c.active === false || c.effectIgnored) continue;
    const m = c.def?.partSlotMod;
    if (m?.part) mods.set(m.part, (mods.get(m.part) ?? 0) + (Number(m.delta) || 0));
  }
  return mods;
}

// ───────── コンディション効果の無視ゲート(ignore.*) ─────────
// 「自分が受けているコンディションの効果(数値ペナルティ・行動制限の両方)を消費段階で無視する」
// 対象自己ゲート。タグ・BS・負傷そのものは残す(除去しない)。正本キー: Active_Effects.md「通常AE：ダメージ・状態」。
// 実効コンディションを実効果として読む箇所は必ず getEffectiveConditions を経由する(生の
// readConditions/actor.effects 直読みは ignore が効かない=readFlag と同じ「必ず経由」規約)。

/**
 * 無視ルール(parseEffectTargetKey の scope:"ignore")が、あるコンディションに一致するか(純関数)。
 * @param {{mode:string, group?:string, kind?:string, category?:?string, entry?:number}} rule
 * @param {{group?:?string, kind?:string, damageCategory?:?string, damageEntry?:?number, recovering?:boolean}} ctx
 *   コンディションの分類/由来のダメージの系統とチャートの番号・この判定で回復しようとしている状態か
 * @returns {boolean}
 */
export function ignoreRuleMatches(rule, { group, kind, damageCategory, damageEntry = null, recovering = false } = {}) {
  if (!rule) return false;
  switch (rule.mode) {
    case "all":    return true;
    case "group":  return rule.group === group;
    case "kind":   return rule.kind === kind;
    case "recovering": return recovering;
    // ダメージ由来系統(無視は damageCategory があるときだけ・系統 null=全ダメージ由来・番号があればその項目だけ)
    case "damage": return damageCategory !== null && damageCategory !== undefined
      && (rule.category === null || rule.category === damageCategory)
      && (rule.entry === undefined || rule.entry === damageEntry);
    default:       return false;
  }
}

/**
 * 正規形の effects(collectActorEffectBuffs 相当)から ignore.* ルールを集める(純関数)。
 * 各ルールに供給元(効果名 `source`)を添える(バッヂ tooltip「『〈供給元〉』により無視」用)。
 * キーの条件のうち、アイテムの値の条件([level==3] 等。〈シェイクオフ〉)は効果を持つアイテム自身(bearer)の値で、
 * 判定についての条件([combined.close_wounds==1] 等)はこの判定の文脈で見る。満たさない行は規則にしない。
 * @param {Array<{name?:string, active?:boolean, changes?:Array<{key:string}>}>} effectBuffs
 * @param {{reaction?:boolean, context?:?object}} [options] context=この判定の文脈(TnxCheckFlow._checkContext)。
 *   判定の外では渡さない(判定についての条件を持つ行は効かない)
 * @returns {Array<object>} parseEffectTargetKey の scope:"ignore" 結果 + { source }
 */
export function gatherIgnoreRules(effectBuffs, { reaction = false, context = null } = {}) {
  const rules = [];
  for (const e of (effectBuffs ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      if (p?.scope !== "ignore" || (p.reactionOnly && !reaction)) continue;
      if (!effectRowConditionsMet(p.conditions, e, context)) continue;
      rules.push({ ...p, source: e?.name });
    }
  }
  return rules;
}

/**
 * アクターの実効コンディション一覧を返す唯一の正規アクセサ。各行(readConditions の要素)に
 * `effectIgnored`(その効果が ignore ゲートで無視されているか)を付与する。コンディションを**実効果として
 * 読む箇所は必ず本関数を経由**し、`effectIgnored` の行を飛ばす。存在自体(タグ・回復・治療・カスケード・
 * バッヂ表示)は別途 readConditions/actor.effects を使う(無視されても残るため)。
 * ダメージ由来の系統とチャートの番号は、各効果の woundCategory(負傷自身)または woundSource→元負傷の woundCategory で辿る。
 * @param {Actor} actor
 * @param {{reaction?:boolean, context?:?object}} [options] context=この判定の文脈。recoveringIds に、この判定で
 *   回復しようとしている状態の効果の id を持つ(キー ignore.recovering)
 * @returns {Array<object>} readConditions の各行 + { effectIgnored:boolean }
 */
export function getEffectiveConditions(actor, { reaction = false, context = null } = {}) {
  const buffs = checkEffectBuffs(actor, context);
  const rules = gatherIgnoreRules(buffs, { reaction, context });
  const modifierRules = gatherConditionModifierRules(buffs);
  // 負傷(woundCategory を持つ効果) → 系統とチャートの番号(状態の種類 phys-10 の数)
  const woundOf = (f) => (f?.woundCategory
    ? { damageCategory: f.woundCategory, damageEntry: Number(/-(\d+)$/.exec(f.conditionKind ?? "")?.[1]) || null } : null);
  const wounds = new Map();
  for (const e of (actor?.effects ?? [])) {
    const wound = woundOf(e.flags?.[SYSTEM_ID]);
    if (wound) wounds.set(e.id, wound);
  }
  const out = [];
  const consume = (effect) => {
    if (effect?.disabled) return;
    const f = effect?.flags?.[SYSTEM_ID] ?? {};
    const { damageCategory = null, damageEntry = null } = woundOf(f) ?? wounds.get(f.woundSource) ?? {};
    // 手動オーバーライド(卓ツール・バッヂのコンテキストメニュー): このインスタンスの効果を止める。
    // ignore.* AE ルールと同じ effectIgnored に合流する(第2ソース)。
    const manuallyIgnored = f.manuallyIgnored === true;
    const recovering = (context?.recoveringIds ?? []).includes(effect?.id);
    for (const c of readConditions(effect)) {
      const group = c.def?.group ?? null;
      const matched = rules.filter(r => ignoreRuleMatches(r, { group, kind: c.kind, damageCategory, damageEntry, recovering }));
      // 供給元名(重複排除・tooltip 用)。ルール由来のみ(手動は別途 manuallyIgnored で示す)
      const ignoredBy = [...new Set(matched.map(r => r.source).filter(Boolean))].join("・");
      out.push({ ...applyConditionModifierRules(c, modifierRules),
        effectIgnored: manuallyIgnored || matched.length > 0, ignoredBy, manuallyIgnored });
    }
  };
  for (const e of (actor?.effects ?? [])) consume(e);
  for (const item of (actor?.items ?? [])) {
    for (const e of (item.effects ?? [])) {
      if (!effectAutoApplies(e)) continue; // 使用時付与用ペイロードは自動では効かない
      consume(e);
    }
  }
  return out;
}

/**
 * 受けているバッドステータスの数(条件 bs.self)。効果を無視しているBSも、受けているうちに数える。
 * @param {Array<object>} conditions getEffectiveConditions の行
 * @returns {number}
 */
export function countBadStatuses(conditions) {
  return (conditions ?? []).filter(c => c.active && c.def?.group === "bs").length;
}

/**
 * バッドステータスとして数える効果(flags.countsAsBadStatus。〈破砕剣〉の「この効果はバッドステータスとして扱い」)の数。
 * 重ねて受けていれば重ねた数だけ数える。無効にした効果は数えない(無視しているバッドステータスと同じく、
 * 抑止されていても受けてはいるので数える)。
 * @param {?{effects?:Iterable<object>}} actor
 * @returns {number}
 */
export function countEffectBadStatuses(actor) {
  let n = 0;
  for (const e of (actor?.effects ?? [])) {
    if (!e || e.disabled === true) continue;
    if (e.flags?.[SYSTEM_ID]?.countsAsBadStatus === true) n++;
  }
  return n;
}

/**
 * 受けているBSの修正を変える効果(system.condition.<種別>.modifier)を集める(純関数)。
 * 値は数字だけ(ルール文の修正の値=マイナス)。type: override=その修正に変更 / それ以外=修正に足す。
 * @param {Array<{active?:boolean, changes?:Array<{key:string, value:any, type?:string, mode?:number}>}>} effectBuffs
 * @returns {Array<{kind:string, override:boolean, value:number}>}
 */
export function gatherConditionModifierRules(effectBuffs) {
  const rules = [];
  for (const e of (effectBuffs ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      if (p?.scope !== "conditionModifier") continue;
      const value = Number(String(c.value ?? "").trim());
      if (!Number.isFinite(value)) continue;
      rules.push({ kind: p.selector, override: c.type === "override" || c.mode === 5, value });
    }
  }
  return rules;
}

/**
 * BSの行の修正の大きさ(数値のBS=magnitude・狼狽=majorCheckPenalty)に、修正を変える効果を乗せる(純関数)。
 * 上書きは複数あれば有利なもの(修正が大きい=マイナスが小さい)、その後に加算を足す。修正はプラスにしない(最大0)。
 * @param {object} row readConditions の1行
 * @param {Array<{kind:string, override:boolean, value:number}>} rules gatherConditionModifierRules の結果
 * @returns {object}
 */
export function applyConditionModifierRules(row, rules) {
  const own = (rules ?? []).filter(r => r.kind === row?.kind);
  if (!own.length) return row;
  const field = row.majorCheckPenalty ? "majorCheckPenalty" : (row.def?.type === "numeric" ? "magnitude" : null);
  if (!field) return row;
  const overrides = own.filter(r => r.override).map(r => r.value);
  let modifier = overrides.length ? Math.max(...overrides) : -(Number(row[field]) || 0);
  for (const r of own) if (!r.override) modifier += r.value;
  return { ...row, [field]: Math.max(0, -modifier) };
}

/**
 * ムーブアクションを止めるBS(狼狽)の表示名を返す。止めるものが無ければ null。
 * @param {Array<object>} conditions 実効コンディション(effectIgnored を除いたもの)
 * @param {{value?:string, actionName?:string}|null} timing 用途の実効タイミング
 * @returns {?string}
 */
export function moveActionBlockedBy(conditions, timing) {
  if (timing?.value !== "action" || timing?.actionName !== "move") return null;
  const c = (conditions ?? []).find(x => x?.active !== false && !x.pendingScene && x.def?.block === "move");
  return c ? c.name : null;
}

/**
 * kind 定義がメインプロセス不可を意味するか(カット進行の行動可否読み取り)。
 * block:"mainProcess"(気絶/失神/仮死/昏睡)と terminal(完全死亡/精神崩壊)が該当。
 * **抹殺は該当しない**(applyAtActEnd＝アクト終了時に残っていた場合に適用される効果であり、
 * アクト中は行動できる)。支配(dominated)は操作者が変わるだけで
 * メインプロセス自体は行えるため該当しない。
 * @param {object|null} def CONDITION_KINDS の定義
 * @returns {boolean}
 */
export function blocksMainProcess(def) {
  return def?.block === "mainProcess" || (def?.type === "terminal" && def?.applyAtActEnd !== true);
}

/**
 * アクターがメインプロセスを行えない状態か(戦闘不能系タグの読み取り・無視ゲート済み)。
 * トラッカーの手番確認(イニシアチブの AR−1)が読む。脱落マーク(combatant.defeated)は
 * 呼び出し側(participantOf)が別途合流する。
 * @param {Actor} actor
 * @returns {boolean}
 */
export function actorCannotMainProcess(actor) {
  return getEffectiveConditions(actor)
    .some(c => c.active !== false && !c.effectIgnored && blocksMainProcess(c.def));
}

/**
 * ある状態(kind)が `inflicts` で付与する別状態の **ActiveEffect 生成データ**を返す。
 * 状態のみ(changes なし=コンディション)＋必要フラグ。ダメージ/カスケード由来は hideFromList=true で
 * AE 本体をリスト非表示(供給元が浮くため。状態アイコンは出る)。純粋関数(Foundry 非依存)。
 *
 * - ability:        付与状態の targetAbility(重圧の理性 等)
 * - controlNegate:  そのまま付与し、`pendingControlNegate` フラグで保持(制御判定での無効/降格は
 *                   flow/condition-resolution.mjs が解決する)
 * - duration:       `durationNote` フラグで保持(「治療まで」の回復の保留は rules/time-boundary.mjs が読む)
 *
 * @param {string} kind
 * @param {{hidden?:boolean}} [opts]
 * @returns {Array<object>} createEmbeddedDocuments("ActiveEffect", ...) 用のデータ配列
 */
export function buildInflictedEffectsData(kind, { hidden = true } = {}) {
  const def = CONDITION_KINDS[kind];
  const out = [];
  for (const inf of (def?.inflicts ?? [])) {
    const idef = CONDITION_KINDS[inf.kind];
    if (!idef) continue;
    const cond = {};
    if (inf.ability) cond.targetAbility = inf.ability;
    if (inf.duration) cond.durationNote = inf.duration;
    if (inf.controlNegate) cond.pendingControlNegate = inf.controlNegate;
    const flags = { conditionKind: inf.kind, hideFromList: hidden };
    if (Object.keys(cond).length) flags.conditions = { [inf.kind]: cond };
    out.push({
      name:     conditionDisplayName(inf.kind),
      img:      idef.img ?? "icons/svg/aura.svg",
      statuses: [inf.kind],
      flags:    { [SYSTEM_ID]: flags },
    });
  }
  return out;
}

/**
 * 負傷のチャート値(治療目標値式 @condition.woundValue に載せる値)を返す(純関数)。
 * 保存された woundValue(発生時の最終ダメージ値・21 超もあり得る=保存値のみが知る)を優先し、
 * 無ければ kind のチャート行番号から導出する——ダメージ適用フロー(applyDamageChartResult)を
 * 通らずに付与された負傷(トークンのステータストグル・手動作成)は woundValue フラグを持たないため。
 * 負傷でない効果(BS・戦闘不能タグ等)は 0。
 * @param {ActiveEffect|object} effect
 * @returns {number}
 */
export function woundChartValue(effect) {
  const stored = Number(effect?.flags?.[SYSTEM_ID]?.woundValue);
  if (Number.isFinite(stored) && stored > 0) return stored;
  return getDamageChartValue(getConditionKinds(effect)[0]);
}

/**
 * ダメージチャートの項目が付ける状態を、攻撃した人の効果で変える(Foundry 非依存・純関数)。
 * 攻撃した人の AE(damage.dealtReplaceTag.<元の状態>/damage.dealtAddTag.<元の状態>・値=CONDITION_KINDS のキー。
 * 〈洗脳〉〈憑依〉)を、ダメージのカードと負傷の印 tagMods で運ぶ:
 * - replace: 付与されようとするタグを別のタグへ置き換える(例 昏睡/精神崩壊→支配)。
 *   置換後の効果に `replacedFrom`(元タグ)を記録する=上書き由来の支配は治療で「昏睡と同じ」
 *   (目標値20)とする根拠。チャート項目由来の条件(controlNegate 等)は新タグへ引き継ぐ
 *   (無効化条件はダメージ結果の性質として持ち越す)。
 * - add: 元タグが付与されるとき追加のタグも付与する(例 抹殺に支配を追加)。`addedFrom` を記録。
 *   追加分も同じ負傷に紐づく(woundSource 付与は呼び出し側の共通処理)=追加元チャートの治療で
 *   同時に解除される。
 * 未知のタグキー(CONDITION_KINDS に無い値)は無視する。
 * @param {Array<object>} dataList buildInflictedEffectsData の結果
 * @param {{replace?: Record<string,string>, add?: Record<string,string[]>}|null} mods gatherDamageTagMods の結果
 * @returns {Array<object>}
 */
export function applyDamageTagMods(dataList, mods) {
  if (!mods) return dataList;
  const out = [];
  for (const d of (dataList ?? [])) {
    const orig = d.statuses?.[0];
    let entry = d;
    const to = mods.replace?.[orig];
    if (to && to !== orig && CONDITION_KINDS[to]) {
      const ndef = CONDITION_KINDS[to];
      const f = d.flags?.[SYSTEM_ID] ?? {};
      const conds = f.conditions?.[orig];
      entry = {
        ...d,
        name:     conditionDisplayName(to),
        img:      ndef.img ?? "icons/svg/aura.svg",
        statuses: [to],
        flags: { [SYSTEM_ID]: {
          conditionKind: to,
          hideFromList:  f.hideFromList === true,
          replacedFrom:  orig,
          ...(conds ? { conditions: { [to]: conds } } : {}),
        } },
      };
    }
    out.push(entry);
    for (const addTo of (mods.add?.[orig] ?? [])) {
      const adef = CONDITION_KINDS[addTo];
      if (!adef || addTo === entry.statuses?.[0]) continue;
      out.push({
        name:     conditionDisplayName(addTo),
        img:      adef.img ?? "icons/svg/aura.svg",
        statuses: [addTo],
        flags:    { [SYSTEM_ID]: { conditionKind: addTo, hideFromList: true, addedFrom: orig } },
      });
    }
  }
  return out;
}

/**
 * 重複排除(同一効果の重複適用不可)を施した値リストを返す共通処理。
 * 非 stackable は identity ごとに最も有利(最大)1つ、stackable は全て。
 * ここでの value は「ペナルティ量(正)」を想定し、最大採用＝最も重いペナルティ。
 * @param {Array<{identity:string, stackable:boolean, name:string, value:number}>} entries
 * @returns {Array<{name:string, value:number}>}
 */
function dedupeEntries(entries) {
  const byIdentity = new Map();
  const stackables = [];
  for (const e of entries) {
    if (e.stackable) stackables.push({ name: e.name, value: e.value });
    else {
      const prev = byIdentity.get(e.identity);
      if (!prev || e.value > prev.value) byIdentity.set(e.identity, { name: e.name, value: e.value });
    }
  }
  return [...byIdentity.values(), ...stackables];
}

/**
 * 判定への condition 由来の達成値修正を {name, value} で返す(value は符号付き＝ペナルティは負)。
 * 判定バフ(アイテム)の内訳と統合してチャート表示・達成値合算に用いる。
 *
 * 扱う型:
 * - numeric(酩酊): apply に "Check" を含む kind は**上方判定のみ** -magnitude。
 * - attackTarget(萎縮/憎悪): isAttack かつ対象照合一致時 -penalty(照合は呼び出し側が解決し
 *   targetMatched を渡す)。
 * computed(電子妨害)の算出値は呼び出し側で magnitude 相当を解決し本関数に numeric として渡す。
 *
 * @param {Array<object>} conditions readCondition() 済みの配列
 * @param {{upward:boolean, isAttack:boolean, targetMatched:boolean}} ctx
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherConditionCheckSources(conditions, ctx) {
  const entries = [];
  // condition の非 stackable は「同じ kind は重複しない」(同名 BS は複数発生しない)。
  // よって dedup キーは effect identity でなく **kind**。stackable(萎縮等)は重ねる。
  for (const c of (conditions ?? [])) {
    if (!c || !c.active || c.pendingScene) continue;
    // 数値修正型: 上方判定の達成値に -magnitude(制御は派生側で別途)
    if (c.def?.type === "numeric" && /check/i.test(c.def?.apply ?? "")) {
      if (ctx?.upward && c.magnitude) {
        entries.push({ identity: c.kind, stackable: c.stackable, name: c.name, value: -c.magnitude });
      }
    }
    // メジャーアクションの判定の達成値(狼狽 -10)。上方判定のみ
    if (c.majorCheckPenalty && ctx?.upward && ctx?.majorAction) {
      entries.push({ identity: c.kind, stackable: c.stackable, name: c.name, value: -c.majorCheckPenalty });
    }
    // 条件付き攻撃判定デバフ(萎縮/憎悪)
    if (c.def?.type === "attackTarget" && ctx?.isAttack) {
      const matched = ctx.targetUuids ? ctx.targetUuids.includes(c.targetUuid) : ctx.targetMatched;
      const hit = c.targetMode === "include" ? matched : !matched;
      if (hit) {
        entries.push({ identity: c.kind, stackable: c.stackable, name: c.name, value: -(c.def.penalty ?? 0) });
      }
    }
    // 特定技能への達成値ペナルティ(眼部損傷=〈知覚〉-5): 判定参加技能(組み合わせ含む)に
    // 対象識別キーが含まれれば -value。技能の識別は名前でなく識別キーで行う。
    if (c.def?.skillPenalty && ctx?.upward) {
      const sp = c.def.skillPenalty;
      if (sp.skillKey && (ctx.skillKeys ?? []).includes(sp.skillKey)) {
        entries.push({ identity: c.kind, stackable: c.stackable, name: c.name, value: -(sp.value ?? 0) });
      }
    }
  }
  // ペナルティは絶対値の大きい方＝最も不利を最大採用するため、いったん正に変換して dedupe
  const deduped = dedupeEntries(entries.map(e => ({ ...e, value: Math.abs(e.value) })));
  return deduped.map(e => ({ name: e.name, value: -e.value }));
}

/**
 * condition による制御値の減少量を返す。`apply` に "control" を含む numeric 型。
 * - `targetAbility` 指定あり(衰弱の数字なし)→ その能力値のみ。
 * - 指定なし(衰弱(-数字)・酩酊)→ 全制御値(`all`)。
 * 非 stackable(酩酊)は同 kind で重複排除、stackable(衰弱)は重ねる。
 * @param {Array<object>} conditions readConditions() 済みの配列
 * @returns {{all:number, byAbility:Object<string,number>}} 正の減少量
 */
export function gatherConditionControlPenalty(conditions) {
  const allEntries = [];
  const abilityEntries = {};
  for (const c of (conditions ?? [])) {
    if (!c?.active) continue;
    if (c.def?.type !== "numeric" || !/control/i.test(c.def?.apply ?? "") || !c.magnitude) continue;
    const entry = { identity: c.kind, stackable: c.stackable, name: c.name, value: c.magnitude };
    if (c.targetAbility) (abilityEntries[c.targetAbility] ??= []).push(entry);
    else allEntries.push(entry);
  }
  const sum = (es) => dedupeEntries(es).reduce((s, e) => s + e.value, 0);
  const byAbility = {};
  for (const [ab, es] of Object.entries(abilityEntries)) byAbility[ab] = sum(es);
  return { all: sum(allEntries), byAbility };
}

/** 電子妨害がアウトフィット個数を数えるカテゴリ(武器/サイバーウェア/トロン=大、アーマーギア/サイコアプリ=小)。 */
const JAMMING_MAJOR = ["weapon", "cyberware", "tron"];
const JAMMING_MINOR = ["armorGear", "psychoApp"];
// ウェットの識別キーと判定は helpers.mjs(修正の行の条件 self.wet も読む)
export { WET_IDENT_KEY, isWetActor };

/**
 * 電子妨害で数える、準備しているアウトフィット(準備の要らないものを含む)の記述子({@link computeJammingPenalty} の入力)。
 * コンバインした2つは1つのアウトフィットとして数え、分類は両方、電制は高い方にする(準備は見た目の元)。
 * @param {Iterable<{type?:string, uuid?:string, system:object}>} items キャラクターのアイテム
 * @returns {Array<{majorCategory:?string, minorCategory:?string, additionalCategories:Array<object>, hack:?number, identKey:?string}>}
 */
export function preparedOutfitDescriptors(items) {
  const out = [];
  for (const item of combinedValueItems(items)) {
    const s = item?.system;
    if (!s || s.combineHidden === true) continue;
    const noPrepare = typeof s.noPrepareRequiredTotal === "boolean" ? s.noPrepareRequiredTotal : s.noPrepareRequired === true;
    if (!(s.isPrepared === true || noPrepare)) continue;
    const hack = s.combinedHack !== undefined ? s.combinedHack
      : s.hack?.mode === "value" ? (s.hack.total ?? s.hack.value ?? null) : null;
    out.push({
      majorCategory: s.majorCategory, minorCategory: s.minorCategory,
      additionalCategories: s.combinedCategories ?? s.additionalCategories ?? [],
      hack, identKey: s.identificationKey,
    });
  }
  return out;
}

/**
 * 電子妨害(強度 n)による全(上方)判定へのマイナス量を算出する(正の値)。Conditions §3③。
 * 準備中アウトフィットの記述子配列から計算する純粋関数(actor/item 解決は呼び出し側)。
 *
 * - 該当(対象カテゴリ＋電制≤n)の準備アウトフィット個数を数える(上限10)。
 * - 該当する全身義体(fullCyborg)・ヴィークルを準備、または該当タップ(tap)でゴースト登場中 → 10。
 * - ウェット(準備中に WET_IDENT_KEY あり)かつ該当1個以上 → 1。
 * - それ以外 → min(個数, 10)。
 *
 * 分類の照合は分類集合(outfitClassifications=主分類＋副分類・旧 isCyber 包摂)を経由する
 * (「複数の分類を持つアウトフィットは両方の分類として扱う」)。
 *
 * @param {number} n 強度
 * @param {Array<{majorCategory:?string, minorCategory:?string,
 *   additionalCategories?:Array<{major?:string, minor?:string}>, isCyber?:boolean,
 *   hack:?number, identKey:?string}>} preparedOutfits
 * @param {{isGhost?:boolean}} [opts]
 * @returns {number} マイナス量(正)
 */
export function computeJammingPenalty(n, preparedOutfits, { isGhost = false } = {}) {
  const list = (preparedOutfits ?? []).map((o) => ({ ...o, cls: outfitClassifications(o) }));
  const withinHack = (o) => typeof o.hack === "number" && o.hack <= n;
  const inScope = (o) =>
    o.cls.some((c) => JAMMING_MAJOR.includes(c.major) || JAMMING_MINOR.includes(c.minor));

  const counted = list.filter(o => inScope(o) && withinHack(o));
  const count = counted.length;

  // −10 分岐: 該当(電制≤n)の全身義体・ヴィークル準備、または該当タップでゴースト登場中
  const heavy = list.some(o => withinHack(o) && o.cls.some((c) => c.minor === "fullCyborg" || c.major === "vehicle"))
    || (isGhost && list.some(o => withinHack(o) && o.cls.some((c) => c.minor === "tap")));
  if (heavy) return 10;

  // ウェット分岐
  const isWet = list.some(o => isWetIdentKey(o.identKey));
  if (isWet) return count >= 1 ? 1 : 0;

  return Math.min(count, 10);
}


/**
 * 上方判定が condition により禁止されているかを返す(重圧)。
 * @param {Array<object>} conditions readCondition() 済みの配列
 * @param {{upward:boolean, ability:string}} ctx
 * @returns {{blocked:boolean, by:?string}} by は禁止した condition の表示名
 */
export function getCheckBlock(conditions, ctx) {
  if (!ctx?.upward) return { blocked: false, by: null };
  for (const c of (conditions ?? [])) {
    if (!c?.active) continue;
    if (c.def?.type === "block" && c.def?.block === "abilityCheck" && c.targetAbility === ctx.ability) {
      return { blocked: true, by: c.name };
    }
  }
  return { blocked: false, by: null };
}

/**
 * 特定技能の使用不可(負傷の `skillBlock`)に該当する判定について、警告すべきコンディション名を返す。
 * 該当する技能を含む判定は起動時・カード使用時にブロックする。
 * 照合キーは固定型=def.skillBlock.skillKey(知覚以外の信用等)、選択型(社会/コネ)=付与時に確定した
 * インスタンスの `targetSkill`。技能の識別は名前でなく識別キーで行う。判定参加技能(組み合わせ含む)の
 * いずれかが対象キーに一致すれば警告する。同 kind は重複して警告しない。
 * 効果に持たせた使用不可(gatherEffectUseBlocks の結果)も同じく照合し、効果名を返す。
 * @param {Array<object>} conditions readConditions 済み(effectIgnored 除外前提)の配列
 * @param {string[]} skillKeys 判定に参加する技能の識別キー
 * @param {Array<{name:string, skills:string[]}>} [effectBlocks] 効果に持たせた使用不可
 * @returns {string[]} 警告すべきコンディション・効果の表示名
 */
export function gatherSkillUseWarnings(conditions, skillKeys, effectBlocks = []) {
  const keys = new Set(skillKeys ?? []);
  const seen = new Set();
  const out = [];
  for (const c of (conditions ?? [])) {
    if (!c?.active || c.pendingScene) continue;
    const sb = c.def?.skillBlock;
    if (!sb) continue;
    const target = sb.skillKey || c.targetSkill; // 固定 or 付与時選択
    if (target && keys.has(target) && !seen.has(c.kind)) {
      seen.add(c.kind);
      out.push(c.name);
    }
  }
  // 効果の使用不可は、末尾の * で始まりの同じ技能をまとめて指せる(デビルメイクライ＝bloodline_*)
  const hits = (k) => String(k).endsWith("*") ? [...keys].some(x => String(x).startsWith(String(k).slice(0, -1))) : keys.has(k);
  for (const b of (effectBlocks ?? [])) {
    if ((b.skills ?? []).some(hits) && !out.includes(b.name)) out.push(b.name);
  }
  return out;
}

/**
 * 効果に持たせた使用不可。負傷に限らない効果(〈記憶隠し〉〈封じ手〉
 * 〈信念剥奪〉〈レイオフ〉〈アタッチメント〉の付与コピー等)が、付与時に選んだ技能(識別キー・
 * flags.blockedSkills)と報酬点(flags.bountyBlock)を使えなくする。アクター自身の効果だけを見る
 * (付与コピーはアクターに乗る。アイテム上の供給元は使用時付与のペイロードで、それ自体は効かない)。
 * 無効化(disabled)・抑止された効果は数えない(純関数)。
 * @param {Iterable<object>} effects アクターの効果
 * @returns {Array<{name:string, skills:string[], bounty:boolean}>}
 */
export function gatherEffectUseBlocks(effects) {
  const out = [];
  for (const e of (effects ?? [])) {
    if (!e || e.disabled || e.active === false) continue;
    const f = e.flags?.[SYSTEM_ID] ?? {};
    // 配列か、設定画面の「,」で区切った文字(data/item/helpers.mjs blockedSkillKeys と同じ読み方)
    const skills = (Array.isArray(f.blockedSkills) ? f.blockedSkills : String(f.blockedSkills ?? "").split(","))
      .map(k => String(k ?? "").trim()).filter(Boolean);
    const bounty = f.bountyBlock === true;
    if (skills.length || bounty) out.push({ name: e.name || "(無名効果)", skills, bounty });
  }
  return out;
}

/**
 * 報酬点の使用不可(負傷の `bountyBlock`)なコンディションがあるか。技能判定時の使用可能報酬点を
 * 0 に落とし、消費ダイアログ自体をスキップする判断に使う。
 * 効果に持たせた報酬点の使用不可(gatherEffectUseBlocks の bounty)も含める。
 * @param {Array<object>} conditions readConditions 済み(effectIgnored 除外前提)の配列
 * @param {Array<{bounty:boolean}>} [effectBlocks] 効果に持たせた使用不可
 * @returns {boolean}
 */
export function hasBountyBlock(conditions, effectBlocks = []) {
  return (conditions ?? []).some(c => c?.active && !c.pendingScene && c.def?.bountyBlock === true)
    || (effectBlocks ?? []).some(b => b.bounty === true);
}
