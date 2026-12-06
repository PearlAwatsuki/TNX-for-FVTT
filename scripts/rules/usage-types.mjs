/**
 * @fileoverview 用途タイプ(行動種別)の正本レジストリ(2026-07-17 ユーザー確定・Foundry 非依存)。
 * 正本: Check_Rules.md「用途タイプ」行動種別への再編。
 *
 * タイプ＝行動種別。「技能クリック以外の場所から起動し、可能な技能を識別する必要がある
 * 行動」だけをタイプにする(リアクション・治療・カバー・移動・離脱など)。判定要求の延長
 * (情報収集・登場判定=可能技能が毎回明示される)はタイプにしない。NPC取得は 2026-12-06 に
 * タイプへ戻した(判定カード1枚で終わらない行動)。旧 check/declaration の2タイプ+damageCategory 等のフラグ構成からの
 * 移行は usage.mjs の migrateData が行う。
 *
 * kind:
 * - generic:  判定/宣言(汎用)
 * - attack:   攻撃(attackCategory=系統。対決判定カードに攻撃項目を出す)
 * - reaction: リアクションの設定。手段・技能資格は action-qualifications.mjs で独立管理
 * - action:   その他の行動(移動・離脱・治療・改造・カバー・NPC取得)
 */

import { OUTFIT_ITEM_TYPES } from "../data/helpers.mjs";

/** タイプキー → 定義。キーは保存値(migrateData・シート・起動ディスパッチの正本)。 */
export const USAGE_TYPE_DEFS = Object.freeze({
    check:               { label: "判定",                     kind: "generic" },
    declaration:         { label: "宣言",                     kind: "generic" },
    physicalAttack:      { label: "物理攻撃",                 kind: "attack", attackCategory: "physical" },
    mentalAttack:        { label: "精神攻撃",                 kind: "attack", attackCategory: "mental" },
    socialAttack:        { label: "社会攻撃",                 kind: "attack", attackCategory: "social" },
    reaction:            { label: "リアクション",             kind: "reaction" },
    move:                { label: "移動",                     kind: "action", usesVehicle: true },
    escape:              { label: "離脱",                     kind: "action" },
    treatment:           { label: "治療",                     kind: "action", selectableForm: true },
    repair:              { label: "修理",                     kind: "action" },
    modification:        { label: "改造",                     kind: "action" },
    // 購入(16-3・2026-08-31 ユーザー裁定): 物理攻撃と同じく「デフォルトで使用する技能が
    // 決まっている」性格のため、指定技能方式でなくタイプとして持つ。〈信用〉の購入判定も、
    // 購入判定を行う効果のスタイル技能も、同型の購入用途で表現する。起動＝辞典ブラウザの
    // 購入ボタン(purchase-flow)、またはアイテムロール(選択モードのブラウザ=アウトフィットのみ
    // を開いて対象選択→同じ判定へ合流・16-3 追補)
    purchase:            { label: "購入",                     kind: "action" },
    covering:            { label: "カバー",                   kind: "action" },
    // NPC取得(2026-12-06 ユーザー合意で再分離=07-13 のフラグ化・07-17「タイプにしない」を改める。
    // 基準「判定カード1枚で終わらないものは別の用途」)。トループ取得技能のトループ・エニグマ・分身と、
    // アウトフィットのエキストラを扱う(名前が「トループ取得」でないのはエキストラを含むため)。
    // 実行形式は executionForm に持つ: アウトフィットは取得類型で決まり(エキストラ=宣言)、
    // 技能・組み合わせは判定だけ(取得先はトループ取得技能から導く=usage-skill-sync)
    npcAcquire:          { label: "NPC取得",                  kind: "action", selectableForm: true },
    // 神業専用(フェーズ17-2・2026-09-03 ユーザー提案「神業アイテムにしか表示されず、神業アイテムでは
    // これ以外表示されない用途」)。神業は判定を行わないため実行形式はすべて宣言(executionFormOf)。
    // 宣言=神業カード＋適用効果 / 即死=終端状態か任意ダメージ / 防御=打ち消し・防ぐ・回避・受けた後に
    // 消す(動作は用途の設定) / 社会戦=任意の社会ダメージと治癒 / 破壊=アウトフィット・トループ。
    // メカニクスは既存を流用し、タイプは「その用途で何が設定できるか」を決める。
    // 他の神業になる神業(《万能道具》《神意》《半身》《突然変異》)は用途でなくアイテム側の機能(17-5)
    miracleDeclaration:  { label: "宣言",                     kind: "miracle" },
    miracleKill:         { label: "即死",                     kind: "miracle" },
    miracleDefence:      { label: "防御",                     kind: "miracle" },
    miracleSocial:       { label: "社会戦",                   kind: "miracle" },
    miracleDestroy:      { label: "破壊",                     kind: "miracle" },
});

