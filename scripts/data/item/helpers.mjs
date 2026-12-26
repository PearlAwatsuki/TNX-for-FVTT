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

import { deepeningEffectAllowed, SHIKI_KEYS } from "../../rules/shiki-deepening.mjs";
import { selectedPartRows } from "./part-helpers.mjs";
import { SYSTEM_ID } from "../../constants.mjs";
import { toRuntimeEffectKey } from "../../rules/ae-public-keys.mjs";
import { isEnchantment } from "../../rules/ae-kind.mjs";
import { OUTFIT_TYPES, hasClassification, getMajorCategoryLabel, getMinorCategoryLabel } from "./outfit-categories.mjs";
import { QUALIFICATION_LABELS, QUALIFICATION_FLAG_ROOT, VEHICLE_SWITCHED_ACTIONS, VEHICLE_ACTION_FLAG_ROOT } from "../../rules/action-qualifications.mjs";
import { largerEffect } from "../../rules/formula-duplicates.mjs";
import { changeTypeOf, changeTypePriority, isModifierRuleChange, settleFinalRuleRows, CHANGE_TYPE_LABELS, applyChangeOps } from "../../rules/ae-change-types.mjs";
import { isActorInStartedCombat } from "../helpers.mjs";
import { sceneFacts } from "../../rules/scene-facts.mjs";
import { skillCapState } from "../../rules/skill-level-cap.mjs";
import { bracketDifference, bracketedRange, bracketRowOf, isBracketOn, isSwitchableBracket } from "../../rules/bracket-values.mjs";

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
  if ("opposingDodgeBonus" in system) system.opposingDodgeModTotal = 0;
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
  const now = bracketedRange(system); // 括弧内の射程に切り替わっていれば、それ(為朝・狼忍)
  const out = { min: now.min ?? "none", max: now.max ?? "none" };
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
  // ゴーストで登場していても準備できる(ラグウェアー・ヒューマンドローン・レディバード)。シートの欄は無く、効果だけで付ける
  "ghostPreparable",
  // 故障/破壊(使用不可状態。サービス大分類は免疫=isOutfit* ヘルパーで無効化)。効果で書けるのはオフの行
  // (「［故障］しない」)だけ。オンにすることは1回で終わるので、効果の行としては効かせない(isOneTimeChange)
  "isMalfunction", "isDestroyed",
  // 技能(共通)
  "usesBounty",
  // 対象・射程の「※」(変更できない)
  "isFixedTarget", "isFixedRange",
  "suits.spade", "suits.heart", "suits.diamond", "suits.club",
  // 行動資格: 資格ごとの真偽フラグ。技能の派生データが素の値を行動資格から導き
  // (qualificationFlags)、照合は effectiveReactionQualifications が実効値で読む。設定を書く側は素の資格を読む
  ...Object.keys(QUALIFICATION_LABELS).map(key => `${QUALIFICATION_FLAG_ROOT}.${key}`),
  // ヴィークルを準備しているときに、その行動をこの技能で行うか(グライド「〈操縦〉ではなく〈回避〉でドッジを行なう」)
  ...VEHICLE_SWITCHED_ACTIONS.map(key => `${VEHICLE_ACTION_FLAG_ROOT}.${key}`),
  // ※ isAction / noCombo は「特性」だが**構造的読み手**(用途チェーン設定・辞典構築)が
  //   フラグを読んで**永続設定を書き込む**ため、実行時 AE 上書きと両立させるには
  //   チェーン再解決の設計が要る(config 書き手は base を読み、実行時解決は実効を読む必要がある)。
  //   実効読みへの一括掃引が構造的に安全でないため、このレジストリには含めない。
]);

/** 消費・回復する値(キャラクターの【AR】・報酬点・人数、アウトフィットの残弾・使用回数・個数)。上限(max)は含めない */
const CONSUMABLE_PATHS = new Set(["actionRank.value", "bounty", "heads.value", "ammo.spent", "uses.spent", "quantity.value"]);

/**
 * 効果(ActiveEffect)では書けない行か。効果で書けるのは、続いている間だけ働くこと。アウトフィットを［故障］／［破壊］に
 * すること(オン)と、消費・回復する値の増減は、その場で終わって結果だけが残るので、効果の行としては効かせない。
 * 技能・アウトフィットの「1回だけ行う処理」(rules/once-process.mjs)か、用途の消費で書く。
 * オフの行(「［故障］しない」)は、続いている間だけ印を打ち消すふつうの行。
 * @param {string} path パラメータ(実効綴りも可)
 * @param {*} value 行の値
 * @returns {boolean}
 */
export function isOneTimeChange(path, value) {
  const base = String(path ?? "").replace(/Total$/, "");
  if (base === "isMalfunction" || base === "isDestroyed") return parseBooleanFlagValue(value) === true;
  return CONSUMABLE_PATHS.has(base);
}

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
 * - 付属するアウトフィット(rules/attached-outfits.mjs)は、付属先に合わせるので切り替えられない
 *
 * @param {{id?:string, system?:object}} item 対象アイテム
 * @param {string} flag 切り替えるフラグ
 * @param {{host?: ?{system?:object}, attachedHost?: ?{name:string}, siblings?: Iterable<{id:string, system:object}>}} [ctx]
 *   host=オプションの装備先(親)アイテム / attachedHost=付属先 / siblings=同じアクターの全アイテム(配下の抽出に使う)
 * @returns {?{blocked: ?{reason:string, message:string}, update: object, unprepareOptionIds: string[]}}
 *   対象外のフラグは null(呼び出し側が素で反転する)
 */
