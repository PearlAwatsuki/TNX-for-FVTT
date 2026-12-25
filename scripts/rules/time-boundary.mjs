/**
 * @fileoverview 時間境界の適用ロジック(純ロジック・Foundry 非依存)。
 *
 * カット境界・シーン/アクト境界のイベント(combat-events)は発火するだけで、
 * 適用は購読側が行う。本モジュールとグルーの `time-boundary.mjs` が、その
 * **購読＝適用本体**にあたる。ここには「どの境界で何が畳まれるか」の判断だけを置き、
 * ドキュメントの読み書きはグルー側が行う。
 *
 * ルールの正本は Game_Rules/Time_Management.md(時間単位)。
 *
 * **持続は入れ子の単位**であり、上位の境界は下位の単位も畳む(カット終了ではメインプロセス中の
 * 効果も失効する)。したがって判定は個別の対応表ではなく単位の順序で行う。ただし
 * **カット進行の終了はシーンを終わらせない**(Combat_Flow「カット境界とシーンの関係」)
 * ため、カット進行終了はカットまでしか畳まない。
 *
 * **退場＝そのキャラクターにとってのシーンの終わり**。一度退場したら
 * 再登場はできない(→ Appearance_Check)以上、退場後にシーン持続の効果を保つ意味がないため。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { CONDITION_KINDS, conditionDisplayName, getConditionKinds } from "./conditions.mjs";
import { usesResetUpdate, usesTypeOf, usageUsesResetActions } from "../data/item/uses.mjs";

/** 適用の起点になる境界。グルーがフックから解決してこの値で呼ぶ。 */
export const TNX_BOUNDARIES = Object.freeze({
    /** 本人のメインプロセス開始(恐慌の回復＝メインの直前)。 */
    mainProcessStart: "mainProcessStart",
    /** メインプロセスの終了。 */
    mainProcessEnd: "mainProcessEnd",
    /** クリンナッププロセス(酩酊・電子妨害の回復・邪毒の継続ダメージ)。 */
    cleanup: "cleanup",
    /** カットの終了(次カット境界)。 */
    cutEnd: "cutEnd",
    /** カット進行の終了(気絶/失神の回復・BS の全解除)。シーンは終わらせない。 */
    cutProgressionEnd: "cutProgressionEnd",
    /** 退場＝そのキャラクターにとってのシーンの終わり。 */
    exit: "exit",
    /** シーンの開始(社会ダメージの「次のシーン」効果の休眠解除)。 */
    sceneStart: "sceneStart",
    /** アクトの終了。 */
    actEnd: "actEnd",
});

/**
 * 効果に指定できる持続。キーは保存値、値は表示ラベル。空文字＝無期限(境界では失効しない)。
 *
 * 時間単位と、判定イベントで終了するnextCheck、ダメージを受けて終了するnextDamageTaken を扱う。「治療まで」は選択肢に置かない
 *: ①境界の判定では「アクト中」と挙動が完全に同一で名前が違うだけ
 * ②RL が手で組んだ効果に「治療する」操作は存在しない(治療の対象は負傷)。本来の
 * 「治療するまで回復しない」BS は**元の負傷 AE が生きているかで導出**するため、この欄を使わない。
 */
export const TNX_DURATIONS = Object.freeze({
    "":             "なし",
    mainProcess:    "メインプロセス中",
    cut:            "カット中",
    scene:          "シーン中",
    act:            "アクト中",
    nextCheck:      "次の1回の判定まで",
    nextDamageTaken: "次に受けるダメージまで",
    damageTreated:  "与えたダメージを治療するまで",
});

/**
 * バッドステータスの「回復」の設定(`conditions.<種類>.durationNote`)。キーは保存値、値は表示ラベル。空＝ふつうに回復する。
 * - 治療まで: 付けたダメージの負傷が残っている間は回復しない(〈凶刃〉・ダメージチャート)
 * - 効果の終了まで: 効果の続く長さが終わるまで回復しない(〈侵蝕暴走〉「効果中は［BS：恐慌］は回復できない」・
 *   〈クローズブレイン〉「〈クローズブレイン〉の効果終了と同時に回復する」・ブラックプレート)
 */
