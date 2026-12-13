import { afterEach, describe, it, expect, vi } from "vitest";
import "../setup.mjs";

// 判定のカードの右クリックメニュー「この判定の達成値を修正する技能を使う」(〈声援〉・2026-12-13)
vi.mock("../../scripts/flow/attack-flow.mjs", () => ({ resolveUserIdentityActor: vi.fn() }));
vi.mock("../../scripts/flow/usage-consumption.mjs", () => ({
    resolveConsumeRowsForActor: vi.fn(() => []), promptConsumption: vi.fn(async () => [{ itemId: "cheer" }]) }));
vi.mock("../../scripts/rules/tnx-formula.mjs", () => ({ evaluateBonusRows: vi.fn(async () => ({ total: 4, sources: [] })) }));
vi.mock("../../scripts/flow/item-activation.mjs", () => ({ activateItemCheck: vi.fn() }));
vi.mock("../../scripts/ui/tnx-dialog.mjs", () => ({ ChoiceButtonDialog: { prompt: vi.fn(async () => null) } }));
vi.mock("../../scripts/flow/tnx-check-flow.mjs", () => ({ TnxCheckFlow: {
    _applyCheckModify: vi.fn(), canManageCheckResult: () => true, suitMismatchLocked: () => false } }));
const { resolveUserIdentityActor } = await import("../../scripts/flow/attack-flow.mjs");
const { TnxCheckFlow } = await import("../../scripts/flow/tnx-check-flow.mjs");
const { openCheckSkillUse, completeCheckModify } = await import("../../scripts/flow/check-skill-use.mjs");
const { activateItemCheck } = await import("../../scripts/flow/item-activation.mjs");
const { evaluateBonusRows } = await import("../../scripts/rules/tnx-formula.mjs");
const { ChoiceButtonDialog } = await import("../../scripts/ui/tnx-dialog.mjs");

const itemsOf = list => {
    const items = new Map(list.map(i => [i.id, i]));
    return Object.assign(items, { [Symbol.iterator]: () => items.values() });
};
const cheerCheck = () => ({ id: "cheer", type: "styleSkill", name: "声援", system: { identificationKey: "cheer", level: 2, levelTotal: 2,
    checkBonusSelf: "@skill.cheer.level * 2", timing: [{ value: "explanation" }],
    actions: [{ _id: "u1", type: "check", settingsVersion: 1, consumeTargets: [] }] } });

afterEach(() => vi.clearAllMocks());

describe("判定のカードの「この判定の達成値を修正する技能を使う」", () => {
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

    it("判定を行う用途は、その判定をして(消費は判定の流れ)、判定した人を対象にする", async () => {
        const cheer = cheerCheck();
        resolveUserIdentityActor.mockReturnValue({ id: "a", items: itemsOf([cheer]) });
        const message = { id: "m1", getFlag: (_s, key) => (key === "checkResult" ? { actorId: "b", result: { achievement: 8 } } : undefined) };
        await openCheckSkillUse(message);
        expect(activateItemCheck).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), cheer,
            { usageId: "u1", checkModify: { messageId: "m1", actorId: "a", sourceItemId: "cheer", usageId: "u1" } });
        expect(TnxCheckFlow._applyCheckModify).not.toHaveBeenCalled();
    });

    it("判定が成立したら、技能の判定の修正を元の判定に積む(消費は済んでいる)", async () => {
        const cheer = cheerCheck();
        const actor = { id: "a", items: itemsOf([cheer]) };
        const target = { id: "m1", getFlag: (_s, key) => (key === "checkResult" ? { actorId: "b", result: { achievement: 8 } } : undefined) };
        globalThis.game = { ...globalThis.game, actors: { get: id => (id === "a" ? actor : null) },
            messages: { get: id => (id === "m1" ? target : null) } };
        await completeCheckModify({ messageId: "m1", actorId: "a", sourceItemId: "cheer", usageId: "u1" }, { success: true, achievement: 5 }, {});
        expect(evaluateBonusRows.mock.calls[0][0].map(r => r.formula)).toEqual(["@skill.cheer.level * 2"]);
        expect(evaluateBonusRows.mock.calls[0][2]).toEqual({ achievement: 8 });
        expect(TnxCheckFlow._applyCheckModify).toHaveBeenCalledWith(target, expect.objectContaining({
            skill: cheer, usageId: "u1", consumeUses: [], provided: { mod: 4, label: "声援" } }));
    });

    it("判定が失敗・ファンブル・スート不一致なら何もしない", async () => {
        const cheer = cheerCheck();
        globalThis.game = { ...globalThis.game, actors: { get: () => ({ id: "a", items: itemsOf([cheer]) }) },
            messages: { get: () => ({ getFlag: () => ({ result: {} }) }) } };
        const cc = { messageId: "m1", actorId: "a", sourceItemId: "cheer", usageId: "u1" };
        await completeCheckModify(cc, { success: false }, {});
        await completeCheckModify(cc, { success: true, fumble: true }, {});
        await completeCheckModify(cc, { success: true }, { suitMismatch: true });
        expect(TnxCheckFlow._applyCheckModify).not.toHaveBeenCalled();
    });
});

describe("判定のカードの「この判定の達成値を修正する技能を使う」の選ぶ画面", () => {
    it("技能が2つ以上あれば「達成値を修正する技能を選ぶ」で選ばせる", async () => {
        const one = cheerCheck();
        const two = { ...cheerCheck(), id: "cheer2", system: { ...cheerCheck().system, identificationKey: "cheer2" } };
        resolveUserIdentityActor.mockReturnValue({ id: "a", items: itemsOf([one, two]) });
        const message = { id: "m1", getFlag: (_s, key) => (key === "checkResult" ? { actorId: "b", result: { achievement: 8 } } : undefined) };
        await openCheckSkillUse(message);
        expect(ChoiceButtonDialog.prompt.mock.calls[0][0].title).toBe("達成値を修正する技能を選ぶ");
    });
});
