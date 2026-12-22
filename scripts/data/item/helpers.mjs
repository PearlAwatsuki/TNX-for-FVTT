/**
 * @fileoverview Item DataModel 用の共通フィールドヘルパー
 *
 * 複数の Item type で同一構造を持つフィールドを関数として切り出す。
 * scripts/data/helpers.mjs が Actor 側共通ヘルパーであるのに対し、
 * こちらは Item 専用。
 *
 * defence フィールドは armor / cyborg、attack フィールドは cyborg / weapon の
 * 複数箇所で使うためここに置く(attackField())。
 * modeValueField は各 DataModel で広く使うため、ここに集約している。
 */

import { SYSTEM_ID } from "../../constants.mjs";
import { toRuntimeEffectKey } from "../../rules/ae-public-keys.mjs";
import { isEnchantment } from "../../rules/ae-kind.mjs";
import { OUTFIT_TYPES, hasClassification, getMajorCategoryLabel, getMinorCategoryLabel } from "./outfit-categories.mjs";
import { QUALIFICATION_LABELS, QUALIFICATION_FLAG_ROOT } from "../../rules/action-qualifications.mjs";
import { largerEffect } from "../../rules/formula-duplicates.mjs";
import { changeTypeOf, changeTypePriority, isModifierRuleChange, settleFinalRuleRows, CHANGE_TYPE_LABELS } from "../../rules/ae-change-types.mjs";
import { isActorInStartedCombat } from "../helpers.mjs";

/**
 * 旧 uses.value（残り回数）→ uses.spent（消費済み回数）へのデータ移行。
 * spent = max - value（[0, max] にクランプ）。style-skill と outfit-base の uses で共用。
 * source を破壊的に書き換える（migrateData の慣例）。
 * @param {object} source DataModel の生ソース
 */
export function migrateUsesValueToSpent(source) {
    const uses = source?.uses;
    if (uses && typeof uses.value === "number" && uses.spent === undefined) {
        const max = typeof uses.max === "number" ? uses.max : 0;
        uses.spent = Math.max(0, Math.min(max, max - uses.value));
        delete uses.value;
    }
}

/**
 * 「なし / 数値」の 2 状態を持つフィールド。buy / hide / hack などと同形。
 *
 * effectMod は ActiveEffect の着地点。改造・スタイル技能等が ADD で積む。
 * mode === "value" のときのみ意味を持ち、実効値 = value + effectMod は消費側で算出する
 * (mode が reference / control / none のときは effectMod は無効)。手動編集 UI は持たない。
 *
 * @param {string[]} choices mode の選択肢(例: ["none", "value"])
 * @returns {foundry.data.fields.SchemaField}
 */
export function modeValueField(choices) {
  const fields = foundry.data.fields;
  return new fields.SchemaField({
    mode:  new fields.StringField({ required: true, blank: false, initial: "none", choices: [...new Set([...choices, "reference"])] }),
    value: new fields.NumberField({ initial: 0 }),
    total: new fields.NumberField({ required: false, nullable: true }), // V14: スキーマ外への代入が弾かれるため明示
  });
}

/**
 * 防御値(ストリート / フィジカル / インフォウォー)の SchemaField を返す。
 * mode: "none" | "value" を持ち、"value" のときのみ S/P/I を使う。
 *
 * 使用 Item type: armor / cyborg / vehicle
 * @returns {foundry.data.fields.SchemaField}
 */
export function defenceField() {
  const fields = foundry.data.fields;
  return new fields.SchemaField({
    mode:      new fields.StringField({ required: true, blank: false, initial: "none", choices: ["none", "value", "reference"] }),
    S_defence: new fields.NumberField({ initial: 0 }),
    P_defence: new fields.NumberField({ initial: 0 }),
    I_defence: new fields.NumberField({ initial: 0 }),
    S_total:   new fields.NumberField({ required: false, nullable: true }),
    P_total:   new fields.NumberField({ required: false, nullable: true }),
    I_total:   new fields.NumberField({ required: false, nullable: true }),
  });
}

/**
 * 攻撃のダメージ種別。
 * 表記は **S / P / I / X** そのものが正式。
 * 「斬撃/貫通/衝撃/装甲無視」は正式なルール用語ではないため、UI にも定義にも用いない。
 * X は対応する防御力が存在しないため軽減されない(→ Damage_Rules)。
 * 表記は「攻：I+4」のように 種別 + 攻撃値。
 * @type {Readonly<Record<string, string>>}
 */
export const ATTACK_DAMAGE_TYPES = Object.freeze({
  reference: "解説参照",
  S: "S",
  P: "P",
  I: "I",
  X: "X",
});

/**
 * 攻撃力(ダメージ種別 / 値 / AE 着地修正)の SchemaField を返す。
 * damageType は S/P/I/X の choices 付き単一選択(ドロップダウン。空文字は未設定)。
 * value は基本攻撃力。
 *
 * effectMod は ActiveEffect の着地点。手動編集 UI は持たず、
 * AE(改造・スタイル技能等)が ADD で積む。実効攻撃力 = value + effectMod は消費側
 * (ダメージ算出)で算出する。
 *
 * 使用 Item type: weapon / cyborg / vehicle
 *
 * @returns {foundry.data.fields.SchemaField}
 */
export function attackField() {
  const fields = foundry.data.fields;
  return new fields.SchemaField({
    damageType: new fields.StringField({
      required: true,
      blank: true,
      initial: "",
      choices: ATTACK_DAMAGE_TYPES,
    }),
    value:     new fields.NumberField({ initial: 0 }),
  });
}

/**
 * アイテムの実効値(`.total` 系)を base から派生する。
 * **base 値は書き換えず** total=base を別キーに置く。バフはアクターの適用パスが total へ直接効かせる。
 * これにより編集 UI は base を、表示・消費側は total を読める(入力に total が漏れない)。
 *
 * - modeValueField({mode,value}) / attackField({damageType,value}): `field.total = value`。
 * - defence(S/P/I): `defence.{S,P,I}_total = X_defence`。
 * - slots[].count: 各 `count.total = value`。
 * - 素の値(FAValue / residence の各 stat): `<base>Total = base`。
 * clamp はしない(0clamp は能力値側＝消費側の責務)。
 *
 * @param {object} system アイテムの system データ(prepareDerivedData の this)
 */
export function computeItemEffectiveValues(system) {
  // {mode|damageType, value} 形(modeValueField / attackField)を形状で検出して total=value
  for (const field of Object.values(system)) {
    if (field && typeof field === "object" && typeof field.value === "number"
        && ("mode" in field || "damageType" in field)) {
      field.total = field.value;
      // ダメージ種別の実効値: 上書き AE の着地先。設定欄(素値 damageType)は不変
      if ("damageType" in field) field.damageTypeTotal = field.damageType ?? "";
    }
  }
  // defence(S/P/I)
  const def = system.defence;
  if (def && typeof def === "object" && typeof def.S_defence === "number") {
    for (const k of ["S", "P", "I"]) def[`${k}_total`] = def[`${k}_defence`] ?? 0;
  }
  // slots[].count
  if (Array.isArray(system.slots)) {
    for (const slot of system.slots) {
      const c = slot?.count;
      if (c && typeof c.value === "number") c.total = c.value;
    }
  }
  // 素の値(base フィールド名で検出)
  for (const base of ["FAValue", "appearanceTarget", "cyberSecurity", "analogSecurity"]) {
    if (typeof system[base] === "number") system[`${base}Total`] = system[base];
  }
  // 特性フラグの実効値(AE のオン/オフ上書きはここへ着地する)
  if (system.ammo && typeof system.ammo.max === "number") system.ammo.maxTotal = system.ammo.max;
  // 射程の段階: 効果で足す段階(range.step)と、その上限の段階(range.stepMax)の着地先
  if (system.range && typeof system.range === "object" && "min" in system.range) {
    system.range.stepTotal = 0;
    system.range.stepMaxTotal = "";
  }
  computeFlagEffectiveValues(system);
}

/** 射程の段階(短い順)。 */
const WEAPON_RANGE_STEPS = ["close", "short", "middle", "long", "superLong"];

/**
 * 効果で段階を足した武器の射程(例: ロングボウ「射程に＋1段階する（最大で中）」)。
 * 最低・最大の射程をそれぞれ range.stepTotal 段階ずらす。上限(range.stepMaxTotal)を超えては足さず、
 * もとから上限より長い射程は短くしない。射程なし・解説参照はそのまま
 * @param {{range?: {min?:string, max?:string, stepTotal?:number, stepMaxTotal?:string}}} system
 * @returns {{min: string, max: string}}
 */
export function effectiveWeaponRange(system) {
  const r = system?.range ?? {};
  const step = Math.trunc(Number(r.stepTotal) || 0);
  const out = { min: r.min ?? "none", max: r.max ?? "none" };
  if (!step) return out;
  const capIdx = WEAPON_RANGE_STEPS.includes(r.stepMaxTotal) ? WEAPON_RANGE_STEPS.indexOf(r.stepMaxTotal) : WEAPON_RANGE_STEPS.length - 1;
  const shift = (key) => {
    const i = WEAPON_RANGE_STEPS.indexOf(key);
    if (i < 0) return key;
    const next = step > 0 ? Math.min(i + step, Math.max(capIdx, i)) : Math.max(0, i + step);
    return WEAPON_RANGE_STEPS[next];
  };
  return { min: shift(out.min), max: shift(out.max) };
}