/** 神業専用タイプか(親が神業のときだけ作成でき、神業以外には出さない)。 */
export function isMiracleType(type) {
    return USAGE_TYPE_DEFS[type]?.kind === "miracle";
}

/**
 * 神業の器(神業専用の5種だけを出す)として扱う親か。神業アイテム本体に加え、**独自効果型の
 * 神業書き換え技能**——その用途は技能自身の使い方ではなく、書き換えた神業の効果そのものになる。
 * @param {string} parentType 親アイテムの type
 * @param {{miracleOwnEffect?: boolean}} [opts] miracleOwnEffect=独自効果型の書き換え技能
 * @returns {boolean}
 */
function isMiracleUsageHost(parentType, { miracleOwnEffect = false } = {}) {
    return parentType === "miracle" || miracleOwnEffect === true;
}

/**
 * 親アイテムの型に応じた、用途作成ダイアログに出すタイプ→ラベル。
 * 神業なら神業専用の5種だけ、それ以外は神業専用を除いた既存タイプ(2026-09-03 ユーザー提案)。
 * @param {string} parentType 親アイテムの type
 * @param {{miracleOwnEffect?: boolean}} [opts] 独自効果型の神業書き換え技能は神業と同じ5種
 * @returns {Record<string, string>}
 */
export function usageTypeLabelsFor(parentType, opts = {}) {
    const wantMiracle = isMiracleUsageHost(parentType, opts);
    return Object.fromEntries(Object.entries(USAGE_TYPE_DEFS)
        .filter(([, d]) => (d.kind === "miracle") === wantMiracle)
        .map(([k, d]) => [k, d.label]));
}

/** 新規用途の既定タイプ: 神業(と独自効果型の書き換え技能)は「宣言」、それ以外は「判定」。 */
export function defaultUsageTypeFor(parentType, opts = {}) {
    return isMiracleUsageHost(parentType, opts) ? "miracleDeclaration" : "check";
}

/** タイプキー → 表示ラベル(用途作成ダイアログ・用途一覧・シートのタグ表示)。 */
export const USAGE_TYPE_LABELS = Object.freeze(
    Object.fromEntries(Object.entries(USAGE_TYPE_DEFS).map(([k, d]) => [k, d.label]))
);

/** 攻撃タイプか。 */
export function isAttackType(type) {
    return USAGE_TYPE_DEFS[type]?.kind === "attack";
}

/** 攻撃タイプの系統("physical"|"mental"|"social")。攻撃タイプ以外は ""。 */
export function attackCategoryOf(type) {
    return USAGE_TYPE_DEFS[type]?.attackCategory ?? "";
}

/** リアクションタイプか(対決欄の手段行と 1:1)。 */
export function isReactionType(type) {
    return USAGE_TYPE_DEFS[type]?.kind === "reaction";
}

/** 使用ヴィークルを要するタイプか(移動/リアクション（移動妨害）・準備済みヴィークルが無ければ判定不可)。 */
export function usesVehicle(type) {
    return USAGE_TYPE_DEFS[type]?.usesVehicle === true;
}

/**
 * NPC取得の用途を作るときの既定値。アウトフィットは取得先を用途に持つ(既定はエキストラ=宣言)。
 * 技能・組み合わせは取得先を参加したトループ取得技能から導き、判定で行う。
 * @param {string} parentType 親の type(アクターの組み合わせはアクターの type)
 * @returns {{executionForm: string, acquireMode?: string}}
 */
export function npcAcquireUsageDefaults(parentType) {
    return OUTFIT_ITEM_TYPES.has(parentType)
        ? { acquireMode: "extra", executionForm: "declaration" }
        : { executionForm: "check" };
}