export function planOutfitFlagToggle(item, flag, { host = null, attachedHost = null, siblings = [] } = {}) {
  if (flag !== "isCarrying" && flag !== "isPrepared") return null;
  const system = item?.system ?? {};
  const next = system[flag] !== true;
  const deny = (reason, message = OUTFIT_FLAG_BLOCK_MESSAGES[reason] ?? "") => ({
    blocked: { reason, message },
    update: {}, unprepareOptionIds: [],
  });

  if (attachedHost) return deny("attached", `「${attachedHost.name}」に付属しているため、携帯・準備は「${attachedHost.name}」に合わせます。`);
  if (flag === "isCarrying" && system.majorCategory === "housing") return deny("housingCarrying");
  if (flag === "isPrepared" && next && system.isCarrying !== true) return deny("needsCarrying");
  if (flag === "isPrepared" && next && system.isOption === true
      && host?.system?.isPrepared !== true) return deny("hostUnprepared");

  const wasPrepared = system.isPrepared === true;
  const update = { [`system.${flag}`]: next };
  if (flag === "isCarrying" && !next && wasPrepared) update["system.isPrepared"] = false;

  // オプションでも装備先になれるもの(搭載兵器)に準備したものは、準備の条件の再検証(core/outfit-preparation.mjs)が外す
  const isHost = system.isOption !== true;
  const hostBecameUnprepared = isHost
    && ((flag === "isPrepared" && !next) || (flag === "isCarrying" && !next && wasPrepared));
  const unprepareOptionIds = hostBecameUnprepared
    ? [...(siblings ?? [])]
        .filter(o => o?.system?.isOption === true
          && o.system.parentItemId === item?.id
          && o.system.attachedTo !== item?.id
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
  if (criteria.type === "control") return ["controlCheck", "controlAutoSuccess", "controlAutoFail"].includes(p.scope) && p.ability === criteria.ability;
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
 * - weapon.parent: この効果を持つアイテム(オプション。用途で付けた効果では元のオプション)の準備先が、この行動に使った武器
 * - weapon.origin: 用途で付けたこの効果の元のアイテムが、この行動に使った武器
 * - weapon.laser / weapon.flesh: 攻撃に使った武器がレーザー武器 / “生身”(受ける側では相手の攻撃の武器)
 * - timing.<アクション名>: この判定のタイミング(major はイニシアチブのメジャーを含む)
 * - bounty.used: この判定で報酬点を使った
 * - stun.declared: この攻撃でスタン攻撃を宣言した
 * - attack.single: この攻撃(受ける側では相手の攻撃)の対象が「単体」
 * - attack.area: この攻撃の対象が「範囲」か「範囲（選択）」(マズルフィンガー)
 * - attack.fullAuto: この攻撃がフルオート射撃(用途の消費先に「使用武器（フルオート射撃）」がある。ラトルスネーク)
 * - check.single: この判定(攻撃・リアクションに限らない)の用途の「対象」が「単体」(19MIX「「対象：単体」の判定」)
 * - attack.category.<系統>: この攻撃の系統(physical / mental / social。| で区切るとどれか。〈宴の味〉)
 * - style.<スタイル>.<分類>: この判定に、そのスタイルの特技(special)・秘技(secret)・奥義(mystery)を組み合わせた(メイクバディ)
 * - attack.vehicleCrew: この攻撃の対象に、ヴィークルの乗員(操縦者か同乗者)が一人でもいる。攻撃の判定で見る
 *   (ガーンデーヴァ＝乗員がいなければ－5。targetsIncludeVehicleCrew)
 * - covering.any: このダメージをカバーで代わりに受けている(〈ブレイブレスキュー〉・ターミネーター)
 * - effect.<識別キー>(末尾 * で前方一致): この効果を持つキャラクターが、その識別キーの技能・アイテムの用途で
 *   付けた効果を受けている(〈狙撃体勢〉の効果中など)。誰が付けたかは問わない
 * - bs.self: この効果を持つキャラクターが受けているバッドステータスの数(効果を無視しているもの・
 *   バッドステータスとして数える効果〈破砕剣〉も数える)
 * - bs.self.<状態の種類>: この効果を持つキャラクターが、その状態を受けている(灼鬼＝panic、〈血脈⑬：神族（魔性）〉＝erased)
 * - self.wet: この効果を持つキャラクターがウェット
 * - self.troop: この効果を持つキャラクターがトループ(種類がトループのもの)
 * - self.appearing: この効果を持つキャラクターが、今のシーンに登場している(〈天災〉＝登場している間は使えない)
 * - self.troops: この効果を持つキャラクターのトループのうち、今のシーンに登場しているグループの数(〈北風と太陽〉)
 * - control.fromDamage: 肉体・精神ダメージで受けた状態を消すための制御判定(ギガントバトル)
 * - self.damage.<系統>: この効果を持つキャラクターが受けているダメージ(physical / mental / social。| で区切ると合計。
 *   降魔刀・浄土＝self.damage.physical|mental>=1)
 * - self.skill.<識別キー>: この効果を持つキャラクターが取得しているその技能のレベル(取得していなければ 0)
 * - cut.active: この効果を持つキャラクターがカット進行に参加している
 * - target.troop / target.troopClass / target.wet: ダメージを与える対象がトループ(種類がトループのものだけ) /
 *   トループのアクター(エニグマ・分身も) / ウェット。ダメージの算出で対象ごとに見る。対象が決まっていなければ乗らない
 * - target.damage.<系統>: ダメージを与える対象が受けているダメージ(| で区切ると合計)
 * - target.effectBySelf.<識別キー>(末尾 * で前方一致): ダメージを与える対象が、攻撃する人がその識別キーの技能・アイテムで
 *   付けた効果を受けている(〈ハンターズクオリ〉＝あなたの〈マーキング〉)
 * - target.effect.<識別キー>: 対象が、その識別キーの技能・アイテムの効果を受けている。だれが付けたかは見ない
 *   (魔骨弾「対象が〈魔性〉の効果中の場合」)。判定では対象の全員
 * - attacker.granter: このダメージを与えたのが、この効果を付けたキャラクター(受ける側。〈マーキング〉)
 * - weapon.hack: 攻撃に使った武器に電制がある(「－」なら無い。0 は有る。バーチャルアーマー)
 * - parry.flesh: “生身”でパリーした(生身を書き換える武器を含む。〈拳法〉・プライマルソウル)。リアクションの weapon.flesh は相手の武器
 * - kind.<種類>: この判定の種類(rules/check-kinds.mjs の CHECK_KINDS。| で区切るとどれか)。フーダニット＝
 *   kind.identityHide(正体を隠す・変装する判定)、ノックレス＝kind.housingOptionDisable、ニューロデッキ＝kind.fortune
 * - purchase.cat.<分類キー>: 購入判定で買うアイテムが、その大分類・小分類・副分類を持つ(| で区切るとどれか)。
 *   ファクトリーセル＝purchase.cat.drug、大盛り＝purchase.cat.food
 * effect・bs・self・cut はキャラクターの状態なので、判定・攻撃の文脈が無いところでも見る。
 * self・cut・scene・effect・bs は、能力値・制御値やアイテムの値を書き換えるキー(降魔刀・浄土の攻撃力、ブルーオウガの制御値)でも読む(evalEffectConditions)。
 */
const CHECK_CONTEXT_PATH = /^(control|check|combined|style|weapon|parry|timing|bounty|covering|stun|attack|effect|bs|target|self|cut|attacker|kind|purchase|against|scene|card|reduction|reaction|grant|formula)\./;
const ACTOR_STATE_PATH = /^(effect|bs|self|cut|scene)\./;
/** キャラクターの値の段(準備の計算)でも読める状態の条件 */
const PREPARED_STATE_PATH = /^(self|cut|scene|effect|bs)\./;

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
const keyMatches = (pattern, key) => {
  const p = String(pattern ?? "");
  if (!p.includes("*")) return key === p;
  const re = new RegExp(`^${p.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return re.test(String(key ?? ""));
};
/** | で区切ったどれかに合うか(それぞれ * を途中にも書ける) */
const anyKeyMatches = (patterns, key) => String(patterns ?? "").split("|").some(p => keyMatches(p, key));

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
  // トループ(種類がトループのもの。蟻心「トループのみ準備可能」)
  if (path === "self.troop") return yes(actor.type === "troop" && (actor.system?.troopMode ?? "troop") === "troop");
  if (path.startsWith("self.damage.")) return damageSum(actorDamageOf(actor), path.slice("self.damage.".length));
  // 能力値の実効値(イワト盛り「【生命】が10以上の時に使用可能」＝self.ability.life>=10)
  if (path.startsWith("self.ability.")) {
    const key = path.slice("self.ability.".length);
    return ABILITY_CONDITION_KEYS.includes(key) ? (Number(actor.system?.[key]?.total) || 0) : NaN;
  }
  // スタイルのレベル。持っていなければ 0(コモンセンスⅡ「コモンが準備した場合」＝self.style.common>=1)
  if (path.startsWith("self.style.")) {
    const key = path.slice("self.style.".length);
    const style = [...(actor.items ?? [])].find(i => i?.type === "style" && i.system?.identificationKey === key);
    return style ? (Number(style.system?.level) || 0) : 0;
  }
  // ペルソナのスタイル(| で区切るとどれか。高給取り「ペルソナが選択したスタイルの間」＝self.persona.<スタイル>)
  if (path.startsWith("self.persona.")) {
    const keys = path.slice("self.persona.".length).split("|");
    return yes([...(actor.items ?? [])].some(i => i?.type === "style" && i.system?.isPersona === true && keys.includes(i.system?.identificationKey)));
  }
  // 技能のレベル。識別キーに * と | を書くと、当たる技能のいちばん高いレベル(博士号「いずれかの〈社会〉がレベル3以上」)
  if (path.startsWith("self.skill.")) {
    const pattern = path.slice("self.skill.".length);
    return Math.max(0, ...[...(actor.items ?? [])].filter(i => SKILL_TYPES.includes(i?.type) && anyKeyMatches(pattern, i.system?.identificationKey))
      .map(i => Number(i.system?.levelTotal ?? i.system?.level) || 0));
  }
  // 今の【AR】(〈リブート〉「【AR】が0でなければ使用できない」＝self.ar>=1 の間は使えない)
  if (path === "self.ar") return Number(actor.system?.actionRank?.value) || 0;
  // 受けている効果・バッドステータスの数(能力値・制御値などのキーでも読む。ブルーオウガ＝鬼血の効果中、すべての制御値に－2)
  if (path.startsWith("effect.cat.")) return countEffectsFromCategory(actor, path.slice("effect.cat.".length));
  if (path.startsWith("effect.")) return yes(actorUnderEffectFrom(actor, path.slice("effect.".length)));
  if (path === "bs.self") return Number(actor.system?.badStatusCount ?? 0);
  // その状態を受けている(〈血脈⑬：神族（魔性）〉「［抹殺］を受けている間」＝bs.self.erased)
  if (path.startsWith("bs.self.")) return yes(!!actor.statuses?.has?.(path.slice("bs.self.".length)));
  // 今のシーンに登場している(〈天災〉「あなたが舞台裏にいる間しか使用できず」・エルヴィス「あなたが登場してるシーン」)
  if (path === "self.appearing") return yes(isAppearingActor(actor));
  if (path === "self.troops") return countAppearingTroops(actor);
  // ゴーストで登場している(ギーク・カットプロセス・北斎)。ゴーストでも登場していなければ当たらない
  if (path === "self.ghost") return yes(actor.system?.isGhost === true && actor.getFlag?.(SYSTEM_ID, "appearing") === true);
  const segs = path.split(".");
  if (segs[0] === "scene") return sceneStateValue(segs.slice(1), actor);
  if (segs[0] === "self" && segs[1] === "extras") return countAppearingExtras(actor, segs.slice(2));
  if (segs[0] === "self" && segs[1] === "prepared") return countPreparedOutfits(actor, segs.slice(2));
  if (segs[0] === "self" && (segs[1] === "owned" || segs[1] === "intact")) return countOwnedOutfits(actor, segs.slice(2), segs[1] === "intact");
  if (segs[0] === "self" && segs[1] === "skills") return countSkills(actor, segs.slice(2));
  if (segs[0] === "self" && segs[1] === "partSlot" && segs.length > 2) return partSlotCount(actor, segs.slice(2).join("."));
  if (segs[0] === "cut" && segs[1] === "others" && segs[2] === "prepared") return countOthersInCut(actor, segs.slice(3));
  return NaN;
}

const SKILL_TYPES = ["generalSkill", "styleSkill"];

/** 登場しているか(登場の状態はキャラクターのフラグ) */
const isAppearingActor = (actor) => actor?.getFlag?.(SYSTEM_ID, "appearing") === true;

/** キャラクターが持っているスタイルの識別キー */
const styleKeysOf = (actor) => [...(actor?.items ?? [])].filter(i => i?.type === "style")
  .map(i => i.system?.identificationKey).filter(Boolean);

/**
 * 今のシーンのことの条件(scene.*)の値。読めないものは NaN。
 * - phase.<フェイズ>・area.<エリア>(| で区切るとどれか): 今のフェイズ・エリア
 * - stage.own: 舞台に選んだ住宅施設が、この効果を持つキャラクターのもの
 * - backstage: 舞台裏で、この効果を持つキャラクターにスポットが当たっている
 * - others: 登場している、ほかのキャラクターの人数。others.prepared.<絞り込み>・others.style.<スタイル>・
 *   others.effectBySelf.<識別キー>: そのうち、絞り込みに合うアイテムを準備している人数・そのスタイルを持つ人数・
 *   この効果を持つキャラクターが、その識別キーの技能・アイテムで付けた効果を受けている人数(〈契約〉「対象が登場しているシーン」)
 * @param {string[]} segs scene. より後
 * @param {?Actor} actor この効果を持つキャラクター
 * @returns {number}
 */
function sceneStateValue(segs, actor) {
  const facts = sceneFacts();
  const yes = (v) => (v ? 1 : 0);
  const [head, ...rest] = segs;
  const names = rest.join(".").split("|");
  if (head === "phase" && rest.length) return yes(!!facts.phase && names.includes(facts.phase));
  if (head === "area" && rest.length) return yes(!!facts.area && names.includes(facts.area));
  if (head === "stage" && rest[0] === "own") return yes(!!actor?.id && String(facts.stage ?? "").split(":")[0] === actor.id);
  // 舞台がその id の住宅施設(〈秘密基地〉「指定した住居に登場して行なう判定」。選択の欄で選んだ住居)
  if (head === "stage" && rest[0] === "item" && rest[1]) return yes(String(facts.stage ?? "").split(":")[1] === rest[1]);
  if (head === "backstage" && !rest.length) {
    return yes(facts.backstage?.open === true && !!actor?.id && facts.backstage?.spotActorId === actor.id);
  }
  if (head === "others") {
    const others = (facts.appearing ?? []).filter(a => a && !sameActor(a, actor));
    if (!rest.length) return others.length;
    if (rest[0] === "prepared") {
      if (!parseCountFilters(rest.slice(1))) return NaN;
      return others.filter(a => countPreparedOutfits(a, rest.slice(1)) >= 1).length;
    }
    if (rest[0] === "style" && rest.length > 1) {
      const pattern = rest.slice(1).join(".");
      return others.filter(a => styleKeysOf(a).some(k => anyKeyMatches(pattern, k))).length;
    }
    if (rest[0] === "effectBySelf" && rest.length > 1) {
      const pattern = rest.slice(1).join(".");
      return others.filter(a => effectKeysGrantedBy(a, actor).some(k => anyKeyMatches(pattern, k))).length;
    }
  }
  return NaN;
}

/**
 * 自分のトループ(種類がトループのもの)のうち、今のシーンに登場しているグループの数。壊滅したもの(人数0)は数えない
 * (〈北風と太陽〉「トループを所持し登場させている必要がある」)。自分のトループは、自分が所有者のものと、自分のトループ取得技能・
 * 用途で呼び出すアクター(所有者を決めていなくてもよい)。
 * @param {?Actor} actor
 * @returns {number}
 */
function countAppearingTroops(actor) {
  if (!actor?.uuid) return 0;
  const summoned = new Set([...(actor.items ?? [])].flatMap(i => [i?.system?.npcAcquisition?.actorRef?.uuid,
    ...(Array.isArray(i?.system?.actions) ? i.system.actions : []).map(u => u?.acquireActorRef?.uuid)]).filter(Boolean));
  return (sceneFacts().appearing ?? []).filter(a => a?.type === "troop" && (a.system?.troopMode ?? "troop") === "troop"
    && (a.system?.ownerActorRef?.uuid === actor.uuid || summoned.has(a.uuid)) && Number(a.system?.heads?.value) > 0).length;
}

/**
 * 持っているエキストラのアウトフィット(小分類「エキストラ」)のうち、絞り込みに合い、そのエキストラ(extraActorRef の
 * アクター)が今のシーンに登場しているものの数(腕利きのSP「このエキストラがあなたと同じシーンに登場している場合」)。
 * @param {?Actor} actor
 * @param {string[]} segs
 * @returns {number}
 */
function countAppearingExtras(actor, segs) {
  const filters = parseCountFilters(segs);
  if (!filters || filters.some(f => f.name === "style")) return NaN;
  return [...(actor?.items ?? [])].filter(i => {
    const s = i?.system;
    if (!s || !hasClassification(s, "extra") || !filters.every(f => outfitMatchesFilter(s, f))) return false;
    const uuid = s.extraActorRef?.uuid;
    if (!uuid) return false;
    let extra = null;
    try { extra = globalThis.fromUuidSync?.(uuid, { strict: false }) ?? null; } catch { extra = null; }
    return isAppearingActor(extra);
  }).length;
}

/**
 * キャラクターが受けている効果のうち、その分類のアイテムの用途で付いたものの数(酔猿拳「ドラッグの効果を受けている」)。
 * @param {?Actor} actor
 * @param {string} cats 分類キー(| で区切るとどれか)
 * @returns {number}
 */
function countEffectsFromCategory(actor, cats) {
  if (!actor) return NaN;
  const names = String(cats ?? "").split("|").filter(Boolean);
  if (!names.length) return NaN;
  return receivedEffects(actor).filter(e => {
    const source = grantSourceItem(actor, e.flags?.[SYSTEM_ID]?.grantedFrom);
    return !!source && names.some(c => hasClassification(source.system, c));
  }).length;
}

/**
 * キャラクターが受けている効果(キャラクター本人に付いたものと、持っているアイテムのもの)。
 * 止めてあるもの・効果を受けないアイテム({@link ignoredItemKeysOf})のものは除く
 * (デビルメイクライ「効果中の《血脈》を解除する」)。
 * @param {?Actor} actor
 * @returns {Array<ActiveEffect>}
 */
function receivedEffects(actor, scope = SYSTEM_ID) {
  const out = [];
  const read = (e, bearer) => {
    if (e && e.active !== false && e.disabled !== true && !effectSourceIsIgnored(e, bearer, scope)) out.push(e);
  };
  for (const e of (actor?.effects ?? [])) read(e, actor);
  for (const item of (actor?.items ?? [])) for (const e of (item.effects ?? [])) read(e, item);
  return out;
}

/** キャラクターが受けている効果を付けた元の、そのキャラクター自身のアイテムの id */
function grantingOwnItemIds(actor) {
  const ids = new Set();
  if (!actor) return ids;
  for (const e of receivedEffects(actor)) {
    const source = grantSourceItem(actor, e.flags?.[SYSTEM_ID]?.grantedFrom);
    if (source?.id && sameActor(source.actor ?? source.parent, actor)) ids.add(source.id);
  }
  return ids;
}

/**
 * 攻撃・パリーに使った武器の条件(weapon.<絞り込み> ほか)。武器は、受けるダメージでは攻撃した人の、
 * それ以外ではこの効果を持つキャラクターのアイテム。“生身”(アイテムの無い攻撃)は絞り込みに当たらない。
 * - <絞り込み>: 数える条件と同じ(cat・part・key・hack.<数>・hide.<数>・melee・ranged・shiki・cycle・sf・shikiType)
 * - child: 使った武器が、この効果を持つアイテムに準備したもの(紅蜂「このヴィークルに準備した搭載兵器」)
 * - sibling: 使った武器が、この効果を持つオプションの準備先に準備したもの(特務機)
 * - option.<絞り込み>: 使った武器に、絞り込みに合うオプションを準備している(ウィアードショット＝特殊弾)
 * - granting: 使った武器が、この効果を持つキャラクターが受けている効果を付けた元(バトルテッキー)
 * @param {string[]} segs weapon. より後
 * @returns {number}
 */
function weaponConditionValue(segs, eff, context) {
  const yes = (v) => (v ? 1 : 0);
  const owner = context.attacker ?? bearerActor(eff);
  const ids = context.weaponIds ?? [];
  const weapons = ids.map(id => owner?.items?.get?.(id)).filter(Boolean);
  const bearer = eff?.bearer;
  const name = segs.join(".");
  if (name === "child") return yes(!!bearer?.id && weapons.some(w => w.system?.parentItemId === bearer.id));
  if (name === "sibling") {
    const host = bearer?.system?.parentItemId;
    return yes(!!host && weapons.some(w => w.system?.parentItemId === host));
  }
  if (name === "granting") {
    const granting = grantingOwnItemIds(bearerActor(eff));
    return yes(ids.some(id => granting.has(id)));
  }
  if (segs[0] === "option") {
    const filters = parseCountFilters(segs.slice(1));
    if (!filters || filters.some(f => f.name === "style")) return NaN;
    const items = [...(owner?.items ?? [])];
    return yes(weapons.some(w => items.some(o => o?.system?.parentItemId === w.id && isPreparedOutfit(o)
      && filters.every(f => outfitMatchesFilter(o.system, f)))));
  }
  const filters = parseCountFilters(segs);
  if (!filters || filters.some(f => f.name === "style")) return NaN;
  // 攻撃力の条件(〈重破撃〉)は、この攻撃だけ括弧内の値になっている分も見る
  const gainOf = w => (filters.some(f => f.name === "attack") ? bracketAttackGain(w, context) : 0);
  return yes(weapons.some(w => { const gain = gainOf(w); return filters.every(f => outfitMatchesFilter(w.system, f, w, gain)); }));
}

/**
 * この1回の攻撃だけ、使った武器の攻撃力を括弧内の値にする上書き(武器の「ダメージ修正」の式の
 * `@override.bracket.attack[条件]`。元力剣「〈元力〉を組み合わせて攻撃する場合」)で変わる分。
 * もう括弧内の値になっている武器・条件に合わない攻撃では 0。
 * @param {?Item} weapon 攻撃に使った武器
 * @param {?object} context 攻撃の文脈(overrides=formula-overrides.mjs の overrideBuffs)
 * @returns {number}
 */
export function bracketAttackGain(weapon, context) {
  const rows = (context?.overrides ?? []).filter(e => e?.bearer && e.bearer === weapon);
  if (!rows.length || isBracketOn(weapon.system, "attack")) return 0;
  const plain = { ...context, overrides: [] }; // 上書きの条件は、上書きの前の攻撃力で見る
  const met = rows.some(eff => (eff.changes ?? []).some(c => {
    const p = parseEffectTargetKey(c.key);
    return p?.scope === "bracket" && p.selector === "attack" && effectRowConditionsMet(p.conditions, eff, plain);
  }));
  return met ? bracketDifference(weapon.system, "attack") : 0;
}
/** 式神装備の「タイプ」。元のタイプと、効果で足したタイプ(〈複数属性〉。rules/enchantment-attributes.mjs が入れる) */
export const shikiTypesOf = system => [system?.shikiType, ...(system?.additionalShikiTypes ?? [])].map(t => String(t ?? "")).filter(Boolean);

/** 条件 self.ability.<能力値> で読める能力値(理性・感情・生命・外界) */
const ABILITY_CONDITION_KEYS = ["reason", "passion", "life", "mundane"];

/**
 * 数えるときの絞り込み。ドットで区切った語の並びで、名前と値の組か、1語のもの。
 * 組: key.<識別キー>・cat.<分類キー>・part.<部位キー>・style.<スタイルの識別キー>(技能)
 *     (この4つは | で区切るとどれか)、guard.<数>・hide.<数>・exp.<数>・hack.<数>
 *     (受・隠匿値・常備化経験点・電制がその数以上)。
 *     cycle.<数>・sf.<数>・attack.<数>・penalty.<数>(サイクル・SF・攻撃力・危険値＝登場判定への修正値がその数以上)、shikiType.<タイプ>(式神装備のタイプ。drive / attack / defense / independent)。
 *     key は * を途中にも書ける(designated_*)。
 * 1語: melee(白兵武器)・ranged(射撃武器)・defence(防御力を持つもの)・shiki(式神装備)。
 * 絞り込みの前に not を付けると、それに合わないもの(ヴァイパー「準備した搭載兵器の「電制」がすべて17以上」＝
 * child.cat.mounted.not.hack.17 が 0)。
 * @param {string[]} segs
 * @returns {?Array<{name:string, arg?:string|number, not?:boolean}>} 読めなければ null
 */
function parseCountFilters(segs) {
  const out = [];
  let not = false;
  const push = (filter) => { out.push(not ? { ...filter, not } : filter); not = false; };
  for (let i = 0; i < segs.length; i++) {
    const name = segs[i];
    if (name === "not" && !not) { not = true; continue; }
    if (["melee", "ranged", "defence", "shiki"].includes(name)) { push({ name }); continue; }
    const arg = segs[i + 1];
    if (!arg) return null;
    i++;
    if (["key", "cat", "part", "style", "shikiType", "id"].includes(name)) { push({ name, arg: arg.split("|") }); continue; }
    if (["guard", "hide", "exp", "hack", "cycle", "sf", "attack", "penalty"].includes(name)) {
      const n = Number(arg);
      if (!Number.isFinite(n)) return null;
      push({ name, arg: n });
      continue;
    }
    return null;
  }
  return not ? null : out;
}

/** 「ー」でない数値の欄の値(効果込みの total があればそれ)。「ー」なら NaN */
function outfitNumber(field) {
  if (!field || typeof field !== "object" || field.mode === "none") return NaN;
  const v = Number(field.total ?? field.value);
  return Number.isFinite(v) ? v : NaN;
}

/**
 * 白兵武器・射撃武器として使えるものか。生体装備は分類の既定で「白兵武器」の印が付くが、
 * 武器でないもの(タンテナ・硬羅)は攻撃力の欄を持たないので当たらない
 */
const isWeaponOfKind = (system, flag) => !!system?.attack && readFlag(system, flag);

function outfitMatchesFilter(system, { name, arg, not }, item = null, attackGain = 0) {
  if (not) return !outfitMatchesFilter(system, { name, arg }, item, attackGain);
  switch (name) {
    // アイテムの id(選択の欄で選んだアウトフィット。ホープカラット＝self.prepared.id.<id>)
    case "id": return !!item?.id && arg.includes(item.id);
    case "key": return arg.some(k => keyMatches(k, system?.identificationKey));
    case "cat": return arg.some(c => hasClassification(system, c));
    // 部位。ほかのアウトフィットに準備するものは、準備先の識別キーでも当たる(「部位：マスケンヴァル」＝part.masquenval)
    case "part": return (system?.part ?? []).some(p => (p?.kind === "bodyPart" && (arg.includes(p.partKey) || arg.includes(p.value)))
      || (p?.kind === "option" && !!p.hostKey && arg.includes(p.hostKey)));
    case "guard": return outfitNumber(system?.guardValue) >= arg;
    case "hide": return outfitNumber(system?.hide) >= arg;
    case "exp": return outfitNumber(system?.preserveExp) >= arg;
    case "hack": return outfitNumber(system?.hack) >= arg;
    case "cycle": return outfitNumber(system?.cycle) >= arg;
    case "sf": return outfitNumber(system?.speedFactor) >= arg;
    case "attack": return outfitNumber(system?.attack) + attackGain >= arg;
    case "penalty": return outfitNumber(system?.appearancePenalty) >= arg;
    case "shikiType": return shikiTypesOf(system).some(t => arg.includes(t));
    case "shiki": return readFlag(system, "isShiki");
    case "melee": return isWeaponOfKind(system, "isMeleeWeapon");
    case "ranged": return isWeaponOfKind(system, "isRangedWeapon");
    case "defence": return system?.defence?.mode === "value";
    default: return false;
  }
}

/**
 * アウトフィットが、ドットで区切った絞り込み(数える条件と同じ。cat.vehicle・melee・cat.cyberware.hide.10 など)に合うか。
 * アイテムの選択の欄(rules/item-choices.mjs)が、選べるアウトフィットを絞るのに使う。
 * @param {?Item} item
 * @param {string} text
 * @returns {boolean} 読めない絞り込みは false
 */
export function outfitMatchesFilterText(item, text) {
  if (!OUTFIT_TYPES.has(item?.type)) return false;
  const filters = parseCountFilters(String(text ?? "").split(".").filter(Boolean));
  if (!filters || filters.some(f => f.name === "style")) return false;
  return filters.every(f => outfitMatchesFilter(item.system, f, item));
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
 * cat.<分類>・part.<部位>・partChosen.<部位>(「または」で選んだ部位)・company.<企業名>・style.<技能の流派>(| で区切るとどれか)。当てはまれば 1、当てはまらなければ 0。
 * child.<絞り込み> は、このアウトフィットに準備しているもの(ヴィークルの搭載兵器など)のうち、絞り込みに合うものの数。
 * @param {object} system
 * @param {string} path
 * @returns {number|undefined} この語でなければ undefined
 */
function itemConditionValue(system, path) {
  const yes = (v) => (v ? 1 : 0);
  if (path === "prepared") return yes((system.isPreparedEffective ?? system.isPrepared) === true || readFlag(system, "noPrepareRequired"));
  if (path === "carried") return yes(system.isCarrying === true);
  // 技能の上限が数で分かる / 上限が「SL」(「その他」の SL＋N を含む)(士気高揚・クルードシーカー。rules/skill-level-cap.mjs)
  if (path === "capKnown") return yes(system.maxLevelKnown === true);
  if (path === "capSL") return yes(system.maxLevel === "sl"
    || (system.maxLevel === "other" && /^\s*SL/i.test(String(system.maxLevelOther ?? ""))));
  if (path === "melee") return yes(isWeaponOfKind(system, "isMeleeWeapon"));
  if (path === "ranged") return yes(isWeaponOfKind(system, "isRangedWeapon"));
  const dot = path.indexOf(".");
  if (dot < 0) return undefined;
  const head = path.slice(0, dot);
  if (head === "child") {
    const host = system.parent;
    return countMatchingOutfits([...(host?.actor?.items ?? [])].filter(i => i.system?.parentItemId === host.id && isPreparedOutfit(i)),
      path.split(".").slice(1));
  }
  const names = path.slice(dot + 1).split("|").map(n => n.trim()).filter(Boolean);
  if (!names.length) return undefined;
  if (head === "cat" || head === "part") return yes(outfitMatchesFilter(system, { name: head, arg: names }));
  // partChosen.<部位>: 「または」の候補から選んで準備した部位(撃滅バット「部位：両手持ち」としても準備でき、その場合「攻：I+2」)
  if (head === "partChosen") return yes(selectedPartRows(system).some(p => p?.kind === "bodyPart" && (names.includes(p.partKey) || names.includes(p.value))));
  if (head === "company") return yes(names.includes(String(system.company ?? "").trim()));
  if (head === "key") return yes(names.some(n => keyMatches(n, String(system.identificationKey ?? "").trim())));
  // 技能の流派(エクシードジーン: ヒルコの技能だけ)
  if (head === "style" && typeof system.style === "string") return yes(names.includes(system.style));
  // 式神装備のタイプ(剛なる鋼: 防御型なら＋1)
  if (head === "shikiType") return yes(shikiTypesOf(system).some(t => names.includes(t)));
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
  return countMatchingOutfits([...(actor?.items ?? [])].filter(isPreparedOutfit), segs);
}

/**
 * アウトフィットのうち、絞り込みに合うものの数。式 @weapons.<絞り込み> は、判定・攻撃に使った武器をこれで数える
 * (〈一器当千〉「「タイプ：攻撃」の式神装備を使用していた場合」)。
 * @param {Array<?object>} items
 * @param {string[]} segs
 * @returns {number} 絞り込みが読めなければ NaN
 */
export function countMatchingOutfits(items, segs) {
  const filters = parseCountFilters(segs);
  if (!filters || filters.some(f => f.name === "style")) return NaN;
  return items.filter(i => i?.system && filters.every(f => outfitMatchesFilter(i.system, f, i))).length;
}

/**
 * 持っているアウトフィット(準備していないものも)のうち、絞り込みに合うものの数。条件 self.owned.<絞り込み>
 * (夜の住処「選択した住居をあなたが所持している間」)。intact なら故障・破壊しているものを除く
 * (self.intact.<絞り込み>・ダミーオフィス「その住宅が［故障］［破壊］されるまでの間に有効」)。
 * @param {?Actor} actor
 * @param {string[]} segs
 * @param {boolean} intact
 * @returns {number} 絞り込みが読めなければ NaN
 */
export function countOwnedOutfits(actor, segs, intact = false) {
  const filters = parseCountFilters(segs);
  if (!filters || filters.some(f => f.name === "style")) return NaN;
  return [...(actor?.items ?? [])].filter(i => OUTFIT_TYPES.has(i?.type) && i.system
    && (!intact || !isOutfitUnusable(i.system))
    && filters.every(f => outfitMatchesFilter(i.system, f, i))).length;
}

/**
 * 取得している技能(一般技能・スタイル技能)のうち、絞り込み(key・style)に合うものの数(〈信念の剣〉)。
 * 条件 self.skills.<絞り込み>・式 @skills.<絞り込み> が読む。among を渡すと、その識別キーの技能だけを数える
 * (式 @combined.<絞り込み>＝判定・攻撃に組み合わせた技能)。
 * @param {?Actor} actor
 * @param {string[]} segs
 * @param {?string[]} [among]
 * @returns {number} 絞り込みが読めなければ NaN
 */
export function countSkills(actor, segs, among = null) {
  const filters = parseCountFilters(segs);
  if (!filters || filters.some(f => !["key", "style"].includes(f.name))) return NaN;
  const matches = (s, { name, arg }) => arg.includes(name === "key" ? s?.identificationKey : s?.style);
  return [...(actor?.items ?? [])].filter(i => SKILL_TYPES.includes(i?.type) && (!among || among.includes(i.system?.identificationKey))
    && filters.every(f => matches(i.system, f) !== (f.not === true))).length;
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
  const keys = [];
  for (const e of receivedEffects(actor)) {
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
    // target.style.*・target.prepared.*・target.bs が読む
    styles: styleKeysOf(target), bs: Number(target.system?.badStatusCount ?? 0), actor: target,
  };
}

/** この効果を持つキャラクター(アイテムの効果なら持ち主) */
/**
 * 選んだ技能だけ、キャラクターの状態をあるものとして扱う効果(flags.assumeSkills＝技能の識別キーを「,」で区切る・
 * flags.assumeFacts＝「<状態>=<値>」を「;」で区切る)。サイバーアデプト「選択したスタイル技能はあなたがウェットである
 * かのように効果を適用して使用できる」＝assumeFacts "self.wet=1"、スマグラー「ヴィークルを準備していなくても、
 * 選択したスタイル技能を使用できる」＝"self.prepared.cat.vehicle=1"。その技能の効果の条件と「使えない条件」に効く。
 * 技能に @styleSkill と書けばすべてのスタイル技能。状態は target.bs も書ける(ナイトロード「スタイル技能では対象が
 * バッドステータスを受けているものとして扱える」＝"target.bs=1")。bs.self は、バッドステータスを受けていても使える
 * 技能に書く(〈逆境の灯〉「〈信念の剣〉を使用できる」＝"bs.self=0")。
 * @param {string} path
 * @param {?object} eff 条件を見る効果(bearer＝効果を持つ技能)
 * @returns {number|undefined} あるものとして扱わなければ undefined
 */
function assumedFactValue(path, eff) {
  const bearer = eff?.bearer;
  const key = bearer?.documentName === "Actor" ? "" : String(bearer?.system?.identificationKey ?? "");
  if (!key) return undefined;
  const actor = bearerActor(eff);
  // 技能の識別キーのほか、@styleSkill＝すべてのスタイル技能(ナイトロード「あなたが使用するスタイル技能では」)
  const covers = (raw) => blockedSkillKeys(raw).some(k => k === key || (k === "@styleSkill" && bearer?.type === "styleSkill"));
  // アイテムの効果と、キャラクター本人に付いた効果(ナイトロードの宣言で自分に付けるもの)
  const sources = [...(actor?.items ?? [])].flatMap(item => [...(item?.effects ?? [])].map(e => [e, item]));
  for (const e of (actor?.effects ?? [])) sources.push([e, actor]);
  for (const [e, holder] of sources) {
    const f = e?.flags?.[SYSTEM_ID];
    if (!f?.assumeSkills || e.disabled === true || e.active === false) continue;
    // 技能・アイテムに置いた、用途で付ける元の効果(常には乗らない)は数えない
    if (holder !== actor && e.transfer === false && f.transferredFrom === undefined && f.grantedFrom === undefined && !f.grantInstanceId) continue;
    if (!covers(f.assumeSkills)) continue;
    if (!normalEffectSourceIsAvailable(e, holder)) continue;
    for (const part of String(f.assumeFacts ?? "").split(";")) {
      const [p, v] = part.split("=").map(x => x.trim());
      if (p === path) return Number(v) || 0;
    }
  }
  return undefined;
}

/** 組み合わせた技能のうち、レベルを上限まで取得しているスタイル技能があるか(timing＝major でメジャーのものだけ) */
function combinedAtMax(actor, keys, timing) {
  const isMajor = (t) => t?.value === "initiativeMajor" || (t?.value === "action" && t?.actionName === "major");
  return [...(actor?.items ?? [])].some(i => i?.type === "styleSkill" && keys.includes(i.system?.identificationKey)
    && skillCapState(i.system).atMax
    && (timing !== "major" || (Array.isArray(i.system?.timing) ? i.system.timing : []).some(isMajor)));
}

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

/** そのアクションで行なう判定か(条件 timing.*・against.timing.*)。major はイニシアチブのメジャーも含む */
export function isActionTiming(timing, action) {
  if (action === "major" && timing?.value === "initiativeMajor") return true;
  return timing?.value === "action" && timing?.actionName === action;
}

/** キャラクターが、その識別キーの技能・アイテムで付けた効果を受けているか(キャラクター・アイテムに付いたもの) */
export function actorUnderEffectFrom(actor, name, scope = SYSTEM_ID) {
  if (!actor) return false;
  const matches = (k) => anyKeyMatches(name, k);
  if (receivedEffects(actor, scope).some(e => matches(grantSourceItem(actor, e.flags?.[scope]?.grantedFrom)?.system?.identificationKey))) return true;
  // 常時の技能の、常に乗る効果(transfer)も「その技能の効果を受けている」に数える
  // (〈血脈：巨人の一族（魔性）〉＝常に魔性を発現している。魔性の効果中を条件にするもの)
  return [...(actor.items ?? [])].some(i => SKILL_TYPES.includes(i?.type) && matches(i.system?.identificationKey)
    && (Array.isArray(i.system?.timing) ? i.system.timing : []).some(t => t?.value === "always")
    && (i.effects ?? []).some(e => e && e.transfer !== false && e.disabled !== true && e.active !== false && !effectSourceIsIgnored(e, i, scope)));
}

/**
 * 白兵武器を“生身”としても扱う上書き(〈纏気〉＝@override.check.meleeAsFlesh)が、この攻撃に働くか。
 * 働くのは技能の効果の条件だけ(「「“生身”を使用」という条件の「技能：〈白兵〉」のスタイル技能の効果を…適用できる」)。
 */
function meleeCountsAsFlesh(context, eff) {
  const bearer = eff?.bearer;
  if (bearer && bearer.documentName !== "Actor" && bearer.type !== "styleSkill") return false;
  if (!(context.overrides ?? []).some(o => (o.changes ?? []).some(c => parseEffectTargetKey(c.key)?.scope === "meleeAsFlesh"
    && checkContextConditionsMet(c.key, o, { ...context, overrides: [] })))) return false;
  return attacksAsMelee(context) || weaponConditionValue(["melee"], eff, context) === 1;
}

/** ヴィークルを武器にした、「白兵武器を使用した攻撃として扱う」攻撃か(〈ライドファイト〉)。リアクションの文脈の武器は自分のパリーの武器なので見ない */
const attacksAsMelee = context => context.attackVehicle === true && context.parryFlesh === undefined;

function checkContextValue(path, eff, context) {
  const [head, ...rest] = path.split(".");
  const name = rest.join(".");
  const yes = (v) => (v ? 1 : 0);
  // combined・style は | で区切って「どれか」(電心聖歌＝style.vasara|mayakashi)
  if (head === "combined") {
    const keys = context.skillKeys ?? [];
    // combined.atMax[.major]: 組み合わせた技能に、レベルを上限まで取得しているスタイル技能がある
    // (ニューロストーン「レベルを「上限」まで取得している〈タイミング：メジャー〉のスタイル技能」)
    if (rest[0] === "atMax") return yes(combinedAtMax(bearerActor(eff), keys, rest[1]));
    return yes(keys.some(k => anyKeyMatches(name, k)));
  }
  // style.<スタイル>.<分類>: そのスタイルの特技(special)・秘技(secret)・奥義(mystery)を組み合わせた(メイクバディ「マネキンの特技」)
  if (head === "style") return yes(name.split("|").some(n => (n.includes(".") ? (context.skillStyleCategories ?? []) : (context.skillStyles ?? [])).includes(n)));
  if (head === "kind") return yes(!!context.checkKind && name.split("|").includes(context.checkKind));
  if (head === "purchase") {
    if (!name.startsWith("cat.")) return NaN;
    const item = context.purchaseItem;
    return yes(!!item && name.slice("cat.".length).split("|").some(k => hasClassification(item, k)));
  }
  if (head === "weapon") {
    if (name === "self") return yes(!!eff?.bearer?.id && (context.weaponIds ?? []).includes(eff.bearer.id));
    if (name === "parent") {
      // 用途で自分に付けた効果では、付けた元のオプションの準備先(ヒートブレイド「準備した武器によるダメージ」)
      const option = eff?.grantedFrom ? grantSourceItem(bearerActor(eff), eff.grantedFrom) : eff?.bearer;
      const host = option?.system?.parentItemId;
      return yes(!!host && (context.weaponIds ?? []).includes(host));
    }
    if (name === "origin") {
      // 用途で付けたコピーなら、付けた元の効果を持つアイテム(デモンサイズなど、武器の宣言で自分に付ける)
      const origin = /\.Item\.([^.]+)\.ActiveEffect\./.exec(eff?.grantedFrom ?? "")?.[1];
      return yes(!!origin && (context.weaponIds ?? []).includes(origin));
    }
    // ほかの技能・アイテムの選択の欄で選んだ武器(暗器Ⅱ「〈暗器〉で選択した武器を使用した物理攻撃」)
    if (rest[0] === "chosenBy" && rest.length > 1) {
      const pattern = rest.slice(1).join(".");
      const chosen = [...(bearerActor(eff)?.items ?? [])].filter(i => anyKeyMatches(pattern, i?.system?.identificationKey))
        .flatMap(i => (Array.isArray(i.flags?.[SYSTEM_ID]?.choices) ? i.flags[SYSTEM_ID].choices : []))
        .flatMap(d => [].concat(d?.value ?? []).map(String));
      return yes((context.weaponIds ?? []).some(id => chosen.includes(id)));
    }
    if (name === "melee" && attacksAsMelee(context)) return 1;
    if (name === "laser") return yes(context.weaponLaser === true);
    // リアクションの文脈(parryFlesh がある)では、相手の攻撃に使った武器
    if (name === "flesh") return yes(context.weaponFlesh === true || (context.parryFlesh === undefined && meleeCountsAsFlesh(context, eff)));
    if (name === "hack") return yes(context.weaponHack === true);
    return weaponConditionValue(rest, eff, context);
  }
  if (head === "parry" && name === "flesh") return yes(context.parryFlesh === true || (context.parryFlesh === false && meleeCountsAsFlesh(context, eff)));
  if (head === "timing") return yes(isActionTiming(context.timing, name));
  if (head === "bounty" && name === "used") return yes(context.bountyUsed === true);
  // 今評価している式が、スタイル技能のもの(ロックンロール・アームドスカル「スタイル技能の効果で参照する」)
  if (head === "formula" && name === "styleSkill") return yes(context.formulaStyleSkill === true);
  // BSを付けた効果が、スタイル技能の効果(Lポイズン「スタイル技能…で［BS：邪毒n］を与える場合」)
  if (head === "grant" && name === "styleSkill") return yes(context.grantFromStyleSkill === true);
  if (head === "stun" && name === "declared") return yes(context.stunDeclared === true);
  if (head === "attack" && name === "single") return yes(context.attackTarget === "single");
  if (head === "check" && name === "single") return yes(context.checkTarget === "single");
  if (head === "attack" && name === "area") return yes(context.attackTarget === "area" || context.attackTarget === "areaSelect");
  if (head === "attack" && name === "fullAuto") return yes(context.attackFullAuto === true);
  // 武器を投射した攻撃(判定ダイアログの「武器を投射して攻撃する」。貫威)
  if (head === "attack" && name === "thrown") return yes(context.attackThrown === true);
  if (head === "attack" && name === "vehicleCrew") return yes(context.vehicleCrew === true);
  // この攻撃の系統(〈宴の味〉「肉体ダメージを与えた時」＝attack.category.physical)
  if (head === "attack" && rest[0] === "category" && rest.length > 1) {
    return yes(!!context.attackCategory && rest.slice(1).join(".").split("|").includes(context.attackCategory));
  }
  if (head === "covering" && name === "any") return yes(context.covered === true);
  if (head === "effect" && rest[0] === "cat" && rest.length > 1) return countEffectsFromCategory(bearerActor(eff), rest.slice(1).join("."));
  if (head === "effect" && name) return yes(actorUnderEffectFrom(bearerActor(eff), name));
  // バッドステータスを受けていないものとして扱う技能(〈逆境の灯〉「〈信念の剣〉を使用できる」＝assumeFacts "bs.self=0")
  if (head === "bs" && name === "self") return assumedFactValue(path, eff) ?? Number(bearerActor(eff)?.system?.badStatusCount ?? 0);
  if (head === "bs" && rest[0] === "self") return assumedFactValue(path, eff) ?? actorStateValue(path, bearerActor(eff));
  // 舞台がこの効果を持つ住宅施設そのもの(stage.self。宮殿)・この効果を持つオプションの準備先の住宅施設(stage.parent。準備した住宅施設が舞台の場合)
  if (head === "scene" && (name === "stage.self" || name === "stage.parent")) {
    const host = name === "stage.self" ? eff?.bearer?.id : eff?.bearer?.system?.parentItemId;
    const [actorId, itemId] = String(sceneFacts().stage ?? "").split(":");
    return yes(!!host && host === itemId && actorId === bearerActor(eff)?.id);
  }
  if (head === "self" || head === "cut" || head === "scene") {
    const assumed = assumedFactValue(path, eff);
    return assumed !== undefined ? assumed : actorStateValue(path, bearerActor(eff));
  }
  // リアクションか、判定の対象になったときの制御値で、相手の判定に組み合わせた技能・スタイル技能のスタイル・
  // 相手の判定のタイミング(ヘクセンハウス・霊視鏡・〈継承式〉)。文脈は againstContext で作る
  if (head === "against") {
    const pattern = rest.slice(1).join(".");
    if (rest[0] === "timing" && pattern) return yes(isActionTiming(context.againstTiming, pattern));
    if (rest[0] === "combined" && pattern) return yes((context.againstSkillKeys ?? []).some(k => anyKeyMatches(pattern, k)));
    if (rest[0] === "style" && pattern) return yes((context.againstSkillStyles ?? []).some(k => anyKeyMatches(pattern, k)));
    return NaN;
  }
  // このダメージが攻撃によるもの(攻撃した人がいる。臥烟「攻撃以外から受ける」＝0)
  if (head === "attacker" && name === "any") return yes(!!context.attacker);
  // このダメージを与えたのがトループ(ソーナナ「トループからあなたが受けるダメージ」)
  if (head === "attacker" && name === "troop") return yes(targetStateFacts(context.attacker)?.troop === true);
  // この攻撃のダメージ種別(バックドラフト)
  if (head === "attack" && rest[0] === "damageType" && rest.length > 1) {
    return yes(!!context.damageType && rest.slice(1).join(".").split("|").includes(context.damageType));
  }
  // このダメージを受ける人が、この攻撃へのリアクションに組み合わせた技能(スタントスタッフ＝〈運動〉)
  if (head === "reaction" && rest[0] === "combined" && rest.length > 1) {
    const pattern = rest.slice(1).join(".");
    return yes((context.reactionSkillKeys ?? []).some(k => anyKeyMatches(pattern, k)));
  }
  // ［ダメージ軽減技能］を自分のダメージに使っている(覚悟)
  if (head === "reduction" && name === "self") return yes(context.reductionSelf === true);
  // 山札から行なった判定(スーパークール)
  if (head === "card" && name === "fromDeck") return yes(context.fromDeck === true);
  // 肉体・精神ダメージで受けた状態を消すための制御判定(ギガントバトル「肉体・精神ダメージによる［理性］［生命］の制御判定」)
  if (head === "control" && name === "fromDamage") return yes(context.controlFromDamage === true);
  // ダメージを決めるときに出したカードのスート(活法衣「ダメージ決定の際に選択したスートのカードを使用した場合」)
  if (head === "card" && rest[0] === "suit" && rest.length > 1) {
    const suits = rest.slice(1).join(".").split("|");
    return yes((context.damageCardSuits ?? []).some(s => suits.includes(s)));
  }
  if (head === "attacker" && name === "granter") {
    if (!context.attacker) return NaN;
    const source = grantSourceItem(bearerActor(eff), eff?.grantedFrom);
    return yes(!!source && sameActor(source.actor ?? source.parent, context.attacker));
  }
  if (head === "target") {
    // 対象がBSを受けているものとして扱う(ナイトロード＝assumeFacts "target.bs=1")。対象がいなくても当てはまる
    if (name === "bs" && !context.assumingTargetBs) {
      const assumed = assumedFactValue(path, eff);
      if (assumed !== undefined) {
        const actual = checkContextValue(path, eff, { ...context, assumingTargetBs: true });
        return Math.max(Number.isFinite(actual) ? actual : 0, assumed);
      }
    }
    // 判定では攻撃の対象(か、判定するときにターゲットしていたキャラクター)の全員を見る。最小の値(全員に当てはまるとき)
    if (!context.target && Array.isArray(context.targets) && context.targets.length) {
      const values = context.targets.map(t => checkContextValue(path, eff, { ...context, target: t, targets: null }));
      return values.some(v => !Number.isFinite(v)) ? NaN : Math.min(...values);
    }
    const t = context.target;
    if (!t) return NaN;
    if (rest[0] === "style" && rest.length > 1) {
      const pattern = rest.slice(1).join(".");
      return yes((t.styles ?? []).some(k => anyKeyMatches(pattern, k)));
    }
    if (rest[0] === "works" && rest.length > 1) {
      const pattern = rest.slice(1).join(".");
      return t.actor ? yes(targetStyleWorksKeys(t.actor).works.some(k => anyKeyMatches(pattern, k))) : NaN;
    }
    if (rest[0] === "prepared") return t.actor ? countPreparedOutfits(t.actor, rest.slice(1)) : NaN;
    if (name === "bs") return Number(t.bs ?? 0);
    // その種類のバッドステータスを受けているか(〈バックドア〉＝target.bs.interference)
    if (rest[0] === "bs" && rest.length === 2) return t.actor ? yes(!!t.actor.statuses?.has?.(rest[1])) : NaN;
    // 判定の対象が、この効果を持つキャラクター自身(アデュタント「他者に使用する」＝target.self==0)
    if (name === "self") return yes(!!t.actor && sameActor(t.actor, bearerActor(eff)));
    if (name === "troop") return yes(t.troop === true);
    if (name === "troopClass") return yes(t.troopClass === true);
    if (name === "wet") return yes(t.isWet === true);
    if (name.startsWith("damage.")) return damageSum(t.damage, name.slice("damage.".length));
    if (name.startsWith("effectBySelf.")) {
      const pattern = name.slice("effectBySelf.".length);
      return yes((t.effectsBySelf ?? []).some(k => keyMatches(pattern, k)));
    }
    if (rest[0] === "effect" && rest.length > 1) return t.actor ? yes(actorUnderEffectFrom(t.actor, rest.slice(1).join("."))) : NaN;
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
 * 満たされるか。条件が無ければ付ける(〈雷電〉＝weapon.flesh==1)。「||」で区切ると、どれかに当てはまれば付ける。
 * 武器の分類の条件(weapon.cat.*)は context.attacker の持ち物で読む。
 * @param {object} data 付ける効果のデータ
 * @param {?object} context 攻撃の記録の文脈(attackRecordContext)
 * @returns {boolean}
 */
export function grantConditionsMet(data, context) {
  const raw = data?.flags?.[SYSTEM_ID]?.grantConditions;
  if (!raw || !String(raw).trim()) return true;
  // 自分の状態(self.*)は、攻撃した人で見る(〈亜空間殺法〉「〈フロム：アウタースペース〉を取得していない場合」)
  const user = context?.attacker ? { bearer: context.attacker } : null;
  // 「||」で区切った条件は、どれかに当てはまれば付ける(核酸毒＝“生身”か生体装備による攻撃)
  return conditionAlternatives(raw)
    .some(t => contextConditionsMet(parseEffectConditions(t), user, context));
}

/**
 * 条件の文(キーの [ ] の中と同じ書き方)が満たされるか。技能のダメージ修正の対象条件「条件」が使う
 * (〈強制執行〉＝target.damage.social>=1)。「||」で区切ると、どれかが満たされればよい(〈牙の王〉＝“生身”か生体装備)。
 * @param {string} text
 * @param {?{bearer?:object}} eff この条件を持つもの(self.* はその持ち主を見る)
 * @param {?object} context 判定・攻撃の文脈(target は targetStateFacts)
 * @returns {boolean}
 */
export function conditionTextMet(text, eff, context) {
  const alternatives = conditionAlternatives(text);
  if (alternatives.length > 1) return alternatives.some(t => conditionTextMet(t, eff, context));
  const conditions = parseEffectConditions(String(text ?? ""));
  if (!conditions.length) return true;
  // 読めない条件(書き間違い)は当てはまらない
  if (conditions.some(c => !CHECK_CONTEXT_PATH.test(c.path))) return false;
  return contextConditionsMet(conditions, eff, context);
}

/** 条件の文を「||」(または)で分ける */
const conditionAlternatives = (text) => String(text ?? "").split("||").map(t => t.trim()).filter(Boolean);

/** 条件の文をすべて読めるか(書き間違いを知らせるために使う)。空の文は読める */
export function conditionTextReadable(text) {
  const alternatives = conditionAlternatives(text);
  if (alternatives.length > 1) return alternatives.every(conditionTextReadable);
  const parts = String(text ?? "").split(";").map(t => t.trim()).filter(Boolean);
  const conditions = parseEffectConditions(String(text ?? ""));
  return conditions.length === parts.length && conditions.every(c => CHECK_CONTEXT_PATH.test(c.path) && Number.isFinite(c.value));
}

/**
 * 判定が成立するスートを足す効果(check.extraSuit)のうち、この判定の文脈で条件に合うもののスート。
 * @param {Array<{active?:boolean, changes?:Array<{key:string, value:any}>}>} effects collectActorEffectBuffs の結果
 * @param {?object} context 判定の文脈(組み合わせた技能のスタイル skillStyles など)
 * @returns {string[]}
 */
export function gatherExtraValidSuits(effects, context) {
  const out = new Set();
  for (const e of (effects ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      if (parseEffectTargetKey(c?.key)?.scope !== "extraSuit") continue;
      if (!checkContextConditionsMet(c.key, e, context ?? {})) continue;
      for (const s of String(c.value ?? "").split(/[,|]/).map(v => v.trim()).filter(Boolean)) out.add(s);
    }
  }
  return [...out];
}

/**
 * ほかの技能・アイテムを使えなくする効果か(ロングチューニング＝選んだ武器・禁固術式／上帝＝選んだ技能。まだ選んでいないものも)。
 * その「使えない条件」(unusableWhen)は、効果を持つ技能・アイテム自身には効かない。
 * @param {object} e 効果
 * @returns {boolean}
 */
function blocksOthers(e) {
  const f = e?.flags?.[SYSTEM_ID] ?? {};
  return blockedSkillKeys(f.blockedItems).length > 0 || blockedSkillKeys(f.blockedSkills).length > 0
    || f.choiceFlags?.blockedSkills !== undefined || f.choiceFlags?.blockedItems !== undefined;
}

/** 使用不可にする技能(flags.blockedSkills)。配列か、設定画面の「,」で区切った文字 */
export function blockedSkillKeys(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(",");
  return list.map(k => String(k ?? "").trim()).filter(Boolean);
}

/**
 * 技能の効果に持たせた「この条件のとき、この技能を使えない」(flags.unusableWhen。〈八卦〉＝self.wet==0、
 * 〈信念の剣〉＝bs.self>=1)のうち、今当てはまるもの。使えなくなるのは、その効果を持つ技能そのもの。
 * 結果は gatherEffectUseBlocks と同じ形(使用不可の技能の照合にそのまま足せる)。
 * 組み合わせた技能の条件(combined.*)は、その判定の組み合わせで読む(〈天災〉＝self.appearing==1;combined.emperors_garden==0。
 * 〈帝王の庭〉を組み合わせれば、登場していても使える)。
 * @param {?Actor} actor
 * @param {{skillKeys?:?string[], skillsCanChange?:boolean}} [options] skillKeys=判定に組み合わせた技能の識別キー(渡さなければ、その技能
 *   だけ)。skillsCanChange=技能をまだ足せるとき(判定の画面を開く・シートの表示)。持っている技能を足せば外れる条件では止めない
 * @returns {Array<{name:string, skills:string[], bounty:boolean}>}
 */
export function gatherConditionalUseBlocks(actor, { skillKeys = null, skillsCanChange = !skillKeys } = {}) {
  const met = (text, item) => {
    const eff = { bearer: item };
    if (!String(text).includes("combined.")) return conditionTextMet(text, eff, null);
    const keys = skillKeys ?? [item.system.identificationKey];
    const owned = [...(actor?.items ?? [])].filter(i => SKILL_TYPES.includes(i?.type)).map(i => i.system?.identificationKey).filter(Boolean);
    return conditionTextMet(text, eff, { skillKeys: keys }) && (!skillsCanChange || conditionTextMet(text, eff, { skillKeys: [...keys, ...owned] }));
  };
  const out = [];
  for (const item of (actor?.items ?? [])) {
    const key = item?.system?.identificationKey;
    if (!key) continue;
    for (const e of (item.effects ?? [])) {
      if (!e || e.disabled === true || e.active === false) continue;
      const text = e.flags?.[SYSTEM_ID]?.unusableWhen;
      const hasText = !!text && !!String(text).trim();
      // 「使用不可にする技能」(flags.blockedSkills)を持つ効果は、その技能を使えなくする(この効果を持つ技能・アイテムでなく)。
      // 条件があれば、当てはまる間だけ(カストラート＝クライマックスフェイズ以外は〈電脳〉判定が行なえない
      // ＝blockedSkills ["cybertech"]・unusableWhen "scene.phase.climax==0")。アウトフィットの効果は準備している間だけ
      const blocked = blockedSkillKeys(e.flags?.[SYSTEM_ID]?.blockedSkills);
      if (blocked.length) {
        // 付ける元の効果(常には乗らないもの。デビルメイクライ＝対象の《血脈》を止める)は、持ち主を止めない
        const fl = e.flags?.[SYSTEM_ID] ?? {};
        if (e.transfer === false && fl.grantedFrom === undefined && fl.transferredFrom === undefined && !fl.grantInstanceId) continue;
        if (!normalEffectSourceIsAvailable(e, item)) continue;
        if (!hasText || met(text, item)) out.push({ name: e.name || item.name || "(無名効果)", skills: blocked, bounty: false });
        continue;
      }
      if (!hasText) continue;
      // ほかのアイテム・技能を使えなくする効果の条件は、この技能・アイテム自身には効かない
      if (blocksOthers(e)) continue;
      if (met(text, item)) out.push({ name: e.name || item.name || "(無名効果)", skills: [key], bounty: false });
    }
  }
  return out;
}

/**
 * アウトフィットを準備したときの警告の文。準備は止めない。理由は効果の名前で出す(「ドライロック（準備にはDAKが必要）」)。
 * - アイテムの効果の「この条件のとき、このアイテムを準備できない」(flags.unpreparableWhen。書き方はキーの [ ] の中と同じで、
 *   持ち主の状態で読む)に当てはまる(蟻心＝self.troop==0)。ほかのアウトフィットの準備を見る条件(戦鬼「ATスレイヤーと
 *   同時に準備できない」＝self.prepared.key.at_slayer>=1)は、相手のほうを後から準備したときも知らせる
 * - 効果の「使えなくするアイテム」(flags.blockedItems)に当たる(〈血脈⑧：巨人の一族（魔性）〉「防具を準備できない」)
 * @param {?Item} item 準備したアイテム
 * @returns {string[]}
 */
export function preparationWarnings(item) {
  const out = [];
  const read = (target, onlyAboutPrepared) => {
    for (const e of (target?.effects ?? [])) {
      if (e?.disabled === true) continue;
      const text = String(e?.flags?.[SYSTEM_ID]?.unpreparableWhen ?? "").trim();
      if (!text || (onlyAboutPrepared && !text.includes("self.prepared."))) continue;
      if (conditionTextMet(text, { bearer: target }, {})) out.push(`「${e.name || target.name}」により、「${target.name}」は準備できません。`);
    }
  };
  read(item, false);
  for (const other of (item?.actor?.items ?? [])) if (other !== item && isPreparedOutfit(other)) read(other, true);
  for (const name of itemBlockNames(item?.actor, [item])) out.push(`「${item.name}」は、「${name}」の間は使えません。`);
  return out;
}

/**
 * 効果の「使えなくするアイテム」(flags.blockedItems。「,」で区切る)に、今当たっている効果の名前。
 * 1つずつは、アイテムの id(ロングチューニング・レンタルハウス＝選んだもの)か、「.」を含むアウトフィットの絞り込み
 * (〈血脈⑧：巨人の一族（魔性）〉「防具を準備できない。またヴィークルも準備できない」＝cat.armor,cat.vehicle。
 * この効果を持つアイテム自身には当たらない)。
 * 条件(unusableWhen)があれば当てはまる間だけ(ロングチューニング＝クライマックスフェイズまで)。
 * アイテムの効果は、キャラクターに乗るものだけを読む(使って付けたコピーはキャラクターの効果)。
 * @param {?Actor} actor
 * @param {Array<Item>} items 使う(準備する)アイテム
 * @returns {string[]}
 */
function itemBlockNames(actor, items) {
  const out = [];
  const holders = [...[...(actor?.items ?? [])].flatMap(item => (item?.effects ?? []).filter(e => e?.transfer !== false).map(e => [e, item])),
    ...[...(actor?.effects ?? [])].map(e => [e, actor])];
  for (const [e, holder] of holders) {
    if (!e || e.disabled === true || e.active === false) continue;
    const blocked = blockedSkillKeys(e.flags?.[SYSTEM_ID]?.blockedItems);
    if (!items.some(i => blocked.some(b => (b.includes(".") ? i !== holder && outfitMatchesFilterText(i, b) : b === i?.id)))) continue;
    if (!normalEffectSourceIsAvailable(e, holder)) continue; // 準備していないアウトフィットの効果
    const text = e.flags?.[SYSTEM_ID]?.unusableWhen;
    if (!text || !String(text).trim() || conditionTextMet(text, { bearer: holder }, null)) out.push(e.name || holder.name || "(無名効果)");
  }
  return out;
}

/**
 * 判定で使う武器(攻撃の武器・受けの武器)のうち、効果の「この条件のとき使えない」(flags.unusableWhen)が
 * 今当てはまるものの効果の名前。タイガーハウル＝「部位：片腕」のサイバーウェアを準備していない限り使用できない
 * (self.prepared.cat.cyberware.part.one-arm==0)。その武器に準備しているオプションの効果は、装備先の武器のこと
 * (weapon.parent)を書いた条件だけを見る(封印指定「準備した武器はクライマックスフェイズのみ使用可能」)。
 * @param {?Actor} actor
 * @param {string[]} weaponIds 使う武器のアイテム id
 * @param {?object} [context] 攻撃・パリーに使うときは、その判定の文脈。weapon.self==1 が当たり、宣言の用途は止めない条件を
 *   書ける(アーチェリーHC＝「矢をつがえる」用途は使えて、つがえるまで攻撃に使えない)。組み合わせた技能なども書ける
 *   (天魔刀「この武器は〈修羅〉を組み合わせた攻撃でしか使用できない」＝weapon.self==1;combined.ikusagami==0)
 * @param {{skillsCanChange?:boolean}} [options] skillsCanChange=組み合わせる技能がまだ変わるとき(判定の画面を開く・技能を足す)。
 *   組み合わせた技能(combined.*)を書いた条件は見ない
 * @returns {string[]}
 */
export function weaponUseBlockNames(actor, weaponIds, context = null, { skillsCanChange = false } = {}) {
  const ids = new Set(weaponIds ?? []);
  if (!ids.size) return [];
  const out = [];
  for (const item of (actor?.items ?? [])) {
    const isOption = !ids.has(item?.id);
    if (isOption && !(ids.has(item?.system?.parentItemId) && isPreparedOutfit(item))) continue;
    for (const e of (item.effects ?? [])) {
      if (!e || e.disabled === true || e.active === false) continue;
      const text = e.flags?.[SYSTEM_ID]?.unusableWhen;
      if (!text || !String(text).trim() || (isOption && !String(text).includes("weapon.parent"))) continue;
      if (skillsCanChange && String(text).includes("combined.")) continue;
      // ほかの技能・アイテムを使えなくする効果の条件は、この武器自身には効かない
      if (blocksOthers(e)) continue;
      if (conditionTextMet(text, { bearer: item }, context)) out.push(e.name || item.name || "(無名効果)");
    }
  }
  return [...out, ...itemBlockNames(actor, [...(actor?.items ?? [])].filter(i => ids.has(i?.id)))];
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

/**
 * 「次の判定まで」の効果が、この判定で消えるかを決めるときの、行の条件の確かめ方。判定の文脈の条件(組み合わせた技能・
 * 武器・判定の種類・買うもの など)はこの判定の文脈で、キャラクターの状態の条件(self・cut・effect・bs)は持ち主で、
 * それ以外(アイテムの値の条件)は持ち主の値で確かめる。文脈が渡されなければ、判定の文脈の条件は確かめない。
 * @param {Array<{path:string, op:string, value:number}>} conditions 行の条件
 * @param {?object} owner 効果の持ち主(キャラクターかアイテム)
 * @param {?object} [context] この判定の文脈(TnxCheckFlow._checkContext)
 * @param {string} [grantedFrom] 用途で付けた効果の元(条件 weapon.origin＝熾天門・weapon.parent＝Death13 が、元のアイテムを引く)
 * @returns {boolean}
 */
export function nextCheckConditionsMet(conditions, owner, context = null, grantedFrom = "") {
  const list = conditions ?? [];
  const rest = list.filter(c => !CHECK_CONTEXT_PATH.test(c.path));
  if (!evalEffectConditions(owner?.system ?? {}, rest)) return false;
  const eff = { bearer: owner, grantedFrom };
  const actorConds = list.filter(c => CHECK_CONTEXT_PATH.test(c.path) && ACTOR_STATE_PATH.test(c.path));
  if (actorConds.length && !contextConditionsMet(actorConds, eff, null)) return false;
  const checkConds = list.filter(c => CHECK_CONTEXT_PATH.test(c.path) && !ACTOR_STATE_PATH.test(c.path));
  return !context || !checkConds.length || contextConditionsMet(checkConds, eff, context);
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
 * @param {?object} rec attackSkillKeys / attackWeaponIds / attackWeaponLaser / attackWeaponFlesh / attackWeaponHack / attackVehicle /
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
    attackVehicle: rec?.attackVehicle === true, // ヴィークルを武器にした攻撃(白兵武器を使用した攻撃として扱う)
    stunDeclared: rec?.stunDeclared === true || rec?.stun === true,
    attackTarget: rec?.attackTarget ?? "",
    attackFullAuto: rec?.attackFullAuto === true,
    attackThrown: rec?.attackThrown === true, // 条件 attack.thrown(武器を投射した攻撃)
    damageType: rec?.damageType ?? "", // 条件 attack.damageType.*
    attackCategory: rec?.category ?? "", // 条件 attack.category.*
    attackTiming: rec?.attackTiming ?? null, // 条件 against.timing.*(againstContext が読む)
  };
}

/**
 * 判定した人の文脈から、相手の側で読む文脈(条件 against.*)を作る。リアクションと、判定の対象になった人の
 * 制御値への修正(system.controlAgainst)で使う。
 * @param {?object} context 判定した人の文脈(attackRecordContext・判定の画面の文脈)
 * @returns {{againstSkillKeys:string[], againstSkillStyles:string[], againstTiming:?object}}
 */
export function againstContext(context) {
  return {
    againstSkillKeys: context?.skillKeys ?? [],
    againstSkillStyles: context?.skillStyles ?? [],
    againstTiming: context?.timing ?? context?.attackTiming ?? null,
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
 * その技能の使用で消費する報酬点への修正(uses.bountyCost.<識別キー>)の行。上書き・ダウングレード・アップグレードの
 * 行は、足した後の値に効く({@link bountyCostAfter})。
 * @param {Array<object>} effects 使う人の効果(正規形)
 * @param {string} skillKey 使う技能の識別キー
 * @param {Function} [evaluateValue]
 * @returns {Array<{name:string, value:number, finalRule?:object}>}
 */
export function gatherBountyCostRows(effects, skillKey, evaluateValue = Number) {
  return _gatherBonusSources(effects, (key) => {
    const p = parseEffectTargetKey(key);
    return p?.scope === "bountyCost" && anyKeyMatches(p.selector, skillKey);
  }, { evaluateValue, settle: false });
}

/**
 * 修正した後の、消費する報酬点(最低0)。〈調停者〉の「最低1」はアップグレード 1 の行で書く。
 * @param {number} amount 用途に書いた消費する報酬点
 * @param {Array<{value:number, finalRule?:object}>} rows {@link gatherBountyCostRows}
 * @returns {number}
 */
export function bountyCostAfter(amount, rows) {
  const list = rows ?? [];
  const sum = list.reduce((s, r) => s + (r.finalRule ? 0 : (Number(r.value) || 0)), 0);
  return Math.max(0, applyChangeOps((Number(amount) || 0) + sum, list.filter(r => r.finalRule).map(r => r.finalRule)));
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
 * @param {?{reductionSelf?:boolean}} [context] 修正の行の条件の文脈(reduction.self＝自分のダメージを軽減する)
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherReductionSkillSources(effects, { category = "", skillKeys = [] } = {}, evaluateValue = Number, context = null) {
  const CATEGORIES = ["physical", "mental", "social"];
  return _gatherBonusSources(effects, (key) => {
    const p = parseEffectTargetKey(key);
    if (p?.scope !== "damageReductionSkill") return false;
    if (!p.selector) return true;
    return CATEGORIES.includes(p.selector) ? p.selector === category : skillKeys.includes(p.selector);
  }, { evaluateValue, context }); // 条件 reduction.self(覚悟「自分に対して行なう」)
}

export function gatherCheckBonusSources(effects, criteria, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => checkChangeMatches(key, criteria), { evaluateValue, context });
}

/** 判定で受けないことにできる修正: マイナスの修正(スタイル技能・アウトフィット・バッドステータス) / スタイル技能による修正(プラスも) / スタイル技能によるマイナスの修正 / バッドステータスによる修正 */
const IGNORED_CHECK_MODS = ["minus", "styleSkill", "styleSkillMinus", "bs"];

/**
 * この判定で受けない修正(system.ignore.check.minus・.styleSkill・.styleSkillMinus・.bs)と、受けなくしている効果の名前。
 * .bs は達成値への修正だけ(〈悪辣〉)。捕縛・重圧・恐慌などの、使えなくする効果も無視するなら system.ignore.bs で書く(〈ベイルアウト〉)。
 * @param {Array<object>} effects 判定する人の効果(collectActorEffectBuffs)
 * @param {?object} [context] この判定の文脈(TnxCheckFlow._checkContext)
 * @returns {{minus:string, styleSkill:string, styleSkillMinus:string, bs:string}} 受けなくしている効果の名前。無ければ空
 */
export function gatherIgnoredCheckMods(effects, context = null) {
  const names = Object.fromEntries(IGNORED_CHECK_MODS.map(k => [k, []]));
  for (const e of (effects ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      if (p?.scope === "ignoreCheckMods" && effectRowConditionsMet(p.conditions, e, context)) names[p.selector].push(e.name || "(無名効果)");
    }
  }
  return Object.fromEntries(Object.entries(names).map(([k, list]) => [k, [...new Set(list)].join("・")]));
}

/**
 * その修正をこの判定で受けない理由(内訳に残す文)。受けるなら空。
 * @param {?{minus:string, styleSkill:string, bs?:string}} ignored {@link gatherIgnoredCheckMods}
 * @param {{value:number, styleSkill?:boolean, bs?:boolean}} row 修正の値と、スタイル技能によるものか・バッドステータスによるものか
 * @returns {string}
 */
export function ignoredCheckModNote(ignored, { value, styleSkill = false, bs = false } = {}) {
  const by = (bs && ignored?.bs) || (styleSkill && ignored?.styleSkill)
    || (value < 0 && (ignored?.minus || (styleSkill && ignored?.styleSkillMinus)));
  return by ? `「${by}」により受けない` : "";
}

/** 効果の元がスタイル技能か(スタイル技能が持つ効果・スタイル技能の用途で付けた効果) */
export function effectFromStyleSkill(eff) {
  return eff?.bearer?.type === "styleSkill" || grantSourceItem(bearerActor(eff), eff?.grantedFrom)?.type === "styleSkill";
}

/**
 * 行の条件が満たされるか。アイテムの値の条件(level==3 など)は効果を持つアイテムの値で、判定についての条件はこの判定の
 * 文脈で見る(文脈が無いところでは、判定についての条件を持つ行は効かない)。
 * @param {Array<{path:string, op:string, value:number}>} conditions
 * @param {{bearer?:object}} eff 正規形の効果
 * @param {?object} [context]
 * @returns {boolean}
 */
export function effectRowConditionsMet(conditions, eff, context = null) {
  const list = conditions ?? [];
  return evalEffectConditions(eff?.bearer?.system ?? {}, list.filter(c => !CHECK_CONTEXT_PATH.test(c.path)))
    && contextConditionsMet(list, eff, context);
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
 * @param {?object} [context] BSを付ける場面(攻撃の武器・付けた元がスタイル技能か。Lポイズン)。無ければ条件は見ない
 * @returns {Array<{name:string, value:number, finalRule?:object}>}
 */
export function gatherConditionMagnitudeSources(effects, scope, kind, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => {
    const p = parseEffectTargetKey(key);
    return p?.scope === scope && p.selector === kind;
  }, { evaluateValue, context, settle: false });
}

/**
 * 式の値に足す効果(system.formula.<式の値>)の寄与を、式の値ごとに集める。
 * @param {Array<object>} effects 式を評価する人の effects(正規形・{@link collectActorEffectBuffs})
 * @param {Function} evaluateValue
 * @param {?object} context 評価の文脈(formulaStyleSkill・判定の条件)
 * @returns {Map<string, Array<{name:string, value:number}>>} 式の値 → 寄与
 */
export function gatherFormulaValueSources(effects, evaluateValue = Number, context = null) {
  const paths = new Set();
  for (const eff of (effects ?? [])) {
    for (const change of (eff?.changes ?? [])) {
      const p = parseEffectTargetKey(change?.key);
      if (p?.scope === "formulaValue") paths.add(p.selector);
    }
  }
  const out = new Map();
  for (const path of paths) {
    const rows = _gatherBonusSources(effects, (key) => {
      const p = parseEffectTargetKey(key);
      return p?.scope === "formulaValue" && p.selector === path;
    }, { evaluateValue, context });
    if (rows.length) out.set(path, rows);
  }
  return out;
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
 * 判定の対象になったときの自分の制御値への修正(system.controlAgainst.<系統>)の寄与一覧。対象になった側の effects から、
 * 攻撃の系統(物理・精神・社会)か正体を看破する判定に合う行と、どの判定にも効く行(all)を集める(護部・〈継承式〉)。
 * @param {Array<object>} effects 対象になった側の effects(正規形・{@link collectActorEffectBuffs})
 * @param {?string} category 攻撃の系統(physical/mental/social)か identityDetect。どちらでもない判定は null(all だけ)
 * @param {Function} [evaluateValue]
 * @param {?object} [context]
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherControlAgainstSources(effects, category, evaluateValue = Number, context = null, { settle = true } = {}) {
  return _gatherBonusSources(effects, (key) => {
    const p = parseEffectTargetKey(key);
    return p?.scope === "controlAgainst" && (p.selector === "all" || p.selector === category);
  }, { evaluateValue, context, settle });
}

/**
 * 判定の目標値への修正(system.check.targetValue)の寄与一覧。判定する人の効果から、この判定の文脈の条件に合う行を
 * 集める(大盛り＝フーズを購入する判定の目標値＋5 `system.check.targetValue[purchase.cat.food==1]`)。
 * @param {Array<object>} effects 判定する人の effects(正規形・{@link collectActorEffectBuffs})
 * @param {Function} [evaluateValue]
 * @param {?object} [context] この判定の文脈
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherCheckTargetValueSources(effects, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => parseEffectTargetKey(key)?.scope === "checkTargetValue", { evaluateValue, context });
}

/**
 * この効果を持つキャラクターの判定へのリアクションの達成値への修正(system.check.reactionAgainst)の寄与一覧。
 * 判定した人の effects から、リアクションの文脈(リアクションに組み合わせた技能など)の条件に合う行を集める
 * (メンタリスト＝リアクションに〈隠密〉を組み合わせたとき－3)。
 * @param {Array<object>} effects 判定した人の effects(正規形・{@link collectActorEffectBuffs})
 * @param {Function} [evaluateValue]
 * @param {?object} [context] リアクションの判定の文脈
 * @returns {Array<{name:string, value:number}>}
 */
export function gatherReactionAgainstSources(effects, evaluateValue = Number, context = null) {
  return _gatherBonusSources(effects, (key) => parseEffectTargetKey(key)?.scope === "reactionAgainst", { evaluateValue, context });
}

/**
 * ダメージの扱いを変える効果(damage.dealtApplyAs ほか・rules/damage-handling.mjs)のうち、この文脈で条件に合う行。
 * 値は評価しない(系統・BS の強度 @damage などの文字列を持つため)。
 * @param {Array<object>} effects 正規形の effects({@link collectActorEffectBuffs})
 * @param {string} scope parseEffectTargetKey の scope
 * @param {?object} [context] この攻撃・この対象の文脈(attackRecordContext・target)
 * @returns {Array<object>} parseEffectTargetKey の結果に value・name(効果名)・bearer を足したもの
 */
export function gatherDamageHandlingRows(effects, scope, context = null) {
  const out = [];
  for (const e of (effects ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      if (p?.scope !== scope) continue;
      if (!contextConditionsMet(p.conditions ?? [], e, context ?? {})) continue;
      out.push({ ...p, value: c.value, name: e.name ?? "", bearer: e.bearer ?? null });
    }
  }
  return out;
}

/**
 * ほかの技能の効果に連動して付ける効果(grant.with・grant.withItem。rules/linked-grants.mjs)のうち、この判定で条件に合う行。
 * 対象の条件(target.*)を持つ行は対象ごとに読み、合った対象だけを onlyTargets に入れる(合う対象が無ければ入れない)。
 * 対象の条件の無い行は onlyTargets が null(効果の欄の対象すべて)。
 * @param {Array<object>} effects 判定した人の効果(正規形・{@link collectActorEffectBuffs})
 * @param {?object} context この判定の文脈(TnxCheckFlow._checkContext。targets は読まない)
 * @param {Array<{uuid:string, facts:object}>} targets 効果の欄の対象と、その状態(targetStateFacts)
 * @returns {Array<object>} parseEffectTargetKey の結果に value・name・bearer・instance・onlyTargets を足したもの
 */
export function gatherLinkedGrantRows(effects, context = null, targets = []) {
  const out = [];
  const base = { ...(context ?? {}), targets: null, target: null };
  for (const e of (effects ?? [])) {
    if (e?.active === false) continue;
    for (const c of (e?.changes ?? [])) {
      const p = parseEffectTargetKey(c?.key);
      if (p?.scope !== "grantWith" && p?.scope !== "grantWithItem") continue;
      const conds = p.conditions ?? [];
      const perTarget = conds.some(x => String(x?.path ?? "").startsWith("target."));
      let onlyTargets = null;
      if (perTarget) {
        onlyTargets = (targets ?? []).filter(t => t?.uuid && contextConditionsMet(conds, e, { ...base, target: t.facts ?? {} })).map(t => t.uuid);
        if (!onlyTargets.length) continue;
      } else if (!contextConditionsMet(conds, e, base)) continue;
      out.push({ ...p, value: c.value, name: e.name ?? "", bearer: e.bearer ?? null, instance: e.instance ?? null, onlyTargets });
    }
  }
  return out;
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
 * ダメージの扱いを変える行の出どころの名前(アイテム・技能の名前)。宣言で自分に付けた効果(キャラクターが持つ効果)は、
 * 効果の名前の「（」より前。
 */
export const damageHandlingSource = r => (r.bearer?.documentName === "Actor" ? String(r.name ?? "").replace(/（.*$/, "") : r.bearer?.name) || r.name;

/**
 * 与えるダメージのチャートが付ける状態の置き換え・追加(damage.dealtReplaceTag/dealtReplaceTagOption/dealtAddTag)を、
 * 攻撃する人の効果からこの攻撃の文脈で集める。値＝状態のキー(正しいかは applyDamageTagMods が確かめる)。置き換えは元の
 * 状態ごとに先のものを使い、追加は重ねない。変えるかどうかを選べる置き換えは、出どころごとにまとめる(damage-handling の
 * dealtTagOptions が選択肢にする)。ダメージのカードのフラグに入れるため、ただのオブジェクトで返す。
 * @param {Array<object>} effects 攻撃する人の効果({@link collectActorEffectBuffs})
 * @param {?object} [context] 攻撃の文脈(attackRecordContext)
 * @returns {?{replace: Object<string,string>, add: Object<string,string[]>, options?: Array<{by:string, replace:Object<string,string>}>}} 無ければ null
 */
export function gatherDamageTagMods(effects, context = null) {
  const replace = {}, add = {}, options = {};
  for (const row of gatherDamageHandlingRows(effects, "damageTag", context)) {
    const to = String(row.value ?? "").trim();
    if (!to) continue;
    if (row.mode === "replace") replace[row.tag] ??= to;
    else if (row.mode === "option") (options[damageHandlingSource(row) ?? ""] ??= {})[row.tag] ??= to;
    else if (!(add[row.tag] ??= []).includes(to)) add[row.tag].push(to);
  }
  const list = Object.entries(options).map(([by, map]) => ({ by, replace: map }));
  return Object.keys(replace).length || Object.keys(add).length || list.length
    ? { replace, add, ...(list.length ? { options: list } : {}) } : null;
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
    // item.#<id>: その id のアイテム(選択の欄で選んだアウトフィット。愛車「選択したヴィークルの制」)
    if (String(parsed.selector ?? "").startsWith("#")) return !!item?.id && item.id === parsed.selector.slice(1);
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
 * 乗せる先の条件のうち、効果を付けるときに分かることと比べるもの。
 * - source: 乗せる先が、効果を持つアイテム自身
 * - parent: 乗せる先が、効果を持つオプションの準備先(強装弾「この弾を使用した武器は［故障］する」)
 * - combine: 乗せる先が、効果を持つアイテムとコンバインしている(自身を含む)
 * - used: 乗せる先が、効果を付けるカードの攻撃に使った武器(〈粉砕剣〉「攻撃に使用した武器は［故障］する」)
 * @param {string} path
 * @param {object} item 乗せる先
 * @param {{sourceItem?:?object, usedIds?:string[]}} context
 * @returns {number|undefined} この語でなければ undefined
 */
function landingConditionValue(path, item, { sourceItem = null, usedIds = [] } = {}) {
  if (path === "source") return !!sourceItem && item?.id === sourceItem.id ? 1 : 0;
  if (path === "parent") return !!sourceItem?.system?.parentItemId && item?.id === sourceItem.system.parentItemId ? 1 : 0;
  if (path === "combine") return combinedWithBearer(item, sourceItem) ? 1 : 0;
  if (path === "used") return usedIds.includes(item?.id) ? 1 : 0;
  return undefined;
}

/**
 * 乗せる先のアイテムが、キーの条件に合うか。
 * @param {object} item 乗せる先
 * @param {Array<{path:string, op:string, value:number}>} conditions
 * @param {{sourceItem?:?object, usedIds?:string[]}} [context] 効果を持つアイテム・攻撃に使った武器
 * @returns {boolean}
 */
export function itemMeetsLandingConditions(item, conditions, context = {}) {
  const rest = [];
  for (const cond of (conditions ?? [])) {
    const value = landingConditionValue(cond.path, item, context);
    if (value === undefined) rest.push(cond);
    else if (!compareCondition(value, cond.op, cond.value)) return false;
  }
  return evalEffectConditions(item?.system ?? {}, rest);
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
  if (!deepeningEffectAllowed(effect, bearer)) return null;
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
      if (!ITEM_SELF_SCOPES.includes(parsed.scope)) continue;
    } else if (!itemChangeTargets(parsed, targetItem)) continue;
    if (isOneTimeChange(parsed.path, c.value)) continue; // 効果では書けない行
    // キーの条件は写した先のキーに残し、乗せる先の値で毎回見る。効果を持つアイテムと比べる条件
    // (source・parent・combine)は、ここで見て写した先には残さない
    const kept = splitLandingConditions(c.key, targetItem, { sourceItem: bearer });
    if (!kept) continue;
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
      // 準備先で集計する設定。コピー更新時に以前の値を残さないよう、解除した設定も渡す。
      stackable: srcFlags.stackable === true,
      stackMax: srcFlags.stackMax ?? "",
      stackGroup: srcFlags.stackGroup ?? "",
      ...((srcFlags.effectId || effect.id) ? { effectId: srcFlags.effectId || effect.id } : {}),
    } },
  };
}

/**
 * キーの条件を、付けるときに分かること(source・parent・combine・used)と、乗せる先の値で毎回見るものに分け、
 * 前者を確かめる。
 * @param {string} key
 * @param {object} item 乗せる先
 * @param {{sourceItem?:?object, usedIds?:string[]}} context
 * @returns {?string[]} 残す条件の文字列。確かめた条件に合わなければ null
 */
function splitLandingConditions(key, item, context) {
  const kept = [];
  for (const raw of String(key ?? "").match(/\[([^\]]*)\]/)?.[1]?.split(";") ?? []) {
    const text = raw.trim();
    if (!text) continue;
    const [cond] = parseEffectConditions(text);
    const value = cond ? landingConditionValue(cond.path, item, context) : undefined;
    if (value === undefined) { kept.push(text); continue; }
    if (!compareCondition(value, cond.op, cond.value)) return null;
  }
  return kept;
}

/**
 * 分類・識別キーで指す行のうち、付けるときに分かる条件(source・parent・combine・used)を持つものを、
 * 当てはまるアイテムを id で指す行(item.#<id>)に直す。キャラクターに付けた効果には、効果の元のアイテムも
 * 攻撃に使った武器も残らないので、付けるときに決める。ほかの条件はキーに残す。
 * @param {Array<object>} changes
 * @param {Iterable<object>} items 付ける先のアイテム
 * @param {{sourceItem?:?object, usedIds?:string[]}} context
 * @returns {Array<object>}
 */
export function resolveLandingRows(changes, items, context = {}) {
  return (changes ?? []).flatMap(c => {
    const parsed = parseEffectTargetKey(c?.key);
    if (!["skill", "category"].includes(parsed?.scope)
      || !parsed.conditions?.some(cond => landingConditionValue(cond.path, null, {}) !== undefined)) return [c];
    return [...(items ?? [])].filter(i => itemChangeTargets(parsed, i)).flatMap(i => {
      const kept = splitLandingConditions(c.key, i, context);
      return kept ? [{ ...c, key: `item.#${i.id}.system.${parsed.path}${kept.length ? `[${kept.join(";")}]` : ""}` }] : [];
    });
  });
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
 * @param {?object} [context] この判定の文脈(条件を見る。TnxCheckFlow._checkContext)
 * @returns {?number} 生のカード数字(1〜13)。無し/不正は null
 */
