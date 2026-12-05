import { beforeAll, afterEach, describe, it, expect, vi } from "vitest";
import { reactionEffectPatch } from "../../scripts/rules/reaction-effects.mjs";
import { TnxSocketHandler } from "../../scripts/core/tnx-socket-handler.mjs";

const reaction = (extra = {}) => ({ established: true, achievement: 15, protectedTargetUuids: ["b"], failsAttack: true, ...extra });
const attack = (reactions = [reaction()]) => ({ achievement: 15, state: "active", targets: [
    { uuid: "a", state: "miss", resolution: "dodge", reactions },
    { uuid: "b", state: "pending", resolution: null, reactions: [] },
] });

describe("判定失敗は、そのリアクション自身の勝利でだけ効く", () => {
    it("同値で効き、攻撃側が上回れば外れる。他の対象は書き換えない", () => {
        const original = attack();
        const won = { ...original, ...reactionEffectPatch(original) };
        expect(won.state).toBe("failed");
        expect(won.targets[1].state).toBe("pending");
        const lost = reactionEffectPatch(won, { achievement: 16 });
        expect(lost.state).toBe("active");
    });
    it.each([false, true])("負けた・不成立のリアクションでは効かない (established=%s)", established => {
        expect(reactionEffectPatch(attack([reaction({ established, achievement: 14 })])).state).toBe("active");
    });
    it("判定失敗を持たないリアクションの勝利では効かない", () => {
        expect(reactionEffectPatch(attack([reaction({ failsAttack: false })])).state).toBe("active");
    });
    it("攻撃のファンブルを持ち越さない", () => {
        const original = attack();
        const won = { ...original, ...reactionEffectPatch(original) };
        const result = reactionEffectPatch(won, { state: "fumble" });
        expect(result.state).toBe("fumble");
        expect(result.reactionEffectFailed).toBe(false);
    });
    it("旧カードの回避の上書きは元へ戻す", () => {
        const old = attack([reaction({ failsAttack: false })]);
        old.targets[1] = { ...old.targets[1], state: "miss", resolution: "areaCover",
            reactionEffectBase: { state: "pending", resolution: null, reactionAchievement: null, diff: null, parryGuard: 0 } };
        const result = reactionEffectPatch(old);
        expect(result.targets[1].state).toBe("pending");
        expect(result.targets[1].reactionEffectBase).toBeUndefined();
    });
});