export const RECOVERY_NOTES = Object.freeze({
    "":            "ふつうに回復する",
    "治療まで":     "与えたダメージを治療するまで回復しない",
    "効果の終了まで": "この効果が終わるまで回復しない",
});

/** 出来事で終わる持続。受け損ねてもアクトの終わりには切れる。アイテムから移した効果(定義)は消さない */
const EVENT_DURATIONS = Object.freeze(["nextCheck", "nextDamageTaken", "damageTreated"]);
const isEventDuration = (d) => EVENT_DURATIONS.includes(d);


/** 持続の入れ子の深さ。小さいほど短い。 */
const DURATION_RANK = Object.freeze({
    mainProcess: 1,
    cut:         2,
    scene:       3,
    act:         4,
});

/**
 * 境界が畳む深さ。ここに無い境界は持続の境界ではない(状態別の回復・発火だけを担う)。
 * カット進行終了がカット止まりなのは、カット進行の終了がシーンを終わらせないため。
 */
const BOUNDARY_RANK = Object.freeze({
    [TNX_BOUNDARIES.mainProcessEnd]:    1,
    [TNX_BOUNDARIES.cutEnd]:            2,
    [TNX_BOUNDARIES.cutProgressionEnd]: 2,
    [TNX_BOUNDARIES.exit]:              3,
    [TNX_BOUNDARIES.actEnd]:            4,
});

/**
 * 効果に載った TNX の持続を読む。未設定・未知の値は無期限(空文字)として扱う——
 * 読めない値で勝手に失効させないため。
 * @param {object|null|undefined} effect ActiveEffect(flags を持つもの)
 * @returns {string} TNX_DURATIONS のキー
 */
export function readEffectDuration(effect) {
    const raw = effect?.flags?.[SYSTEM_ID]?.tnxDuration;
    return (typeof raw === "string" && Object.hasOwn(TNX_DURATIONS, raw)) ? raw : "";
}

/** 「次の判定」と期限の早いほうで終了。未指定の場合は従来どおりアクト終了まで。 */
function nextCheckLimit(effect) {
    const limit = effect?.flags?.[SYSTEM_ID]?.nextCheckLimit;
    return ["mainProcess", "cut", "scene"].includes(limit) ? limit : "";
}

/**
 * 効果一覧の「効果時間」列に出す表示。持続を持たない効果は**空文字**を返す——
 * 全行に「なし」と書いて列を埋めないため。
 * @param {object|null|undefined} effect
 * @returns {string}
 */
export function durationLabelOf(effect) {
    const d = readEffectDuration(effect);
    if (d === "nextCheck") {
        const limit = nextCheckLimit(effect);
        const label = effect.flags[SYSTEM_ID].nextCheckOnMajor === true ? "次のメジャー判定まで" : TNX_DURATIONS[d];
        return limit ? `${label}（${TNX_DURATIONS[limit]}）` : label;
    }
    return d ? TNX_DURATIONS[d] : "";
}

/**
 * その境界でその持続が失効するか。上位の境界は下位の単位も畳む。
 * @param {string} duration TNX_DURATIONS のキー
 * @param {string} boundary TNX_BOUNDARIES の値
 * @returns {boolean}
 */
export function durationExpiresAt(duration, boundary) {
    if (isEventDuration(duration)) return boundary === TNX_BOUNDARIES.actEnd;
    const d = DURATION_RANK[duration];
    const b = BOUNDARY_RANK[boundary];
    if (!d || !b) return false;
    return d <= b;
}

function effectExpiresAt(effect, boundary) {
    const duration = readEffectDuration(effect);
    if (!isEventDuration(duration)) return durationExpiresAt(duration, boundary);
    if (effect.transfer === true || effect.flags?.[SYSTEM_ID]?.transferredFrom) return false;
    return durationExpiresAt(duration, boundary)
        || (duration === "nextCheck" && durationExpiresAt(nextCheckLimit(effect), boundary));
}