/** 装弾数の実効上限。消費台帳(spent)を変更せず、残弾の読取だけに使う。 */
export function ammoMaxTotalOf(system) {
  const value = Number(system?.ammo?.maxTotal ?? system?.ammo?.max ?? 0);
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * AE 変更キーの条件式(角括弧内)を解析する。`path op value` を `;` 区切り。
 * 例 "hack>=3;guardValue>0" → [{path:"hack", op:">=", value:3}, {path:"guardValue", op:">", value:0}]
 * @param {string} str
 * @returns {Array<{path:string, op:string, value:number}>}
 */
export function parseEffectConditions(str) {
  if (!str) return [];
  const out = [];
  for (const raw of str.split(";")) {
    const c = raw.trim();
    if (!c) continue;
    const m = c.match(/^(.+?)\s*(>=|<=|==|!=|>|<)\s*(.+)$/);
    if (!m) continue;
    out.push({ path: m[1].trim(), op: m[2], value: Number(m[3].trim()) });
  }
  return out;
}

/**
 * AE 変更キーを解析する。標準 UI のキー文字列で対象を表す。
 * 文法: `<セレクタ>[<条件>].<パス>`(条件は省略可)。
 *
 * セレクタ → scope:
 * - "system"            → { scope:"system" }（キャラ＝そのドキュメント自身）
 * - "self"              → { scope:"self" }（効果が乗るアイテム自身）
 * - "parent"            → { scope:"parent" }（その親アウトフィット）
 * - "cat:<小分類キー>"   → { scope:"cat", selector:小分類キー }
 * - "<プレフィックス>*"   → { scope:"prefix", selector:プレフィックス }（識別キー前方一致）
 * - "<識別キー>"         → { scope:"key", selector:識別キー }（完全一致）
 *
 * @param {string} key ActiveEffect change のキー
 * @returns {{scope:string, selector?:string, path:string, conditions:Array}|null}
 */
const ABILITY_NAMES = ["reason", "passion", "life", "mundane"];

/**
 * AE で切り替えられる特性フラグの opt-in レジストリ。
 * 「特性(アイテムの性質でルール挙動・照合に効く)」のみを載せる——状態(isPrepared/isCarrying 等の
 * ユーザー操作)・構造(isOption/isDerivedData 等のデータ管理)・変更不可マーカー(isFixedRange 等)は
 * 対象外。登録=着地(`<フラグ>Total`)の派生と読み手の実効読み化が済んでいる印。
 * 追加時は読み手を grep で全数掃引してから登録すること(着地だけ作って効かない状態を残さない)。
 * @type {ReadonlyArray<string>}
 */
export const AE_FLAG_PARAMS = Object.freeze([
  // 武器
  "isFullAuto", "isLaser", "isFleshChange",
  // アウトフィット共通
  "isMutantOrgan", "isShiki", "noPrepareRequired", "isConsumption",
  // 故障/破壊(使用不可状態・AE で付与/解除可能。サービス大分類は免疫=isOutfit* ヘルパーで無効化)
  "isMalfunction", "isDestroyed",
  // 技能(共通)
  "usesBounty",
  "suits.spade", "suits.heart", "suits.diamond", "suits.club",
  // 行動資格: 資格ごとの真偽フラグ。技能の派生データが素の値を行動資格から導き
  // (qualificationFlags)、照合は effectiveReactionQualifications が実効値で読む。設定を書く側は素の資格を読む
  ...Object.keys(QUALIFICATION_LABELS).map(key => `${QUALIFICATION_FLAG_ROOT}.${key}`),
  // ※ isAction / noCombo は「特性」だが**構造的読み手**(用途チェーン設定・辞典構築)が
  //   フラグを読んで**永続設定を書き込む**ため、実行時 AE 上書きと両立させるには
  //   チェーン再解決の設計が要る(config 書き手は base を読み、実行時解決は実効を読む必要がある)。
  //   実効読みへの一括掃引が構造的に安全でないため、このレジストリには含めない。
]);

/** フラグの素パス → 実効パス(`suits.spade`→`suits.spadeTotal`・`isFullAuto`→`isFullAutoTotal`)。 */
export function flagTotalPath(path) {
  const segs = String(path).split(".");
  segs.push(`${segs.pop()}Total`);
  return segs.join(".");
}

/** ドット区切りパスで system から値を引く(Foundry 非依存・テストでも動く)。 */
function getFlagPath(obj, path) {
  return String(path).split(".").reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
}

/**
 * 特性フラグの**実効値**を読む。AE のオン/オフ上書きが着地した `<フラグ>Total` が
 * あればそれ、無ければ base。AE 未適用(直下・辞典アイテム)でも base を安全に読める。
 * ルール挙動・照合が真偽フラグを読む箇所は**必ず本関数を経由**する(base 直読みは AE が効かない)。
 * @param {object} system アイテムの system
 * @param {string} path フラグの素パス("isFullAuto" / "suits.spade" 等)
 * @returns {boolean}
 */
export function readFlag(system, path) {
  const t = getFlagPath(system, flagTotalPath(path));
  if (typeof t === "boolean") return t;
  return getFlagPath(system, path) === true;
}

/** 実効綴りの集合(resolveItemTotalPath の正規化と、適用パスの boolean 判別に使う)。 */
export const AE_FLAG_TOTAL_PATHS = Object.freeze(new Set(AE_FLAG_PARAMS.map(flagTotalPath)));

/**
 * サービス大分類のアウトフィットは故障/破壊しない(免疫)。
 * 照合は分類集合(主分類＋副分類=「両方の分類として扱う」)。
 * @param {object} system アウトフィットの system
 * @returns {boolean}
 */
export function isOutfitServiceImmune(system) {
  return hasClassification(system ?? {}, "service");
}

/**
 * アウトフィットが故障中か(実効フラグ・AE 反映済み)。サービス大分類は常に false。
 * @param {object} system
 * @returns {boolean}
 */
export function isOutfitMalfunctioning(system) {
  return !isOutfitServiceImmune(system) && readFlag(system, "isMalfunction");
}

/**
 * アウトフィットが破壊済みか(実効フラグ・AE 反映済み)。サービス大分類は常に false。
 * @param {object} system
 * @returns {boolean}
 */
export function isOutfitDestroyed(system) {
  return !isOutfitServiceImmune(system) && readFlag(system, "isDestroyed");
}

/**
 * アウトフィットが故障または破壊で使用不可か。ロール禁止・攻撃武器不可の共通判定に使う。
 * @param {object} system
 * @returns {boolean}
 */
export function isOutfitUnusable(system) {
  return isOutfitMalfunctioning(system) || isOutfitDestroyed(system);
}

/** 携帯中/準備済みの切り替えを断るときの表示文言(空文字=黙って無視する)。 */
const OUTFIT_FLAG_BLOCK_MESSAGES = Object.freeze({
  // 住宅は常に携帯している扱いで、そもそもトグルを出さない画面もある=黙って無視
  housingCarrying: "",
  // 準備トグルは携帯していないとき無効表示になっている=黙って無視
  needsCarrying:   "",
  hostUnprepared:  "装備先が準備されていないため、このオプションは準備できません。",
});

/**
 * 携帯中/準備済みの切り替え計画を返す。
 *
 * この不変条件はアクターシートの `_onToggleOutfitFlag` にだけ実装されており、アイテムシートの
 * `_onToggleFlag` は素で反転していたため、**同じ操作でも入口によって結果が違っていた**
 * (アイテムシートからは「携帯していないのに準備済み」を作れ、防御力の合算に乗っていた)。
 * 両方から呼ぶ純関数へ切り出す。
 *
 * 規則(既存のアクターシート実装がそのまま正本):
 * - 住宅大分類は携帯中を変更できない(常時 ON 固定)
 * - 携帯していなければ準備できない(解除は常に可能)
 * - オプションは装備先(親)が準備済みでないと準備できない
 * - 携帯中を外したら準備済みも連動して外す
 * - 装備先(ホスト)が未準備になったら、配下の準備済みオプションも準備解除する
 *
 * @param {{id?:string, system?:object}} item 対象アイテム
 * @param {string} flag 切り替えるフラグ
 * @param {{host?: ?{system?:object}, siblings?: Iterable<{id:string, system:object}>}} [ctx]
 *   host=オプションの装備先(親)アイテム / siblings=同じアクターの全アイテム(配下の抽出に使う)
 * @returns {?{blocked: ?{reason:string, message:string}, update: object, unprepareOptionIds: string[]}}
 *   対象外のフラグは null(呼び出し側が素で反転する)
 */
export function planOutfitFlagToggle(item, flag, { host = null, siblings = [] } = {}) {
  if (flag !== "isCarrying" && flag !== "isPrepared") return null;
  const system = item?.system ?? {};
  const next = system[flag] !== true;
  const deny = (reason) => ({
    blocked: { reason, message: OUTFIT_FLAG_BLOCK_MESSAGES[reason] ?? "" },
    update: {}, unprepareOptionIds: [],
  });

  if (flag === "isCarrying" && system.majorCategory === "housing") return deny("housingCarrying");
  if (flag === "isPrepared" && next && system.isCarrying !== true) return deny("needsCarrying");
  if (flag === "isPrepared" && next && system.isOption === true
      && host?.system?.isPrepared !== true) return deny("hostUnprepared");

  const wasPrepared = system.isPrepared === true;
  const update = { [`system.${flag}`]: next };
  if (flag === "isCarrying" && !next && wasPrepared) update["system.isPrepared"] = false;

  // オプションは装備先になれない(isOption は部位行由来でトグルでは変わらない)
  const isHost = system.isOption !== true;
  const hostBecameUnprepared = isHost
    && ((flag === "isPrepared" && !next) || (flag === "isCarrying" && !next && wasPrepared));
  const unprepareOptionIds = hostBecameUnprepared
    ? [...(siblings ?? [])]
        .filter(o => o?.system?.isOption === true
          && o.system.parentItemId === item?.id
          && o.system.isPrepared === true)
        .map(o => o.id)
    : [];

  return { blocked: null, update, unprepareOptionIds };
}

/**
 * 特性フラグの実効値(`<フラグ>Total`)を base から派生する。
 * computeItemEffectiveValues(アウトフィット)と SkillBaseTemplate(技能)の両方から呼ぶ。
 * base のフラグは書き換えず、AE はアクターの適用パスで実効側を上書きする。
 * @param {object} system アイテムの system データ
 */
export function computeFlagEffectiveValues(system) {
  for (const path of AE_FLAG_PARAMS) {
    const segs = path.split(".");
    let obj = system;
    for (let i = 0; i < segs.length - 1; i++) {
      obj = obj?.[segs[i]];
      if (!obj) break;
    }
    const last = segs[segs.length - 1];
    if (obj && typeof obj[last] === "boolean") obj[`${last}Total`] = obj[last];
  }
}

/**
 * 真偽フラグ AE の値を解釈する。オン/オフの選択式注入が書く "true"/"false" のほか、
 * 手打ちの 1/0・on/off 等も受ける。解釈不能は null(=その変更を無視)。
 * @param {*} raw change.value
 * @returns {boolean|null}
 */
export function parseBooleanFlagValue(raw) {
  const v = String(raw ?? "").trim().toLowerCase();
  if (["1", "true", "on", "yes", "オン"].includes(v)) return true;
  if (["0", "false", "off", "no", "オフ"].includes(v)) return false;
  return null;
}

/**
 * 判定バフの変更キーが、判定の条件(criteria)に合致するか。
 * @param {string} key  change.key
 * @param {{type:"skill"|"ability"|"control", skills?:{key:string,style?:string,organization?:string}[], skillKeys?:string[], ability?:string}} criteria
 * @returns {boolean}
 */
export function checkChangeMatches(key, criteria) {
  const p = parseEffectTargetKey(key);
  if (!p || !criteria) return false;
  // 用途タイプ別判定バフ: check.<usageType> / check.meleeAttack / check.rangedAttack
  // criteria に usageType(用途タイプキー)と attackWeaponKind("melee"/"ranged")を追加。
  // 白兵/射撃の攻撃種別は〈白兵〉〈射撃〉技能判定のキー(check.melee/check.ranged)と衝突するため、
  // 攻撃種別側を meleeAttack/rangedAttack とする。
  if (p.scope === "usageCheck") {
    // リアクション分類は能動側の行動と選択済み手段で決まり、用途タイプに依存しない。
    if (criteria.reactionCheckTypes?.includes(p.usageType)) return true;
    if (!criteria.usageType) return false;
    if (p.usageType === "reaction") {
      // check.reaction: kind="reaction" のあらゆる用途タイプのリアクション判定に合致
      return criteria.usageKind === "reaction";
    }
    if (p.usageType === "meleeAttack") {
      return criteria.usageType === "physicalAttack" && criteria.attackWeaponKind === "melee";
    }
    if (p.usageType === "rangedAttack") {
      return criteria.usageType === "physicalAttack" && criteria.attackWeaponKind === "ranged";
    }
    return criteria.usageType === p.usageType;
  }
  // アクションタイミング限定バフ: check.<skillKey>.<actionName>
  // criteria に usageTiming({value, actionName}) を追加。timing.value==="action" の判定のみ。
  // 必ず selector(技能識別キー)を持つ。selector なしは存在しない。
  if (p.scope === "timingCheck") {
    const timing = criteria.usageTiming;
    if (!timing || timing.value !== "action" || timing.actionName !== p.actionName) return false;
    if (criteria.type !== "skill") return false;
    const skills = criteria.skills ?? [];
    return skills.some(s => p.prefix ? !!s.key?.startsWith?.(p.selector) : s.key === p.selector);
  }
  // 特殊判定バフ: check.<skillKey|all>.appearance[.<area>] / check.<skillKey|all>.information
  // criteria に checkSubKind("appearance"|"information") と appearanceArea(エリアキー) を追加。
  if (p.scope === "specialCheck") {
    if (criteria.checkSubKind !== p.kind) return false;
    // エリア限定: p.area が null でなければ criteria.appearanceArea が一致する必要がある
    if (p.kind === "appearance" && p.area !== null && p.area !== criteria.appearanceArea) return false;
    // 社会下位区分の技能による登場判定(check.society.<区分>.appearance)
    if (p.societyClass) {
      return criteria.type === "skill" && (criteria.skills ?? []).some(s => s.societyClass === p.societyClass);
    }
    // 技能キー指定なし(check.all.*): 全技能に合致
    if (!p.selector) return true;
    // 技能キー指定あり: 技能判定のみ照合
    if (criteria.type !== "skill") return false;
    const skills = criteria.skills ?? [];
    return skills.some(s => p.prefix ? !!s.key?.startsWith?.(p.selector) : s.key === p.selector);
  }
  // 判定全般(check.all): 無印「判定」=能力値判定+技能判定に合致(制御判定は対象外)
  if (p.scope === "anyCheck") return criteria.type === "skill" || criteria.type === "ability";
  // その能力値を使った判定(check.withAbility.*): 能力値判定+技能判定。制御判定は対象外
  if (p.scope === "withAbilityCheck") {
    return (criteria.type === "skill" || criteria.type === "ability") && criteria.ability === p.ability;
  }
  if (criteria.type === "ability") return p.scope === "abilityCheck" && p.ability === criteria.ability;
  if (criteria.type === "control") return p.scope === "controlCheck" && p.ability === criteria.ability;
  if (criteria.type === "skill") {
    if (p.scope !== "skillCheck") return false;
    // criteria.skills（{key,style,organization}）優先。旧 skillKeys は key のみとして後方互換受理。
    const skills = criteria.skills ?? (criteria.skillKeys ?? []).map(k => ({ key: k }));
    if (p.group === "style") return skills.some(s => s.style === p.selector);
    if (p.group === "works") return skills.some(s => s.organization === p.selector);
    if (p.group === "society") return skills.some(s => s.societyClass === p.selector);
    if (p.group === "generalAlone") return skills.length === 1 && skills[0].itemType === "generalSkill";
    if (p.group === "unique") return skills.some(s => s.unique === p.selector);
    if (p.group === "comboSkill") return skills.some(s => (s.comboSkill ?? []).includes(p.selector));
    return skills.some(s =>
      p.prefix ? !!s.key?.startsWith?.(p.selector) : s.key === p.selector);
  }
  return false;
}

/**
 * 判定バフの寄与エフェクト一覧(重複排除済み)を返す。
 * **同一効果の重複適用不可**: 各効果(identity)につき最大1回。同一効果内で複数の変更が合致しても
 * 最も有利な値を1回。別効果はスタック。`stackable` の効果は重複排除せず常に列挙。
 * チャットの内訳表示(エフェクト名＋値)に用いる。
 *
 * @param {Array<{identity:string, name?:string, stackable?:boolean, active?:boolean, changes?:Array<{key:string,value:any}>}>} effects
 * @param {{type:"skill"|"ability"|"control", skillKeys?:string[], ability?:string}} criteria
 * @returns {Array<{name:string, value:number}>}
 */
/**
 * 効果一覧を「変更キーの述語 predicate」で集計し、重複排除して寄与一覧を返す共通処理。
 * 判定バフ・ダメージ対象バフで共用(同一効果=identity 単位で最大1回・別効果はスタック・
 * stackable は常に列挙)。
 * @param {Array<object>} effects
 * @param {(key:string)=>boolean} predicate
 * @returns {Array<{name:string, value:number}>}
 */
/**
 * 修正の行の条件のうち、この判定・この攻撃のこと。キーの [ ] に書く。値は当てはまれば1、でなければ0。
 * - combined.<識別キー>(末尾 * で前方一致): この判定・攻撃に、その技能が組み合わされている
 * - style.<スタイルの識別キー>: この判定・攻撃に、そのスタイルのスタイル技能が組み合わされている(受ける側では相手の攻撃)
 *   combined・style は | で区切るとどれか(style.vasara|mayakashi)
 * - weapon.self: この効果を持つアイテムが、この行動(攻撃・パリー)に使った武器
 * - weapon.parent: この効果を持つアイテム(オプション)の準備先が、この行動に使った武器
 * - weapon.origin: 用途で付けたこの効果の元のアイテムが、この行動に使った武器
 * - weapon.laser / weapon.flesh: 攻撃に使った武器がレーザー武器 / “生身”(受ける側では相手の攻撃の武器)
 * - timing.<アクション名>: この判定のタイミング(major はイニシアチブのメジャーを含む)
 * - bounty.used: この判定で報酬点を使った
 * - stun.declared: この攻撃でスタン攻撃を宣言した
 * - attack.single: この攻撃(受ける側では相手の攻撃)の対象が「単体」
 * - attack.area: この攻撃の対象が「範囲」か「範囲（選択）」(マズルフィンガー)
 * - attack.fullAuto: この攻撃がフルオート射撃(用途の消費先に「使用武器（フルオート射撃）」がある。ラトルスネーク)
 * - attack.vehicleCrew: この攻撃の対象に、ヴィークルの乗員(操縦者か同乗者)が一人でもいる。攻撃の判定で見る
 *   (ガーンデーヴァ＝乗員がいなければ－5。targetsIncludeVehicleCrew)
 * - covering.self: このダメージをカバーで代わりに受けていて、そのカバーの判定にこの効果を持つ技能を組み合わせた
 * - effect.<識別キー>(末尾 * で前方一致): この効果を持つキャラクターが、その識別キーの技能・アイテムの用途で
 *   付けた効果を受けている(〈狙撃体勢〉の効果中など)。誰が付けたかは問わない
 * - bs.self: この効果を持つキャラクターが受けているバッドステータスの数(効果を無視しているもの・
 *   バッドステータスとして数える効果〈破砕剣〉も数える)
 * - self.wet: この効果を持つキャラクターがウェット
 * - self.damage.<系統>: この効果を持つキャラクターが受けているダメージ(physical / mental / social。| で区切ると合計。
 *   降魔刀・浄土＝self.damage.physical|mental>=1)
 * - self.skill.<識別キー>: この効果を持つキャラクターが取得しているその技能のレベル(取得していなければ 0)
 * - cut.active: この効果を持つキャラクターがカット進行に参加している
 * - target.troop / target.troopClass / target.wet: ダメージを与える対象がトループ(種類がトループのものだけ) /
 *   トループのアクター(エニグマ・分身も) / ウェット。ダメージの算出で対象ごとに見る。対象が決まっていなければ乗らない
 * - target.damage.<系統>: ダメージを与える対象が受けているダメージ(| で区切ると合計)
 * - target.effectBySelf.<識別キー>(末尾 * で前方一致): ダメージを与える対象が、攻撃する人がその識別キーの技能・アイテムで
 *   付けた効果を受けている(〈ハンターズクオリ〉＝あなたの〈マーキング〉)
 * - attacker.granter: このダメージを与えたのが、この効果を付けたキャラクター(受ける側。〈マーキング〉)
 * - weapon.hack: 攻撃に使った武器に電制がある(「－」なら無い。0 は有る。バーチャルアーマー)
 * effect・bs・self・cut はキャラクターの状態なので、判定・攻撃の文脈が無いところでも見る。
 * self・cut はアイテムの値を書き換えるキー(降魔刀・浄土の攻撃力)でも読む(evalEffectConditions)。
 */
const CHECK_CONTEXT_PATH = /^(combined|style|weapon|timing|bounty|covering|stun|attack|effect|bs|target|self|cut|attacker)\./;
const ACTOR_STATE_PATH = /^(effect|bs|self|cut)\./;
/** キャラクターの値の段(準備の計算)でも読める状態の条件 */
const PREPARED_STATE_PATH = /^(self|cut)\./;

/** ウェット(サイバーウェア非所持を表すバックグラウンド系アウトフィット)の識別キー。辞典のアウトフィット「ウェット」の値。 */
export const WET_IDENT_KEY = "wet";
/** 以前の識別キー。これで入力されたワールドのアイテムもウェットとして扱う。 */
const LEGACY_WET_IDENT_KEY = "background_wet";
/** @param {?string} key @returns {boolean} 識別キーがウェットのものか */
export const isWetIdentKey = (key) => key === WET_IDENT_KEY || key === LEGACY_WET_IDENT_KEY;

/**
 * アクターがウェットか。検出定義は電子妨害のウェット分岐と同一:
 * 準備中(または準備不要=部位「-」)のアウトフィットに識別キー {@link WET_IDENT_KEY} を持つ。
 * 消費者: ダメージ修正の対象条件(target-condition.mjs)・式の `@target.isWet`・
 * `damage.vsWet` 系 AE・用途の「ウェットの対象には効果がない」トグル・条件 self.wet / target.wet。
 * @param {Actor|null} actor
 * @returns {boolean}
 */
export function isWetActor(actor) {
  for (const item of (actor?.items ?? [])) {
    const s = item.system;
    if (!s || !(s.isPrepared === true || readFlag(s, "noPrepareRequired"))) continue;
    if (isWetIdentKey(s.identificationKey)) return true;
  }
  return false;
}

const DAMAGE_CATEGORIES = ["physical", "mental", "social"];

/** 受けているダメージ。系統を | で区切ると合計。知らない系統なら NaN */
function damageSum(byCategory, names) {
  const cats = String(names ?? "").split("|");
  if (!cats.length || cats.some(c => !DAMAGE_CATEGORIES.includes(c))) return NaN;
  return cats.reduce((sum, c) => sum + (Number(byCategory?.[c]) || 0), 0);
}

/** キャラクターが受けているダメージ(系統ごと) */
function actorDamageOf(actor) {
  return Object.fromEntries(DAMAGE_CATEGORIES.map(c => [c, Number(actor?.system?.[`${c}Damage`]?.value) || 0]));
}

/** 同じキャラクターか(トークンのキャラクターは uuid で見る) */
function sameActor(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.uuid && b.uuid) return a.uuid === b.uuid;
  return !!a.id && a.id === b.id;
}

