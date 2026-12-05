/** Restore the ordinary defense before re-evaluating reaction effects. */
export function restoreReactionDefense(target) {
    const out = { ...target };
    if (out.reactionEffectBase) Object.assign(out, out.reactionEffectBase);
    // Compatibility with the abandoned manual result override prototype.
    if (out.manualAvoid && out.beforeManualAvoid) Object.assign(out, out.beforeManualAvoid);
    delete out.reactionEffectBase;
    delete out.manualAvoid;
    delete out.beforeManualAvoid;
    return out;
}

/**
 * 判定失敗の効果は、そのリアクション自身の勝利でだけ効く。複数対象は対象ごとのリアクションとして
 * 防御合成で扱うため、ここでは扱わない(旧カードの回避の上書きは restoreReactionDefense が戻す)。
 */
export function reactionEffectPatch(current, patch = {}) {
    const next = { ...current, ...patch };
    const baseState = patch.state ?? (current.reactionEffectFailed ? current.reactionEffectBaseState
        : current.manualFailure ? current.beforeManualFailure : current.state);
    const targets = (next.targets ?? []).map(restoreReactionDefense);
    let failed = false;
    for (const target of targets) {
        for (const reaction of target.reactions ?? []) {
            if (["fumble", "miss"].includes(baseState) || !reaction.established || !(reaction.achievement >= next.achievement)) continue;
            if (reaction.failsAttack) failed = true;
        }
    }
    return { ...patch, targets, state: failed && !["fumble", "miss"].includes(baseState) ? "failed" : baseState,
        reactionEffectFailed: failed, reactionEffectBaseState: baseState,
        manualFailure: false };
}