/**
 * 境界で失効させる効果の id を抽出する。
 *
 * 対象は**アクターに乗っている効果**だけ(呼び出し側が渡す)。アイテムに乗っている効果は
 * `planItemGrantExpiry` が別に扱う——実体はそのうち付与コピーだけで、供給元の定義と
 * 転送コピーは消してはならないため。
 *
 * 用途の「適用される効果」はアイテムにも着地でき、その付与コピーはアイテム上の実体なので、
 * アイテム上の効果も失効の対象になる(planItemGrantExpiry)。
 * @param {Array<object>|null|undefined} effects
 * @param {string} boundary TNX_BOUNDARIES の値
 * @returns {string[]} 失効させる効果の id
 */
export function planEffectExpiry(effects, boundary) {
    return (effects ?? [])
        .filter(e => effectExpiresAt(e, boundary))
        .map(e => e.id);
}

/**
 * 境界で失効させる**アイテムに着地した付与コピー**を、アイテムごとに抽出する。
 *
 * アイテムに乗る効果は三種類あり、境界で消してよい実体はこのうち付与コピーだけである。
 *
 * - **供給元の定義**(アイテムに設定した効果そのもの) … 消すとアイテムの設定が失われる。残す。
 * - **転送コピー**(`transferredFrom`) … 供給元が正の従属物で、除去は供給元の側で起こる。残す。
 * - **付与コピー**(`grantedFrom`) … 用途の「適用される効果」がアイテムへ着地した一回性の
 *   インスタンス。アクターへ着地した付与コピーと同じ資格の実体なので、同じ境界で失効させる。
 *
 * @param {Iterable<{id:string, effects?:Iterable<object>}>|null|undefined} items 所持アイテム
 * @param {string} boundary TNX_BOUNDARIES の値
 * @returns {Array<{itemId:string, effectIds:string[]}>} 失効させる効果を持つアイテムのみ
 */
export function planItemGrantExpiry(items, boundary) {
    const out = [];
    for (const item of (items ?? [])) {
        const effectIds = [];
        for (const effect of (item?.effects ?? [])) {
            if (effect?.flags?.[SYSTEM_ID]?.grantedFrom === undefined && !effect?.flags?.[SYSTEM_ID]?.grantInstanceId) continue;
            if (effectExpiresAt(effect, boundary)) effectIds.push(effect.id);
        }
        if (effectIds.length) out.push({ itemId: item.id, effectIds });
    }
    return out;
}

/**
 * 使用回数の期間(`uses.type`)→ 畳む深さ。持続と同じ入れ子の単位なので同じ物差しで測る。
 * 神業は期間の指定を持たないが**アクト単位**(Time_Management「使用回数のリセット」)。
 * @param {object|null|undefined} item
 * @returns {number} 0 = 境界では戻さない
 */
function usesResetRank(item, type = usesTypeOf(item?.system)) {
    const rank = DURATION_RANK[type];
    if (rank) return rank;
    return item?.type === "miracle" ? DURATION_RANK.act : 0;
}

/**
 * 境界でアクター側に起こす更新の patch。アクト終了で宿主(host)を消す——「カゲムシャはアクトごとに
 * “宿主”を決定する」(スタイル説明)。変化しないものは patch に含めない。
 * @param {{host?: {uuid?: string, name?: string}}|null|undefined} system アクターの system
 * @param {string} boundary TNX_BOUNDARIES の値
 * @returns {Record<string, string>} `Actor.update` 用の patch
 */
export function planActorBoundaryUpdates(system, boundary) {
    const patch = {};
    // アクターが持つ用途(技能の組み合わせ)の使用回数
    const actions = usageUsesResetActions(system?.actions, (type) => DURATION_RANK[type] ?? 0, BOUNDARY_RANK[boundary]);
    if (actions) patch["system.actions"] = actions;
    if (boundary !== TNX_BOUNDARIES.actEnd) return patch;
    if (!system?.host?.uuid) return patch;
    return { ...patch, "system.host.uuid": "", "system.host.name": "" };
}