/** 識別キーが合うか(末尾 * で前方一致) */
const keyMatches = (pattern, key) => (pattern.endsWith("*") ? String(key ?? "").startsWith(pattern.slice(0, -1)) : key === pattern);

/**
 * キャラクターの状態の条件(self.* / cut.active)の値。読めないものは NaN。
 * @param {string} path
 * @param {?Actor} actor
 * @returns {number}
 */
function actorStateValue(path, actor) {
  if (!actor) return NaN;
  const yes = (v) => (v ? 1 : 0);
  if (path === "cut.active") return yes(isActorInStartedCombat(actor));
  if (path === "self.wet") return yes(isWetActor(actor));
  if (path.startsWith("self.damage.")) return damageSum(actorDamageOf(actor), path.slice("self.damage.".length));
  if (path.startsWith("self.skill.")) {
    const key = path.slice("self.skill.".length);
    const skill = [...(actor.items ?? [])].find(i => SKILL_TYPES.includes(i?.type) && i.system?.identificationKey === key);
    return skill ? (Number(skill.system?.levelTotal ?? skill.system?.level) || 0) : 0;
  }
  const segs = path.split(".");
  if (segs[0] === "self" && segs[1] === "prepared") return countPreparedOutfits(actor, segs.slice(2));
  if (segs[0] === "self" && segs[1] === "skills") return countSkills(actor, segs.slice(2));
  if (segs[0] === "self" && segs[1] === "partSlot" && segs.length > 2) return partSlotCount(actor, segs.slice(2).join("."));
  if (segs[0] === "cut" && segs[1] === "others" && segs[2] === "prepared") return countOthersInCut(actor, segs.slice(3));
  return NaN;
}

const SKILL_TYPES = ["generalSkill", "styleSkill"];

/**
 * 数えるときの絞り込み。ドットで区切った語の並びで、名前と値の組か、1語のもの。
 * 組: key.<識別キー>・cat.<分類キー>・part.<部位キー>・style.<スタイルの識別キー>(技能)
 *     (この4つは | で区切るとどれか)、guard.<数>・hide.<数>・exp.<数>・hack.<数>
 *     (受・隠匿値・常備化経験点・電制がその数以上)。
 * 1語: melee(白兵武器)・ranged(射撃武器)・defence(防御力を持つもの)・shiki(式神装備)。
 * @param {string[]} segs
 * @returns {?Array<{name:string, arg?:string|number}>} 読めなければ null
 */
function parseCountFilters(segs) {
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const name = segs[i];
    if (["melee", "ranged", "defence", "shiki"].includes(name)) { out.push({ name }); continue; }
    const arg = segs[i + 1];
    if (!arg) return null;
    i++;
    if (["key", "cat", "part", "style"].includes(name)) { out.push({ name, arg: arg.split("|") }); continue; }
    if (["guard", "hide", "exp", "hack"].includes(name)) {
      const n = Number(arg);
      if (!Number.isFinite(n)) return null;
      out.push({ name, arg: n });
      continue;
    }
    return null;
  }
  return out;
}

/** 「ー」でない数値の欄の値(効果込みの total があればそれ)。「ー」なら NaN */
function outfitNumber(field) {
  if (!field || typeof field !== "object" || field.mode === "none") return NaN;
  const v = Number(field.total ?? field.value);
  return Number.isFinite(v) ? v : NaN;
}

function outfitMatchesFilter(system, { name, arg }) {
  switch (name) {
    case "key": return arg.includes(system?.identificationKey);
    case "cat": return arg.some(c => hasClassification(system, c));
    case "part": return (system?.part ?? []).some(p => p?.kind === "bodyPart" && (arg.includes(p.partKey) || arg.includes(p.value)));
    case "guard": return outfitNumber(system?.guardValue) >= arg;
    case "hide": return outfitNumber(system?.hide) >= arg;
    case "exp": return outfitNumber(system?.preserveExp) >= arg;
    case "hack": return outfitNumber(system?.hack) >= arg;
    case "shiki": return readFlag(system, "isShiki");
    case "melee": return readFlag(system, "isMeleeWeapon");
    case "ranged": return readFlag(system, "isRangedWeapon");
    case "defence": return system?.defence?.mode === "value";
    default: return false;
  }
}

/** 準備しているアウトフィットか(準備の要らないものを含む。壊れたものは除く) */
function isPreparedOutfit(item) {
  const s = item?.system;
  if (!OUTFIT_TYPES.has(item?.type) || !s) return false;
  if (readFlag(s, "isDestroyed")) return false;
  return s.isPrepared === true || readFlag(s, "noPrepareRequired");
}

/**
 * アイテムの値で見る条件のうち、名前で決まっているもの(分類・識別キーで乗せる効果が、乗せる先を絞る)。
 * prepared(準備している。準備の要らないものも)・carried(携帯している)・melee・ranged、
 * cat.<分類>・part.<部位>・company.<企業名>(| で区切るとどれか)。当てはまれば 1、当てはまらなければ 0。
 * @param {object} system
 * @param {string} path
 * @returns {number|undefined} この語でなければ undefined
 */
function itemConditionValue(system, path) {
  const yes = (v) => (v ? 1 : 0);
  if (path === "prepared") return yes((system.isPreparedEffective ?? system.isPrepared) === true || readFlag(system, "noPrepareRequired"));
  if (path === "carried") return yes(system.isCarrying === true);
  if (path === "melee") return yes(readFlag(system, "isMeleeWeapon"));
  if (path === "ranged") return yes(readFlag(system, "isRangedWeapon"));
  const dot = path.indexOf(".");
  if (dot < 0) return undefined;
  const head = path.slice(0, dot);
  const names = path.slice(dot + 1).split("|").map(n => n.trim()).filter(Boolean);
  if (!names.length) return undefined;
  if (head === "cat" || head === "part") return yes(outfitMatchesFilter(system, { name: head, arg: names }));
  if (head === "company") return yes(names.includes(String(system.company ?? "").trim()));
  if (head === "key") return yes(names.includes(String(system.identificationKey ?? "").trim()));
  return undefined;
}

/**
 * 準備しているアウトフィットのうち、絞り込みに合うものの数(連慶・岩掌・勝負眼・五針 など)。
 * 条件 self.prepared.<絞り込み>・式 @prepared.<絞り込み> が読む。
 * @param {?Actor} actor
 * @param {string[]} segs 絞り込み({@link parseCountFilters})
 * @returns {number} 絞り込みが読めなければ NaN
 */
export function countPreparedOutfits(actor, segs) {
  const filters = parseCountFilters(segs);
  if (!filters || filters.some(f => f.name === "style")) return NaN;
  return [...(actor?.items ?? [])].filter(i => isPreparedOutfit(i) && filters.every(f => outfitMatchesFilter(i.system, f))).length;
}

/**
 * 取得している技能(一般技能・スタイル技能)のうち、絞り込み(key・style)に合うものの数(〈信念の剣〉)。
 * 条件 self.skills.<絞り込み>・式 @skills.<絞り込み> が読む。
 * @param {?Actor} actor
 * @param {string[]} segs
 * @returns {number} 絞り込みが読めなければ NaN
 */
export function countSkills(actor, segs) {
  const filters = parseCountFilters(segs);
  if (!filters || filters.some(f => !["key", "style"].includes(f.name))) return NaN;
  const matches = (s, { name, arg }) => arg.includes(name === "key" ? s?.identificationKey : s?.style);
  return [...(actor?.items ?? [])].filter(i => SKILL_TYPES.includes(i?.type) && filters.every(f => matches(i.system, f))).length;
}

/**
 * キャラクターの部位の数(効果込み。〈アタックアーム〉＝片腕の数)。部位キーか部位の名前で引く。無い部位は 0。
 * @param {?Actor} actor
 * @param {string} key
 * @returns {number}
 */
export function partSlotCount(actor, key) {
  const rows = actor?.system?.partSlotsEffective ?? actor?.system?.partSlots ?? [];
  const row = rows.find(r => r?.key === key) ?? rows.find(r => r?.value === key);
  return Number(row?.count) || 0;
}

/**
 * 今のカット進行に参加している、自分以外のキャラクターのうち、絞り込みに合うアイテムを準備している人数(護部)。
 * 自分が参加していなければ 0。条件 cut.others.prepared.<絞り込み>・式 @cut.others.prepared.<絞り込み> が読む。
 * @param {?Actor} actor
 * @param {string[]} segs
 * @returns {number} 絞り込みが読めなければ NaN
 */
export function countOthersInCut(actor, segs) {
  if (!parseCountFilters(segs)) return NaN;
  const combat = globalThis.game?.combat;
  if (!combat?.started || !isActorInStartedCombat(actor)) return 0;
  const counted = [];
  for (const c of (combat.combatants ?? [])) {
    const other = c?.actor;
    if (!other || sameActor(other, actor) || counted.some(a => sameActor(a, other))) continue;
    if (countPreparedOutfits(other, segs) >= 1) counted.push(other);
  }
  return counted.length;
}

/**
 * キャラクターが受けている効果のうち、granter がその技能・アイテムの用途で付けたものの、付けた元の識別キー。
 * @param {?Actor} actor 効果を受けているキャラクター
 * @param {?Actor} granter 付けたキャラクター
 * @returns {string[]}
 */
function effectKeysGrantedBy(actor, granter) {
  if (!actor || !granter) return [];
  const all = [...(actor.effects ?? [])];
  for (const item of (actor.items ?? [])) all.push(...(item.effects ?? []));
  const keys = [];
  for (const e of all) {
    if (e?.active === false || e?.disabled === true) continue;
    const source = grantSourceItem(actor, e.flags?.[SYSTEM_ID]?.grantedFrom);
    const key = source?.system?.identificationKey;
    if (key && sameActor(source.actor ?? source.parent, granter)) keys.push(key);
  }
  return keys;
}

/**
 * 修正の行の条件 target.* に使う、ダメージを与える対象のこと。対象が無ければ null(target.* の行は乗らない)。
 * トループ=種類がトループのものだけ(エニグマ・分身はトループ級キャラクター)。
 * @param {?Actor} target ダメージを与える対象
 * @param {?Actor} [attacker] 攻撃する人(target.effectBySelf が読む)
 * @returns {?{troop:boolean, troopClass:boolean, isWet:boolean, damage:Object<string,number>, effectsBySelf:string[]}}
 */
export function targetStateFacts(target, attacker = null) {
  if (!target) return null;
  const troopClass = target.type === "troop";
  return {
    troop: troopClass && (target.system?.troopMode ?? "troop") === "troop", troopClass, isWet: isWetActor(target),
    damage: actorDamageOf(target), effectsBySelf: effectKeysGrantedBy(target, attacker),
  };
}

/** この効果を持つキャラクター(アイテムの効果なら持ち主) */
function bearerActor(eff) {
  const bearer = eff?.bearer;
  return bearer?.documentName === "Actor" ? bearer : (bearer?.actor ?? bearer?.parent ?? null);
}

/** 用途で付けたコピーの元の効果を持つアイテム。別のキャラクターが付けたものは uuid から引く */
function grantSourceItem(actor, grantedFrom) {
  if (!grantedFrom) return null;
  try {
    const src = globalThis.fromUuidSync?.(grantedFrom, { strict: false });
    if (src?.parent?.documentName === "Item") return src.parent;
  } catch { /* 引けないときは持ち主のアイテムから探す */ }
  const itemId = /\.Item\.([^.]+)\.ActiveEffect\./.exec(grantedFrom)?.[1];
  return itemId ? (actor?.items?.get?.(itemId) ?? null) : null;
}

/** キャラクターが、その識別キーの技能・アイテムで付けた効果を受けているか(キャラクター・アイテムに付いたもの) */
function actorUnderEffectFrom(actor, name, scope = SYSTEM_ID) {
  if (!actor) return false;
  const matches = (k) => (name.endsWith("*") ? String(k ?? "").startsWith(name.slice(0, -1)) : k === name);
  const all = [...(actor.effects ?? [])];
  for (const item of (actor.items ?? [])) all.push(...(item.effects ?? []));
  return all.some(e => e.active !== false && e.disabled !== true
    && matches(grantSourceItem(actor, e.flags?.[scope]?.grantedFrom)?.system?.identificationKey));
}

function checkContextValue(path, eff, context) {
  const [head, ...rest] = path.split(".");
  const name = rest.join(".");
  const yes = (v) => (v ? 1 : 0);
  // combined・style は | で区切って「どれか」(電心聖歌＝style.vasara|mayakashi)
  if (head === "combined") {
    const keys = context.skillKeys ?? [];
    return yes(name.split("|").some(n => (n.endsWith("*") ? keys.some(k => String(k).startsWith(n.slice(0, -1))) : keys.includes(n))));
  }
  if (head === "style") return yes(name.split("|").some(n => (context.skillStyles ?? []).includes(n)));
  if (head === "weapon") {
    if (name === "self") return yes(!!eff?.bearer?.id && (context.weaponIds ?? []).includes(eff.bearer.id));
    if (name === "parent") {
      const host = eff?.bearer?.system?.parentItemId;
      return yes(!!host && (context.weaponIds ?? []).includes(host));
    }
    if (name === "origin") {
      // 用途で付けたコピーなら、付けた元の効果を持つアイテム(デモンサイズなど、武器の宣言で自分に付ける)
      const origin = /\.Item\.([^.]+)\.ActiveEffect\./.exec(eff?.grantedFrom ?? "")?.[1];
      return yes(!!origin && (context.weaponIds ?? []).includes(origin));
    }
    if (name === "laser") return yes(context.weaponLaser === true);
    if (name === "flesh") return yes(context.weaponFlesh === true);
    if (name === "hack") return yes(context.weaponHack === true);
    return NaN;
  }
  if (head === "timing") {
    const t = context.timing ?? null;
    if (name === "major" && t?.value === "initiativeMajor") return 1;
    return yes(t?.value === "action" && t?.actionName === name);
  }
  if (head === "bounty" && name === "used") return yes(context.bountyUsed === true);
  if (head === "stun" && name === "declared") return yes(context.stunDeclared === true);
  if (head === "attack" && name === "single") return yes(context.attackTarget === "single");
  if (head === "attack" && name === "area") return yes(context.attackTarget === "area" || context.attackTarget === "areaSelect");
  if (head === "attack" && name === "fullAuto") return yes(context.attackFullAuto === true);
  if (head === "attack" && name === "vehicleCrew") return yes(context.vehicleCrew === true);
  if (head === "covering" && name === "self") return yes(!!eff?.bearer?.id && (context.coverItemIds ?? []).includes(eff.bearer.id));
  if (head === "effect" && name) return yes(actorUnderEffectFrom(bearerActor(eff), name));
  if (head === "bs" && name === "self") return Number(bearerActor(eff)?.system?.badStatusCount ?? 0);
  if (head === "self" || head === "cut") return actorStateValue(path, bearerActor(eff));
  if (head === "attacker" && name === "granter") {
    if (!context.attacker) return NaN;
    const source = grantSourceItem(bearerActor(eff), eff?.grantedFrom);
    return yes(!!source && sameActor(source.actor ?? source.parent, context.attacker));
  }
  if (head === "target") {
    const t = context.target;
    if (!t) return NaN;
    if (name === "troop") return yes(t.troop === true);
    if (name === "troopClass") return yes(t.troopClass === true);
    if (name === "wet") return yes(t.isWet === true);
    if (name.startsWith("damage.")) return damageSum(t.damage, name.slice("damage.".length));
    if (name.startsWith("effectBySelf.")) {
      const pattern = name.slice("effectBySelf.".length);
      return yes((t.effectsBySelf ?? []).some(k => keyMatches(pattern, k)));
    }
    return NaN;
  }
  return NaN;
}

/**
 * キーの条件のうち、この判定・この攻撃のことを書いたものが満たされるか。それ以外の条件は見ない(今までどおり)。
 * 判定の文脈が無いところでは、その条件を持つ行は乗らない。
 * @param {string} key change.key
 * @param {{bearer?:object}} eff 正規形の効果
 * @param {?{skillKeys?:string[], weaponIds?:string[], weaponLaser?:boolean, weaponFlesh?:boolean, skillStyles?:string[], timing?:object, bountyUsed?:boolean, stunDeclared?:boolean}} context
 * @returns {boolean}
 */