export function actorCardValueOverride(actor, context = null) {
  for (const e of checkEffectBuffs(actor, context)) {
    if (!e.active) continue;
    for (const c of (e.changes ?? [])) {
      const p = parseEffectTargetKey(c.key);
      if (p?.scope !== "cardValue" || !effectRowConditionsMet(p.conditions, e, context)) continue;
      const raw = String(c.value ?? "").trim().toUpperCase();
      const n = CARD_LETTER_TO_NUMERIC[raw] ?? (/^([2-9]|10)$/.test(raw) ? Number(raw) : null);
      if (n !== null) return n;
    }
  }
  return null;
}

/**
 * その1回の判定・攻撃に働く効果: 修正の式の上書き(文脈の overrides。rules/formula-overrides.mjs)を先に、
 * そのあとにキャラクターの効果を並べる。
 * @param {Actor} actor 判定・攻撃をする人
 * @param {?{overrides?:Array<object>}} [context] この判定・攻撃の文脈
 * @returns {Array<object>} 正規形の effects({@link collectActorEffectBuffs})
 */
export function checkEffectBuffs(actor, context = null) {
  return [...(context?.overrides ?? []), ...collectActorEffectBuffs(actor)];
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
  if (!deepeningEffectAllowed(effect)) return false;
  if (effect?.parent?.documentName !== "Item") return true;
  const f = effect.flags?.[scope] ?? {};
  if (f.transferredFrom !== undefined || f.grantedFrom !== undefined || f.grantInstanceId) return true;
  return effect.transfer !== false;
}