/**
 * 境界でアイテム側に起こすリセットの update patch を組む。
 *
 * - **使用回数**: その単位の境界で消費(`uses.spent`)を 0 に戻す。上位の境界は下位の単位も戻す。
 * - **消費アイテムの個数**: アクト単位で常備化個数(`quantity.max`)まで戻す
 *   (Time_Management「使用回数のリセット」)。
 * - **故障・破壊**: アクト終了で解除する(アクト間に持ち越さない)。
 *
 * 変化しないものは patch に含めない——無駄な書き込みでユーザーのデータを触らないため。
 * @param {Array<object>|null|undefined} items
 * @param {string} boundary TNX_BOUNDARIES の値
 * @returns {Array<object>} `Item.updateDocuments` 用の patch 配列
 */
export function planItemBoundaryUpdates(items, boundary) {
    const boundaryRank = BOUNDARY_RANK[boundary];
    const updates = [];
    for (const item of (items ?? [])) {
        const patch = {};
        // 制限ごとに、その期間の境界で戻す(複数の制限)
        Object.assign(patch, usesResetUpdate(item?.system, (type) => usesResetRank(item, type), boundaryRank));
        // 用途が単独で持つ使用回数
        const actions = usageUsesResetActions(item?.system?.actions, (type) => DURATION_RANK[type] ?? 0, boundaryRank);
        if (actions) patch["system.actions"] = actions;
        const quantity = item?.system?.quantity;
        if (boundary === TNX_BOUNDARIES.actEnd && item?.system?.isConsumption === true
            && quantity && (Number(quantity.value) || 0) < (Number(quantity.max) || 0)) {
            patch["system.quantity.value"] = Number(quantity.max) || 0;
        }
        // 故障・破壊はアクト間に持ち越さない。立っているものだけ落とす
        if (boundary === TNX_BOUNDARIES.actEnd) {
            if (item?.system?.isMalfunction === true) patch["system.isMalfunction"] = false;
            if (item?.system?.isDestroyed === true) patch["system.isDestroyed"] = false;
            // 改造はアクト終了で元に戻る(ドラッグの
            // マイナーアクション化も改造行の一部として同時に解除される)
            if (Array.isArray(item?.system?.modifications) && item.system.modifications.length) {
                patch["system.modifications"] = [];
            }
        }
        if (Object.keys(patch).length) updates.push({ _id: item.id, ...patch });
    }
    return updates;
}


/** 境界 → その境界で解決される状態の `resolveAt` 値。ここに無い境界は個別の解決を起こさない。 */
const BOUNDARY_RECOVERY = Object.freeze({
    [TNX_BOUNDARIES.mainProcessStart]:  "ownMainStart",
    [TNX_BOUNDARIES.mainProcessEnd]:    "ownMainEnd",
    [TNX_BOUNDARIES.cleanup]:           "cleanup",
    // 気絶/失神はカット進行終了で自動回復(Damage_Rules)。BS の全解除とは別経路——
    // 全解除はバッドステータスだけを対象にするため
    [TNX_BOUNDARIES.cutProgressionEnd]: "cutProgressionEnd",
    // 仮死/昏睡は**シーン終了(=退場)までに治療されなければ完全死亡**(Damage_Rules)。
    // 「解決」は回復とは限らない——同じ機構で悪化(死亡)も表す
    [TNX_BOUNDARIES.exit]:              "exit",
});

/** 本人のメインプロセスに紐づく解決条件(他人のメインでは起きない)。 */
const OWN_MAIN_RECOVERY = new Set(["ownMainStart", "ownMainEnd"]);

/**
 * BS を**全解除**する境界(Bad_Status 共通ルール「BS はカット進行が終了するか、シーンが変われば
 * 全て解除」＋アクト終了)。個別の回復タイミングはこれより早く効く前倒しの回復。
 * カット終了(次カットへ続く)は含まない——カットが変わっただけでは BS は落ちない。
 */
const CLEAR_ALL_BS = new Set([
    TNX_BOUNDARIES.cutProgressionEnd,
    TNX_BOUNDARIES.exit,
    TNX_BOUNDARIES.actEnd,
]);

