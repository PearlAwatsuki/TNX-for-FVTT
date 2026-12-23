import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 攻撃する側から、相手のパリーの受け値・ドッジ・防御力を変える欄
const { resolveUsageSettings } = await import("../../scripts/rules/usage-skill-sync.mjs");
const { opposingParryGuard, opposingDodgeSources } = await import("../../scripts/rules/opposing-mods.mjs");
const { defenceAgainstAttack } = await import("../../scripts/rules/damage.mjs");

const all = { spade: true, club: true, heart: true, diamond: true };
const skill = (id, extra = {}) => ({ id, name: `技能${id}`, type: "styleSkill", system: {
    identificationKey: `key_${id}`, suits: all, level: 2, dealsDamage: true, ...extra } });
const usage = (type, refs = []) => ({ _id: "u1", settingsVersion: 1, type, executionForm: "check",
    baseSkillRef: { itemId: "" }, skillRefs: refs.map(itemId => ({ itemId })) });
const getter = items => id => items.find(i => i.id === id) ?? null;

describe("技能・武器の欄から行を集める", () => {
    it("攻撃の用途では、参加した技能の2つの欄が行になる(@item.self は識別キーへ)", () => {
        const crush = skill("a", { opposingParryGuardBonus: "-(@item.self.system.level*2)", targetDefenceBonus: "-5" });
        const parent = skill("p");
        const eff = resolveUsageSettings(usage("physicalAttack", ["a"]), parent, getter([crush])).effective;
        expect(eff.opposingParryGuardBonuses).toEqual([expect.objectContaining({ label: "技能a", formula: "-(@item.key_a.system.level*2)" })]);
        expect(eff.targetDefenceBonuses).toEqual([expect.objectContaining({ formula: "-5", vehicleOnly: false })]);
    });
    it("使用武器の3つの欄も行になる(防御力はヴィークルの防御力だけにもできる)", () => {
        const weapon = { id: "w", name: "試験の槍", type: "weapon", system: { identificationKey: "spear", opposingParryGuardBonus: "-2",
            opposingDodgeBonus: "-3", targetDefenceBonus: "-5", targetDefenceVehicleOnly: true } };
        const eff = resolveUsageSettings(usage("physicalAttack"), skill("p"), getter([]), { weapons: [weapon] }).effective;
        expect(eff.opposingParryGuardBonuses).toEqual([expect.objectContaining({ label: "試験の槍", formula: "-2" })]);
        expect(eff.opposingDodgeBonuses).toEqual([expect.objectContaining({ formula: "-3" })]);
        expect(eff.targetDefenceBonuses).toEqual([expect.objectContaining({ formula: "-5", vehicleOnly: true })]);
    });
    it("攻撃でない用途では行にならない", () => {
        const crush = skill("a", { opposingParryGuardBonus: "-4", targetDefenceBonus: "-5" });
        const spear = { id: "w", name: "試験の槍", type: "weapon", system: { identificationKey: "spear", opposingDodgeBonus: "-3" } };
        const eff = resolveUsageSettings(usage("check", ["a"]), skill("p"), getter([crush]), { weapons: [spear] }).effective;
        expect(eff.opposingParryGuardBonuses ?? []).toEqual([]);
        expect(eff.opposingDodgeBonuses ?? []).toEqual([]);
        expect(eff.targetDefenceBonuses ?? []).toEqual([]);
    });
});

describe("相手のパリーの受け値", () => {
    it("〈粉砕〉レベル2(−4)の攻撃にパリーが成立すると、受け値5は1になる", () => {
        expect(opposingParryGuard(5, [{ name: "粉砕", value: -4 }])).toBe(1);
    });
    it("受け値3なら0になる(負にならない)", () => {
        expect(opposingParryGuard(3, [{ name: "粉砕", value: -4 }])).toBe(0);
    });
});

describe("相手のドッジの達成値", () => {
    const f = { opposingMods: { dodge: [{ name: "SRAメドゥーサ", value: -3 }], parryGuard: [{ name: "x", value: -1 }] } };
    it("ドッジの判定には修正行として加わる", () => {
        expect(opposingDodgeSources(f, { mode: "dodge" })).toEqual([{ name: "SRAメドゥーサ", value: -3 }]);
        expect(opposingDodgeSources(f, { mode: "reaction", selectionMode: "dodge" })).toEqual([{ name: "SRAメドゥーサ", value: -3 }]);
    });
    it("パリー・ほかのリアクションには加わらない", () => {
        expect(opposingDodgeSources(f, { mode: "parry" })).toEqual([]);
        expect(opposingDodgeSources(f, { mode: "reaction" })).toEqual([]);
        expect(opposingDodgeSources(null, { mode: "dodge" })).toEqual([]);
    });
});

describe("対象の防御力", () => {
    const prepared = (type, S) => ({ type, system: { isPrepared: true, defence: { mode: "value", S_total: S, P_total: S, I_total: S } } });
    it("タイガーハウルの攻撃は、ヴィークルの防御力だけを5下げる", () => {
        const items = [prepared("armor", 3), prepared("vehicle", 8)];
        expect(defenceAgainstAttack(items, {}, "S", { vehicle: [{ value: -5 }] })).toBe(6);
    });
    it("ヴィークルの防御力は0より下がらず、ほかの防御力へは響かない", () => {
        const items = [prepared("armor", 3), prepared("vehicle", 2)];
        expect(defenceAgainstAttack(items, {}, "S", { vehicle: [{ value: -5 }] })).toBe(3);
    });
    it("ヴィークルが無ければ、ヴィークルの防御力だけの修正は乗らない", () => {
        expect(defenceAgainstAttack([prepared("armor", 3)], {}, "S", { vehicle: [{ value: 4 }] })).toBe(3);
    });
    it("全体の修正は合計に加わり、最低0", () => {
        const items = [prepared("armor", 3)];
        expect(defenceAgainstAttack(items, { S: 1 }, "S", { all: [{ value: -2 }] })).toBe(2);
        expect(defenceAgainstAttack(items, {}, "S", { all: [{ value: -9 }] })).toBe(0);
    });
    it("修正が無ければ今までの防御力と同じ", () => {
        expect(defenceAgainstAttack([prepared("armor", 3), prepared("vehicle", 2)], { S: 1 }, "S")).toBe(6);
        expect(defenceAgainstAttack([prepared("armor", 3)], {}, "X", { all: [{ value: 2 }] })).toBe(0);
    });
});
