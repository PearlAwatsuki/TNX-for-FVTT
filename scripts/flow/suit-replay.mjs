/**
 * @fileoverview 直前の判定のカードのスートを変える宣言(「適用される効果」が check.suitChange.previous の行を持つ用途)。
 *
 * フォーリングスター「判定の直後に使用することで、判定したカードを任意のスートに変更する。1アクトに1回使用可能」。
 * 宣言すると、使った人が最後に行った判定の結果カードを探し、選んだスートで出し直す。カードの数字は出したカードのまま
 * (結果の記録 checkRecheck.playedCard)。出し直しは再判定と同じ置き換え(元の判定の構成で達成値を出し直す)だが、
 * カードを出し直さないので再判定ではない(再判定は一度だけ、の印も付けない)。
 * 使用回数は、出し直しが済んでから消費する(出し直せなかった・やめたときは何も消費しない)。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { getCardCheckValue } from "../rules/tnx-check-engine.mjs";
import { damageRolledForCheck } from "./recheck-eligibility.mjs";
import { resolveConsumeRowsForActor, promptConsumption, applyConsumptionPlan } from "./usage-consumption.mjs";
import { ListSelectionDialog } from "../ui/tnx-dialog.mjs";
import { changesPreviousSuit } from "../rules/suit-change.mjs";

const SUIT_LABELS = Object.freeze({
    spade: "♠ スペード（理性）",
    club: "♣ クラブ（感情）",
    heart: "♥ ハート（生命）",
    diamond: "♦ ダイヤ（外界）",
});

/**
 * 使った人が最後に行った判定の結果カード(再判定のスナップショットを持つカード)。
 * @param {Iterable<ChatMessage>} messages 古い順
 * @param {string} actorId
 * @returns {?ChatMessage}
 */
export function latestCheckMessageOf(messages, actorId) {
    const list = [...(messages ?? [])];
    for (let i = list.length - 1; i >= 0; i--) {
        if (list[i]?.getFlag?.(SYSTEM_ID, "checkRecheck")?.actorId === actorId) return list[i];
    }
    return null;
}

/**
 * スートを変えて出し直せない理由(出し直せるなら null)。
 * @param {?ChatMessage} message
 * @returns {?string}
 */
export function suitReplayBlockReason(message) {
    const rc = message?.getFlag?.(SYSTEM_ID, "checkRecheck");
    if (!rc) return "スートを変える判定が見つかりません。";
    if (!rc.playedCard) return "この判定は出したカードの記録が無いため、スートを変えられません。";
    if (damageRolledForCheck(message)) return "ダメージ算出後はタイミングが合わないため、スートを変えられません。";
    if (replayCardCheckValue(rc.playedCard) === "FUMBLE") return "山札から引いた絵札（ファンブル）は、スートを変えても結果が変わりません。";
    return null;
}

/**
 * 出し直すカードの値(数字への修正は判定の実行で足す)。
 * @param {{rank:number, declared?:boolean, fromDeck?:boolean}} card 出したカードの記録
 * @returns {number|"FUMBLE"}
 */
export function replayCardCheckValue(card) {
    const rank = Number(card?.rank) || 0;
    return getCardCheckValue({ numericValue: rank, declaredValue: card?.declared ? rank : null, isFromDeck: card?.fromDeck === true });
}

/**
 * 元の判定で消えた「次の判定まで」の効果を戻す(出し直しの判定にも効かせ、合えばまた消える)。
 * 今も残っているもの・持ち主のアイテムが無くなったものは戻さない。
 * @param {Actor} actor
 * @param {Array<{itemId:string, data:object}>} expired 出したカードの記録の expired
 */
export async function restoreExpiredEffects(actor, expired) {
    if (!actor?.isOwner) return;
    const groups = new Map();
    for (const { itemId, data } of (expired ?? [])) {
        const owner = itemId ? actor.items?.get(itemId) : actor;
        if (!owner || !data?._id || owner.effects?.get(data._id)) continue;
        groups.set(owner, [...(groups.get(owner) ?? []), data]);
    }
    for (const [owner, list] of groups) await owner.createEmbeddedDocuments("ActiveEffect", list, { keepId: true });
}

/** スートを選ぶ(元のカードのスートを最初に選んでおく)。やめたら null */
async function chooseSuit(card) {
    return ListSelectionDialog.prompt({
        title: "スートを変える",
        note: `「${card?.name ?? ""}」を、どのスートとして判定しますか？`,
        options: Object.entries(SUIT_LABELS).map(([value, label]) => ({ value, label, checked: value === card?.suit })),
        confirmLabel: "このスートで出し直す",
    });
}

/**
 * 用途の「適用される効果」から、直前の判定のスートを変える効果を除いたもの(出し直しで済んでいる)。
 * @param {?{effects:Array<object>}} payload
 * @returns {?object} 残らなければ null
 */
export function withoutSuitChange(payload) {
    const effects = (payload?.effects ?? []).filter(e => !changesPreviousSuit(e?.data?.system?.changes ?? e?.data?.changes));
    return effects.length ? { ...payload, effects } : null;
}

async function defaultDeps() {
    // 判定の流れはこのファイルを読み込む(出し直しの判定で使う)ので、循環しないよう使うときに読む
    const { TnxCheckFlow } = await import("./tnx-check-flow.mjs");
    const { prepareUsageEffectPayload } = await import("./usage-effects.mjs");
    return {
        chooseSuit,
        planConsumption: (actor, item, usage) => promptConsumption(actor,
            resolveConsumeRowsForActor(actor, item, usage.consumeTargets, { usage }), { name: usage.name || item.name }),
        applyConsumption: applyConsumptionPlan,
        notice: (reason) => TnxCheckFlow.noticeBlocked(reason),
        replayWithSuit: (message, suit) => TnxCheckFlow.replayWithSuit(message, suit),
        otherEffects: async (actor, item, usage) => withoutSuitChange(await prepareUsageEffectPayload(actor, item, usage)),
    };
}

/**
 * 直前の判定のカードのスートを変える宣言を使う。
 * 直前の判定を探す→スートを選ぶ→消費を確かめる→出し直す→消費する→アイテムのカードを出す。
 * @param {Actor} actor 使う人
 * @param {Item} item 用途を持つアイテム
 * @param {object} usage 宣言の用途
 * @param {object} [deps] テスト用の差し替え
 * @returns {Promise<boolean>} 使ったか
 */
export async function useLastCheckSuitChange(actor, item, usage, deps = null) {
    const d = deps ?? await defaultDeps();
    const message = latestCheckMessageOf(game.messages?.contents ?? [], actor?.id);
    const reason = suitReplayBlockReason(message);
    if (reason) { await d.notice(reason); return false; }
    const card = message.getFlag(SYSTEM_ID, "checkRecheck").playedCard;
    const suit = await d.chooseSuit(card);
    if (!suit) return false;
    const plan = await d.planConsumption(actor, item, usage);
    if (plan === null) return false;
    if (!await d.replayWithSuit(message, suit)) return false;
    await d.applyConsumption(plan);
    await item.postDescriptionCard({ usageEffects: await d.otherEffects(actor, item, usage) });
    return true;
}
