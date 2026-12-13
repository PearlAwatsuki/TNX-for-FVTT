import { describe, expect, it } from "vitest";
import { usageWeaponItems } from "../../scripts/rules/attack-weapons.mjs";
import { weaponBonusSourceOptions, usageEffectContributorIds } from "../../scripts/app/usage-sheet-context.mjs";

// 1本目の武器(アウトフィットタブの「攻撃で使用」)を、用途の追加分(2本目以降)と同じに扱う(2026-12-13)
const weapon = (id) => ({ id, name: `武器${id}`, type: "weapon", system: { identificationKey: `w-${id}`, isMeleeWeapon: true } });
const A = weapon("A"), B = weapon("B"), skill = { id: "S", name: "技能", type: "styleSkill", system: {} };
const items = [A, B, skill];
const actor = { system: { weaponRefs: { attackItemId: "A" } }, items: Object.assign([...items], { get: id => items.find(i => i.id === id) }) };

describe("usageWeaponItems(用途の使用武器)", () => {
    it("物理攻撃は、アウトフィットタブの1本目と用途の追加分を返す", () => {
        const usage = { type: "physicalAttack", weaponRefs: [{ itemId: "B" }] };
        expect(usageWeaponItems(actor, usage, skill).map(w => w.id)).toEqual(["A", "B"]);
    });
    it("パリーは、用途の使用武器だけを返す(アウトフィットタブの「攻撃で使用」は使わない)", () => {
        const usage = { type: "reaction", weaponRefs: [{ itemId: "B" }] };
        expect(usageWeaponItems(actor, usage, skill).map(w => w.id)).toEqual(["B"]);
    });
    it("それ以外の用途は空", () => {
        expect(usageWeaponItems(actor, { type: "check", weaponRefs: [{ itemId: "B" }] }, skill)).toEqual([]);
    });
});

describe("用途の画面の候補に1本目の武器も出す", () => {
    const usage = { type: "physicalAttack", weaponRefs: [{ itemId: "B" }], skillRefs: [] };
    const weapons = usageWeaponItems(actor, usage, skill);
    it("判定の修正の「出どころ」の候補に A と B が出る", () => {
        expect(weaponBonusSourceOptions(weapons).map(o => o.value)).toEqual(["w-A", "w-B"]);
    });
    it("「適用される効果」の候補の元に A と B が入る", () => {
        expect(usageEffectContributorIds("S", usage, weapons)).toEqual(["S", "A", "B"]);
    });
});