/** 準備済みまたは準備不要のアウトフィットか(アウトフィット以外は常に真)。 */
function outfitEffectsAvailable(bearer) {
  if (!isOutfitItem(bearer)) return true;
  const system = bearer?.system ?? {};
  const prepared = system.isPreparedEffective ?? system.isPrepared;
  return prepared === true
    || (system.noPrepareRequiredTotal ?? system.noPrepareRequired) === true;
}

/**
 * キャラクターが効果を受けないアイテム(効果の flags.ignoredItemEffects。「,」で区切る)。1つずつは次のように書く。
 * - アイテムの識別キー(末尾 * で前方一致): ディスポーザル「あなたはN.I.K.鑑札の効果を受けられない」＝nik_license
 * - 「.」を含むものは、アウトフィットの絞り込み(数える条件と同じ書き方): 〈血脈③：妖精の一族（魔性）〉「サイバーウェアの
 *   効果を受けることができなくなる」＝cat.cyberware、〈血脈⑤：人形の一族（魔性）〉＝part.heart
 * 先頭に ! を付けたものは、ほかの指定に当たっていても効果を受ける(〈血脈Ⅱ③：妖精の一族〉「選択したアウトフィットは…効果を
 * 受けている間も、使用効果を適用できる」＝!id.<選んだアイテム>)。
 * どれも、うしろに [条件] を付けると、当てはまる間だけになる(キーの [ ] と同じ書き方。〈黄昏の君〉の効果を受けている間は
 * 弱点を無視する＝cat.cyberware[effect.lord_of_twilight==0])。
 * キャラクター本人に付いた効果も読む(デビルメイクライで付けた効果＝bloodline_*。常時の《血脈》の効果もそのシーンの間は受けない)。
 * 止めてある効果・準備していないアウトフィットの効果は数えない。
 * @param {?Actor} actor
 * @returns {Set<string>}
 */