/**
 * 状態が、回復のタイミングが来ても・アクションを支払っても回復しない理由。回復するなら空文字。
 *
 * 「治療するまで回復しない」は、フラグを立て落としせず**元の負傷 AE が生きているかで導出**する。負傷が残っている
 * 間は通常の回復タイミングで回復せず、治療されて負傷が消えれば次の境界で通常どおり回復する。
 * 治療側に「BS を消す」責務を持ち込まないので「BS の回復 ≠ ダメージの治療」を崩さない。
 * @param {object} effect
 * @param {Array<object>|null|undefined} effects 同じキャラクターに乗っている効果(元の負傷を探す)
 * @returns {string}
 */
export function recoveryHold(effect, effects) {
    const flags = effect?.flags?.[SYSTEM_ID] ?? {};
    const notes = getConditionKinds(effect).filter(k => CONDITION_KINDS[k]?.group === "bs")
        .map(k => flags.conditions?.[k]?.durationNote ?? flags.durationNote);
    if (notes.includes("効果の終了まで")) return "この効果が終わるまで回復しない";
    if (readEffectDuration(effect) !== "damageTreated" && !notes.includes("治療まで")) return "";
    // 技能で付けたもの(凶刃「〈凶刃〉を組み合わせて与えたダメージを治療するまで」)は、付けたダメージのカードから
    // 生じた負傷が残っている間
    const untreated = flags.untreatedDamage ? (effects ?? []).some(e => woundMessageOf(e) === flags.untreatedDamage)
        : !!flags.woundSource && (effects ?? []).some(e => e?.id === flags.woundSource);
    return untreated ? "元のダメージを治療するまで回復しない" : "";
}

/** 負傷が生じたダメージのカードの ID(damageApplication＝「カードのID:対象の行」)。負傷でなければ空 */
const woundMessageOf = (effect) => {
    const f = effect?.flags?.[SYSTEM_ID];
    return f?.woundCategory && typeof f.damageApplication === "string" ? f.damageApplication.split(":")[0] : "";
};

/**
 * 負傷が治療されて消えたときに終わる、持続「与えたダメージを治療するまで」の効果(〈封印〉「〈封印〉を組み合わせて
 * 与えたダメージが治療されるまで持続する」・〈アタッチメント〉)。同じダメージの負傷がまだ残っていれば終わらない。
 * @param {Array<object>|null|undefined} effects そのアクターに乗っている効果
 * @param {object} deleted 消えた効果
 * @returns {string[]} 消す効果の id
 */
export function planTreatedDamageExpiry(effects, deleted) {
    const message = woundMessageOf(deleted);
    const list = effects ?? [];
    if (!message || list.some(e => e?.id !== deleted.id && woundMessageOf(e) === message)) return [];
    return list.filter(e => readEffectDuration(e) === "damageTreated" && e.flags[SYSTEM_ID].untreatedDamage === message).map(e => e.id);
}

/**
 * 境界で回復する BS を抽出する。対象は**バッドステータスだけ**——戦闘不能・負傷は
 * 別のタイミングで回復する(Damage_Rules)。
 *
 * @param {Array<object>|null|undefined} effects そのアクターに乗っている効果
 * @param {string} boundary TNX_BOUNDARIES の値
 * @param {{isMainActor?: boolean}} [opts] そのメインプロセスの行動者本人か
 * @returns {{removeIds: string[], downgrades: Array<{id: string, toKind: string}>}}
 *          downgrades = 消えるのではなく別の BS に変わるもの(酩酊(大)→酩酊(小))
 */