let Flow, completeReaction;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.utils.deepClone = structuredClone;
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ completeReactionFromCheck: completeReaction } = await import("../../scripts/flow/attack-flow.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); Flow._context = null; });

it("records pre-roll selections without mutating a saved reroll snapshot", () => {
    const saved = { open: false, attackMessageId: "attack", protectedTargetUuids: [] };
    Flow._context = { reaction: saved };
    Flow.setReactionOptions({ protectedTargetUuids: ["b"], failsAttack: true });
    expect(saved.protectedTargetUuids).toEqual([]);
    expect(Flow._buildRecheckContext(Flow._context).reaction).toMatchObject({ protectedTargetUuids: ["b"], failsAttack: true });
});

it("re-evaluates the same reaction after its achievement is corrected", async () => {
    let flags = attack([]);
    flags.targets[0].state = "pending";
    const message = { id: "attack", getFlag: () => flags };
    vi.stubGlobal("game", { messages: new Map([["attack", message]]) });
    const patch = vi.spyOn(TnxSocketHandler, "applyMessagePatch").mockImplementation(async (_m, data) => { flags = { ...flags, ...data }; });
    const payload = { attackMessageId: "attack", reactionMessageId: "r", reactorUuid: "reactor", targetIndex: 0, isSelf: true, mode: "dodge", protectedTargetUuids: ["b"], failsAttack: true };
    await completeReaction(payload, { achievement: 15 });
    expect(flags.state).toBe("failed");
    expect(flags.targets[1].state).toBe("miss");
    await completeReaction(payload, { achievement: 14 }, { allowResolved: true });
    expect(flags.state).toBe("active");
    expect(flags.targets[1].state).toBe("pending");
    expect(flags.targets[0].state).toBe("hit");
    expect(patch).toHaveBeenCalledTimes(2);
    await completeReaction(payload, { achievement: 18 }, { allowResolved: true });
    expect(flags.state).toBe("failed");
    await completeReaction(payload, { achievement: 18, fumble: true }, { allowResolved: true });
    expect(flags.state).toBe("active");
    expect(flags.targets[1].state).toBe("pending");
});

it("re-evaluates effects when the attack achievement is corrected", async () => {
    const original = attack();
    const flags = { ...original, ...reactionEffectPatch(original) };
    const message = { getFlag: (_scope, key) => key === "attackCheck" ? flags : null };
    const patch = { "flags.tokyo-nova-axleration.attackCheck.achievement": 16 };
    await Flow._resolveReactionEffects(message, patch);
    expect(patch["flags.tokyo-nova-axleration.attackCheck.state"]).toBe("active");
    expect(patch["flags.tokyo-nova-axleration.attackCheck.targets"][1].state).toBe("pending");
});

it("複数対象: 選んだ対象それぞれへのリアクションになり、負けてもパリーの受け値が効く", async () => {
    let flags = attack([]);
    flags.targets[0].state = "pending";
    flags.category = "physical";
    const message = { id: "attack", getFlag: () => flags };
    vi.stubGlobal("game", { messages: new Map([["attack", message]]) });
    vi.stubGlobal("fromUuid", async () => null);
    vi.spyOn(TnxSocketHandler, "applyMessagePatch").mockImplementation(async (_m, data) => { flags = { ...flags, ...data }; });
    const payload = { attackMessageId: "attack", reactionMessageId: "r", reactorUuid: "reactor", reactorName: "R",
        targetIndex: 0, isSelf: false, mode: "parry", parryGuardBase: 4, protectedTargetUuids: ["b"] };
    await completeReaction(payload, { achievement: 10 });
    for (const t of flags.targets) {
        expect(t.state).toBe("pending");
        expect(t.parryGuard).toBe(4);
        expect(t.reactions).toHaveLength(1);
        expect(t.reactions[0].isSelf).toBe(false);
    }
    await completeReaction(payload, { achievement: 15 }, { allowResolved: true });
    expect(flags.targets.map(t => t.state)).toEqual(["miss", "miss"]);
    expect(flags.targets[1].reactions).toHaveLength(1);
    expect(flags.state).toBe("active");
});

it("ダメージ軽減は攻撃の系統で絞り、成立したリアクションの最大1つが効く", async () => {
    let flags = attack([]);
    flags.targets[0].state = "pending";
    flags.category = "mental";
    const message = { id: "attack", getFlag: () => flags };
    vi.stubGlobal("game", { messages: new Map([["attack", message]]) });
    vi.stubGlobal("fromUuid", async () => null);
    vi.spyOn(TnxSocketHandler, "applyMessagePatch").mockImplementation(async (_m, data) => { flags = { ...flags, ...data }; });
    const row = (formula, mental) => ({ formula, source: "", label: "x", categories: { physical: true, mental, social: true } });
    const payload = { attackMessageId: "attack", reactionMessageId: "r", reactorUuid: "reactor", targetIndex: 0, isSelf: true,
        mode: "dodge", damageReductions: [row("3", true), row("7", false)] };
    await completeReaction(payload, { achievement: 10 });
    expect(flags.targets[0].state).toBe("hit");
    expect(flags.targets[0].damageReduction).toBe(3);
});

it("ダメージカードの対象行へダメージ軽減を引き継ぐ(カバーした側には付けない)", async () => {
    const { buildDamageTargets } = await import("../../scripts/flow/damage-flow.mjs");
    const rows = buildDamageTargets([{ uuid: "a", name: "A", parryGuard: 2, damageReduction: 5 },
        { uuid: "b", name: "B", damageReduction: 4, coveredBy: { uuid: "c", name: "C" } }]);
    expect(rows.map(r => r.damageReduction)).toEqual([5, 0]);
});
