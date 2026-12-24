import { describe, it, expect, vi, beforeAll } from "vitest";
import { JSDOM } from "jsdom";
import { ListSelectionDialog } from "../../scripts/ui/tnx-dialog.mjs";

const skill = (id, extra = {}) => ({ id, type: "styleSkill", system: {
    identificationKey: id, checkBonusSelf: "@item.self.system.levelTotal",
    dealsDamage: true, damageBonusSelf: "2", damageType: "P", ...extra,
} });
describe("recheck runtime choices", () => {
    let Flow, renderRecheckButton;
    beforeAll(async () => {
        foundry.applications.api.ApplicationV2 = class {};
        foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
        ({ TnxCheckFlow: Flow, renderRecheckButton } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    });
    it("does not add inline recheck controls or activate on ordinary achievement clicks", async () => {
        const dom = new JSDOM('<div class="tnx-card"><div class="tnx-card__field"><span class="tnx-card__field-label">達成値</span><span class="tnx-card__field-value--total">20</span></div></div>');
        vi.stubGlobal("document", dom.window.document);
        vi.stubGlobal("game", { user: {}, actors: new Map([["a", { isOwner: true }]]) });
        const rc = { actorId: "a" };
        const message = { getFlag: (_scope, key) => key === "checkRecheck" ? rc : null };
        const block = vi.spyOn(Flow, "recheckBlockReason").mockReturnValue(null);
        const start = vi.spyOn(Flow, "startRecheck").mockResolvedValue(true);
        Flow._clickState = null;
        renderRecheckButton(message, document.body);
        renderRecheckButton(message, document.body);
        expect(document.querySelectorAll(".tnx-result-recheck, .tnx-result-modify, .tnx-recheck-block")).toHaveLength(0);
        const achievement = document.querySelector(".tnx-card__field-value--total");
        expect(achievement.title).toBe("");
        achievement.click();
        await Promise.resolve();
        expect(start).not.toHaveBeenCalled();
        block.mockRestore(); start.mockRestore(); vi.unstubAllGlobals();
        dom.window.close();
    });
    it.each([false, true])("adds and removes skill modifiers and limited uses (recheck=%s)", async isRecheck => {
        const a = skill("a", { suits: { spade: true } });
        const b = skill("b", { suits: { spade: true }, damageType: "S", uses: { isLimit: true, max: 2, spent: 0 } });
        const actor = { id: "actor", system: {}, items: new Map([["a", a], ["b", b]]) };
        vi.stubGlobal("game", { actors: new Map([["actor", actor]]), packs: new Map(), items: [], tnx: {} });
        const block = vi.spyOn(Flow, "_activationBlockReason").mockReturnValue(null);
        const refresh = vi.spyOn(Flow, "_refreshDialog").mockImplementation(() => {});
        const consumption = vi.spyOn(ListSelectionDialog, "prompt").mockResolvedValue(["b:uses"]);
        const ctx = { actorId: "actor", type: "skillCheck", isRecheck, sourceItemId: "a",
            baseSkillIds: ["a"], skillIds: ["a"], dialogAddedSkillIds: [], baseConsumeUses: [],
            usageSettingsInput: { settingsVersion: 1, type: "physicalAttack", skillRefs: [] },
            attack: { isAttack: true, category: "physical", damageBonuses: [] } };
        Flow._context = ctx;
        expect(await Flow.addDialogSkill("b")).toBe(true);
        expect(ctx.consumeUses).toEqual([expect.objectContaining({ actorId: actor.id, itemId: "b", kind: "uses", amount: 1, paymentId: expect.any(String) })]);
        consumption.mockRestore();
        expect(ctx.skillIds).toEqual(["a", "b"]);
        expect(ctx.checkBonuses.map(row => row.source)).toEqual(["a", "b"]);
        expect(ctx.attack.damageTypeOptions).toEqual(["P", "S"]);
        expect(ctx.attack.damageType).toBe("P");
        a.system.damageType = "I";
        expect(await Flow.removeDialogSkill("b")).toBe(true);
        expect(ctx.skillIds).toEqual(["a"]);
        expect(ctx.checkBonuses.map(row => row.source)).toEqual(["a"]);
        expect(ctx.attack.damageBonuses.map(row => row.source)).toEqual(["a"]);
        expect(ctx.attack.damageType).toBe("I");
        expect(ctx.attack.damageTypeOptions).toEqual(["I"]);
        expect(ctx.consumeUses).toEqual([]);
        Flow._context = null;
        block.mockRestore(); refresh.mockRestore(); vi.unstubAllGlobals();
    });
    it("組み合わせた技能の「使うときに選ぶ」欄を尋ね、やめたら組み合わせない(全弾集中「判定を行なう時に搭載兵器をひとつ選択」)", async () => {
        const a = skill("a", { suits: { spade: true } });
        const updates = [];
        const b = { ...skill("b", { suits: { spade: true } }), name: "全弾集中", effects: new Map(),
            flags: { "tokyo-nova-axleration": { choices: [{ key: "a", label: "搭載兵器", kind: "option", timing: "use", options: [{ value: "w1", label: "砲" }] }] } },
            update: async (u) => { updates.push(u); }, updateEmbeddedDocuments: async () => {} };
        const actor = { id: "actor", system: {}, items: new Map([["a", a], ["b", b]]) };
        b.actor = actor;
        vi.stubGlobal("game", { actors: new Map([["actor", actor]]), packs: new Map(), items: [], tnx: {} });
        const block = vi.spyOn(Flow, "_activationBlockReason").mockReturnValue(null);
        const refresh = vi.spyOn(Flow, "_refreshDialog").mockImplementation(() => {});
        const { DialogV2 } = foundry.applications.api;
        const base = () => ({ actorId: "actor", type: "skillCheck", sourceItemId: "a", baseSkillIds: ["a"], skillIds: ["a"],
            dialogAddedSkillIds: [], baseConsumeUses: [], usageSettingsInput: { settingsVersion: 1, type: "check", skillRefs: [] } });
        const cancel = vi.spyOn(DialogV2, "wait").mockResolvedValue(null);
        Flow._context = base();
        expect(await Flow.addDialogSkill("b")).toBe(false);
        expect(Flow._context.dialogAddedSkillIds).toEqual([]);
        cancel.mockRestore();
        const ok = vi.spyOn(DialogV2, "wait").mockResolvedValue({ value: { a: ["w1"] } });
        Flow._context = base();
        expect(await Flow.addDialogSkill("b")).toBe(true);
        expect(updates.at(-1)["flags.tokyo-nova-axleration.choices"][0].value).toEqual(["w1"]);
        ok.mockRestore();
        Flow._context = null;
        block.mockRestore(); refresh.mockRestore(); vi.unstubAllGlobals();
    });
    it("先に足した技能の効果で使用回数を消費しなくなるなら、使用回数0の技能も消費を尋ねずに足せる", async () => {
        const a = skill("a", { suits: { spade: true } });
        const b = skill("b", { suits: { spade: true }, uses: { isLimit: true, max: 1, spent: 1 } });
        const free = { ...skill("free", { suits: { spade: true } }), name: "Ⅱ", effects: [{ id: "e", name: "Ⅱ", active: true, disabled: false, transfer: true, flags: {},
            changes: [{ key: "system.uses.free.b[combined.free==1]", type: "add", value: "1" }] }] };
        const items = new Map([["a", a], ["b", b], ["free", free]]);
        items[Symbol.iterator] = () => items.values();
        const actor = { id: "actor", system: {}, items };
        vi.stubGlobal("game", { actors: new Map([["actor", actor]]), packs: new Map(), items: [], tnx: {} });
        const block = vi.spyOn(Flow, "_activationBlockReason").mockReturnValue(null);
        const refresh = vi.spyOn(Flow, "_refreshDialog").mockImplementation(() => {});
        const prompt = vi.spyOn(ListSelectionDialog, "prompt").mockResolvedValue(null);
        Flow._context = { actorId: "actor", type: "skillCheck", sourceItemId: "a", baseSkillIds: ["a"], skillIds: ["a"],
            dialogAddedSkillIds: [], baseConsumeUses: [], usageSettingsInput: { settingsVersion: 1, type: "check", skillRefs: [] } };
        expect(await Flow.addDialogSkill("free")).toBe(true);
        expect(await Flow.addDialogSkill("b")).toBe(true);
        expect(prompt).not.toHaveBeenCalled();
        expect(Flow._context.consumeUses).toEqual([]);
        Flow._context = null;
        prompt.mockRestore(); block.mockRestore(); refresh.mockRestore(); vi.unstubAllGlobals();
    });
    it("preserves legacy recheck values without inferring their provenance", async () => {
        const a = skill("a", { suits: { spade: true } });
        const actor = { id: "actor", system: {}, items: new Map([["a", a]]) };
        vi.stubGlobal("game", { actors: new Map([["actor", actor]]), packs: new Map(), items: [], tnx: {} });
        const attack = { isAttack: true, category: "physical", damageType: "X", damageTypeOptions: ["X", "S"],
            damageBonuses: [{ source: "a", formula: "17" }], damageBonusSelfCondition: { kind: "wet", mode: "only", key: "" } };
        const ctx = { actorId: "actor", type: "skillCheck", isRecheck: true, sourceItemId: "a",
            baseSkillIds: ["a"], dialogAddedSkillIds: [], checkBonusSelf: "13", checkBonusSelfStackable: true,
            checkBonuses: [{ source: "a", formula: "11" }], attack: structuredClone(attack) };
        Flow._context = ctx;
        await Flow._rebuildDialogSkillContext();
        expect(ctx.checkBonusSelf).toBe("13");
        expect(ctx.checkBonuses).toEqual([{ source: "a", formula: "11" }]);
        expect(ctx.attack).toMatchObject(attack);
        Flow._context = null;
        vi.unstubAllGlobals();
    });
    it("再判定は元の判定の組み合わせのまま開き直し、使用回数を消費しない", async () => {
        const a = skill("a", { suits: { spade: true } });
        const b = skill("b", { suits: { spade: true }, damageType: "S" });
        b.name = "B";
        const actor = { id: "actor", isOwner: true, system: {}, items: new Map([["a", a], ["b", b]]) };
        vi.stubGlobal("game", { user: { isGM: false }, actors: new Map([["actor", actor]]) });
        const rc = { actorId: "actor", type: "skillCheck", sourceItemId: "a", skillIds: ["a"], validSuits: ["spade"],
            usageKind: "attack", usageType: "physicalAttack", attackWeaponKind: "ranged", usageTiming: { value: "major" },
            usageSettingsInput: { settingsVersion: 1, type: "physicalAttack", checkBonusSelf: "9", skillRefs: [] },
            checkBonuses: [], checkBonusSelf: "9", attack: { isAttack: true, category: "physical", damageBonuses: [] } };
        const message = { id: "m", getFlag: () => rc };
        const block = vi.spyOn(Flow, "recheckBlockReason").mockReturnValue(null);
        const open = vi.spyOn(Flow, "open").mockResolvedValue();
        await Flow.startRecheck(message);
        const context = open.mock.calls[0][0];
        expect(Flow._buildRecheckContext(context)).toMatchObject({
            usageKind: "attack", usageType: "physicalAttack", attackWeaponKind: "ranged", usageTiming: { value: "major" },
        });
        expect(context.skillIds).toEqual(["a"]);
        expect(context.checkBonusSelf).toBe("9");
        expect(context.consumeUses).toEqual([]);
        expect(context.isRecheck).toBe(true);
        expect(rc.skillIds).toEqual(["a"]);
        open.mockRestore(); block.mockRestore(); vi.unstubAllGlobals();
    });
});