export function checkContextConditionsMet(key, eff, context) {
  return contextConditionsMet(parseEffectTargetKey(key)?.conditions ?? [], eff, context);
}

/**
 * 用途で付ける効果の「付ける条件」(flags.grantConditions。キーの [ ] の中と同じ書き方)が、攻撃の記録の文脈で
 * 満たされるか。条件が無ければ付ける(〈雷電〉＝weapon.flesh==1)。
 * @param {object} data 付ける効果のデータ
 * @param {?object} context 攻撃の記録の文脈(attackRecordContext)
 * @returns {boolean}
 */
export function grantConditionsMet(data, context) {
  const raw = data?.flags?.[SYSTEM_ID]?.grantConditions;
  if (!raw || !String(raw).trim()) return true;
  return contextConditionsMet(parseEffectConditions(String(raw)), null, context);
}

/**
 * 条件の文(キーの [ ] の中と同じ書き方)が満たされるか。技能のダメージ修正の対象条件「条件」が使う
 * (〈強制執行〉＝target.damage.social>=1)。
 * @param {string} text
 * @param {?{bearer?:object}} eff この条件を持つもの(self.* はその持ち主を見る)
 * @param {?object} context 判定・攻撃の文脈(target は targetStateFacts)
 * @returns {boolean}
 */
export function conditionTextMet(text, eff, context) {
  const conditions = parseEffectConditions(String(text ?? ""));
  if (!conditions.length) return true;
  // 読めない条件(書き間違い)は当てはまらない
  if (conditions.some(c => !CHECK_CONTEXT_PATH.test(c.path))) return false;
  return contextConditionsMet(conditions, eff, context);
}

/**
 * 技能の効果に持たせた「この条件のとき、この技能を使えない」(flags.unusableWhen。〈八卦〉＝self.wet==0、
 * 〈信念の剣〉＝bs.self>=1)のうち、今当てはまるもの。使えなくなるのは、その効果を持つ技能そのもの。
 * 結果は gatherEffectUseBlocks と同じ形(使用不可の技能の照合にそのまま足せる)。
 * @param {?Actor} actor
 * @returns {Array<{name:string, skills:string[], bounty:boolean}>}
 */
export function gatherConditionalUseBlocks(actor) {
  const out = [];
  for (const item of (actor?.items ?? [])) {
    const key = item?.system?.identificationKey;
    if (!key) continue;
    for (const e of (item.effects ?? [])) {
      if (!e || e.disabled === true || e.active === false) continue;
      const text = e.flags?.[SYSTEM_ID]?.unusableWhen;
      if (!text || !String(text).trim()) continue;
      if (conditionTextMet(text, { bearer: item }, null)) out.push({ name: e.name || item.name || "(無名効果)", skills: [key], bounty: false });
    }
  }
  return out;
}

/**
 * 判定で使う武器(攻撃の武器・受けの武器)のうち、効果の「この条件のとき使えない」(flags.unusableWhen)が
 * 今当てはまるものの効果の名前。タイガーハウル＝「部位：片腕」のサイバーウェアを準備していない限り使用できない
 * (self.prepared.cat.cyberware.part.one-arm==0)。
 * @param {?Actor} actor
 * @param {string[]} weaponIds 使う武器のアイテム id
 * @returns {string[]}
 */
export function weaponUseBlockNames(actor, weaponIds) {
  const ids = new Set(weaponIds ?? []);
  if (!ids.size) return [];
  const out = [];
  for (const item of (actor?.items ?? [])) {
    if (!ids.has(item?.id)) continue;
    for (const e of (item.effects ?? [])) {
      if (!e || e.disabled === true || e.active === false) continue;
      const text = e.flags?.[SYSTEM_ID]?.unusableWhen;
      if (!text || !String(text).trim()) continue;
      if (conditionTextMet(text, { bearer: item }, null)) out.push(e.name || item.name || "(無名効果)");
    }
  }
  return out;
}

/**
 * キャラクターの防御力への加算(system.characterDefence.<S|P|I>)のうち、攻撃の条件を持つもの
 * (バーチャルアーマー＝weapon.hack==1)を、この攻撃の文脈で集める。条件の無いもの・キャラクターの状態だけの
 * 条件のものはキャラクターの値(system.characterDefence)に入っているので足さない。
 * @param {Array<object>} buffs 受ける側の効果(collectActorEffectBuffs)
 * @param {?object} context 攻撃の記録の文脈(attackRecordContext。attacker も持てる)
 * @param {(value:any, effect:object)=>number} evaluate 値の評価
 * @returns {{S:number, P:number, I:number}}
 */
export function gatherContextCharacterDefence(buffs, context, evaluate) {
  const out = { S: 0, P: 0, I: 0 };
  for (const e of (buffs ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e.changes ?? [])) {
      const parsed = parseEffectTargetKey(c?.key);
      if (parsed?.scope !== "characterDefence" || !(parsed.selector in out)) continue;
      const conds = parsed.conditions ?? [];
      if (!conds.some(cd => CHECK_CONTEXT_PATH.test(cd.path) && !PREPARED_STATE_PATH.test(cd.path))) continue;
      if (!contextConditionsMet(conds, e, context)) continue;
      const v = Number(evaluate(c.value, e));
      if (Number.isFinite(v)) out[parsed.selector] += v;
    }
  }
  return out;
}

function contextConditionsMet(conditions, eff, context) {
  const conds = conditions.filter(c => CHECK_CONTEXT_PATH.test(c.path));
  if (!conds.length) return true;
  if (!context && !conds.every(c => ACTOR_STATE_PATH.test(c.path))) return false;
  for (const { path, op, value } of conds) {
    const actual = checkContextValue(path, eff, context ?? {});
    if (!Number.isFinite(actual) || !Number.isFinite(value)) return false;
    if (op === ">=" && !(actual >= value)) return false;
    if (op === "<=" && !(actual <= value)) return false;
    if (op === ">"  && !(actual >  value)) return false;
    if (op === "<"  && !(actual <  value)) return false;
    if (op === "==" && !(actual === value)) return false;
    if (op === "!=" && !(actual !== value)) return false;
  }
  return true;
}

/**
 * 攻撃の記録(攻撃カード・ダメージカードのフラグ)から、修正の行の条件に使う文脈を作る。
 * @param {?object} rec attackSkillKeys / attackWeaponIds / attackWeaponLaser / attackWeaponFlesh / attackWeaponHack /
 *   stunDeclared(攻撃カード)・stun(ダメージカード) / attackTarget / attackSkillStyles を持つ記録
 * @returns {{skillKeys:string[], skillStyles:string[], weaponIds:string[], weaponLaser:boolean, weaponFlesh:boolean, stunDeclared:boolean, attackTarget:string, attackFullAuto:boolean}}
 */
export function attackRecordContext(rec) {
  return {
    skillKeys: rec?.attackSkillKeys ?? [],
    skillStyles: rec?.attackSkillStyles ?? [],
    weaponIds: rec?.attackWeaponIds ?? [],
    weaponLaser: rec?.attackWeaponLaser === true,
    weaponFlesh: rec?.attackWeaponFlesh === true,
    weaponHack: rec?.attackWeaponHack === true,
    stunDeclared: rec?.stunDeclared === true || rec?.stun === true,
    attackTarget: rec?.attackTarget ?? "",
    attackFullAuto: rec?.attackFullAuto === true,
  };
}

/**
 * 判定で報酬点を使ったときにだけ乗る判定の修正(条件 bounty.used)。報酬点を使った後に足す。
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherBountyCheckBonusSources(effects, criteria, evaluateValue = Number, context = null) {
  const usesBounty = (key) => (parseEffectTargetKey(key)?.conditions ?? []).some(c => c.path === "bounty.used");
  return _gatherBonusSources(effects, (key) => usesBounty(key) && checkChangeMatches(key, criteria),
    { evaluateValue, context: { ...(context ?? {}), bountyUsed: true } });
}

/**
 * 使用回数を消費しない技能の識別キー(uses.free.<識別キー>)を効果から集める。
 * @param {Array<{active?:boolean, changes?:Array<{key:string}>}>} effects 正規形の効果
 * @param {?object} [context] 修正の行の条件の文脈(checkContextConditionsMet)
 * @returns {Set<string>}
 */
export function gatherUsesFreeKeys(effects, context = null) {
  const out = new Set();
  for (const e of (effects ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      if (p?.scope === "usesFree" && checkContextConditionsMet(c.key, e, context)) out.add(p.selector);
    }
  }
  return out;
}

function _gatherBonusSources(effects, predicate, { pick = "max", evaluateValue = Number, context = null, settle = true } = {}) {
  // 同じ元AE IDの二重適用を禁止する。表示名では照合しない。
  // 1つの効果から1回の判定(またはダメージの算出)が受ける修正は1回分。「重複可」の無い効果は、当たった行のうち
  // 最も効果の大きい1行だけを採る(技能を組み合わせても1回の判定)。同一 identity(同名効果)の
  // インスタンスが複数あるときも「最も効果の大きい」1つを採る。効果の大きさは、符号が同じなら
  // 絶対値(マイナスの修正は重いほう)、符号が違えば pick の向き(攻撃側バフ=max・受け手側の
  // damage.taken 系=min=最も負)。stackable(重複可)は例外で、当たった行を全て足し、付与された分だけ累積する。
  const byIdentity = new Map();
  const stackables = [];
  const caps = new Map(); // 修正 → 重ねたときの上限
  const ruleRows = []; // 修正の合計に効かせる規則の行(finalRule)
  const seenRules = new Set();
  const better = (a, b) => largerEffect(a, b, pick);
  for (const eff of (effects ?? [])) {
    if (eff.active === false) continue;
    let total = null;
    const formulaRows = [];
    for (const change of (eff.changes ?? [])) {
      if (!predicate(change.key)) continue;
      if (!checkContextConditionsMet(change.key, eff, context)) continue; // この判定・攻撃の条件
      // 乗算・ダウングレード・アップグレード・上書き(と優先度を後ろにした行)は修正の合計に効かせる規則として
      // 別に集める(AE の種類は選んだ文言どおりに効く)。同じ効果からは種類ごとに1つ(重複可は全部)
      if (isModifierRuleChange(change)) {
        const ruleValue = Number(evaluateValue(change.value, eff));
        if (!Number.isFinite(ruleValue)) continue;
        const type = changeTypeOf(change);
        const ruleKey = `${eff.identity}|${type}`;
        if (!eff.stackable && seenRules.has(ruleKey)) continue;
        seenRules.add(ruleKey);
        ruleRows.push({ name: `${eff.name || "(無名効果)"}（${CHANGE_TYPE_LABELS[type] ?? type} ${ruleValue}）`, value: 0,
          finalRule: { type, value: ruleValue, priority: changeTypePriority(change) }, stackable: true });
        continue;
      }
      // 式はアクター文脈を持つ呼び出し側で評価する。重複排除は評価後の合計で行う。
      // 減算は値を引く(減算にマイナスの値なら実質の追加)
      const raw = evaluateValue(change.value, eff);
      const value = changeTypeOf(change) === "subtract" && Number.isFinite(raw) ? -raw : raw;
      const finite = Number.isFinite(value) ? value : 0;
      const row = Number.isFinite(value) && evaluateValue.describe ? {
        name: eff.name || "(無名効果)", value, ...evaluateValue.describe(change.value, eff),
        effectIdentity: eff.identity, effectInstance: eff.instance ?? eff.identity,
      } : null;
      if (!eff.stackable) {
        if (total !== null && !better(finite, total)) continue;
        total = finite;
        formulaRows.length = 0;
      } else {
        total = (total ?? 0) + finite;
      }
      if (row) formulaRows.push(row);
    }
    if (total === null) continue;
    const entry = { name: eff.name || "(無名効果)", value: total, ...(evaluateValue.describe ? { formulaRows } : {}) };
    const cap = stackCapOf(eff, evaluateValue);
    if (cap !== null) caps.set(entry, { identity: eff.identity, cap });
    // 式の重複判定をする経路では、基礎値との競合を除いてから同一AEを選ぶ。
    if (evaluateValue.describe) { stackables.push(entry); continue; }
    if (eff.stackable) {
      stackables.push(entry);
    } else {
      const prev = byIdentity.get(eff.identity);
      if (!prev || better(total, prev.value)) byIdentity.set(eff.identity, entry);
    }
  }
  const entries = applyStackCaps([...byIdentity.values(), ...stackables], caps);
  if (!ruleRows.length) return entries;
  // 式の内訳を持つ経路は、重複を除いた後(selectFormulaContributions)で合計に効かせる。
  // settle=false(BSの強度)は、もとの値に足した後で呼び出し側が効かせる
  if (evaluateValue.describe || !settle) return [...entries, ...ruleRows];
  // それ以外はここで合計に効かせ、合計との差を規則の行に入れる(変わらなければ行を出さない)
  return settleFinalRuleRows([...entries, ...ruleRows]).filter(r => !r.finalRule || r.value !== 0);
}

/** 効果の重ねたときの上限(flags.stackMax)。数字か式。無ければ null */
function stackCapOf(eff, evaluateValue) {
  const raw = eff?.stackMax;
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const n = Number(raw);
  const cap = Number.isFinite(n) ? n : Number(evaluateValue(String(raw), eff));
  return Number.isFinite(cap) ? Math.max(0, Math.abs(cap)) : null;
}

/**
 * 重ねたときの上限: 同じ効果(identity)の修正の合計の大きさを上限までにする。
 * 上限を超えた分はその修正から削り、0 になった修正は外す。式の内訳の行も同じだけ削る。
 */
function applyStackCaps(entries, caps) {
  if (!caps.size) return entries;
  const used = new Map();
  const out = [];
  for (const entry of entries) {
    const c = caps.get(entry);
    if (!c) { out.push(entry); continue; }
    const room = Math.max(0, c.cap - (used.get(c.identity) ?? 0));
    const size = Math.min(Math.abs(entry.value), room);
    used.set(c.identity, (used.get(c.identity) ?? 0) + size);
    if (size === 0) continue;
    if (size === Math.abs(entry.value)) { out.push(entry); continue; }
    const value = Math.sign(entry.value) * size;
    const next = { ...entry, value };
    if (entry.formulaRows) {
      let left = size;
      next.formulaRows = entry.formulaRows.map(r => {
        const s = Math.min(Math.abs(r.value), left);
        left -= s;
        return { ...r, value: Math.sign(r.value) * s };
      }).filter(r => r.value !== 0);
    }
    out.push(next);
  }
  return out;
}

/**
 * ［ダメージ軽減技能］の軽減量(`damage.reductionSkill[.<系統>|.<技能の識別キー>]`)の寄与一覧。
 * 判定バフと同じ重複規約(同じ効果は1回分・重複可は例外)。系統はダメージの系統、識別キーは参加した
 * ［ダメージ軽減技能］のもの。
 * @param {Array<object>} effects 使う人の effects(正規形・{@link collectActorEffectBuffs})
 * @param {{category?: string, skillKeys?: string[]}} criteria
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherReductionSkillSources(effects, { category = "", skillKeys = [] } = {}, evaluateValue = Number) {
  const CATEGORIES = ["physical", "mental", "social"];
  return _gatherBonusSources(effects, (key) => {
    const p = parseEffectTargetKey(key);
    if (p?.scope !== "damageReductionSkill") return false;
    if (!p.selector) return true;
    return CATEGORIES.includes(p.selector) ? p.selector === category : skillKeys.includes(p.selector);
  }, { evaluateValue });
}

export function gatherCheckBonusSources(effects, criteria, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => checkChangeMatches(key, criteria), { evaluateValue, context });
}

/**
 * ダメージ対象バフ(`damage.vsStyle.*` / `damage.vsWorks.*` / `damage.vsWet[.系統]` /
 * `damage.vsNotWet[.系統]`)の変更キーが、攻撃対象に合致するか(wet 系は)。
 * 値バフでなくダメージ算出時に評価する。wet 系は対象未解決(isWet 未供給)では合致しない。
 * @param {string} key  change.key
 * @param {{styles?:string[], works?:string[], isWet?:boolean, category?:string}} criteria
 *   攻撃対象が持つスタイル識別キー/組織識別キー・ウェットか・攻撃の系統(wet 系の系統セレクタ用)
 * @returns {boolean}
 */
