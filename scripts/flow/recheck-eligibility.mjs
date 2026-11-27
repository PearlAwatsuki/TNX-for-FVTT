import { SYSTEM_ID } from "../constants.mjs";

export function damageRolledForCheck(message) {
    if (message.getFlag(SYSTEM_ID, "attackCheck")?.damageRolled) return true;
    const rc = message.getFlag(SYSTEM_ID, "checkRecheck");
    const attackId = rc?.reaction?.attackMessageId ?? rc?.covering?.attackMessageId
        ?? message.getFlag(SYSTEM_ID, "attackReaction")?.attackMessageId;
    return !!attackId && game.messages?.get(attackId)?.getFlag(SYSTEM_ID, "attackCheck")?.damageRolled === true;
}

export function recheckBlockReason(message) {
    const rc = message.getFlag(SYSTEM_ID, "checkRecheck");
    if (!rc) return "このカードは再判定できません。";
    if (rc.rechecked === true) return "この判定は再判定済みです（再判定は一度だけ）。";
    if (damageRolledForCheck(message)) {
        return "ダメージ算出後はタイミングが合わないため再判定できません。";
    }
    return null;
}
