import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 武器に準備したオプション(迷彩処理・キルナイン)は「準備した武器による攻撃」に効く(2026-12-14)
const { attachedOptionItems } = await import("../../scripts/rules/attack-weapons.mjs");
const { resolveUsageSettings } = await import("../../scripts/rules/usage-skill-sync.mjs");

const weapon = (id) => ({ id, name: `武器${id}`, type: "weapon", system: { identificationKey: `w-${id}`, isPrepared: true } });
const option = (id, parentItemId, extra = {}) => ({ id, name: `オプション${id}`, type: "weapon",
    system: { identificationKey: `o-${id}`, isOption: true, parentItemId, isPrepared: true, ...extra } });
const actorOf = (items) => ({ items: Object.assign([...items], { get: id => items.find(i => i.id === id) }) });

describe("attachedOptionItems(使用武器に準備したオプション)", () => {
    const A = weapon("A"), B = weapon("B");
    const onA = option("x", "A"), onB = option("y", "B"), loose = option("z", "A", { isPrepared: false, isPreparedEffective: false });
    const actor = actorOf([A, B, onA, onB, loose]);
    it("使用武器に準備しているオプションだけを返す", () => {
        expect(attachedOptionItems(actor, [A]).map(i => i.id)).toEqual(["x"]);
    });
    it("武器が無ければ空", () => {
        expect(attachedOptionItems(actor, [])).toEqual([]);
        expect(attachedOptionItems(null, [A])).toEqual([]);
    });
});

describe("攻撃の相手への修正に、使用武器のオプションの欄も入る", () => {
    it("迷彩処理(ドッジ−2)を準備した武器で攻撃すると、ドッジの行になる", () => {
        const skill = { id: "p", name: "技能p", type: "styleSkill", system: { identificationKey: "key_p", suits: {}, level: 1 } };
        const usage = { _id: "u1", settingsVersion: 1, type: "physicalAttack", executionForm: "check", baseSkillRef: { itemId: "" }, skillRefs: [] };
        const camo = option("c", "A", { opposingDodgeBonus: "-2" });
        const eff = resolveUsageSettings(usage, skill, () => null, { weapons: [weapon("A")], weaponOptions: [camo] }).effective;
        expect(eff.opposingDodgeBonuses).toEqual([expect.objectContaining({ label: "オプションc", formula: "-2" })]);
    });
});