export function damageVsChangeMatches(key, criteria) {
  const p = parseEffectTargetKey(key);
  if (!p || p.scope !== "damageVs" || !criteria) return false;
  if (p.group === "style") return (criteria.styles ?? []).includes(p.selector);
  if (p.group === "works") return (criteria.works ?? []).includes(p.selector);
  if (p.group === "wet" || p.group === "notWet") {
    if (typeof criteria.isWet !== "boolean") return false;
    if (p.category !== null && p.category !== (criteria.category || "physical")) return false;
    return p.group === "wet" ? criteria.isWet : !criteria.isWet;
  }
  return false;
}

/**
 * ダメージ対象バフの寄与一覧(重複排除済み)。攻撃対象のスタイル/ワークスで照合する。
 * チャット台帳の内訳表示(効果名＋値)に用いる。判定バフと同じ重複規約。
 * @param {Array<object>} effects  攻撃者の effects(正規形・{@link collectActorEffectBuffs})
 * @param {{styles?:string[], works?:string[]}} criteria  攻撃対象の持つスタイル/組織
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherDamageVsSources(effects, criteria, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => damageVsChangeMatches(key, criteria), { evaluateValue, context });
}

/**
 * 与えるダメージバフ(`damage.dealt[.<系統>]`)の変更キーが、攻撃の系統に合致するか。
 * 系統なしの `damage.dealt` は全系統に合致する。
 * @param {string} key  change.key
 * @param {"physical"|"mental"|"social"} category  攻撃の系統
 * @returns {boolean}
 */
/**
 * 与えるダメージバフ(`damage.dealt[.<系統|meleeAttack|rangedAttack]`)の変更キーが、攻撃の系統と
 * 武器種別に合致するか。
 * meleeAttack/rangedAttack は暗黙的に physical 系統として扱い、かつ weaponKind が合致しない限り適用しない。
 * @param {string} key  change.key
 * @param {string} category  攻撃の系統("physical"|"mental"|"social")
 * @param {string|null} [weaponKind]  武器種別("melee"|"ranged"|null)
 * @returns {boolean}
 */
export function damageDealtChangeMatches(key, category, weaponKind = null) {
  const p = parseEffectTargetKey(key);
  if (!p || p.scope !== "damageDealt") return false;
  // weaponKind 付き(meleeAttack/rangedAttack): physical かつ weaponKind 一致のみ合致
  if (p.weaponKind) {
    return category === "physical" && p.weaponKind === weaponKind;
  }
  return p.category === null || p.category === category;
}

/**
 * 与えるダメージバフの寄与一覧(重複排除済み)。ダメージ算出時に攻撃者の effects から集計する。
 * チャット台帳の内訳表示(効果名＋値)に用いる。判定バフと同じ重複規約。
 * @param {Array<object>} effects  攻撃者の effects(正規形・{@link collectActorEffectBuffs})
 * @param {"physical"|"mental"|"social"} category  攻撃の系統
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherDamageDealtSources(effects, category, evaluateValue = Number, weaponKind = null, context = null) {
  return _gatherBonusSources(effects, (key) => damageDealtChangeMatches(key, category, weaponKind), { evaluateValue, context });
}

/**
 * 受けるダメージ軽減 AE(`damage.taken[.<系統|種別>]`・`damage.fromStyle/fromWorks.*`)の
 * 変更キーが、この攻撃(系統・ダメージ種別・攻撃者のスタイル/ワークス)に合致するか。
 * 値=受けるダメージへの加算(負=軽減)。恒久軽減としてダメージ算出時(10上限の前)に効く。
 * @param {string} key  change.key
 * @param {{category:string, damageType?:string, attackerStyles?:string[], attackerWorks?:string[], attackSkillStyles?:string[]}} criteria
 *   attackSkillStyles=攻撃に使ったスタイル技能のスタイル(damage.fromStyleSkill.*)
 * @returns {boolean}
 */
export function damageTakenChangeMatches(key, criteria) {
  const p = parseEffectTargetKey(key);
  if (!p || !criteria) return false;
  if (p.scope === "damageTaken") {
    if (p.category !== null && p.category !== criteria.category) return false;
    if (p.damageType !== null && p.damageType !== (criteria.damageType || "")) return false;
    return true;
  }
  if (p.scope === "damageFrom") {
    if (p.group === "style") return (criteria.attackerStyles ?? []).includes(p.selector);
    if (p.group === "works") return (criteria.attackerWorks ?? []).includes(p.selector);
    if (p.group === "styleSkill") return (criteria.attackSkillStyles ?? []).includes(p.selector);
  }
  return false;
}

/**
 * 判定に参加したスタイル技能のスタイル(識別キー)を重複なく並べる。
 * `damage.fromStyleSkill.<スタイル>` の照合に使う(攻撃に使ったスタイル技能のスタイル)
 * @param {Array<{type?:string, system?:object}|null>} skills
 * @returns {string[]}
 */
export function skillStyleKeys(skills) {
  return [...new Set((skills ?? [])
    .filter(s => s?.type === "styleSkill")
    .map(s => s.system?.style)
    .filter(k => k && k !== "-"))];
}

/**
 * 与える・受けるBSの強度への修正(system.condition.dealt|taken.<種別>)の寄与一覧。
 * ダウングレード・アップグレード・上書きの行は、修正の合計でなく、もとの強度に足した後の値に効くので、
 * 合計に効かせずに finalRule を持つ行のまま返す(applyConditionMagnitudeMods が効かせる。PPスキン「最低1」)。
 * @param {Array<object>} effects effects(正規形・{@link collectActorEffectBuffs})
 * @param {"conditionDealt"|"conditionTaken"} scope
 * @param {string} kind BSの種別
 * @param {Function} [evaluateValue]
 * @returns {Array<{name:string, value:number, finalRule?:object}>}
 */
export function gatherConditionMagnitudeSources(effects, scope, kind, evaluateValue = Number) {
  return _gatherBonusSources(effects, (key) => {
    const p = parseEffectTargetKey(key);
    return p?.scope === scope && p.selector === kind;
  }, { evaluateValue, settle: false });
}

/**
 * 自分がパリーしたときの受け値への加算(system.guard.parry)の寄与一覧。受け手の effects から集計する。
 * @param {Array<object>} effects 受け手の effects(正規形・{@link collectActorEffectBuffs})
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherParryGuardSources(effects, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => parseEffectTargetKey(key)?.scope === "parryGuard", { evaluateValue, context });
}

/**
 * 攻撃の目標値になる対象の制御値への修正(system.opposingControl)の寄与一覧。攻撃する側の effects から、
 * 攻撃の判定のときに集計する(ヴォーパル)。
 * @param {Array<object>} effects 攻撃する側の effects(正規形・{@link collectActorEffectBuffs})
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherOpposingControlSources(effects, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => parseEffectTargetKey(key)?.scope === "opposingControl", { evaluateValue, context });
}

/**
 * 攻撃を受けるときの自分の制御値への修正(system.controlAgainst.<系統>)の寄与一覧。攻撃される側の effects から、
 * 攻撃の系統(物理・精神・社会)に合う行を集める(護部)。
 * @param {Array<object>} effects 攻撃される側の effects(正規形・{@link collectActorEffectBuffs})
 * @param {string} category 攻撃の系統(physical/mental/social)
 * @param {Function} [evaluateValue]
 * @param {?object} [context]
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherControlAgainstSources(effects, category, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => {
    const p = parseEffectTargetKey(key);
    return p?.scope === "controlAgainst" && p.selector === category;
  }, { evaluateValue, context });
}

/**
 * 受けるダメージ軽減の寄与一覧。ダメージ算出時に**受け手(対象)の effects** から集計する。
 * taken と from* を1回の走査で照合するため、同一効果に両キーが併記されていても**効果の内容として
 * 合算した1行**になる(同名効果のインスタンスが複数あるときの「最も効果の大きい」採用も
 * インスタンスの合算値どうしで比較できる)。採用方向は受け手基準=**最小値**(最も負=最も軽減)。
 * @param {Array<object>} effects  受け手の effects(正規形・{@link collectActorEffectBuffs})
 * @param {{category:string, damageType?:string, attackerStyles?:string[], attackerWorks?:string[]}} criteria
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherDamageTakenSources(effects, criteria, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => damageTakenChangeMatches(key, criteria), { pick: "min", evaluateValue, context });
}

/**
 * アクター自身＋全所有アイテムの effects を、バフ集計用の正規形にして返す。
 * 判定バフ(判定時)・ダメージ対象バフ(ダメージ時)で共用する。
 * @param {Actor} actor
 * @param {string} scope  フラグスコープ(パッケージID)
 * @returns {Array<{identity:string, name:string, stackable:boolean, active:boolean, changes:Array}>}
 */
/**
 * アクター(攻撃対象)が持つスタイル/ワークスの識別キー一覧を返す。ダメージ対象バフの照合
 * (`damage.vs*`)と、ダメージ式の `@target.style.*` / `@target.works.*` で共用する。
 * スタイル＝`type:"style"` アイテムの識別キー。ワークス＝ワークス技能(styleSkill)の組織。
 * @param {Actor} target
 * @returns {{styles:string[], works:string[]}}
 */
export function targetStyleWorksKeys(target) {
  const items = target?.items?.contents ?? target?.items ?? [];
  const styles = [...new Set([...items]
    .filter(i => i.type === "style")
    .map(i => i.system?.identificationKey).filter(Boolean))];
  const works = [...new Set([...items]
    .filter(i => i.type === "styleSkill")
    .map(i => i.system?.special?.works?.organization)
    .filter(o => o && o !== "-"))];
  return { styles, works };
}

/**
 * ダメージタグ改変 AE(damage.replaceTag/addTag)を対象アクターから収集する。
 * 値=CONDITION_KINDS のタグキー(文字列・妥当性は適用側 applyDamageTagMods が検証)。
 * replace は同一元タグにつき先勝ち1つ・add は重複排除で蓄積する。
 * @param {Actor} actor ダメージを受ける側
 * @returns {{replace: Map<string,string>, add: Map<string,string[]>}}
 */
export function gatherDamageTagMods(actor) {
  const replace = new Map();
  const add = new Map();
  for (const e of collectActorEffectBuffs(actor)) {
    if (!e.active) continue;
    for (const c of (e.changes ?? [])) {
      const p = parseEffectTargetKey(c.key);
      if (p?.scope !== "damageTag") continue;
      const to = String(c.value ?? "").trim();
      if (!to) continue;
      if (p.mode === "replace") {
        if (!replace.has(p.tag)) replace.set(p.tag, to);
      } else {
        const arr = add.get(p.tag) ?? [];
        if (!arr.includes(to)) { arr.push(to); add.set(p.tag, arr); }
      }
    }
  }
  return { replace, add };
}

/** 疑似分類: 分類キーの名前空間で技能をアイテムタイプごと束ねる予約語。 */
const PSEUDO_CATEGORY_TYPES = Object.freeze(["generalSkill", "styleSkill"]);

/**
 * アイテム狙いの変更(スコープ skill/category)がこのアイテムに向くか(純関数)。
 * 準備先(parent スコープは使わない)はキーでなく AE 設定「準備先(親アイテム)に適用」で表すため、ここでは扱わない。
 * @param {object} parsed parseEffectTargetKey の結果
 * @param {Item} item 対象候補
 * @returns {boolean}
 */
/**
 * そのアイテムは**モノ**か——効果を実体コピーとして物理転送する対象か。
 *
 * アウトフィット(武器・防具・義体・ヴィークル・アイテム等)がモノで、そのパラメータを変える効果は
 * D&D のエンチャントと同じく**対象アイテムへ転送**する。技能・神業・スタイルのように
 * **キャラクターの一部**を表すアイテムは転送先にならない——技能のレベルは「キャラクターが持つ
 * 技能のレベル」であってモノの性能ではないため、効果はキャラクター側に置いたまま
 * 遠隔で実効値へ適用する(`_applyEffectBuffs` の skill/category スコープ)。
 *
 * @param {?{type?: string}} item
 * @returns {boolean}
 */
export function isOutfitItem(item) {
  return OUTFIT_TYPES.has(item?.type);
}

/**
 * アイテムの「種別」の表示名。チャットカードの種別タグなど、**そのアイテムが何であるかを
 * 一語で示す**箇所で使う。
 *
 * アウトフィットは**アウトフィットの分類**(小分類→無ければ大分類)を返す——FVTT の文書型
 * (「一般アウトフィット」等)は保管上の区分でしかなく、卓では意味を持たない
 *。
 * アウトフィット以外(スタイル・技能・神業…)は文書型がそのまま在ゲームの区分なので型の表示名を返す。
 * 表示の作法はシートのスロット名と同じ(小分類 || 大分類)。
 * @param {?{type?: string, system?: object}} item
 * @returns {string} 種別の表示名(不明なら空文字)
 */
export function itemKindLabel(item) {
  if (!item?.type) return "";
  if (OUTFIT_TYPES.has(item.type)) {
    return getMinorCategoryLabel(item.system?.minorCategory, item.system?.minorCategoryOther)
      || getMajorCategoryLabel(item.system?.majorCategory, item.system?.majorCategoryOther)
      || "";
  }
  return game.i18n?.localize?.(`TYPES.Item.${item.type}`) ?? "";
}

export function itemChangeTargets(parsed, item) {
  if (!parsed?.path) return false;
  if (parsed.scope === "skill") {
    if (parsed.capability && !["generalSkill", "styleSkill"].includes(item.type)) return false;
    return parsed.prefix
      ? !!item.system?.identificationKey?.startsWith?.(parsed.selector)
      : item.system?.identificationKey === parsed.selector;
  }
  if (parsed.scope === "category") {
    // 疑似分類: 一般技能/スタイル技能はアウトフィット分類を持たないためアイテムタイプで照合する
    if (PSEUDO_CATEGORY_TYPES.includes(parsed.selector)) return item.type === parsed.selector;
    // 疑似分類 outfit: すべてのアウトフィット(サイバーコート「携帯しているアウトフィットの電制」)
    if (parsed.selector === "outfit") return isOutfitItem(item);
    // 分類集合で照合(主分類＋副分類=「両方の分類として扱う」)
    return hasClassification(item.system ?? {}, parsed.selector);
  }
  return false;
}

/**
 * 乗せる先が、効果を持つアイテムとコンバインしているか(自身を含む。条件 combine・マイティシルエット
 * 「この防具をコンバインした場合、コンバイン後の防具の制御値修正に＋1」)。コンバイナーが動いていなければ
 * コンバインしていない(持ち主が分からないときは combineGroupId だけで見る)。
 * @param {object} targetItem
 * @param {?object} bearer 効果を持つアイテム
 * @returns {boolean}
 */
function combinedWithBearer(targetItem, bearer) {
  const group = bearer?.system?.combineGroupId;
  if (!group) return false;
  const combiner = bearer?.actor?.items?.get?.(group);
  if (bearer?.actor && combiner?.system?.isCombineActive !== true) return false;
  return targetItem?.id === bearer.id || targetItem?.system?.combineGroupId === group;
}

/**
 * 効果が、アイテムへ写す元になるか(source)と、自動で写すか(auto)。
 * 写したコピー・アイテムに付いた付与コピーは写す元にならない。用途でキャラクターに付けた付与コピーは、
 * その場で効いている効果なので、自動適用の設定に関わらず写す元にする(ゾーンキャッスル「シーンの間、
 * タップとソフトウェアの電制に＋3」)。それ以外は自動適用(transfer)がオンのときだけ自動で写す。
 * @param {object} effect
 * @param {?Document} bearer 効果を持つドキュメント
 * @returns {{source:boolean, auto:boolean}}
 */
export function itemTransferSource(effect, bearer, scope = SYSTEM_ID) {
  const f = effect?.flags?.[scope] ?? {};
  if (f.transferredFrom) return { source: false, auto: false };
  if (f.grantedFrom) {
    const onActor = bearer?.documentName === "Actor";
    return { source: onActor, auto: onActor };
  }
  return { source: true, auto: effect?.transfer !== false };
}

