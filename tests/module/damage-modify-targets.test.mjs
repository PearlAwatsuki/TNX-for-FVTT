import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from "vitest";

// ダメージのカードから使う判定(damageModify)の対象は、カードで選んだ対象の行。
// 用途の対象が「単体」でも、トークンのターゲットを求めない
const ctxMock = vi.hoisted(() => vi.fn(async (actor, item, usage) => ({ actorId: actor.id, type: "skillCheck", skillIds: [item.id],
    sourceItemId: item.id, sourceUsageId: usage._id })));
vi.mock("../../scripts/flow/usage-check-context.mjs", async original => ({ ...await original(), buildUsageCheckContext: ctxMock }));
vi.mock("../../scripts/session/vehicle-state.mjs", async original => ({ ...await original(),
    ghostCanInteract: () => true, preparedVehicle: () => null }));
let activate, Flow;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.applications.sheets = { ...foundry.applications.sheets, ItemSheetV2: class {} };
    ({ activateItemCheck: activate } = await import("../../scripts/flow/item-activation.mjs"));
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
});
beforeEach(() => {
    const card = { id: "card", getFlag: (scope, key) => key === "damageRoll"
        ? { targets: [{ uuid: "Actor.a", name: "甲" }, { uuid: "Actor.b", name: "乙" }] } : undefined };
    vi.stubGlobal("game", { system: { id: "tokyo-nova-axleration" }, messages: new Map([["card", card]]), actors: new Map(), packs: new Map() });
    vi.spyOn(Flow, "open").mockResolvedValue(undefined);
    ctxMock.mockClear();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); Flow._context = null; });

function fixture() {
    const usage = { _id: "u", type: "check", name: "", settingsVersion: 1, target: "single" };
    const item = { id: "goddess", type: "styleSkill", name: "戦女神", isOwner: true,
        system: { identificationKey: "war_goddess", level: 1, suits: { spade: true }, actions: [usage] } };
    const items = [item]; items.get = id => items.find(s => s.id === id);
    const actor = { id: "actor", items, system: {}, type: "cast" };
    return { actor, item };
}

describe("ダメージのカードから使う判定の対象", () => {
    it("カードで選んだ対象の行を、判定の対象として渡す", async () => {
        const { actor, item } = fixture();
        await activate(actor, item, { usageId: "u", damageModify: { messageId: "card", actorId: "actor", targetIndices: [1], rows: [] } });
        expect(ctxMock).toHaveBeenCalledWith(actor, item, expect.objectContaining({ _id: "u" }),
            expect.objectContaining({ presetTargetRefs: [{ uuid: "Actor.b", name: "乙" }] }));
    });
    it("ほかの人が与えるダメージを増やす技能(〈戦女神〉)では、ダメージの算出を行なう人を判定の対象として渡す", async () => {
        const { actor, item } = fixture();
        const attacker = { uuid: "Actor.z", name: "攻撃した人" };
        const card = { id: "card", getFlag: (scope, key) => key === "damageRoll"
            ? { attackerUuid: "Actor.z", targets: [{ uuid: "Actor.a", name: "甲" }] } : undefined };
        game.messages.set("card", card);
        vi.stubGlobal("fromUuidSync", uuid => (uuid === "Actor.z" ? attacker : null));
        const damageModify = { messageId: "card", actorId: "actor", targetIndices: [0], rows: [], atAttacker: true };
        await activate(actor, item, { usageId: "u", damageModify });
        expect(ctxMock).toHaveBeenCalledWith(actor, item, expect.objectContaining({ _id: "u" }),
            expect.objectContaining({ presetTargetRefs: [{ uuid: "Actor.z", name: "攻撃した人" }] }));
    });
    it("攻撃のカードの「カバーリング」から使う判定では、カバーする対象を判定の対象として渡す", async () => {
        const { actor, item } = fixture();
        const attack = { id: "atk", getFlag: (scope, key) => key === "attackCheck"
            ? { targets: [{ uuid: "Actor.c", name: "丙" }, { uuid: "Actor.d", name: "丁" }] } : undefined };
        game.messages.set("atk", attack);
        item.system.actions[0].type = "covering";
        await activate(actor, item, { usageId: "u", covering: { attackMessageId: "atk", targetUuid: "Actor.d", usageId: "u" } });
        expect(ctxMock).toHaveBeenCalledWith(actor, item, expect.objectContaining({ _id: "u" }),
            expect.objectContaining({ presetTargetRefs: [{ uuid: "Actor.d", name: "丁" }] }));
    });
    it("ダメージのカードからでない判定では、対象を渡さない", async () => {
        const { actor, item } = fixture();
        await activate(actor, item, { usageId: "u" });
        expect(ctxMock.mock.calls[0][3]?.presetTargetRefs).toBeUndefined();
    });
});
