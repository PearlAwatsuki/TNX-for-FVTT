/**
 * @fileoverview アクションを支払うバッドステータスの回復。シートの BS と HUD のホットバーが同じ入口を使う。
 */

import { CONDITION_KINDS } from "../rules/conditions.mjs";
import { actionRecoveryPrompt, planActionRecovery, MAJOR_PAYMENTS } from "../rules/time-boundary.mjs";

/**
 * 確認のうえ、アクションを支払って BS を回復する。
 * @param {Actor} actor
 * @param {string} kind バッドステータスの種類
 * @param {string} name 確認の文に出す名前(「衰弱-2」など値つき)
 */
export async function recoverByAction(actor, kind, name) {
    const prompt = kind ? actionRecoveryPrompt(kind, name) : null;
    if (!prompt) return;
    const { noticeDialog, confirmDialog } = await import("../ui/tnx-dialog.mjs");
    if (actor.system?.actionRank?.inCombat !== true) {
        await noticeDialog({ title: "回復できません",
            content: "<p>カット進行中でないため、アクションを支払って回復することはできません。</p>" });
        return;
    }
    const esc = foundry.utils.escapeHTML;
    const { removeIds, held } = planActionRecovery(actor.effects.contents, kind);
    const kept = held.map(h => `「${esc(h.name)}」は、${h.reason}ため、アクションを支払っても残ります。`).join("<br>");
    if (!removeIds.length) {
        if (kept) await noticeDialog({ title: "回復できません", content: `<p>${kept}</p>` });
        return;
    }
    if (!await confirmDialog({ title: "BS の回復", content: `<p>${esc(prompt.pay)}<br>${esc(prompt.recover)}${kept ? `<br>${kept}` : ""}</p>`,
        yes: "回復する", no: "やめる", width: 460 })) return;
    if (MAJOR_PAYMENTS.has(CONDITION_KINDS[kind]?.payment)) {
        const { TnxCombat } = await import("../combat/tnx-combat.mjs");
        // メジャーアクションの放棄も AR の消費。AR を0未満にはできない
        if (!TnxCombat.canPerformMajorAction(actor)) {
            await noticeDialog({ title: "回復できません",
                content: `<p>AR が足りないため、メジャーアクションを放棄できません（現在の AR ${Number(actor.system?.actionRank?.value) || 0}）。</p>` });
            return;
        }
        await TnxCombat.markMajorAction(actor);
    }
    await actor.deleteEmbeddedDocuments("ActiveEffect", removeIds);
}