/**
 * 自動適用 AE の**物理転送**のコピーデータを組み立てる:
 * - アイテム狙いの変更(識別キー item.<キー>/分類 system.category.<キー>)のうち対象アイテムに
 *   向くものを、**素のパラメータキー(system.<パス>)に書き換えた実体コピー**として対象上に作る。
 * - 「準備先(親アイテム)に適用」フラグ付きの効果は、素のパラメータキーの変更を準備先ホスト
 *   (bearer.system.parentItemId === targetItem.id)へそのまま転送する(混在非対応=素のキーのみ有効)。
 * コピーは対象アイテムの通常の効果=**無条件でそのアイテムに効く**(遠隔の再照合なし)。
 * 同期は**供給元が正の片方向**: 供給元の更新でコピーは本データで上書きされ、
 * 供給元の削除・狙い外れでコピーは除去される(tnx.mjs のフック群)。由来は transferredFrom フラグと origin。
 * 重複排除の同一性(effectId)と重複可(stackable)は供給元から引き継ぐ。
 * @param {ActiveEffect} effect 供給元の効果
 * @param {Item} targetItem 転送先アイテム
 * @param {Document} bearer 効果の保持元
 * @returns {?object} createEmbeddedDocuments("ActiveEffect") 用データ。向く変更が無ければ null
 */
export function buildTransferredEffectData(effect, targetItem, bearer, scope = SYSTEM_ID) {
  const srcFlags = effect.flags?.[scope] ?? {};
  const toParent = srcFlags.applyToParent === true;
  const toTarget = srcFlags.applyToTarget === true && !!srcFlags.targetItemId;
  if (toParent && (bearer?.documentName !== "Item" || bearer.system?.parentItemId !== targetItem.id)) return null;
  if (toParent && bearer.system?.isPrepared === false) return null;
  // applyToEquipped: このアイテムが置き換えた・増やした部位に準備したもの(actor.system.partUnits・rules/part-units.mjs)
  const toEquipped = srcFlags.applyToEquipped === true;
  if (toEquipped && (bearer?.documentName !== "Item" || bearer.system?.isPrepared === false
    || !(bearer.actor?.system?.partUnits?.equippedBy?.[bearer.id] ?? []).includes(targetItem.id))) return null;
  // applyToTarget: 選択アイテムへの明示転送。同一アクター内の指定アイテムへ素のキーを転送
  if (toTarget && targetItem.id !== srcFlags.targetItemId) return null;
  // 分類・識別キーで写す効果も、ほかの効果と同じく、効果を持つアウトフィットを準備しているとき(準備の要らない
  // ものを含む)だけ写す(サイバーコートを携帯しているだけでは乗らない)
  if (!toParent && !toTarget && !toEquipped && !normalEffectSourceIsAvailable(effect, bearer, scope)) return null;
  const changes = [];
  for (const c of (effect.system?.changes ?? effect.changes ?? [])) {
    const parsed = parseEffectTargetKey(c.key);
    if (!parsed) continue;
    if (toParent || toTarget || toEquipped) {
      // 準備先転送・選択先転送・置き換えた部位への転送は素のキーのみ(混在非対応)。partAdd(system.part.<キー>)と name も素のキー形
      if (!["self", "partAdd", "itemName"].includes(parsed.scope)) continue;
    } else if (!itemChangeTargets(parsed, targetItem)) continue;
    // キーの条件は写した先のキーに残し、乗せる先の値で毎回見る。source(乗せる先が効果を持つアイテム
    // 自身か)・combine(乗せる先が効果を持つアイテムとコンバインしているか。自身を含む)だけは、
    // 効果を持つアイテムと比べるので、ここで見て写した先には残さない
    const kept = [];
    let sourceMet = true;
    for (const raw of String(c.key ?? "").match(/\[([^\]]*)\]/)?.[1]?.split(";") ?? []) {
      const text = raw.trim();
      if (!text) continue;
      const [cond] = parseEffectConditions(text);
      if (cond?.path === "source") {
        if (!compareCondition(targetItem.id === bearer?.id ? 1 : 0, cond.op, cond.value)) sourceMet = false;
        continue;
      }
      if (cond?.path === "combine") {
        if (!compareCondition(combinedWithBearer(targetItem, bearer) ? 1 : 0, cond.op, cond.value)) sourceMet = false;
        continue;
      }
      kept.push(text);
    }
    if (!sourceMet) continue;
    const suffix = kept.length ? `[${kept.join(";")}]` : "";
    // 名前装飾はドキュメント直下の `name` へ。それ以外は素の system.<パス>
    changes.push({ ...c, key: `${(parsed.scope === "itemName" || parsed.path === "name") ? "name" : `system.${parsed.path}`}${suffix}` });
  }
  if (!changes.length) return null;
  return {
    name: effect.name,
    ...(isEnchantment(effect) ? { type: "enchantment", statuses: [] } : {}),
    img: effect.img,
    disabled: effect.disabled === true,
    transfer: false,
    origin: effect.uuid,
    ...(Array.isArray(effect.system?.changes) ? { system: { changes } } : { changes }),
    flags: { [scope]: {
      transferredFrom: effect.uuid,
      ...(isEnchantment(effect) ? { applyToSelf: true, applyToParent: false, applyToEquipped: false } : {}),
      // 表示用の供給元名(「転送された効果」セクションで名前に添える)。供給元の効果更新時に取り直される
      transferredSourceName: bearer?.name ?? "",
      ...(srcFlags.stackable === true ? { stackable: true } : {}),
      ...((srcFlags.effectId || effect.id) ? { effectId: srcFlags.effectId || effect.id } : {}),
    } },
  };
}

/**
 * 供給元1つ × アイテム1つについて、転送コピーをどう合わせるかを決める。
 *
 * **不変条件は「供給元×アイテムごとにコピーは1つ」**。この関数はその1つへ収束させる形で
 * 計画を返すため、過去に多重作成されたコピーも次の同期で畳まれる。
 * 作成の判断(コピーが無ければ作る)は呼び出し側で直列化すること——同時多発のフックで
 * 「まだ無い」がすり抜けるのが多重作成の原因そのもののため(`serial-queue.mjs`)。
 *
 * @param {Array<{id:string}>} copies そのアイテム上にある、この供給元由来のコピー(0件以上)
 * @param {boolean} wanted この供給元が現在このアイテムを狙っているか
 * @returns {{update: ?string, create: boolean, delete: string[]}}
 *   update=現在値で上書きするコピーの id / create=新規作成するか / delete=除去するコピーの id
 */
export function planTransferCopySync(copies, wanted) {
  const list = copies ?? [];
  if (!wanted) return { update: null, create: false, delete: list.map(c => c.id) };
  const [keep, ...extra] = list;
  return { update: keep?.id ?? null, create: !keep, delete: extra.map(c => c.id) };
}

/**
 * 転送コピーが既に現在の定義と一致しているか。
 *
 * 供給元が正なので同期のたびにコピーを上書きしていたが、**内容が同じでも書いていた**。
 * 埋め込み効果の update は派生再計算とシート再描画を伴い、アイテム追加のたびに全コピーを
 * 書き直すと一括インポート(初期技能・辞典からのドラッグ)で累積する。同一なら書かない。
 *
 * 比較するのは {@link buildTransferredEffectData} が設定する項目だけ。それ以外はこの機構の
 * 管理外なので見ない。
 *
 * @param {{name?:string, img?:string, disabled?:boolean, transfer?:boolean, origin?:string,
 *          changes?:Array<object>, flags?:object}|null} copy 現在のコピー
 * @param {object|null} data 現在の定義から組んだ望ましい内容
 * @param {string} [scope]
 * @returns {boolean} 一致していれば true(書き込み不要)
 */
const LEGACY_CHANGE_TYPES = Object.freeze({
  0: "custom", 1: "multiply", 2: "add", 3: "downgrade", 4: "upgrade", 5: "override",
});

/**
 * AE change の適用方式を v14 の文字列 type で読む。
 * DataModel の change.mode は v14 で非推奨 getter のため、type があるオブジェクトでは絶対に触れない。
 * 辞典などに残る単純な旧データだけは own property の数値 mode を互換変換する。
 */
export function activeEffectChangeType(change) {
  if (typeof change?.type === "string") return change.type;
  if (!change || Object.getPrototypeOf(change) !== Object.prototype
      || !Object.prototype.hasOwnProperty.call(change, "mode")) return null;
  return LEGACY_CHANGE_TYPES[change.mode] ?? null;
}

export function transferCopyIsCurrent(copy, data, scope = SYSTEM_ID) {
  if (!copy || !data) return false;
  if ((copy.type ?? "base") !== (data.type ?? "base")) return false;
  if ((copy.name ?? "") !== (data.name ?? "")) return false;
  if ((copy.img ?? "") !== (data.img ?? "")) return false;
  if ((copy.disabled === true) !== (data.disabled === true)) return false;
  if ((copy.transfer !== false) !== (data.transfer !== false)) return false;
  if ((copy.origin ?? "") !== (data.origin ?? "")) return false;

  const a = copy.system?.changes ?? copy.changes ?? [], b = data.system?.changes ?? data.changes ?? [];
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if ((a[i]?.key ?? "") !== (b[i]?.key ?? "")) return false;
    if (String(a[i]?.value ?? "") !== String(b[i]?.value ?? "")) return false;
    if (activeEffectChangeType(a[i]) !== activeEffectChangeType(b[i])) return false;
    if ((a[i]?.phase ?? null) !== (b[i]?.phase ?? null)) return false;
    if ((a[i]?.priority ?? null) !== (b[i]?.priority ?? null)) return false;
  }

  // 自スコープのフラグは供給元名・stackable・effectId 等が条件つきで載るため、
  // 片側にしか無いキーも差分として扱う(和集合で突き合わせる)
  const fa = copy.flags?.[scope] ?? {}, fb = data.flags?.[scope] ?? {};
  for (const k of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
    if (String(fa[k] ?? "") !== String(fb[k] ?? "")) return false;
  }
  return true;
}

/**
 * キャラクターの一部を表すアイテム(技能・神業等)の上に残っている**転送コピー**を、アイテムごとに
 * 列挙する(起動時の一回限り掃除用)。
 *
 * 技能・神業を狙う効果はキャラクター付与(遠隔適用)へ移ったため、旧経路で技能アイテムの上に作られた
 * 転送コピーは存在してはならないものになった——残すと遠隔適用と二重に乗る。触るのは転送コピー
 * (`transferredFrom`)だけで、付与コピー(`grantedFrom`)と供給元の定義には手を出さない。
 * モノ(アウトフィット)の転送コピーはエンチャントとして正当な実体なので対象外。
 *
 * @param {Iterable<{id:string, type?:string, effects?:Iterable<object>}>|null|undefined} items 所持アイテム
 * @param {string} [scope]
 * @returns {Array<{itemId:string, effectIds:string[]}>} 除去対象を持つアイテムのみ
 */
export function planCapabilityTransferCleanup(items, scope = SYSTEM_ID) {
  const out = [];
  for (const item of (items ?? [])) {
    if (isOutfitItem(item)) continue;
    const effectIds = [];
    for (const effect of (item?.effects ?? [])) {
      if (effect?.flags?.[scope]?.transferredFrom !== undefined) effectIds.push(effect.id);
    }
    if (effectIds.length) out.push({ itemId: item.id, effectIds });
  }
  return out;
}

/** カード数字の上書き値(A〜K)→N◎VA 以前の生の数字(A=1・J=11・Q=12・K=13)。 */
const CARD_LETTER_TO_NUMERIC = Object.freeze({ A: 1, J: 11, Q: 12, K: 13 });

/**
 * カード数字の上書き AE(`check.cardValue`)を解決する。
 * 値は A〜K(選択式)。以降の数字規約(手札の絵札=10・A の21固定選択・山札の絵札=FUMBLE)は
 * 上書き後の数字に従う。複数あれば最初の有効値(先勝ち)。
 * @param {Actor} actor
 * @returns {?number} 生のカード数字(1〜13)。無し/不正は null
 */
export function actorCardValueOverride(actor) {
  for (const e of collectActorEffectBuffs(actor)) {
    if (!e.active) continue;
    for (const c of (e.changes ?? [])) {
      if (parseEffectTargetKey(c.key)?.scope !== "cardValue") continue;
      const raw = String(c.value ?? "").trim().toUpperCase();
      const n = CARD_LETTER_TO_NUMERIC[raw] ?? (/^([2-9]|10)$/.test(raw) ? Number(raw) : null);
      if (n !== null) return n;
    }
  }
  return null;
}

/**
 * 自動適用ゲート: ネイティブ transfer チェック=
 * 「効果を対象に自動適用」。オフのアイテム上の効果は**使用時付与用ペイロード**であり、
 * 値バフ・実行時系統(判定/ダメージ)・物理転送のいずれにも自動では乗らない。
 * アクター上の効果と、実体化済みインスタンス(転送コピー transferredFrom / 付与コピー grantedFrom)
 * は常に生きる(無効化手段は disabled のみ)。
 * @param {ActiveEffect} effect
 * @returns {boolean} 自動適用の収集対象なら true
 */
export function effectAutoApplies(effect, scope = SYSTEM_ID) {
  if (effect?.parent?.documentName !== "Item") return true;
  const f = effect.flags?.[scope] ?? {};
  if (f.transferredFrom !== undefined || f.grantedFrom !== undefined || f.grantInstanceId) return true;
  return effect.transfer !== false;
}

/** アウトフィット由来のパッシブ通常AEは、準備済みまたは準備不要の場合だけ有効。 */
export function normalEffectSourceIsAvailable(effect, bearer, scope = SYSTEM_ID) {
  if (isEnchantment(effect)) return true;
  if (!isOutfitItem(bearer)) return true;
  const f = effect?.flags?.[scope] ?? {};
  if (f.transferredFrom !== undefined || f.grantedFrom !== undefined || f.grantInstanceId) return true;
  const system = bearer?.system ?? {};
  const prepared = system.isPreparedEffective ?? system.isPrepared;
  return prepared === true
    || (system.noPrepareRequiredTotal ?? system.noPrepareRequired) === true;
}

export function collectActorEffectBuffs(actor, scope = SYSTEM_ID) {
  const out = [];
  const push = (e, bearer) => out.push({
    identity:  e.flags?.[scope]?.effectId || e.id,
    instance: e.uuid ?? `${bearer?.uuid ?? bearer?.id ?? "actor"}:${e.id}`,
    name:      e.name,
    stackable: e.flags?.[scope]?.stackable === true,
    active:    e.active,
    changes:   e.changes,
    bearer, // 式の @item.self / @item.parent は実際に効果を持つドキュメントを参照する
    grantedFrom: e.flags?.[scope]?.grantedFrom ?? "", // 用途で付けたコピーの元の効果(条件 weapon.origin)
    stackMax: e.flags?.[scope]?.stackMax ?? "", // 重ねたときの上限(同じ効果の合計の大きさ)
  });
  for (const e of (actor?.effects ?? [])) if (!isEnchantment(e)) push(e, actor);
  for (const item of (actor?.items ?? [])) {
    for (const e of (item.effects ?? [])) {
      if (isEnchantment(e)) continue;
      // 準備先への付与はアイテム間で完結する。元効果を判定・ダメージ等へ混ぜない。
      if (e.flags?.[scope]?.applyToParent === true) continue;
      if (!effectAutoApplies(e, scope)) continue; // ペイロードは自動収集しない
      if (!normalEffectSourceIsAvailable(e, item, scope)) continue;
      push(e, item);
    }
  }
  return out;
}

/**
 * 素のキーのうち、品自身の欄ではなくキャラクターの値を指すもの。用途で付ける1カットの上書きで
 * 【CSカレント】・【AR】そのものを変える(キャラクターに付いた効果として適用パスが着地させる)。
 * 品にこの名前の欄は無い(品の CS は combatSpeedMod)。
 */
export const ACTOR_FIELD_SELF_PATHS = Object.freeze(new Set(["combatSpeed.current", "actionRank.value"]));

/** 解析済みのキーが、キャラクターの値を指す素のキー({@link ACTOR_FIELD_SELF_PATHS})か */
export function isActorFieldSelfKey(parsed) {
  return parsed?.scope === "self" && ACTOR_FIELD_SELF_PATHS.has(parsed.path);
}

/**
 * 使用時付与のペイロードの着地種別を changes から導く。
 * アイテム狙いキー(素の system.<パス>/分類/識別キー)が1つでもあれば**アイテム着地**で、
 * アクター向けの変更は落ちる(混在は非対応)。それ以外は**アクター着地**。
 * @param {Array<object>} changes AE の changes
 * @returns {"item"|"actor"}
 */
export function analyzeGrantLanding(changes, items = null) {
  for (const c of (changes ?? [])) {
    const p = parseEffectTargetKey(c?.key);
    if (!p) continue;
    // 素のパラメータキー=「乗っているアイテム自身」。付与では付与先を選ばせる。
    // 【CSカレント】・【AR】のキーはキャラクターへ着地する
    if (p.scope === "self" && !isActorFieldSelfKey(p)) return "item";
    if ((p.scope === "skill" || p.scope === "category") && grantTargetsOutfit(p, items)) return "item";
  }
  return "actor";
}