export function planConditionRecovery(effects, boundary, { isMainActor = false } = {}) {
    const list = effects ?? [];
    const removeIds = [];
    const downgrades = [];
    const clearAll = CLEAR_ALL_BS.has(boundary);
    const trigger = BOUNDARY_RECOVERY[boundary] ?? null;
    if (!clearAll && !trigger) return { removeIds, downgrades };
    if (trigger && OWN_MAIN_RECOVERY.has(trigger) && !isMainActor) return { removeIds, downgrades };

    for (const effect of list) {
        const kinds = getConditionKinds(effect);
        const bsKinds = kinds.filter(k => CONDITION_KINDS[k]?.group === "bs");
        // 個別の回復条件は BS 以外(気絶/失神)も持つ。全解除はバッドステータスだけが対象。
        const matched = trigger ? kinds.filter(k => CONDITION_KINDS[k]?.resolveAt === trigger) : [];
        if (!bsKinds.length && !matched.length) continue;
        // アクト終了は「ダメージが治療されるかアクト終了まで」の後半＝ゲートを越えて落とす
        if (boundary !== TNX_BOUNDARIES.actEnd && recoveryHold(effect, list)) continue;
        if (clearAll && bsKinds.length) { removeIds.push(effect.id); continue; }
        if (!matched.length) continue;
        removeIds.push(effect.id);
        // 変換(酩酊(大)→(小))。同時に受けている(小)も同じ境界で回復するため、結果は(小)が1つ
        for (const kind of matched) {
            const toKind = CONDITION_KINDS[kind]?.becomes;
            if (toKind) downgrades.push({ id: effect.id, toKind });
        }
    }
    return { removeIds, downgrades };
}


/** 支払い方(確認ダイアログの文の前半)。 */
const PAYMENT_PHRASES = Object.freeze({
    minorUse:           "マイナーアクションを使用して",
    majorAbandon:       "メジャーアクションを放棄して",
    minorMajorAbandon:  "マイナーアクションとメジャーアクションを放棄して",
});

/** メジャーアクションの消費を伴う支払い(＝AR を消費する。放棄も行動を行ったものとみなす)。 */
export const MAJOR_PAYMENTS = new Set(["majorAbandon", "minorMajorAbandon"]);

/** 受けている分を全て回復する BS(捕縛)。 */
const RECOVER_ALL_KINDS = new Set(["pressure", "capture"]);

/**
 * 行動を支払って BS を回復するときの確認文(BS カードの左クリックで出す)。
 * 正本 Bad_Status「行動を支払って回復する BS」の表: 重圧・狼狽＝マイナーの使用／捕縛＝メジャーの放棄／
 * 邪毒＝マイナー・メジャー両方の放棄(一度の宣言)。重圧・捕縛は受けている分を全て回復する。
 * 文は「支払い」と「回復」の2つに分けて返す(ダイアログでは読点の後で改行する=語の途中で折り返さない)。
 * @param {string} kind BS の種別
 * @param {string} name 押したカードの表示(「邪毒3」など)。全て回復する種別では種別名を使う
 * @returns {{pay: string, recover: string}|null} 行動を支払って回復しない種別は null
 */
export function actionRecoveryPrompt(kind, name) {
    const phrase = PAYMENT_PHRASES[CONDITION_KINDS[kind]?.payment];
    if (!phrase) return null;
    return {
        pay: `${phrase}、`,
        recover: RECOVER_ALL_KINDS.has(kind)
            ? `受けている［BS：${conditionDisplayName(kind)}］をすべて回復します。`
            : `［BS：${name}］を回復します。`,
    };
}


/**
 * アクションを支払って回復するときに消す効果と、同じ種別でも回復しないもの({@link recoveryHold})。
 * @param {Array<object>|null|undefined} effects そのキャラクターに乗っている効果
 * @param {string} kind BS の種別
 * @returns {{removeIds: string[], held: Array<{name: string, reason: string}>}}
 */
export function planActionRecovery(effects, kind) {
    const list = effects ?? [];
    const removeIds = [];
    const held = [];
    for (const effect of list) {
        if (!getConditionKinds(effect).includes(kind)) continue;
        const reason = recoveryHold(effect, list);
        if (reason) held.push({ name: effect.name ?? "", reason });
        else removeIds.push(effect.id);
    }
    return { removeIds, held };
}

/**
 * アクト終了の**残存ダメージ消去**(Scenario_Progress「ポストアクト」)。
 *
 * 消すのは**負傷と、それが与えた非終端の状態**(気絶/失神/仮死/昏睡・紐づく効果)。
 * **終端状態(完全死亡・精神崩壊・抹殺)は消さない**——キャラロストはアクトを越えて残る事実で、
 * 後始末で無かったことにするものではない。負傷に紐づいていても終端状態はその場に残す。
 * @param {Array<object>|null|undefined} effects
 * @returns {string[]} 除去する効果の id
 */
