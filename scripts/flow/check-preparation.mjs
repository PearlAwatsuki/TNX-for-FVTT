import { usageWeaponSettingsInput } from "../rules/attack-weapons.mjs";
import { resolveUsageSettings } from "../rules/usage-skill-sync.mjs";

/** 判定に参加する技能から導いた用途の設定(個別移行前の用途は導かない)。 */
function suppliedReactionSettings(context) {
    const actor = game.actors?.get(context.actorId);
    const parent = actor?.items.get(context.sourceItemId);
    if (context.usageSettingsInput?.settingsVersion !== 1 || !parent) return {};
    const input = { ...context.usageSettingsInput, skillRefs: (context.skillIds ?? []).map(itemId => ({ itemId })) };
    return resolveUsageSettings(input, parent, id => actor.items.get(id),
        usageWeaponSettingsInput(actor, input, parent)).effective;
}

/** 用途固有の指定を終えてから、共通のカード判定へ進む。 */
export async function prepareCheckContext(context) {
    const prepared = foundry.utils.deepClone(context);
    const esc = value => foundry.utils.escapeHTML(String(value ?? ""));
    const ask = (title, content, read) => foundry.applications.api.DialogV2.wait({
        window: { title },
        classes: ["tokyo-nova", "tnx-dialog"],
        content,
        buttons: [
            { action: "ok", label: "判定へ進む", default: true,
                callback: (_event, _button, dialog) => read(dialog.element) },
            { action: "cancel", label: "キャンセル", callback: () => false },
        ],
        close: () => false,
        rejectClose: false,
    });

    // 複数対象(技能の設定): 選んだ他の対象それぞれへのリアクションとしても扱う。対象は判定の前に選ぶ
    const reaction = prepared.reaction;
    const opposed = reaction && !reaction.open
        ? game.messages.get(reaction.attackMessageId)?.getFlag(game.system.id, "attackCheck") : null;
    if (opposed) {
        const targets = (opposed.targets ?? []).filter((_target, index) => index !== reaction.targetIndex);
        let protectedTargetUuids = [];
        if (targets.length && suppliedReactionSettings(prepared).reactionMultiTarget === true) {
            const result = await ask("複数対象", `<fieldset>${targets.map(target =>
                `<label class="tnx-dialog-check-row"><input type="checkbox" name="protect" value="${esc(target.uuid)}"
                    ${(reaction.protectedTargetUuids ?? []).includes(target.uuid) ? "checked" : ""}>${esc(target.name)}</label>`).join("")}
                </fieldset>`, element => ({
                protectedTargetUuids: [...element.querySelectorAll('[name="protect"]:checked')].map(input => input.value),
            }));
            if (!result || typeof result !== "object") return null;
            protectedTargetUuids = result.protectedTargetUuids;
        }
        prepared.reaction = { ...reaction, protectedTargetUuids };
    }

    if (prepared.editableTargetValue) {
        const result = await ask("目標値の指定", `<label>目標値
            <input type="number" name="targetValue" value="${esc(prepared.targetValue)}"></label>`, element => {
            const input = element.querySelector('[name="targetValue"]');
            return { targetValue: input.value === "" ? null : input.valueAsNumber };
        });
        if (!result || typeof result !== "object") return null;
        if (result.targetValue !== null && !Number.isFinite(result.targetValue)) return null;
        // 人が入れた目標値は、判定の画面で技能を足しても用途の設定から導き直さない(〈エンコ〉に〈コネ〉を足す)
        if (result.targetValue !== (prepared.targetValue ?? null)) prepared.targetValueFromUsage = false;
        prepared.targetValue = result.targetValue;
    }
    return prepared;
}