/**
 * 識別キー/分類狙いの変更が**モノ**へ向くか。キャラクターの一部を表すアイテム
 * (技能・神業)だけを狙う変更は、アクターに着地して遠隔で適用する。
 *
 * - 疑似分類(一般技能/スタイル技能)は種別そのものなので、所持アイテムを見るまでもなく非モノ。
 * - 所持アイテムが渡されないときはアイテム着地と判定する。
 * - 該当するアイテムが1件も無いときもアイテム着地にする——「付与先になれるアイテムがない」と
 *   警告する既存の経路に載せるため(黙ってアクターへ乗せて何も起きない、を避ける)。
 */
function grantTargetsOutfit(parsed, items) {
  if (parsed.capability) return false;
  if (parsed.scope === "category" && PSEUDO_CATEGORY_TYPES.includes(parsed.selector)) return false;
  if (!items) return true;
  const matches = [...items].filter(i => itemChangeTargets(parsed, i));
  if (!matches.length) return true;
  return matches.some(i => isOutfitItem(i));
}

/**
 * アイテム着地ペイロードの付与先候補を絞り込む。
 * - 識別キー/分類(疑似分類含む)の変更があればそれで絞る(全変更に合致するアイテムのみ)
 * - 素のパラメータキーだけなら既定は**全アウトフィット**。対象パラメータを持たないアイテムは除く
 * @param {Iterable<Item>} items 付与先アクターの所持アイテム
 * @param {Array<object>} changes ペイロードの changes
 * @returns {Item[]}
 */
export function itemGrantCandidates(items, changes) {
  const selectors = [];
  const paramHeads = [];
  for (const c of (changes ?? [])) {
    const p = parseEffectTargetKey(c?.key);
    if (!p) continue;
    if (p.scope === "skill" || p.scope === "category") selectors.push(p);
    else if (p.scope === "self") paramHeads.push(p.path.split(".")[0]);
  }
  if (!selectors.length && !paramHeads.length) return [];
  const out = [];
  for (const item of (items ?? [])) {
    if (selectors.length) {
      if (!selectors.every(p => itemChangeTargets(p, item))) continue;
    } else if (!OUTFIT_TYPES.has(item.type)) continue;
    if (!paramHeads.every(head => item.system?.[head] !== undefined)) continue;
    out.push(item);
  }
  return out;
}

/**
 * アイテム着地ペイロードの changes を、付与先アイテム上で効く素のキーへ正規化する。
 * アクター向け・実行時系統の変更は落とす(混在非対応)。
 * @param {Array<object>} changes
 * @returns {Array<object>}
 */
export function rewriteGrantChangesForItem(changes) {
  const out = [];
  for (const c of (changes ?? [])) {
    const p = parseEffectTargetKey(c?.key);
    if (!p || !["self", "skill", "category", "partAdd", "itemName"].includes(p.scope)) continue;
    // 名前装飾はドキュメント直下の `name`(system 外)へ書き換える
    out.push({ ...c, key: (p.scope === "itemName" || p.path === "name") ? "name" : `system.${p.path}` });
  }
  return out;
}

export function parseEffectTargetKey(key) {
  if (typeof key !== "string" || !key) return null;
  key = toRuntimeEffectKey(key);
  // [conditions] を切り出す
  let conditions = [];
  let work = key;
  const condMatch = key.match(/^(.*?)\[([^\]]*)\](.*)$/);
  if (condMatch) {
    conditions = parseEffectConditions(condMatch[2]);
    work = condMatch[1] + condMatch[3];
  }
  const segs = work.split(".").filter(Boolean);
  // 名前装飾(アイテムのみ): 素のキー `name`＝効果(またはそのコピー)が乗っている
  // アイテム自身の名前。値の `{}` は現在の名前に置換(ベタ打ちは上書き)。適用は in-memory
  // (source 不変)・priority 順の重ね掛け。ネイティブの name 適用は抑止する(tnx.mjs)。
  if (segs.length === 1 && segs[0] === "name") {
    return { scope: "itemName", conditions };
  }
  if (segs.length < 2) return null;

  // 判定バフ: check.<能力値|技能識別キー[*]|style.<スタイル識別キー>|works.<組織識別キー>> /
  //          controlCheck.<能力値>
  if (segs[0] === "check" || segs[0] === "controlCheck") {
    const x = segs[1];
    const isControl = segs[0] === "controlCheck";
    if (ABILITY_NAMES.includes(x)) {
      return { scope: isControl ? "controlCheck" : "abilityCheck", ability: x, conditions };
    }
    if (isControl) return null; // 制御判定は能力値のみ
    // check.withAbility.<能力値>: その能力値を使った判定(技能判定を含む)。
    // 能力値はカードのスートで決まるため、カードを出した後の判定修正の算出で照合する
    if (x === "withAbility") {
      return segs.length === 3 && ABILITY_NAMES.includes(segs[2])
        ? { scope: "withAbilityCheck", ability: segs[2], conditions } : null;
    }
    // 判定全般: check.all[.<下位区分>]
    // check.all: 無印「判定」(能力値判定+技能判定)すべてへの判定バフ。制御判定には掛からない。
    // check.all.appearance[.<エリアキー>]: 登場判定バフ(全技能・エリア限定はエリアキーで)
    // check.all.information: 情報収集判定バフ(全技能)
    // ※"all" は予約語(識別キーとしては使えない)
    if (x === "all") {
      if (segs.length === 2) return { scope: "anyCheck", conditions };
      const sub = segs[2];
      if (sub === "appearance") {
        // check.all.appearance[.<area>]: 登場判定バフ(全技能)。エリアキーあり=特定エリアへの登場のみ
        const area = segs.length > 3 ? segs.slice(3).join(".") : null;
        return { scope: "specialCheck", kind: "appearance", area, conditions };
      }
      if (sub === "information") {
        // check.all.information: 情報収集判定バフ(全技能)
        return { scope: "specialCheck", kind: "information", conditions };
      }
      // 不明な下位区分は無視して全判定バフとして扱う
      return { scope: "anyCheck", conditions };
    }
    // カード数字の上書き: check.cardValue＝判定に使用したカードの
    // 数字を A〜K で上書きする(値は選択式・実行時系統=値バフ適用から除外)。
    // 無印「判定」の機構のため制御判定には効かない(判定フロー側でゲート)
    if (x === "cardValue") {
      return { scope: "cardValue", conditions };
    }
    // スート変更マーカー: check.suitChange＝値不要のマーカーキー。
    // 「判定で使用できないスートのカードを使用可能なスートに変更できる」効果の AE 付与形
    // (用途の適用効果で対象へ付与=他者バフ)。判定バフと同じ実行時系統=値バフ適用からは除外。
    // 無印「判定」の機構のため制御判定には効かない(判定フロー側でゲート)
    if (x === "suitChange") {
      return { scope: "suitChange", conditions };
    }
    // グループ参照: check.style.<スタイル識別キー>(そのスタイルのスタイル技能)/
    // check.works.<組織識別キー>(そのワークスのワークス技能)。識別キー前方一致(*)は据え置き。
    // check.society.<下位区分キー>: その社会下位区分(国家/都市/業界/団体)の技能
    // すべて(技能の societyClass で照合。「あらゆる社会」はプレフィックス形 check.society_* が担う)
    // check.unique.<特殊の値>(スタイル技能の「特殊」・例 troopAcquire=トループ取得技能)/
    // check.comboSkill.single(「技能：単独」のスタイル技能)
    // check.society.<下位区分>.appearance: その社会下位区分の技能による登場判定
    if (x === "society" && segs.length === 4 && segs[3] === "appearance") {
      return { scope: "specialCheck", kind: "appearance", area: null, societyClass: segs[2], conditions };
    }
    // check.general.alone: 一般技能1つだけで、組み合わせない判定
    if (x === "general" && segs.length === 3 && segs[2] === "alone") {
      return { scope: "skillCheck", group: "generalAlone", conditions };
    }
    if ((x === "style" || x === "works" || x === "society" || x === "unique" || x === "comboSkill") && segs.length > 2) {
      return { scope: "skillCheck", group: x, selector: segs.slice(2).join("."), conditions };
    }
    // 用途タイプ別判定バフ: check.<usageType> / check.meleeAttack / check.rangedAttack
    // 用途タイプキー(USAGE_TYPE_DEFS のキー名)または meleeAttack/rangedAttack(physicalAttack の
    // 攻撃種別サブ区分)を予約語として認識。**〈白兵〉〈射撃〉技能判定のキー check.melee/check.ranged
    // とは衝突させない**。
    // segs.length === 2 のみ(下位修飾子なし): check.<usageType>
    const USAGE_TYPE_KEYS = new Set([
      "physicalAttack", "mentalAttack", "socialAttack",
      "dodge", "parry", "mentalReaction", "socialReaction",
      "moveBlockReaction", "escapeBlockReaction", "reaction",
      "move", "escape", "treatment", "repair", "modification",
      "purchase", "covering", "declaration",
      "meleeAttack", "rangedAttack", // physicalAttack の攻撃種別サブ区分
    ]);
    if (USAGE_TYPE_KEYS.has(x) && segs.length === 2) {
      return { scope: "usageCheck", usageType: x, conditions };
    }
    // 技能識別キー＋下位修飾子: check.<skillKey>.<qualifier>[.<area>]
    // qualifier が アクション名(major/minor/reaction 等)→ タイミング限定バフ(timingCheck)
    // qualifier が "appearance"             → 登場判定バフ(specialCheck) + オプションエリアキー
    // qualifier が "information"            → 情報収集判定バフ(specialCheck)
    // TnxSkillUtils.getSkillOptions().actions のキーをアクション名として認識する。
    // これらは技能識別キーとして使用禁止(予約語)。
    const TIMING_ACTION_NAMES = new Set(["major", "minor", "reaction", "move", "auto", "explanation", "other"]);
    if (segs.length >= 3) {
      const sub = segs[2];
      if (TIMING_ACTION_NAMES.has(sub)) {
        // check.<skillKey>.<actionName>: そのアクションタイミングの特定技能判定バフ
        // timing.value === "action" の判定にのみ合致する(プロセス・常時・イニシアチブメジャーは対象外)
        const prefix = x.endsWith("*");
        return { scope: "timingCheck", actionName: sub,
          selector: prefix ? x.slice(0, -1) : x, prefix, conditions };
      }
      if (sub === "appearance") {
        // check.<skillKey>.appearance[.<area>]: 特定技能の登場判定バフ
        const prefix = x.endsWith("*");
        const area = segs.length > 3 ? segs.slice(3).join(".") : null;
        return { scope: "specialCheck", kind: "appearance", area,
          selector: prefix ? x.slice(0, -1) : x, prefix, conditions };
      }
      if (sub === "information") {
        // check.<skillKey>.information: 特定技能の情報収集判定バフ
        const prefix = x.endsWith("*");
        return { scope: "specialCheck", kind: "information",
          selector: prefix ? x.slice(0, -1) : x, prefix, conditions };
      }
    }
    // 素の技能識別キー(前方一致 * に対応)
    const prefix = x.endsWith("*");
    return { scope: "skillCheck", selector: prefix ? x.slice(0, -1) : x, prefix, conditions };
  }

  // ダメージバフ(実行時評価の別系統・check.* と同じく適用パスからは除外):
  // - damage.dealt[.<系統>]: 与えるダメージ +値(系統なし=全系統。physical/mental/social)
  // - damage.vsStyle.<スタイル識別キー> / damage.vsWorks.<組織識別キー>:
  //   攻撃対象のスタイル/所属で照合する対象条件つきダメージ +値
  if (segs[0] === "damage") {
    // ダメージタグ改変(支配タグ): チャート適用時にタグ(戦闘不能等)を
    // 置換/追加する**対象側** AE。damage.replaceTag.<元タグ>=新タグ / damage.addTag.<元タグ>=追加タグ
    // (値=CONDITION_KINDS のタグキー。例 damage.replaceTag.stupor=dominated・damage.addTag.erased=dominated)
    // ダメージチャートの項目を番号で置き換える: damage.replaceEntry.<チャート>.<番号>
    // =自分が受けるダメージ / damage.dealtReplaceEntry.<チャート>.<番号>=この武器を使った攻撃で相手に与えるダメージ。
    // 値=置き換えた後に受ける状態のキー(「,」区切りで複数)
    if ((segs[1] === "replaceEntry" || segs[1] === "dealtReplaceEntry") && segs.length === 4) {
      const number = Number(segs[3]);
      if (!["physical", "mental", "social"].includes(segs[2]) || !Number.isInteger(number) || number < 1 || number > 21) return null;
      return { scope: "chartEntry", side: segs[1] === "replaceEntry" ? "taken" : "dealt", category: segs[2], number, conditions };
    }
    if ((segs[1] === "replaceTag" || segs[1] === "addTag") && segs.length > 2) {
      return {
        scope: "damageTag",
        mode: segs[1] === "replaceTag" ? "replace" : "add",
        tag: segs.slice(2).join("."),
        conditions,
      };
    }
    if (segs[1] === "dealt") {
      const cat = segs.length > 2 ? segs[2] : null;
      // 白兵/射撃攻撃ダメージバフ: damage.dealt.meleeAttack / damage.dealt.rangedAttack
      // 物理攻撃の攻撃種別サブ区分として機能する(暗黙的に category=physical)。
      if (cat === "meleeAttack" || cat === "rangedAttack") {
        return { scope: "damageDealt", category: "physical",
          weaponKind: cat === "meleeAttack" ? "melee" : "ranged", conditions };
      }
      if (cat !== null && !["physical", "mental", "social"].includes(cat)) return null;
      return { scope: "damageDealt", category: cat, conditions };
    }
    if ((segs[1] === "vsStyle" || segs[1] === "vsWorks") && segs.length > 2) {
      const group = segs[1] === "vsStyle" ? "style" : "works";
      return { scope: "damageVs", group, selector: segs.slice(2).join("."), conditions };
    }
    // 対象がウェットか否かで照合する対象条件つきダメージ +値(vsStyle の対称):
    // damage.vsWet[.<系統>]=対象がウェットのとき / damage.vsNotWet[.<系統>]=ウェットでないとき。
    // 系統なしは全系統(dealt と同じ規約)。「ウェットには効かないダメージ増強」は vsNotWet で表す
    if (segs[1] === "vsWet" || segs[1] === "vsNotWet") {
      const cat = segs.length > 2 ? segs[2] : null;
      if (cat !== null && !["physical", "mental", "social"].includes(cat)) return null;
      return { scope: "damageVs", group: segs[1] === "vsWet" ? "wet" : "notWet", category: cat, conditions };
    }
    // 受けるダメージ軽減(対象側): damage.taken[.<系統|ダメージ種別>]。値=受ける
    // ダメージへの加算(負=軽減・正=増加)。恒久軽減としてダメージ算出時(10上限の前)に効く。
    // ダメージ種別(S/P/I/X)は肉体攻撃のみ持つため、種別セレクタは category=physical を含意する
    if (segs[1] === "taken") {
      const sel = segs.length > 2 ? segs.slice(2).join(".") : null;
      if (sel === null) return { scope: "damageTaken", category: null, damageType: null, conditions };
      if (["physical", "mental", "social"].includes(sel)) {
        return { scope: "damageTaken", category: sel, damageType: null, conditions };
      }
      if (["S", "P", "I", "X"].includes(sel)) {
        return { scope: "damageTaken", category: "physical", damageType: sel, conditions };
      }
      return null;
    }
    // ［ダメージ軽減技能］の軽減量: damage.reductionSkill[.<系統>|.<技能の識別キー>]。値は正で軽減量を
    // 増やす。効くのは［ダメージ軽減技能］が参加した用途をダメージのカードの「このダメージを修正する技能を使う」で使ったときだけで、
    // 1回の使用につき1回足す(rules/damage-skill-use-logic.mjs の reductionSkillBonus)
    if (segs[1] === "reductionSkill") {
      return { scope: "damageReductionSkill", selector: segs.length > 2 ? segs.slice(2).join(".") : null, conditions };
    }
    // 受けるダメージ軽減の攻撃者条件: damage.fromStyle.<スタイル識別キー> /
    // damage.fromWorks.<組織識別キー>＝攻撃者がそのスタイル/ワークスを持つとき(vsStyle/vsWorks の対称)
    // damage.fromStyleSkill.<スタイル識別キー>＝攻撃に使ったスタイル技能のスタイル
    if ((segs[1] === "fromStyle" || segs[1] === "fromWorks" || segs[1] === "fromStyleSkill") && segs.length > 2) {
      const group = { fromStyle: "style", fromWorks: "works", fromStyleSkill: "styleSkill" }[segs[1]];
      return { scope: "damageFrom", group, selector: segs.slice(2).join("."), conditions };
    }
    return null;
  }

  // コンディション効果の無視ゲート: 自分が受けているコンディションの
  // 効果(数値ペナルティ・行動制限の両方)を消費段階で無視する対象自己ゲート。タグ・BS・負傷は残す。
  // 値不要のマーカーキー(check.suitChange と同型)。実行時系統＝恒常の値バフ適用からは除外する。
  // - ignore.all              : あらゆる効果
  // - ignore.bs               : 全BSの効果(グループ)
  // - ignore.bs.<kind>        : 個別BS(例 ignore.bs.poison=邪毒)
  // - ignore.damage[.<系統>]  : ダメージ由来の効果すべて(系統なし=全系統)。負傷自身＋付随BS＋付随戦闘不能
  //   を woundCategory / woundSource→woundCategory で「物理/精神/社会由来か」を辿って照合(消費側)
  // その技能の使用回数を消費しない(使用回数が0でも使える・〈霞斬りⅡ〉): uses.free.<識別キー>
  if (segs[0] === "uses" && segs[1] === "free" && segs.length > 2) {
    return { scope: "usesFree", selector: segs.slice(2).join("."), conditions };
  }
  // 末尾 .reaction = リアクションの判定でだけ無視する(例 ignore.bs.doped-minor.reaction)
  if (segs[0] === "ignore" && segs.length > 2 && segs[segs.length - 1] === "reaction") {
    const p = parseEffectTargetKey(segs.slice(0, -1).join("."));
    return p?.scope === "ignore" ? { ...p, reactionOnly: true, conditions } : null;
  }
  if (segs[0] === "ignore") {
    const x = segs[1];
    if (x === "all") return { scope: "ignore", mode: "all", conditions };
    if (x === "bs") {
      return segs.length > 2
        ? { scope: "ignore", mode: "kind", kind: segs.slice(2).join("."), conditions }
        : { scope: "ignore", mode: "group", group: "bs", conditions };
    }
    if (x === "damage") {
      const cat = segs.length > 2 ? segs[2] : null;
      if (cat !== null && !["physical", "mental", "social"].includes(cat)) return null;
      return { scope: "ignore", mode: "damage", category: cat, conditions };
    }
    return null;
  }

  // アイテム狙いの識別キー記法: item.<識別キー>.system.<パラメータ>。式(@item.<識別キー>.system.*)と
  // 同じ文法で AE キーを書く(唯一の綴り。旧同義形 system.skill.<識別キー>.* は使わない)。
  // self/parent セレクタも使わない: 自身は素の system.<パス>(下の default)、準備先は
  // AE 設定の「準備先(親アイテム)に適用」チェックで表す(キーは対象パラメータと絞り込みだけを語る)。
  // ※式(@item.self/@item.parent)は「値を引いてくる」参照なので self/parent が残る(キーとは別物)
  if (segs[0] === "item" && segs.length >= 4 && segs[2] === "system") {
    const sel = segs[1];
    const path = segs.slice(3).join(".");
    if (sel === "self" || sel === "parent") return null; // 使わない旧綴り(死にキー)
    const prefix = sel.endsWith("*");
    return { scope: "skill", selector: prefix ? sel.slice(0, -1) : sel, prefix, path, conditions };
  }
  // 識別キー狙いの名前装飾: item.<識別キー>.name。物理転送で対象アイテム上の
  // 実体コピー(素のキー `name`)になる。転送時のキー書き換えは path==="name" を特別扱いする
  if (segs[0] === "item" && segs.length === 3 && segs[2] === "name") {
    const sel = segs[1];
    if (sel === "self" || sel === "parent") return null;
    const prefix = sel.endsWith("*");
    return { scope: "skill", selector: prefix ? sel.slice(0, -1) : sel, prefix, path: "name", conditions };
  }

  // 値バフ: system.<名前空間>.…
  if (segs[0] !== "system") return null;
  const ns = segs[1];
  const after = segs.slice(2);
  // 自分がパリーしたときの受け値への加算: system.guard.parry。パリーの成立時に受け手の効果から読む。
  // 品自身の受け値 system.guard.value(素のキー)とは別
  if (ns === "guard" && after.join(".") === "parry") return { scope: "parryGuard", conditions };
  // プレアクトで獲得する報酬点への修正: system.bounty.preact。【外界】に足す
  if (ns === "bounty" && after.join(".") === "preact") return { scope: "bountyPreact", conditions };
  switch (ns) {
    case "ability": return after.length ? { scope: "ability", path: after.join("."), conditions } : null;
    case "control": return after.length ? { scope: "control", path: after.join("."), conditions } : null;
    case "category":
      if (after.length < 2) return null;
      return { scope: "category", selector: after[0], path: after.slice(1).join("."), conditions };
    // CS の3層着地(Active_Effects 大原則6)。仮想名前空間 "cs"——実スキーマパス
    // (system.combatSpeed.*)と分けることで、アクター自身の効果がネイティブ適用と二重に効くのを防ぐ。
    // base=CSベース実効 / value=CS実効 / current=CSカレント実効。cs.base のみ適用パスで
    // 保持アイテムの準備状態ゲート(未準備=読み飛ばし)がかかる。
    // 生身のダメージ種別上書き: 実効フィールド baseAttack.damageTypeTotal へ着地
    // (設定欄=素値 baseAttack.damageType は不変)。他の baseAttack キーはネイティブ
    case "baseAttack": {
      return after.join(".") === "damageType" ? { scope: "baseAttackType", conditions } : null;
    }
    case "cs": {
      const p = after.join(".");
      return ["base", "value", "current"].includes(p) ? { scope: "cs", path: p, conditions } : null;
    }
    // AR の着地。仮想名前空間 "ar"——max=実効付与値(actionRank.maxTotal)。
    // 高額アウトフィットの増強等の常時修正が乗る。cs.base と同じく準備状態ゲートがかかる。
    case "ar": {
      return after.join(".") === "max" ? { scope: "ar", path: "max", conditions } : null;
    }
    // キャラクターの防御力への加算: system.characterDefence.<S|P|I>。防具の合計に足す。
    // 素のキー system.defence.<S|P|I> は効果が乗る品自身の防御力なので、別の名前空間にする
    // 与える／受けるBSの強度への加算: system.condition.dealt.<種別> / system.condition.taken.<種別>。
    // 用途の適用効果で状態を付けるとき、使用者(dealt)と付与先(taken)の効果から読む
    case "condition": {
      if (after.length !== 2 || !after[1]) return null;
      if (after[0] === "dealt") return { scope: "conditionDealt", selector: after[1], conditions };
      if (after[0] === "taken") return { scope: "conditionTaken", selector: after[1], conditions };
      // 受けているBSの修正を変える: system.condition.<種別>.modifier。
      // 値はルール文の修正の値(マイナス)。上書き=その修正に変更・加算=修正に足す
      if (after[1] === "modifier") return { scope: "conditionModifier", selector: after[0], conditions };
      return null;
    }
    // “生身”の受け値への加算: system.fleshGuard。生身のパリーの受け値に足す(バンブーボーン)。
    // 素のキー system.guard.value は効果が乗るアイテム自身の受け値なので、別の名前にする
    case "fleshGuard":
      return after.length === 0 ? { scope: "fleshGuard", conditions } : null;
    // 攻撃の目標値になる対象の制御値への修正: system.opposingControl。リアクションしない対象の
    // 制御値に足す(最低0)。攻撃する側の効果から読む(ヴォーパル)
    case "opposingControl":
      return after.length === 0 ? { scope: "opposingControl", conditions } : null;
    // 攻撃を受けるときの自分の制御値への修正: system.controlAgainst.<系統>。リアクションしない(制御値で
    // 受ける)ときと、対決欄の無い攻撃の目標値になる制御値に足す。攻撃される側の効果から読む(護部)
    case "controlAgainst":
      return after.length === 1 && DAMAGE_CATEGORIES.includes(after[0])
        ? { scope: "controlAgainst", selector: after[0], conditions } : null;
    case "characterDefence": {
      return after.length === 1 && ["S", "P", "I"].includes(after[0])
        ? { scope: "characterDefence", selector: after[0], conditions } : null;
    }
    // アクター部位スロットの増減。仮想名前空間 "partSlot"——実フィールド
    // partSlots と綴りを分けてネイティブ二重適用を防ぐ(cs/ar と同じ流儀)。
    // 値=増減数(式も可)。着地は partSlotsEffective(base は不変)。cs.base と同じ準備ゲートあり。
    case "partSlot": {
      return after.length ? { scope: "partSlot", selector: after.join("."), conditions } : null;
    }
    // 使わない旧綴り: 自身は素の system.<パス>、準備先は AE 設定の
    // 「準備先(親アイテム)に適用」、識別キーは item.<識別キー>.system.* で表す。
    // 素のキーと紛れて誤解釈しないよう明示的に死にキーにする
    case "self":
    case "parent":
      return null;
    case "skill": {
      if (after.length < 2) return null;
      const prefix = after[0].endsWith("*");
      return { scope: "skill", selector: prefix ? after[0].slice(0, -1) : after[0], prefix,
        path: after.slice(1).join("."), conditions, capability: true };
    }
    default: {
      // 素のパラメータキー: 予約名前空間以外の system.<パス>は
      // 「この効果(またはその転送/付与コピー)が乗っているアイテム自身」のパラメータを指す。
      // 旧 system.self.*/item.self.system.* の後継で、転送コピー・付与コピーもこの綴りで着地する。
      // handMaxSizeMod はネイティブ着地の特例のためここでは扱わない
      const path = segs.slice(1).join(".");
      if (path === "handMaxSizeMod") return null;
      const equipPart = path.match(/^equip\.(required|alternative)\.(.+)$/);
      if (equipPart) return { scope: "partAdd", selector: equipPart[2], relation: equipPart[1] === "required" ? "and" : "or", conditions };
      // 名前は素のキー `name`(system 外)が正——system.name は誤記として無効化する
      if (path === "name") return null;
      // アイテム部位行の追加: system.part.<部位キー>。値=and/or(:消費数)。
      // part は ArrayField のため素のパラメータキーとしての正当な用法が無く、予約しても衝突しない。
      // 識別キー/分類狙い(item.<キー>.system.part.<部位キー> 等)は物理転送でこの綴りのコピーになる
      if (path === "part") return null;
      if (path.startsWith("part.")) {
        const selector = path.slice("part.".length);
        return selector ? { scope: "partAdd", selector, path, conditions } : null;
      }
      return { scope: "self", path, conditions };
    }
  }
}