export function ignoredItemKeysOf(actor, scope = SYSTEM_ID) {
  const keys = new Set();
  const conditional = [];
  const read = (e, holder) => {
    const raw = e?.flags?.[scope]?.ignoredItemEffects;
    if (!raw || e.disabled === true || e.active === false || isEnchantment(e)) return;
    if (holder && (!effectAutoApplies(e, scope) || !outfitEffectsAvailable(holder))) return;
    for (const entry of String(raw).split(",").map(t => t.trim()).filter(Boolean)) {
      const [, key, text] = entry.match(/^([^[\]]*)\[(.*)\]$/) ?? [];
      if (key) conditional.push({ key: key.trim(), text, bearer: holder ?? actor });
      else keys.add(entry);
    }
  };
  for (const item of (actor?.items ?? [])) for (const e of (item.effects ?? [])) read(e, item);
  for (const e of (actor?.effects ?? [])) read(e, null);
  // 「受けている効果」の条件は、効果を受けないアイテムのものを除いて数える(＝この関数を呼ぶ)。条件を読んでいる間は、
  // 条件の無いものだけで答える
  if (conditional.length && !readingIgnoredItems.has(actor)) {
    readingIgnoredItems.add(actor);
    try {
      for (const { key, text, bearer } of conditional) if (conditionTextMet(text, { bearer }, null)) keys.add(key);
    } finally { readingIgnoredItems.delete(actor); }
  }
  return keys;
}
const readingIgnoredItems = new WeakSet();

