/**
 * @fileoverview 判定の種類。「正体を看破する判定」「住宅オプションを解除する判定」のように、辞典の効果が判定の種類で
 * 修正を絞るときに使う。種類は修正の行の条件 `kind.<種類>` で読む(フーダニット＝
 * `system.check.stealth[kind.identityHide==1]`)。
 *
 * 登場判定・情報収集判定・購入判定は、それぞれの入口(登場の画面・情報収集の画面・購入ボタンと購入の用途)が
 * 種類を決める。そのほかの種類は、判定ダイアログでプレイヤーが選ぶ。
 */
import { applyChangeOps } from "./ae-change-types.mjs";

/** 判定の種類と表示名 */
export const CHECK_KINDS = Object.freeze({
    appearance:           "登場判定",
    information:          "情報収集判定",
    purchase:             "購入判定",
    identityDetect:       "正体・変装を看破する判定",
    identityHide:         "正体を隠す・変装する判定",
    concealedDetect:      "隠匿しているものを見つける判定",
    housingOptionDisable: "住宅オプションを解除する判定",
    fortune:              "運命を占う判定",
    // 辞典の効果が場面で修正を絞るもの(サーチルーペ・マントレーサー・シーフズツール・Kアラート・ジャングルスキン ほか)
    personSearch:           "人を探す・人の情報を得る判定",
    objectSearch:           "物を探す判定",
    housingSecurityDisable: "住宅のセキュリティを解除する判定",
    securityDisable:        "住宅以外のセキュリティを解除する判定",
    intrusion:              "建物・施設に侵入する判定",
    dangerSense:            "危険を察知する判定",
    hideSelf:               "姿を隠す判定",
    tracking:               "追跡する判定",
    trackingResist:         "追跡に抵抗する判定",
    visual:                 "視覚による判定",
    request:                "他人に頼みごとをする判定",
});

/** 入口が決める種類(判定ダイアログでは選ばない) */
const ENTRY_KINDS = new Set(["appearance", "information", "purchase"]);

/** 判定ダイアログで選べる種類 */
export const SELECTABLE_CHECK_KINDS = Object.freeze(Object.entries(CHECK_KINDS)
    .filter(([key]) => !ENTRY_KINDS.has(key)).map(([key, label]) => ({ key, label })));

/**
 * この判定の種類。判定ダイアログで選んだ種類が先。選んでいなければ入口から決まる。
 * @param {?object} ctx 判定の文脈
 * @returns {string} 種類のキー。決まらなければ空
 */
export function checkKindOf(ctx) {
    if (ctx?.checkKind && CHECK_KINDS[ctx.checkKind]) return ctx.checkKind;
    if (ctx?.appearance) return "appearance";
    if (ctx?.infoGathering) return "information";
    // 選んだアウトフィットを判定で得る・作り出すもの(acquire。〈サバイバルサーチ〉)は、購入判定ではない
    if (ctx?.purchase ? !ctx.purchase.acquire : ctx?.usageType === "purchase") return "purchase";
    return "";
}

/**
 * 目標値を対象の制御値にする種類(正体を看破する判定)で、目標値になる制御値を持つ対象。
 * 判定する本人を除いた対象が1体のときだけ決まる。
 * @param {string} kind 判定の種類
 * @param {Array<{uuid:string, name:string}>} targetRefs 判定の対象(ターゲットしたキャラクター)
 * @param {string} actorUuid 判定する本人
 * @returns {{uuid:string, name:string}|null}
 */
export function controlTargetForKind(kind, targetRefs, actorUuid) {
    if (kind !== "identityDetect") return null;
    const others = (targetRefs ?? []).filter(t => t?.uuid && t.uuid !== actorUuid);
    return others.length === 1 ? others[0] : null;
}

/**
 * 判定の目標値になる対象の制御値。対象の効果の system.controlAgainst.all(〈継承式〉)と、正体を看破する判定では
 * system.controlAgainst.identityDetect(〈人化〉ほかスタイル偽装技能＝＋［レベル×4］、ミメティック・書き割り・ホロホーム＝＋2)を足す。
 * 上書き・ダウングレード・アップグレードの行は、足した後の値に効く(スタンフォード＝目標値はこのアウトフィットの隠匿値)。
 * 最低0。
 * @param {number} control 対象の制御値
 * @param {Array<{value:number, finalRule?:object}>} rows gatherControlAgainstSources(…, { settle: false }) の行
 * @returns {number}
 */
export function adjustedControlValue(control, rows) {
    const list = rows ?? [];
    const sum = list.reduce((s, r) => s + (r.finalRule ? 0 : (Number(r.value) || 0)), 0);
    const rules = list.filter(r => r.finalRule).map(r => r.finalRule);
    return Math.max(0, applyChangeOps((Number(control) || 0) + sum, rules));
}
