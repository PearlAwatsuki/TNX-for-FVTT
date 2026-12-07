/**
 * @fileoverview 判定へのリアクション(ロードマップ 6-5)。
 *
 * 〈魔女の叫び〉〈オーヴァーロード〉〈黄金の精神〉〈隠れ家〉〈キープオフ〉のように、攻撃・対決でない判定
 * (リアクションの判定を含む)へリアクションする技能のための導線。どの判定にリアクションできるかは技能の
 * 効果文の領分なので、RL が GM メニュー「リアクションを受け付ける（手動）」でそのカードを開く。
 *
 * - 受付: カードにフラグ checkReaction = { reactions: [], achievement(リアクション前の達成値), failed } を置く。
 * - リアクション: カードの「リアクション」ボタン(キャラごとに1回)→技能選択→通常の判定(オープンリアクション)。
 * - 勝敗: オープンリアクションと同じ受動有利(成立の最高達成値1件と比べる)。リアクションが勝てば判定自体が
 *   失敗し、達成値は 0 になる(checkReactionOutcome)。適用は事後修正の再計算(_applyCheckModify)に乗せる。
 *   そこから継続処理が再実行されるので、リアクションの判定が負ければ元の攻撃は再解決される。
 * - 事後修正・再判定もリアクション前の達成値から勝敗を導き直す(リアクションのやり直しはしない)。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { TnxCheckFlow } from "./tnx-check-flow.mjs";
import { TnxSocketHandler } from "../core/tnx-socket-handler.mjs";
import { checkReactionOutcome, canAcceptCheckReaction } from "../rules/reaction.mjs";
import { cardField, cardResult } from "../chat/chat-card.mjs";
import { selectReactionSkill, resolveUserIdentityActor } from "./attack-flow.mjs";

const flagsOf = message => ({
    checkResult:   message?.getFlag(SYSTEM_ID, "checkResult") ?? null,
    checkRecheck:  message?.getFlag(SYSTEM_ID, "checkRecheck") ?? null,
    attackCheck:   message?.getFlag(SYSTEM_ID, "attackCheck") ?? null,
    checkReaction: message?.getFlag(SYSTEM_ID, "checkReaction") ?? null,
});

/** GM メニュー「リアクションを受け付ける（手動）」の表示条件。締切(元の攻撃のダメージ算出)後は出さない。 */
export function canOpenCheckReaction(message) {
    if (!game.user.isGM || !message) return false;
    if (!canAcceptCheckReaction(flagsOf(message))) return false;
    return !TnxCheckFlow.suitMismatchLocked(message) && !TnxCheckFlow._damageRolledForCheck(message);
}

/** 判定カードをリアクションの受付状態にする。 */
export async function openCheckReaction(message) {
    if (!canOpenCheckReaction(message)) return;
    const result = message.getFlag(SYSTEM_ID, "checkResult")?.result ?? {};
    // success: 目標値の無い判定の成否(普通は null)。リアクションの失敗が外れたときに戻す値
    await TnxSocketHandler.applyMessagePatch(message, {
        [`flags.${SYSTEM_ID}.checkReaction`]: { reactions: [], achievement: Number(result.achievement) || 0,
            success: result.success ?? null, failed: false },
    });
}

/** カードの「リアクション」ボタン。識別アクター(選択中所有→割り当て)が技能を選んで判定する。 */
export async function handleCheckReactionClick(message) {
    const f = message.getFlag(SYSTEM_ID, "checkReaction");
    if (!f) return;
    if (f.failed) { ui.notifications.info("この判定は既にリアクションで失敗しています。"); return; }
    if (TnxCheckFlow._damageRolledForCheck(message)) {
        ui.notifications.info("ダメージカードを出した後はリアクションできません。");
        return;
    }
    const identity = resolveUserIdentityActor();
    if (!identity) return;
    if ((f.reactions ?? []).some(r => r.reactorUuid === identity.uuid)) {
        ui.notifications.info(`「${identity.name}」は既にリアクションしています。`);
        return;
    }
    // どの技能がこの判定にリアクションできるかは効果文の領分=資格では絞らない(対決欄も持たない)
    const sel = await selectReactionSkill(identity, [], "other");
    if (!sel) return;
    const { activateItemCheck } = await import("./item-activation.mjs");
    await activateItemCheck(identity, sel.skill, {
        ...(sel.usageId ? { usageId: sel.usageId } : {}),
        reaction: {
            reactionMessageId: null, attackMessageId: message.id, targetIndex: null,
            open: true, mode: "other", selectionMode: "other", confrontation: [], parryGuard: 0,
            activeUsageType: "", activeAttackCategory: "",
            reactorUuid: identity.uuid, reactorName: identity.name, isSelf: false,
        },
    });
}