/**
 * 効果の出どころのアイテムが、受けているキャラクターの「効果を受けないアイテム」({@link ignoredItemKeysOf})に当たるか。
 * 出どころは、用途で付けた効果なら付けた元のアイテム(〈血脈④：鬼の一族（魔性）〉「制御判定を成功にするアウトフィットの
 * 効果も無効となる」＝使って付けたスタミナシードの効果)、ほかは効果を持つアイテム。
 */
function effectSourceIsIgnored(effect, bearer, scope) {
  const onActor = bearer?.documentName === "Actor";
  const grantedFrom = effect?.flags?.[scope]?.grantedFrom;
  const actor = onActor ? bearer : bearer?.parent;
  if (!actor || (onActor && !grantedFrom)) return false;
  const entries = ignoredItemKeysOf(actor, scope);
  if (!entries.size) return false;
  const source = grantedFrom ? grantSourceItem(actor, grantedFrom) : bearer;
  if (!source) return false;
  const key = source.system?.identificationKey;
  const hits = p => (p.includes(".") ? outfitMatchesFilterText(source, p) : !!key && keyMatches(p, key));
  if ([...entries].some(p => p.startsWith("!") && hits(p.slice(1)))) return false;
  return [...entries].some(p => !p.startsWith("!") && hits(p));
}

