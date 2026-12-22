import { describe, it, expect, vi, beforeEach } from "vitest";

// 判定の文脈(buildUsageCheckContext)に対象を渡したら、トークンのターゲットから対象を解決しない
const resolveTargets = vi.hoisted(() => vi.fn(async () => null));
const effectPayload = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../scripts/flow/target-resolution.mjs", () => ({ resolveUsageTargetRefs: resolveTargets }));
vi.mock("../../scripts/flow/usage-consumption.mjs", () => ({ resolveConsumeRowsForActor: () => [], promptConsumption: async () => ({}), withAttackWeaponUses: (targets) => targets ?? [] }));
vi.mock("../../scripts/flow/usage-effects.mjs", () => ({ prepareUsageEffectPayload: effectPayload }));
const { buildUsageCheckContext } = await import("../../scripts/flow/usage-check-context.mjs");

function fixture() {
    const usage = { _id: "u", type: "check", name: "", settingsVersion: 1, target: "single", skillRefs: [] };
    const item = { id: "goddess", type: "styleSkill", name: "戦女神",
        system: { identificationKey: "war_goddess", level: 1, suits: { spade: true }, timing: [{ value: "onCalcDmage" }], actions: [usage] } };
    const items = [item]; items.get = id => items.find(s => s.id === id);
    return { actor: { id: "actor", uuid: "Actor.actor", items, system: {}, type: "cast" }, item, usage };
}

describe("buildUsageCheckContext の presetTargetRefs", () => {
    beforeEach(() => { resolveTargets.mockClear(); effectPayload.mockClear(); });
    it("渡した対象を使い、トークンのターゲットを求めない", async () => {
        const { actor, item, usage } = fixture();
        const preset = [{ uuid: "Actor.b", name: "乙" }];
        const ctx = await buildUsageCheckContext(actor, item, usage, { presetTargetRefs: preset });
        expect(resolveTargets).not.toHaveBeenCalled();
        expect(ctx).not.toBeNull();
        expect(ctx.usageEffectTargets).toEqual(preset);
        expect(effectPayload).toHaveBeenCalledWith(actor, item, usage, { targetOverride: preset });
    });
    it("渡さなければ、これまでどおりトークンのターゲットから解決する(中止なら null)", async () => {
        const { actor, item, usage } = fixture();
        expect(await buildUsageCheckContext(actor, item, usage)).toBeNull();
        expect(resolveTargets).toHaveBeenCalledOnce();
    });
});