/**
 * リアクションの判定の完了(completeReactionFromCheck から)。キャラごとに1件を記録し、勝敗を導き直す。
 * 再判定・事後修正の再解決(allowResolved)は同じリアクターの記録を置き換える。
 */
export async function completeCheckReaction(message, payload, result, { suitMismatch = false, allowResolved = false } = {}) {
    const f = message.getFlag(SYSTEM_ID, "checkReaction");
    if (!f) return;
    if (!allowResolved && TnxCheckFlow._damageRolledForCheck(message)) {
        ui.notifications.warn("ダメージカードを出した後はリアクションできません。");
        return;
    }
    const ok = !result.fumble && !suitMismatch && !result.forcedFailure && !result.reactionFailed;
    const entry = {
        reactorUuid: payload.reactorUuid ?? "",
        reactorName: payload.reactorName ?? "?",
        mode: payload.mode ?? "other",
        achievement: Number(result.achievement) || 0,
        established: ok,
        suitMismatch: suitMismatch === true,
    };
    const reactions = foundry.utils.deepClone(f.reactions ?? []);
    const idx = reactions.findIndex(r => r.reactorUuid && r.reactorUuid === entry.reactorUuid);
    if (idx >= 0) {
        if (!allowResolved) return;
        reactions[idx] = entry;
    } else {
        if (allowResolved) return;
        reactions.push(entry);
    }
    await TnxCheckFlow._applyCheckModify(message, { checkReactions: reactions });
}

/** 受付中・リアクション済みの判定カードの描画(フラグ checkReaction からライブ描画)。 */
export function renderCheckReactionCard(message, html) {
    const f = message.getFlag(SYSTEM_ID, "checkReaction");
    if (!f || !html) return;
    const esc = foundry.utils.escapeHTML;
    html.querySelector(".tnx-check-reaction-status")?.remove();

    const { effective } = checkReactionOutcome(f.achievement, f.reactions ?? []);
    if (effective) {
        const section = html.querySelector(".tnx-card__field--total")?.closest(".tnx-card__section")
            ?? html.querySelector(".tnx-card__section");
        section?.append(
            cardField("リアクション", esc(effective.reactorName ?? "?")),
            cardField("リアクション達成値", esc(String(Number(effective.achievement) || 0))));
    }

    const body = html.querySelector(".tnx-card__body");
    if (!body) return;
    const area = document.createElement("div");
    area.className = "tnx-check-reaction-status";
    // リアクションに勝った判定: 目標値のある判定は本文の成否の行が「成功」を示す。リアクションの結果カードは
    // 自身の欄が示す。どちらも無いときだけ勝ったことをここで示す
    const isReactionCard = !!message.getFlag(SYSTEM_ID, "attackReaction");
    const hasBanner = !!body.querySelector(".tnx-card__result--success, .tnx-card__result--failure");
    if (effective && !f.failed && !isReactionCard && !hasBanner) {
        area.appendChild(cardResult(`<i class="fas fa-check"></i> 判定成功<span class="tnx-card__result-note">対決勝利</span>`,
            { modifier: "tnx-card__result--success" }));
    }
    if (!f.failed && !TnxCheckFlow._damageRolledForCheck(message)) {
        const identity = resolveUserIdentityActor({ warn: false });
        const already = identity && (f.reactions ?? []).some(r => r.reactorUuid === identity.uuid);
        if (!already) {
            const wrap = document.createElement("div");
            wrap.className = "tnx-reaction-actions";
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "tnx-chat-btn";
            btn.textContent = "リアクション";
            btn.addEventListener("click", () => handleCheckReactionClick(message));
            wrap.appendChild(btn);
            area.appendChild(wrap);
        }
    }
    if (area.childElementCount) body.appendChild(area);
}