/**
 * アウトフィット由来のパッシブ通常AEは、準備済みまたは準備不要の場合だけ有効。
 * 受けているキャラクターが効果を受けないアイテムの効果(使って付けたものも)も無効。
 */
export function normalEffectSourceIsAvailable(effect, bearer, scope = SYSTEM_ID) {
  if (!deepeningEffectAllowed(effect, bearer)) return false;
  if (isEnchantment(effect)) return true;
  if (effectSourceIsIgnored(effect, bearer, scope)) return false;
  if (!isOutfitItem(bearer)) return true;
  const f = effect?.flags?.[scope] ?? {};
  if (f.transferredFrom !== undefined || f.grantedFrom !== undefined || f.grantInstanceId) return true;
  return outfitEffectsAvailable(bearer);
}

/**
 * 効果の「指定技能への応じ方を足す」(flags.skillStandIn = {kinds, skill, as})を集める。
 * 判定の種類が kinds のどれかの判定で、指定技能 skill を求められたとき、技能 as で応じられる
 * (ミステリアスNo.1「変装のための〈隠密〉判定を〈電脳〉で行なえる」＝{kinds:["identityHide"], skill:"stealth", as:"cybertech"})。
 * 集める効果は判定の修正と同じ(準備していないアウトフィットの効果・無効の効果は入らない)。
 * @param {?Actor} actor
 * @returns {Array<{kinds:string[], skill:string, as:string, name:string}>}
 */
export function gatherSkillStandIns(actor, scope = SYSTEM_ID) {
  const out = [];
  const read = (e) => {
    if (!e || e.disabled === true || e.active === false) return;
    const d = e.flags?.[scope]?.skillStandIn;
    if (!d?.skill || !d?.as) return;
    // 設定画面の選択は1つ(文字列)。辞典のデータは配列でもよい
    out.push({ kinds: [].concat(d.kinds ?? []).filter(Boolean), skill: d.skill, as: d.as, name: e.name ?? "" });
  };
  for (const e of (actor?.effects ?? [])) if (!isEnchantment(e)) read(e);
  for (const item of (actor?.items ?? [])) {
    for (const e of (item.effects ?? [])) {
      if (isEnchantment(e) || e.flags?.[scope]?.applyToParent === true) continue;
      if (!effectAutoApplies(e, scope) || !normalEffectSourceIsAvailable(e, item, scope)) continue;
      read(e);
    }
  }
  return out;
}

export function collectActorEffectBuffs(actor, scope = SYSTEM_ID) {
  const out = [];
  const push = (e, bearer, changes = e.changes) => out.push({
    // 重複しない群(flags.stackGroup)は、群をひとつの効果として扱う(クロームアイとノクトナチュラルは重複しない)
    identity:  e.flags?.[scope]?.stackGroup ? `group:${e.flags[scope].stackGroup}` : (e.flags?.[scope]?.effectId || e.id),
    instance: e.uuid ?? `${bearer?.uuid ?? bearer?.id ?? "actor"}:${e.id}`,
    name:      e.name,
    stackable: e.flags?.[scope]?.stackable === true,
    active:    e.active,
    changes,
    bearer, // 式の @item.self / @item.parent は実際に効果を持つドキュメントを参照する
    grantedFrom: e.flags?.[scope]?.grantedFrom ?? "", // 用途で付けたコピーの元の効果(条件 weapon.origin)
    flags: e.flags, // 効果の印(制御判定の自動成功のたびに受ける BS＝autoSuccessStatus など)
    stackMax: e.flags?.[scope]?.stackMax ?? "", // 重ねたときの上限(同じ効果の合計の大きさ)
  });
  const { appearing = [], teams = [], stageOwner = null } = actor ? sceneFacts() : {};
  const isIn = (who) => appearing.some(a => a === who || (a?.id && a.id === who?.id));
  const present = isIn(actor);
  for (const e of (actor?.effects ?? [])) if (!isEnchantment(e) && normalEffectSourceIsAvailable(e, actor, scope)) push(e, actor);
  for (const item of (actor?.items ?? [])) {
    for (const e of (item.effects ?? [])) {
      if (isEnchantment(e)) continue;
      // 準備先への付与はアイテム間で完結する。元効果を判定・ダメージ等へ混ぜない。
      if (e.flags?.[scope]?.applyToParent === true) continue;
      if (!effectAutoApplies(e, scope)) continue; // ペイロードは自動収集しない
      if (!normalEffectSourceIsAvailable(e, item, scope)) continue;
      // 舞台の住宅施設の「登場しているキャラクターが行なう…」(ライブラリ)は、持ち主にも、登場している間だけ働く
      const placeRows = !present && e.flags?.[scope]?.sharedToScene;
      push(e, item, placeRows ? (e.changes ?? []).filter(c => !requiresStage(c, ["self", "parent"])) : e.changes);
    }
  }
  // 「そのシーンに登場している他のキャラクターにも適用する」効果(flags.sharedToScene。〈秘密基地〉・トロフィー):
  // 自分が登場していれば、同じシーンに登場している他のキャラクターのアイテムの効果も集める("team"＝チームを組んでいる
  // キャラクターだけ。スタジアム)。登場していなければ、これから行なう登場判定に働く行だけを集める(エルヴィス
  // 「あなたが登場してるシーンへの他のキャラクターの登場判定」)。条件と式は持ち主のもの(bearer＝持ち主のアイテム)で読む。
  // 舞台の住宅施設の持ち主は、登場していなくても、舞台の条件(scene.stage.*)の行だけを集める(ライブラリ「準備した住宅施設が
  // 舞台の場合、登場しているキャラクターが行なう情報収集判定」は、持ち主が登場しているかを問わない)
  for (const other of (stageOwner && !isIn(stageOwner) ? [...appearing, stageOwner] : appearing)) {
    if (!other || other === actor || (other.id && other.id === actor?.id)) continue;
    const otherIn = isIn(other), whole = present && otherIn;
    const teamed = teams.some(t => [actor.id, other.id].every(id => t?.memberActorIds?.includes(id)));
    for (const item of (other.items ?? [])) {
      for (const e of (item.effects ?? [])) {
        const shared = e.flags?.[scope]?.sharedToScene;
        if (!shared || (shared === "team" && !teamed) || isEnchantment(e)) continue;
        if (e.flags?.[scope]?.applyToParent === true || !effectAutoApplies(e, scope)) continue;
        if (!normalEffectSourceIsAvailable(e, item, scope)) continue;
        const changes = whole ? e.changes
          : (e.changes ?? []).filter(c => (present || appliesToAppearanceCheck(c)) && (otherIn || requiresStage(c)));
        if (whole || changes.length) push(e, item, changes);
      }
    }
  }
  return out;
}

/** 解析済みのキーの条件が、test に合うことを「そうである」(==1・>=1)と求めているか */
function requiresFact(parsed, test) {
  return !!parsed?.conditions?.some(({ path, op, value }) => test(path) && ["==", ">="].includes(op) && value === 1);
}

/** 登場判定だけに働く行か(登場判定の修正のキー check.<技能>.appearance か、条件 kind.appearance==1) */
function appliesToAppearanceCheck(change) {
  const p = parseEffectTargetKey(change?.key);
  return p?.scope === "specialCheck" && p.kind === "appearance" || requiresFact(p, path => path === "kind.appearance");
}

/** シーンの舞台が決まった住宅施設であることを求める行か(条件 scene.stage.<見方>==1。views を渡すと、その見方だけ) */
function requiresStage(change, views = null) {
  return requiresFact(parseEffectTargetKey(change?.key), path => {
    const [head, name, view] = path.split(".");
    return head === "scene" && name === "stage" && (!views || views.includes(view));
  });
}

/**
 * 素のキーのうち、アイテム自身の欄ではなくキャラクターの値を指すもの。用途で付ける1カットの上書きで
 * 【CSカレント】そのものを変える(キャラクターに付いた効果として適用パスが着地させる)。
 * アイテムにこの名前の欄は無い(アイテムの CS は combatSpeedMod)。
 */
export const ACTOR_FIELD_SELF_PATHS = Object.freeze(new Set(["combatSpeed.current"]));

/** 効果が乗るアイテム自身を変えるキーの種類(素のパラメータ・部位の追加・名前・括弧内の値への切り替え) */
export const ITEM_SELF_SCOPES = Object.freeze(["self", "partAdd", "itemName", "bracket"]);

/** 解析済みのキーが、キャラクターの値を指す素のキー({@link ACTOR_FIELD_SELF_PATHS})か */
export function isActorFieldSelfKey(parsed) {
  return parsed?.scope === "self" && ACTOR_FIELD_SELF_PATHS.has(parsed.path);
}

/**
 * 使用時付与のペイロードの着地種別を changes から導く。
 * アイテム狙いキー(素の system.<パス>/分類/識別キー)が1つでもあれば**アイテム着地**で、
 * アクター向けの変更は落ちる(混在は非対応)。それ以外は**アクター着地**。
 * 自分に付ける効果(代償効果)の分類・識別キーの行は、自分の持ち物のうち当てはまるものすべてに効くので、
 * アクターへ着地させる(付いた効果から、当てはまるアイテムへ写る。ゾーンキャッスル・ターボユニット)。
 * @param {Array<object>} changes AE の changes
 * @param {?Iterable<object>} [items] 付ける先のアイテム
 * @param {{self?:boolean}} [options] self=使った人が自分に付ける効果
 * @returns {"item"|"actor"}
 */
