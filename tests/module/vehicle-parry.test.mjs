import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 玄歩「このヴィークルを「受：6」の白兵武器としてパリーに使用可能（攻撃は不可）」(2026-12-13 計画 タスク33)
const { VehicleDataModel } = await import("../../scripts/data/item/vehicle.mjs");
const { isParryWeaponEligible, buildParryGuardSnapshot } = await import("../../scripts/rules/parry-weapons.mjs");
const { parryCandidateItems, attackCandidateItems } = await import("../../scripts/rules/parry-weapons.mjs");

const vehicle = (guardValue, extra = {}) => ({ id: "v1", type: "vehicle", name: "玄歩", uuid: "Actor.a.Item.v1",
    system: { isPrepared: true, guardValue, ...extra } });

describe("ヴィークルの受け値", () => {
    it("ヴィークルは受け値の欄を持つ(初期は「-」)", () => {
        const schema = VehicleDataModel.defineSchema();
        expect(schema.guardValue).toBeDefined();
        expect(schema.guardValue.fields.mode.options.initial).toBe("none");
    });
    it("受け値を持つヴィークルはパリーに使える", () => {
        expect(isParryWeaponEligible(vehicle({ mode: "value", value: 6, total: 6 }))).toBe(true);
        expect(isParryWeaponEligible(vehicle({ mode: "none", value: 0 }))).toBe(false);
    });
    it("パリーの受け値に入る", () => {
        const v = vehicle({ mode: "value", value: 6, total: 6 });
        const actor = { items: new Map([[v.id, v]]), system: { baseGuard: { value: 0, mod: 0 } } };
        expect(buildParryGuardSnapshot(actor, { weaponRefs: [{ itemId: "v1" }] }).base).toBe(6);
    });
});

describe("アウトフィットタブの選択の候補", () => {
    const weapon = { id: "w1", type: "weapon", system: { isPrepared: true, guardValue: { mode: "value", value: 2, total: 2 } } };
    const v = vehicle({ mode: "value", value: 6, total: 6 });
    const plain = { ...vehicle({ mode: "none", value: 0 }), id: "v2" };
    const unprepared = { ...vehicle({ mode: "value", value: 6 }, { isPrepared: false }), id: "v3" };
    it("パリーの候補には受け値を持つ準備しているヴィークルも出る", () => {
        expect(parryCandidateItems([weapon, v, plain, unprepared]).map(i => i.id)).toEqual(["w1", "v1"]);
    });
    it("攻撃の候補にヴィークルは出ない", () => {
        expect(attackCandidateItems([weapon, v]).map(i => i.id)).toEqual(["w1"]);
    });
});