export function planActEndDamageCleanup(effects) {
    const list = effects ?? [];
    const isTerminal = (kind) => CONDITION_KINDS[kind]?.type === "terminal";
    const removeIds = [];
    const removedWounds = new Set();
    for (const effect of list) {
        const kinds = getConditionKinds(effect);
        if (!kinds.length || kinds.some(isTerminal)) continue;
        const isWound = kinds.some(k => CONDITION_KINDS[k]?.type === "wound");
        const isIncapacitation = kinds.some(k => CONDITION_KINDS[k]?.group === "incapacitation");
        if (!isWound && !isIncapacitation) continue;
        removeIds.push(effect.id);
        if (isWound) removedWounds.add(effect.id);
    }
    // 消える負傷に紐づく効果(終端でないもの)も一緒に落とす
    for (const effect of list) {
        const woundId = effect?.flags?.[SYSTEM_ID]?.woundSource;
        if (!woundId || !removedWounds.has(woundId)) continue;
        if (removeIds.includes(effect.id)) continue;
        if (getConditionKinds(effect).some(isTerminal)) continue;
        removeIds.push(effect.id);
    }
    return removeIds;
}


/** 行動不可が明ける「シーン数」。仮死/昏睡は治療の**2シーン後**から行動可(Damage_Rules)。 */
const INCAPABLE_SCENES = 2;

/** 行動不可の状態キー。 */
const INCAPABLE_KIND = "incapable";

/**
 * 行動不可を付与する AE データ。仮死/昏睡の治療成功時に患者へ乗せる。
 * @param {number} sceneNumber 治療したシーンの番号(sessionState.sceneNumber)
 * @returns {object} createEmbeddedDocuments("ActiveEffect", ...) 用のデータ
 */
export function buildIncapableEffectData(sceneNumber) {
    const def = CONDITION_KINDS[INCAPABLE_KIND];
    const from = (Number(sceneNumber) || 0) + INCAPABLE_SCENES;
    return {
        name: def?.label ?? "行動不可",
        img:  def?.img ?? "icons/svg/pill.svg",
        statuses: [INCAPABLE_KIND],
        flags: { [SYSTEM_ID]: {
            conditionKind: INCAPABLE_KIND,
            conditions: { [INCAPABLE_KIND]: { freeFromScene: from } },
        } },
    };
}

/**
 * 期限(シーン番号)に達した状態を抽出する(シーン開始で呼ぶ)。行動不可(治療後2シーン)と
 * 逮捕令状(次のシーンまで)が共用する——どちらも「このシーン番号から自由」という同じ形。
 * シーンが飛んでも取り残さないよう「以上」で判定する。
 * @param {Array<object>|null|undefined} effects
 * @param {number} sceneNumber 現在のシーン番号
 * @returns {string[]} 除去する効果の id
 */
export function planSceneDeadlineExpiry(effects, sceneNumber) {
    const now = Number(sceneNumber) || 0;
    return (effects ?? [])
        .filter(e => {
            const perKind = e?.flags?.[SYSTEM_ID]?.conditions ?? {};
            return getConditionKinds(e).some(kind => {
                const from = perKind[kind]?.freeFromScene;
                return Number.isFinite(Number(from)) && now >= Number(from);
            });
        })
        .map(e => e.id);
}

/**
 * 行動不可を受けているか(舞台裏の手番除外が読む)。逮捕令状は登場を塞ぐだけで、
 * 舞台裏の可否はルールに記載が無いため対象にしない。
 * @param {Array<object>|null|undefined} effects
 * @returns {boolean}
 */
export function hasIncapable(effects) {
    return (effects ?? []).some(e => e?.disabled !== true && getConditionKinds(e).includes(INCAPABLE_KIND));
}

/**
 * 登場を塞いでいる状態の理由コード(登場判定の強制失敗が読む)。無ければ null。
 * 行動不可は「何もできない」でより広い制限なので、逮捕令状より先に理由として返す。
 * @param {Array<object>|null|undefined} effects
 * @returns {?string} FORCED_FAILURE_LABELS のキー
 */