export function analyzeGrantLanding(changes, items = null, { self = false } = {}) {
  for (const c of (changes ?? [])) {
    const p = parseEffectTargetKey(c?.key);
    if (!p) continue;
    // 素のパラメータキー=「乗っているアイテム自身」。付与では付与先を選ばせる。
    // 【CSカレント】のキーはキャラクターへ着地する
    if (p.scope === "bracket" || (p.scope === "self" && !isActorFieldSelfKey(p))) return "item";
    if (!self && (p.scope === "skill" || p.scope === "category") && grantTargetsOutfit(p, items)) return "item";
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
 * - 識別キー/分類(疑似分類含む)の変更があればそれで絞る(全変更と、その条件に合致するアイテムのみ)
 * - 素のパラメータキーだけなら既定は**全アウトフィット**。対象パラメータ(括弧内の値への切り替えなら、その括弧内の値)を
 *   持たないアイテムは除く
 * @param {Iterable<Item>} items 付与先アクターの所持アイテム
 * @param {Array<object>} changes ペイロードの changes
 * @param {{sourceItem?:?object, usedIds?:string[]}} [context] 効果を持つアイテム・攻撃に使った武器(キーの条件)
 * @returns {Item[]}
 */
export function itemGrantCandidates(items, changes, context = {}) {
  const selectors = [];
  const paramHeads = [];
  const brackets = [];
  for (const c of (changes ?? [])) {
    const p = parseEffectTargetKey(c?.key);
    if (!p) continue;
    if (p.scope === "skill" || p.scope === "category") selectors.push(p);
    else if (p.scope === "self") paramHeads.push(p.path.split(".")[0]);
    else if (p.scope === "bracket") brackets.push(p.selector);
  }
  if (!selectors.length && !paramHeads.length && !brackets.length) return [];
  const out = [];
  for (const item of (items ?? [])) {
    if (selectors.length) {
      if (!selectors.every(p => itemChangeTargets(p, item) && itemMeetsLandingConditions(item, p.conditions, context))) continue;
    } else if (!OUTFIT_TYPES.has(item.type)) continue;
    if (!paramHeads.every(head => item.system?.[head] !== undefined)) continue;
    if (!brackets.every(param => bracketRowOf(item.system, param))) continue;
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
    if (!p || ![...ITEM_SELF_SCOPES, "skill", "category"].includes(p.scope)) continue;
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
  if (Object.hasOwn(SHIKI_KEYS, work)) return { scope: "shiki", selector: work.slice(13), conditions };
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
    // controlCheck.autoSuccess.<能力値>: その能力値の制御判定に自動成功する(ブラックシープ・スタミナシード・ギガントバトル)
    // controlCheck.autoFail.<能力値>: その能力値の制御判定に自動的に失敗する(クロックアッパー・〈乱気〉)
    if (isControl && x === "autoFail") {
      return segs.length === 3 && ABILITY_NAMES.includes(segs[2]) ? { scope: "controlAutoFail", ability: segs[2], conditions } : null;
    }
    if (isControl && x === "autoSuccess") {
      return segs.length === 3 && ABILITY_NAMES.includes(segs[2]) ? { scope: "controlAutoSuccess", ability: segs[2], conditions } : null;
    }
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
    // 判定の目標値への修正: check.targetValue(大盛り・特盛り)。判定ダイアログを開くときに、目標値の決まった
    // 判定の目標値へ足す(条件で判定の種類・買うものを絞る)。※"targetValue" は予約語(識別キーとしては使えない)
    if (x === "targetValue" && segs.length === 2) {
      return { scope: "checkTargetValue", conditions };
    }
    // この効果を持つキャラクターの判定へのリアクションの達成値への修正: check.reactionAgainst(メンタリスト)。
    // 条件はリアクションの文脈で読む(combined＝リアクションに組み合わせた技能)。※"reactionAgainst" は予約語
    if (x === "reactionAgainst" && segs.length === 2) {
      return { scope: "reactionAgainst", conditions };
    }
    // カード数字の上書き: check.cardValue＝判定に使用したカードの
    // 数字を A〜K で上書きする(値は選択式・実行時系統=値バフ適用から除外)。
    // 無印「判定」の機構のため制御判定には効かない(判定フロー側でゲート)
    if (x === "cardValue" && segs.length === 2) {
      return { scope: "cardValue", conditions };
    }
    // 白兵武器を使用した物理攻撃とパリーを“生身”としても扱う: check.meleeAsFlesh。組み合わせた1回の判定の上書き
    // (〈纏気〉＝@override.check.meleeAsFlesh)にだけ書く。条件 weapon.flesh・parry.flesh が読む
    if (x === "meleeAsFlesh" && segs.length === 2) {
      return { scope: "meleeAsFlesh", conditions };
    }
    // ヴィークルを武器とした物理攻撃を行なう: check.vehicleAsWeapon。これも、組み合わせた1回の攻撃の上書き
    // (〈ライドファイト〉＝@override.check.vehicleAsWeapon)にだけ書く。使用武器を決める所(attack-weapons.mjs)が読む
    if (x === "vehicleAsWeapon" && segs.length === 2) {
      return { scope: "vehicleAsWeapon", conditions };
    }
    // 対決不可にする: check.unopposable(値不要)。この判定・攻撃の対決欄に「不可」を足す(〈ジェノサイドモード〉・〈バックドア〉)
    if (x === "unopposable" && segs.length === 2) {
      return { scope: "unopposable", conditions };
    }
    // スート変更マーカー: check.suitChange＝値不要のマーカーキー。
    // 「判定で使用できないスートのカードを使用可能なスートに変更できる」効果の AE 付与形
    // (用途の適用効果で対象へ付与=他者バフ)。判定バフと同じ実行時系統=値バフ適用からは除外。
    // 無印「判定」の機構のため制御判定には効かない(判定フロー側でゲート)
    // check.suitChange.control＝制御判定でだけスートを変えられる(奇跡の生還「制御判定のカードのスートを変更」)
    if (x === "suitChange") {
      return segs[2] && segs[2] !== "control" ? null : { scope: "suitChange", conditions, control: segs[2] === "control" };
    }
    // 判定が成立するスートを足す: check.extraSuit＝値のスート(エクシードジーン「その判定は、選択したスートでも成立」)。
    // 条件はその判定の文脈で見る(style.hiruko＝ヒルコのスタイル技能を組み合わせた判定)
    if (x === "extraSuit") {
      return { scope: "extraSuit", conditions };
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
    // 与えるダメージのチャートが付ける状態を置き換える・足す(攻撃する側の効果)。damage.dealtReplaceTag.<元の状態>=新しい状態 /
    // damage.dealtAddTag.<元の状態>=足す状態(〈洗脳〉＝昏睡・精神崩壊の代わりに支配・〈憑依〉＝抹殺に支配を足す)
    // ダメージチャートの項目を番号で置き換える: damage.replaceEntry.<チャート>.<番号>
    // =自分が受けるダメージ / damage.dealtReplaceEntry.<チャート>.<番号>=この武器を使った攻撃で相手に与えるダメージ。
    // 値=置き換えた後に受ける状態のキー(「,」区切りで複数)
    if ((segs[1] === "replaceEntry" || segs[1] === "dealtReplaceEntry") && segs.length === 4) {
      const number = Number(segs[3]);
      if (!["physical", "mental", "social"].includes(segs[2]) || !Number.isInteger(number) || number < 1 || number > 21) return null;
      return { scope: "chartEntry", side: segs[1] === "replaceEntry" ? "taken" : "dealt", category: segs[2], number, conditions };
    }
    // ダメージの扱いを変える(rules/damage-handling.mjs):
    // - damage.dealtApplyAs.<系統>=<系統>: その系統のダメージを、値の系統のダメージチャートで適用する(黒死の書)
    // - damage.dealtFinal=<数>: 攻撃のダメージをその値に変更する(着色弾)
    // - damage.dealtNoReductionSkill: 攻撃のダメージに［ダメージ軽減技能］を使えない(ノベンバーレイン)
    // - damage.dealtAsCondition.<BS>=<強度>: ダメージの代わりにその BS を与える。強度 @damage は適用する前のダメージ(パルサー)
    // - damage.takenAsOption.<系統>=<系統> / damage.takenChartShiftOption.<系統>: 受けるダメージの系統を変える・
    //   チャートの参照をひとつずらす。ダメージの適用で選び、元のアイテムの使用回数を使う(トランプ・ハピネス)
    const DAMAGE_CATS = ["physical", "mental", "social"];
    if (segs[1] === "dealtApplyAs" || segs[1] === "takenAsOption" || segs[1] === "takenChartShiftOption") {
      if (segs.length !== 3 || !DAMAGE_CATS.includes(segs[2])) return null;
      if (segs[1] === "dealtApplyAs") return { scope: "damageApplyAs", category: segs[2], conditions };
      return { scope: "damageTakenOption", mode: segs[1] === "takenAsOption" ? "category" : "chartShift", category: segs[2], conditions };
    }
    if (segs[1] === "dealtFinal" && segs.length === 2) return { scope: "damageFinal", conditions };
    if (segs[1] === "dealtNoReductionSkill" && segs.length === 2) return { scope: "damageNoReductionSkill", conditions };
    // - damage.dealtNoReduction: 攻撃のダメージを、軽減も減少もできない(防御力・受け値も引かない。〈覚醒者〉・〈スーサイドアタック〉)
    if (segs[1] === "dealtNoReduction" && segs.length === 2) return { scope: "damageNoReduction", conditions };
    // - damage.keepReductionSkill: 自分が使う［ダメージ軽減技能］は、上の2つで無効にされない(〈障壁〉・〈アイアンヒーロー〉)
    if (segs[1] === "keepReductionSkill" && segs.length === 2) return { scope: "damageKeepReductionSkill", conditions };
    // - damage.takenType.<種別>=<種別>: その種別のダメージを受けるとき、値の種別の防御力を使える(〈超硬質ボディ〉「Xではなく
    //   Pとして防御力を使用できる」)
    if (segs[1] === "takenType") return segs.length === 3 && ["S", "P", "I", "X"].includes(segs[2])
      ? { scope: "damageTakenType", damageType: segs[2], conditions } : null;
    // - damage.dealtControlFail: このダメージによる対象の制御判定は自動的に失敗する(〈乱気〉。技能の欄から)
    if (segs[1] === "dealtControlFail" && segs.length === 2) return { scope: "damageControlFail", conditions };
    // damage.dealtAsConditionOption.<状態>=<点数>: 最終ダメージがその点数以上のとき、ダメージの代わりにその状態を与えることを、
    // ダメージの適用で選べる(〈点穴〉「20点以上…代わりに［気絶］させることを選んでもよい」・鳥物「［BS：捕縛］を与えられる」)
    if (segs[1] === "dealtAsCondition" || segs[1] === "dealtAsConditionOption") {
      if (segs.length !== 3) return null;
      return { scope: segs[1] === "dealtAsCondition" ? "damageAsCondition" : "damageAsConditionOption", kind: segs[2], conditions };
    }
    // damage.dealtAsItem=<アイテムの id>: ダメージの代わりに、そのアイテムを使ったのと同じ効果を対象に与える。
    // 値は選ぶ欄のひな形 {choice.<欄>} で入れる(グラスBEE「ダメージの代わりに選択したドラッグを対象に適用する」)
    if (segs[1] === "dealtAsItem" && segs.length === 2) return { scope: "damageAsItem", conditions };
    // dealtReplaceTagOption は、変えるかどうかをダメージの適用で選ぶ(不殺・〈急所外し〉「［気絶］に変更してもよい」)
    const tagMode = { dealtReplaceTag: "replace", dealtReplaceTagOption: "option", dealtAddTag: "add" }[segs[1]];
    if (tagMode && segs.length > 2) return { scope: "damageTag", mode: tagMode, tag: segs.slice(2).join("."), conditions };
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
    // 増やす。効くのは［ダメージ軽減技能］が参加した用途をダメージのカードの「このダメージを修正する技能・アイテムを使う」で使ったときだけで、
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
  // - ignore.damage.<系統>.<番号>: ダメージチャートのその項目だけ(〈ドレッドノート〉「そのダメージを無視できる」)
  // その技能の使用で消費する報酬点への修正(〈調停者〉＝－1・最低1): uses.bountyCost.<識別キー>
  if (segs[0] === "uses" && segs[1] === "bountyCost" && segs.length > 2) {
    return { scope: "bountyCost", selector: segs.slice(2).join("."), conditions };
  }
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
    if (x === "all" && segs.length === 2) return { scope: "ignore", mode: "all", conditions };
    // その判定で回復しようとしている状態だけ(〈獅子心〉「そのバッドステータスの効果が適用されるより前に行なえる」)
    if (x === "recovering" && segs.length === 2) return { scope: "ignore", mode: "recovering", conditions };
    // 判定への修正を受けない: ignore.check.minus(〈不屈の盾〉)・ignore.check.styleSkill(〈ウルトラリラックス〉)・ignore.check.bs(〈悪辣〉)
    if (x === "check") {
      return segs.length === 3 && IGNORED_CHECK_MODS.includes(segs[2])
        ? { scope: "ignoreCheckMods", selector: segs[2], conditions } : null;
    }
    if (x === "bs") {
      return segs.length > 2
        ? { scope: "ignore", mode: "kind", kind: segs.slice(2).join("."), conditions }
        : { scope: "ignore", mode: "group", group: "bs", conditions };
    }
    if (x === "damage") {
      const [, , cat = null, entry = null] = segs;
      if (segs.length > 4 || (cat !== null && !DAMAGE_CATEGORIES.includes(cat))) return null;
      if (entry !== null && !/^([1-9]|1\d|2[01])$/.test(entry)) return null;
      return { scope: "ignore", mode: "damage", category: cat, ...(entry !== null ? { entry: Number(entry) } : {}), conditions };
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
  // ほかの技能の効果に連動して付ける(rules/linked-grants.mjs。一覧 B-13)。判定の結果のカードの効果の欄に行を足す:
  // - grant.with.<BS>[.onDamage]=<強度>: この判定で付ける効果に、その BS を足す(ヘビィアクセル01・〈空ろなる中心Ⅱ〉・メイクバディ)
  // - grant.withItem.<self|target>[.onDamage]=<アイテムの id>: そのアイテムを使ったのと同じ効果を、自分か対象に足す(〈宴の味〉)
  // .onDamage を付けると、攻撃ではダメージのカードの効果の欄に足す(付けないと攻撃のカード)
  // usageRange.stepUpTo.<上限の射程>=<延ばす段階>: 判定・攻撃の射程を延ばす(〈念動手〉〈狙撃体勢〉プロジェクトボール)
  if (ns === "usageRange" && after[0] === "stepUpTo") {
    const max = after[1];
    return after.length === 2 && ["close", "short", "middle", "long", "superLong"].includes(max) ? { scope: "usageRangeStep", max, conditions } : null;
  }
  // npcAcquire.heads=<足す数>: 取得したトループ・エニグマの人数・エニグマポイントに足す(幽鬼の灯火)
  if (ns === "npcAcquire" && after[0] === "heads" && after.length === 1) return { scope: "npcAcquireHeads", conditions };
  if (ns === "grant" && (after[0] === "with" || after[0] === "withItem")) {
    const onDamage = after[after.length - 1] === "onDamage";
    const body = onDamage ? after.slice(1, -1) : after.slice(1);
    if (body.length !== 1) return null;
    if (after[0] === "with") return { scope: "grantWith", kind: body[0], onDamage, conditions };
    if (!["self", "target"].includes(body[0])) return null;
    return { scope: "grantWithItem", side: body[0], onDamage, conditions };
  }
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
    // (設定欄=素値 baseAttack.damageType は不変)。値が式かどうかの判別は parseEffectChangeTarget で行う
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
    // 括弧内の値への切り替え: system.bracket.<項目>(攻：S+2（6）)。値はオン／オフか、0以外でオンになる式。
    // 効果が乗っているアイテム自身の項目を、「括弧内の値」の欄の値にする(rules/bracket-values.mjs)
    case "bracket":
      return after.length === 1 && isSwitchableBracket(after[0]) ? { scope: "bracket", selector: after[0], path: `bracket.${after[0]}`, conditions } : null;
    // “生身”の受け値への加算: system.fleshGuard。生身のパリーの受け値に足す(バンブーボーン)。
    // 素のキー system.guard.value は効果が乗るアイテム自身の受け値なので、別の名前にする
    case "fleshGuard":
      return after.length === 0 ? { scope: "fleshGuard", conditions } : null;
    // 攻撃の目標値になる対象の制御値への修正: system.opposingControl。リアクションしない対象の
    // 制御値に足す(最低0)。攻撃する側の効果から読む(ヴォーパル)
    // 式の値に足す: system.formula.<式の値>(card・abilities.life.value など)。式を評価するときに、評価データの
    // その値に足す。条件 formula.styleSkill(今評価している式がスタイル技能のもの)と判定の条件で絞る(ロックンロール・アームドスカル)
    case "formula":
      return after.length >= 1 ? { scope: "formulaValue", selector: after.join("."), conditions } : null;
    case "opposingControl":
      return after.length === 0 ? { scope: "opposingControl", conditions } : null;
    // 攻撃を受けるときの自分の制御値への修正: system.controlAgainst.<系統>。リアクションしない(制御値で
    // 受ける)ときと、対決欄の無い攻撃の目標値になる制御値に足す。攻撃される側の効果から読む(護部)
    case "controlAgainst":
      // identityDetect: 正体を看破する判定の対象になったとき、目標値になる自分の制御値(スタイル偽装技能・ミメティック)
      // all: 判定の対象になったとき、いつでも(〈継承式〉・ブラックリボルバー)
      return after.length === 1 && (DAMAGE_CATEGORIES.includes(after[0]) || ["identityDetect", "all"].includes(after[0]))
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
      if (path === "handMaxSizeMod" || path === "handMaxSizeOverride") return null;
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
  if (param === "opposingDodgeMod") return "opposingDodgeModTotal";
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
    levelTotal: "level", FAValueTotal: "FAValue", maxLevelTotal: "maxLevel",
    appearanceTargetTotal: "appearanceTarget",
    cyberSecurityTotal: "cyberSecurity", analogSecurityTotal: "analogSecurity",
    // 使用回数の最大値: 素値は式を受ける StringField のため、AE は実効値へ着地する
    "uses.maxTotal": "uses.max",
    "ammo.maxTotal": "ammo.max",
  };
  if (bareTotals[p]) p = bareTotals[p];
  // 使用回数の期間(文字列)の上書き: 実効の期間へ着地する(設定の期間は変えない)
  if (p === "uses.type" || p === "uses.typeTotal") return "uses.typeTotal";
  // 技能の「対象」「射程」の上書き(〈覚悟の灯Ⅱ〉「〈覚悟の灯〉を「対象：単体※」「射程：至近」に変更する」)
  if (p === "target" || p === "targetTotal") return "targetTotal";
  if (p === "range" || p === "rangeTotal") return "rangeTotal";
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
    // スタイル技能の「上限」(素の値は文字の欄。数にした実効値へ。rules/skill-level-cap.mjs)
    maxLevel: "maxLevelTotal",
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

/** 生身の攻撃力に @skill などを使う式は、参照先が揃う派生値の計算時に扱う。数値は標準処理に任せる。 */
export function parseEffectChangeTarget(change) {
  if (change?.key === "system.baseAttack.value" && typeof change.value === "string" && change.value.includes("@")) {
    return { scope: "baseAttackFormula", conditions: [] };
  }
  return parseEffectTargetKey(change?.key);
}