/**
 * 解析済み条件を対象 system に対して評価する。
 * 条件パスは total 系へ解決(`hack`→`hack.total` があればそれ、無ければ素の値)。
 * @param {object} system 対象アイテムの system
 * @param {Array<{path:string, op:string, value:number}>} conditions
 * @returns {boolean} 全条件成立で true(条件なしも true)
 */
export function evalEffectConditions(system, conditions) {
  if (!conditions?.length) return true;
  for (const { path, op, value } of conditions) {
    if (!compareCondition(resolveConditionValue(system, path), op, value)) return false;
  }
  return true;
}

/** 条件の値の比べ方。どちらかが数でなければ当てはまらない */
function compareCondition(actual, op, value) {
  if (!Number.isFinite(actual) || !Number.isFinite(value)) return false;
  if (op === ">=") return actual >= value;
  if (op === "<=") return actual <= value;
  if (op === ">")  return actual >  value;
  if (op === "<")  return actual <  value;
  if (op === "==") return actual === value;
  if (op === "!=") return actual !== value;
  return false;
}

/**
 * AE のパラメータパス(`attack` / `defence.S` / `level` 等)を、対象 system 上の
 * **total 系の実 system パス**へ解決する(v2 適用パスで effect.apply のキーに使う)。
 * - "defence.S/P/I" → "defence.{S,P,I}_total"
 * - 素の値(level/FAValue/residence stat) → "<param>Total"
 * - その他(modeValue/attack) → "<param>.total"
 * @param {string} param
 * @returns {string}
 */
export function resolveItemTotalPath(param, system = {}) {
  if (param === "guard.value") return "guardValue.total";
  const slot = param.match(/^slot\.(?:(normal|surface|deep|unconscious|software|hardware)\.)?capacity$/);
  if (slot) {
    const index = system.slots?.findIndex(s => s.kind === (slot[1] ?? "normal")) ?? -1;
    return index < 0 ? null : `slots.${index}.count.total`;
  }
  // ダメージ種別の上書き: 実効フィールド damageTypeTotal へ着地する。
  // **設定欄(素値 attack.damageType)には絶対に書かない**(base 不変の大原則)
  if (param === "attack.damageType" || param === "attack.damageTypeTotal") return "attack.damageTypeTotal";
  // フルパス正規化: 統一記法(item.<識別キー>.system.*)では式と同じ綴り
  // (….value / ….total / levelTotal 等)で書かれるため、素値/実効のどちらの綴りでも
  // **必ず実効(total 系)へ**着地させる(素値を書き換えない・モード=追加/上書きは total 上で効く)
  let p = param.replace(/\.(value|total)$/, "");
  const bareTotals = {
    levelTotal: "level", FAValueTotal: "FAValue",
    appearanceTargetTotal: "appearanceTarget",
    cyberSecurityTotal: "cyberSecurity", analogSecurityTotal: "analogSecurity",
    // 使用回数の最大値: 素値は式を受ける StringField のため、AE は実効値へ着地する
    "uses.maxTotal": "uses.max",
    "ammo.maxTotal": "ammo.max",
  };
  if (bareTotals[p]) p = bareTotals[p];
  // 使用回数の期間(文字列)の上書き: 実効の期間へ着地する(設定の期間は変えない)
  if (p === "uses.type" || p === "uses.typeTotal") return "uses.typeTotal";
  // 射程の段階: 足す段階と、その上限の段階(文字)
  if (p === "range.step" || p === "range.stepTotal") return "range.stepTotal";
  if (p === "range.stepMax" || p === "range.stepMaxTotal") return "range.stepMaxTotal";
  // 特性フラグ: 素の綴り(isFullAuto/suits.spade 等)も実効綴り(…Total)も
  // 実効フィールドへ正規化して着地する(base 不変の大原則は数値と同じ)
  if (AE_FLAG_TOTAL_PATHS.has(p)) return p;
  if (AE_FLAG_PARAMS.includes(p)) return flagTotalPath(p);
  if (p.startsWith("defence.")) {
    const k = p.split(".")[1].replace(/_(defence|total)$/, "");
    return `defence.${k}_total`;
  }
  const bare = {
    level: "levelTotal", FAValue: "FAValueTotal",
    appearanceTarget: "appearanceTargetTotal",
    cyberSecurity: "cyberSecurityTotal", analogSecurity: "analogSecurityTotal",
    "uses.max": "uses.maxTotal",
    "ammo.max": "ammo.maxTotal",
  };
  return bare[p] ?? `${p}.total`;
}

/** 条件パスの数値を解決する。`X.total`(派生実効値)があれば優先、無ければ `X.value` / 素の値。 */
function resolveConditionValue(system, path) {
  // キャラクターの状態(self.* / cut.active): アイテムなら持ち主を見る(降魔刀・浄土の攻撃力)
  if (PREPARED_STATE_PATH.test(path)) {
    const doc = system?.parent;
    return actorStateValue(path, doc?.documentName === "Actor" ? doc : (doc?.actor ?? null));
  }
  const own = itemConditionValue(system ?? {}, path);
  if (own !== undefined) return own;
  const field = system?.[path];
  // オン/オフの特性(isFullAuto など)は 1/0。効果込みの値(<名前>Total)があればそれ
  if (typeof field === "boolean" || typeof system?.[`${path}Total`] === "boolean") return readFlag(system, path) ? 1 : 0;
  if (field && typeof field === "object") {
    // 「ー」の欄は、どの数の条件にも当てはまらない
    if (field.mode === "none") return NaN;
    if (typeof field.total === "number") return field.total;
    if (typeof field.value === "number") return field.value;
    return NaN;
  }
  if (typeof system?.[`${path}Total`] === "number") return system[`${path}Total`];
  return typeof field === "number" ? field : NaN;
}