export function appearanceBlockOf(effects) {
    const kinds = (effects ?? [])
        .filter(e => e?.disabled !== true)
        .flatMap(e => getConditionKinds(e))
        .filter(k => CONDITION_KINDS[k]?.blocksAppearance === true);
    if (kinds.includes(INCAPABLE_KIND)) return "incapable";
    return kinds.length ? "arrested" : null;
}

/**
 * ポストアクトの**ロスト確認**に挙げるキャラクター(Scenario_Progress「ポストアクト」の
 * 「致死ダメージが残るキャストのロスト確認」)。
 *
 * 終端状態(完全死亡・精神崩壊・抹殺)を持つ者を、状態名つきで挙げる。**抹殺の「アクト終了時の
 * 適用」はここに載せること**——抹殺はマーカーで、アクトが
 * 終わった後に塞ぐべき行動が無いため、卓に提示する以上の機構を持たせない。
 * @param {Array<{name: string, effects: Array<object>}>|null|undefined} characters
 * @returns {Array<{name: string, labels: string[]}>}
 */
export function collectLostCharacters(characters) {
    const out = [];
    for (const character of (characters ?? [])) {
        const labels = [];
        for (const effect of (character?.effects ?? [])) {
            for (const kind of getConditionKinds(effect)) {
                const def = CONDITION_KINDS[kind];
                if (def?.type !== "terminal") continue;
                if (!labels.includes(def.label)) labels.push(def.label);
            }
        }
        if (labels.length) out.push({ name: character.name, labels });
    }
    return out;
}

/**
 * クリンナップで継続ダメージを与える邪毒を抽出する(Bad_Status「邪毒」)。
 *
 * 「クリンナッププロセスのたびに、山札から1枚引いて**出た数字 + n** 点の肉体ダメージ」。
 * ここでは対象と強度だけを決め、ドローと適用はグルーが行う(純ロジックに乱数を持ち込まない)。
 * @param {Array<object>|null|undefined} effects そのアクターに乗っている効果
 * @returns {Array<{id: string, magnitude: number}>}
 */
export function planPoisonTicks(effects) {
    return (effects ?? [])
        .filter(e => e?.disabled !== true && getConditionKinds(e).includes("poison"))
        .map(e => ({
            id: e.id,
            magnitude: Number(e?.flags?.[SYSTEM_ID]?.conditions?.poison?.magnitude) || 0,
        }));
}

/**
 * 「次のシーン」効果(社会6/7/8 信用失墜・スキャンダル・信頼喪失)のうち、まだ休眠しているもの
 *。付与時は休眠(`pendingScene`)で、シーン開始でここが挙げたものに `sceneFired` を立てる
 * と効き始める。**発火機構が無いあいだ、これらは永遠に休眠したままだった**。
 * @param {Array<object>|null|undefined} effects
 * @returns {Array<{id: string, kind: string}>}
 */
export function planSceneDeferredFiring(effects) {
    const out = [];
    for (const effect of (effects ?? [])) {
        const perKind = effect?.flags?.[SYSTEM_ID]?.conditions ?? {};
        for (const kind of getConditionKinds(effect)) {
            if (CONDITION_KINDS[kind]?.sceneDeferred !== true) continue;
            if (perKind[kind]?.sceneFired === true) continue;
            out.push({ id: effect.id, kind });
        }
    }
    return out;
}

/**
 * 逮捕令状のように「付与で強制退場し、一定シーン数のあいだ登場できない」負傷の期限フラグ。
 * @param {string} kind 負傷の種別
 * @param {number} sceneNumber 付与されたシーンの番号
 * @returns {?{freeFromScene: number}} 対象でなければ null
 */
export function buildForcedExitFlags(kind, sceneNumber) {
    const scenes = CONDITION_KINDS[kind]?.freeAfterScenes;
    if (!Number.isFinite(Number(scenes))) return null;
    return { freeFromScene: (Number(sceneNumber) || 0) + Number(scenes) };
}
