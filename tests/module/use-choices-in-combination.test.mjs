import { beforeAll, afterEach, describe, it, expect, vi } from "vitest";

// 「使うときに選ぶ」欄は、用途を持つアイテムだけでなく、用途に組み合わせてある技能の分も尋ねる
// (〈歪曲〉「使用した武器ひとつを選ぶ」を、別の技能の用途に組み合わせてあるとき)
const asked = [];
let answer = () => true;
vi.mock("../../scripts/flow/item-choices-flow.mjs", async (original) => ({
    ...await original(),
    ensureUseChoices: vi.fn(async (item) => { asked.push(item.id); return answer(item); }),
}));

let activate, Flow;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.applications.sheets = { ...foundry.applications.sheets, ItemSheetV2: class {} };
    ({ activateItemCheck: activate } = await import("../../scripts/flow/item-activation.mjs"));
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
});
afterEach(() => { asked.length = 0; answer = () => true; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const suits = { spade: true, club: true, heart: true, diamond: true };
const skill = (id, type, extra = {}) => ({ id, type, name: id, effects: [], getFlag: () => undefined, flags: {},
    system: { identificationKey: id, actions: [], suits, level: 1, ...extra } });

function setup(usage) {
    vi.stubGlobal("game", { system: { id: "tokyo-nova-axleration" }, messages: new Map(), actors: new Map(), user: { targets: new Set() } });
    const base = skill("base", "generalSkill");
    const parent = skill("parent", "styleSkill", { actions: [{ _id: "u", type: "check", name: "", executionForm: "check",
        effects: [], consumeTargets: [], checkBonuses: [], damageBonuses: [], weaponRefs: [],
        baseSkillRef: { itemId: "base" }, skillRefs: [{ itemId: "added" }], ...usage }] });
    const added = skill("added", "styleSkill");
    const items = [base, parent, added];
    const actor = { id: "a", type: "cast", name: "A", effects: [], system: { actions: [] }, getFlag: () => undefined, statuses: new Set(),
        items: Object.assign(items, { get: id => items.find(i => i.id === id) }), getRollData: () => ({}) };
    for (const i of items) i.actor = actor;
    const open = vi.spyOn(Flow, "open").mockResolvedValue(undefined);
    return { actor, parent, open };
}

describe("用途に組み合わせてある技能の「使うときに選ぶ」欄", () => {
    it("用途を持つ技能のあとに、ベース技能と組み合わせた技能の分も1回ずつ尋ねる", async () => {
        const { actor, parent, open } = setup();
        await activate(actor, parent);
        expect(asked).toEqual(["parent", "base", "added"]);
        expect(open).toHaveBeenCalledTimes(1);
    });

    it("組み合わせた技能の選択をやめたら、判定へ進まない", async () => {
        const { actor, parent, open } = setup();
        answer = item => item.id !== "added";
        expect(await activate(actor, parent)).toBe(false);
        expect(open).not.toHaveBeenCalled();
    });
});