/**
 * 用途の実行形式("check"=判定 / "declaration"=宣言)。
 * 宣言タイプ=宣言。治療タイプは用途の設定(executionForm)で判定/宣言を選ぶ
 * (「1つのタイプで両形式をカバーする」2026-07-17 ユーザー裁定)。NPC取得も executionForm に持つ
 * (アウトフィットの取得類型で決まる=npcAcquireUsageDefaults・用途シートの保存)。他は全て判定。
 * @param {{type?: string, executionForm?: string}} usage
 * @returns {"check"|"declaration"}
 */
export function executionFormOf(usage) {
    const type = usage?.type;
    if (type === "declaration") return "declaration";
    if (isMiracleType(type)) return "declaration";   // 神業は判定を行わない(17-2)
    if (USAGE_TYPE_DEFS[type]?.selectableForm) {
        return usage?.executionForm === "declaration" ? "declaration" : "check";
    }
    return "check";
}

/**
 * タイプの系統既定の対決行(作成時・自動入力で敷く。全て enum 値=技能名・辞典キーのハードコード無し)。
 * 物理攻撃→ドッジ+パリー / 精神攻撃→リアクション（精神攻撃） / 社会攻撃→リアクション（社会攻撃） /
 * 移動→リアクション（移動妨害） / 離脱→リアクション（離脱妨害）(2026-07-17 ユーザー確定)。
 * リアクション系→「なし」(2026-07-18 ユーザー裁定: リアクション用途でも対決「なし」で設定自体は
 * される=対決欄は全タイプが持つ。旧「リアクション等は対決欄を持たない」は Code の過大一般化で撤回)。
 * @param {string} type
 * @returns {Array<{value: string, name: string, skillDict: string, skillGroup: string, skillSub: string}>}
 */
export function defaultConfrontationForType(type) {
    const values = {
        physicalAttack: ["dodge", "parry"],
        mentalAttack:   ["mentalReaction"],
        socialAttack:   ["socialReaction"],
        move:           ["moveBlockReaction"],
        escape:         ["escapeBlockReaction"],
    }[type] ?? (isReactionType(type) ? ["none"] : []);
    return values.map(v => ({ value: v, name: "", skillDict: "", skillGroup: "", skillSub: "" }));
}

/**
 * 用途の実効ベース技能 id の唯一の解決関数(2026-07-18 集約)。散在していた
 * `usage.baseSkillRef?.itemId || item.id` の重複を一本化する。
 * アクション技能は常に自身がベース。非アクションは baseSkillRef があればそれ、無ければ親自身。
 * ベースは用途設定確定時に永続化されるため通常は baseSkillRef が埋まっている——この関数は
 * 未永続の瞬間(作成直後など)の最終フォールバックとして親自身を返す安全網。
 * @param {{baseSkillRef?: {itemId?: string}}} usage
 * @param {{id: string, system?: {isAction?: boolean}}} item 用途の親アイテム
 * @returns {string}
 */
export function effectiveBaseSkillId(usage, item) {
    // アクター内用途(技能の組み合わせ・2026-11-29): 親のアクターは技能ではないので、ベースは設定した技能だけ
    if (item?.documentName === "Actor") return usage?.baseSkillRef?.itemId || "";
    if (item?.system?.isAction === true) return item.id;
    if (usage?.baseSkillCleared && !usage?.baseSkillRef?.itemId) return "";
    return usage?.baseSkillRef?.itemId || item?.id || "";
}

/**
 * 用途の実効表示名: 名前が空なら「タイプ名（親アイテム名）」(2026-07-17 ユーザー確定・
 * 用途シートの placeholder と同形。例:「判定（ペネトレイト）」)。一覧・タイトル・戦闘タブ・
 * カード・通知の全表示箇所でこの一形式に統一する(親名のみの旧形式は同名行が並ぶと判別不能)。
 * @param {{name?: string, type?: string}} usage
 * @param {string} parentName 親アイテム名
 * @returns {string}
 */
export function usageDisplayName(usage, parentName) {
    const name = (usage?.name ?? "").trim();
    if (name) return name;
    const label = USAGE_TYPE_LABELS[usage?.type] ?? usage?.type ?? "";
    if (!label) return parentName || "";
    if (!parentName) return label;
    return `${label}（${parentName}）`;
}
