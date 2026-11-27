/**
 * @fileoverview 派生ダメージのドロー記録(KI-075・2026-11-27 簡素化)。
 *
 * 対象 Actor の領収記録(`resourceReceipts`)に、公開したカードと確定した数字を残す。目的は二つ:
 * - 同じ親負傷を再適用したとき(記帳だけ失敗した後の再押下など)に、引き直さない。
 * - 公開済みカードを書き換えない(公開したカードは記録から消えない)。
 *
 * 状態は `open`(引いている途中)・`done`(派生ダメージを適用済み)・`unresolved`(山札・捨て札が無く
 * めくれない、ジョーカーの数字が未宣言で停止)の3つ。止まった記録は、対象行の再適用で続きから処理する
 * (派生ダメージは1枚のため、公開済みのカードはそのまま使い、数字を聞き直すか、めくれていなければ
 * めくる)。書き込むのは対象の所有者(RL は不要)。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { receiptPath, withOwnedActor } from "../core/authority-request.mjs";
import { persistOperation, sameOperationData } from "../core/operation-contract.mjs";

const STATUSES = new Set(["open", "done", "unresolved"]);
const resolved = card => Number.isFinite(card?.resolved) && card.resolved > 0;
const identity = ({ resolved: _resolved, ...card }) => card;

function cardCount(context) {
    const n = context?.cards;
    if (!Number.isSafeInteger(n) || n < 1) throw new Error("ドローの必要枚数が不正です。");
    return n;
}

/** 公開済みカードの差し替え・確定済みの数字の書き換え・枚数超過を拒否する。 */
function validateProgress(old, status, cards) {
    if (!STATUSES.has(status)) throw new Error("ドローの状態が不正です。");
    if (old.status === "done") throw new Error("適用済みのドローは変更できません。");
    const count = cardCount(old.context);
    if (!Array.isArray(cards) || cards.length > count || cards.length < old.cards.length
        || cards.some(c => !c || typeof c.name !== "string")) throw new Error("ドローのカード記録が不正です。");
    for (const [i, previous] of old.cards.entries()) {
        if (!sameOperationData(identity(previous), identity(cards[i]))) throw new Error("公開済みカードは変更できません。");
        if (resolved(previous) && previous.resolved !== cards[i].resolved) throw new Error("確定済みカードの数字は変更できません。");
    }
    if (status === "done" && (cards.length !== count || !cards.every(resolved)))
        throw new Error("必要なカードが確定していません。");
}

/** ドロー記録を開く(無ければ作る)。既存の記録はそのまま返す。 */
export function openDrawRecord(actor, id, context) {
    const path = receiptPath(id);
    cardCount(context);
    return withOwnedActor(actor.uuid, game.user, async owned => {
        const read = () => owned.getFlag(SYSTEM_ID, "resourceReceipts")?.[id];
        const old = read();
        if (old) {
            if (old.kind !== "draw" || !sameOperationData(old.context, context)) throw new Error("ドローIDが別の処理に使用されています。");
            return old;
        }
        return persistOperation(owned, path, { kind: "draw", context, cards: [], status: "open" }, read,
            "ドロー開始の記録を確認できません。");
    });
}

/** ドローの進捗を記録する。 */
export function saveDrawRecord(actor, id, status, cards) {
    const path = receiptPath(id);
    return withOwnedActor(actor.uuid, game.user, async owned => {
        const read = () => owned.getFlag(SYSTEM_ID, "resourceReceipts")?.[id];
        const old = read();
        if (old?.kind !== "draw") throw new Error("ドローの記録が見つかりません。");
        validateProgress(old, status, cards);
        if (old.status === status && sameOperationData(old.cards, cards)) return old;
        return persistOperation(owned, path, { ...old, status, cards }, read, "ドロー進捗の記録を確認できません。");
    });
}

/** 派生ドローの記録を開き、進捗を保存する操作をまとめて返す。 */
export async function openDamageDraw(actor, id, context) {
    let current = await openDrawRecord(actor, id, { cards: context.cards, category: context.category });
    return {
        get state() { return current; },
        async save(status, cards = current.cards) {
            current = await saveDrawRecord(actor, id, status, cards);
        },
    };
}
