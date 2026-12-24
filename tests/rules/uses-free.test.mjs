import { describe, it, expect } from "vitest";
import "../setup.mjs";

// その技能の使用回数を消費しない(〈霞斬りⅡ〉)
const { parseEffectTargetKey, gatherUsesFreeKeys } = await import("../../scripts/data/item/helpers.mjs");
const { resolveConsumeRowsForActor } = await import("../../scripts/flow/usage-consumption.mjs");

const skill = (id, key, remaining) => ({ id, name: key, type: "styleSkill",
    system: { identificationKey: key, uses: { isLimit: true, max: 3, value: remaining, spent: 3 - remaining, maxTotal: 3 } } });
const actorWith = (items, effects) => ({ id: "a", items: Object.assign([...items], { get: id => items.find(i => i.id === id), contents: items }),
    effects, system: {} });

describe("キー uses.free.<識別キー>", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("uses.free.kasumigiri")).toMatchObject({ scope: "usesFree", selector: "kasumigiri" });
    });
    it("効果から識別キーを集める", () => {
        const keys = gatherUsesFreeKeys([{ active: true, changes: [{ key: "uses.free.kasumigiri", value: "" }] },
            { active: false, changes: [{ key: "uses.free.other", value: "" }] }]);
        expect([...keys]).toEqual(["kasumigiri"]);
    });
});

describe("消費の行から外す", () => {
    it("〈霞斬りⅡ〉を持つと、組み合わせた〈霞斬り〉の使用回数の行が無くなる(0でも使える)", () => {
        const k = skill("k", "kasumigiri", 0);
        const free = { id: "e", name: "霞斬りⅡ", active: true, changes: [{ key: "uses.free.kasumigiri", value: "" }], flags: {} };
        const targets = [{ itemId: "k", resource: "uses", amount: 1 }];
        expect(resolveConsumeRowsForActor(actorWith([k], []), null, targets).length).toBe(1);
        expect(resolveConsumeRowsForActor(actorWith([k], [free]), null, targets)).toEqual([]);
    });
    it("組み合わせたときだけの条件は、この判定の文脈で読む(〈不滅の熱情Ⅱ〉)", () => {
        const k = skill("k", "undying_passion", 0);
        const free = { id: "e", name: "不滅の熱情Ⅱ", active: true, changes: [{ key: "system.uses.free.undying_passion[combined.undying_passion_2==1]", value: "" }], flags: {} };
        const targets = [{ itemId: "k", resource: "uses", amount: 1 }];
        const rows = (skillKeys) => resolveConsumeRowsForActor(actorWith([k], [free]), null, targets, { checkContext: { skillKeys } });
        expect(rows(["undying_passion"])).toHaveLength(1);
        expect(rows(["undying_passion", "undying_passion_2"])).toEqual([]);
    });
    it("使用回数を消費しない技能の用途でも、【AR】の行は残す", () => {
        const k = skill("k", "kasumigiri", 0);
        const free = { id: "e", name: "霞斬りⅡ", active: true, changes: [{ key: "uses.free.kasumigiri", value: "" }], flags: {} };
        const actor = { ...actorWith([k], [free]), system: { actionRank: { value: 1 } } };
        const rows = resolveConsumeRowsForActor(actor, k, [{ type: "actionRank", itemId: "", resource: "uses", amount: 1 }, { itemId: "", resource: "uses", amount: 1 }]);
        expect(rows.map(r => r.kind)).toEqual(["ar"]);
    });
});
