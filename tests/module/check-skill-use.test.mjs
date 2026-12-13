import { afterEach, describe, it, expect, vi } from "vitest";
import "../setup.mjs";

// 判定のカードの右クリックメニュー「技能を使う」(〈声援〉・2026-12-13)
vi.mock("../../scripts/flow/attack-flow.mjs", () => ({ resolveUserIdentityActor: vi.fn() }));
vi.mock("../../scripts/flow/usage-consumption.mjs", () => ({
    resolveConsumeRowsForActor: vi.fn(() => []), promptConsumption: vi.fn(async () => [{ itemId: "cheer" }]) }));
vi.mock("../../scripts/rules/tnx-formula.mjs", () => ({ evaluateBonusRows: vi.fn(async () => ({ total: 4, sources: [] })) }));
vi.mock("../../scripts/flow/tnx-check-flow.mjs", () => ({ TnxCheckFlow: {
    _applyCheckModify: vi.fn(), canManageCheckResult: () => true, suitMismatchLocked: () => false } }));
const { resolveUserIdentityActor } = await import("../../scripts/flow/attack-flow.mjs");
const { TnxCheckFlow } = await import("../../scripts/flow/tnx-check-flow.mjs");
const { openCheckSkillUse } = await import("../../scripts/flow/check-skill-use.mjs");

afterEach(() => vi.clearAllMocks());

describe("判定のカードの「技能を使う」", () => {
    it("技能の判定の修正を使う人のデータで出して、その判定に積む", async () => {
        const cheer = { id: "cheer", type: "styleSkill", name: "声援", system: { identificationKey: "cheer", level: 2, levelTotal: 2,
            checkBonusSelf: "@skill.cheer.level * 2", timing: [{ value: "explanation" }],
            actions: [{ _id: "u1", type: "declaration", settingsVersion: 1, consumeTargets: [] }] } };
        const items = new Map([["cheer", cheer]]);
        resolveUserIdentityActor.mockReturnValue({ id: "a", items: Object.assign(items, { [Symbol.iterator]: () => items.values() }) });
        const message = { getFlag: (_s, key) => (key === "checkResult" ? { result: { achievement: 8 } } : undefined) };
        await openCheckSkillUse(message);
        expect(TnxCheckFlow._applyCheckModify).toHaveBeenCalledWith(message, expect.objectContaining({
            skill: cheer, usageId: "u1", consumeUses: [{ itemId: "cheer" }], provided: { mod: 4, label: "声援" } }));
    });
});
