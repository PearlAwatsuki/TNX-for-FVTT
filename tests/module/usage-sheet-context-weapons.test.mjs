import { describe, expect, it } from "vitest";
import { usageWeaponItems } from "../../scripts/rules/attack-weapons.mjs";
import { weaponBonusSourceOptions, usageEffectContributorIds, usageWeaponLabels } from "../../scripts/app/usage-sheet-context.mjs";

// 1本目の武器(アウトフィットタブの「攻撃で使用」)を、用途の追加分(2本目以降)と同じに扱う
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

describe("用途の画面の「使用武器」", () => {
    const weaponOf = (id, name, system) => ({ id, name, type: "weapon", system: { isPrepared: true, ...system } });
    const setup = (vehicle = {}) => {
        const list = [weaponOf("A", "刀", { isMeleeWeapon: true, attack: { value: 4, damageType: "S" } }), weaponOf("B", "拳銃", { isRangedWeapon: true, attack: { value: 3, damageType: "I" } }),
            { id: "R", type: "styleSkill", name: "ライドファイト", system: { damageBonusSelf: "@override.check.vehicleAsWeapon" } },
            { id: "V", type: "vehicle", name: "バイク", system: { minorCategory: "groundVehicle", isPrepared: true, attack: { value: 6, total: 8, damageType: "P" }, ...vehicle } }];
        return { system: { weaponRefs: { attackItemId: "A" }, baseAttack: { value: 3, mod: 1, damageType: "I" } },
            items: Object.assign([...list], { get: id => list.find(i => i.id === id) }) };
    };
    const usage = (more = {}) => ({ type: "physicalAttack", attackWeaponKind: "melee", weaponRefs: [], skillRefs: [], ...more });
    it("1本目は「攻撃で使用」の武器。攻撃の区分に合わなければ、白兵攻撃は生身、射撃攻撃は武器なし", () => {
        const actor = setup();
        expect(usageWeaponLabels(actor, usage(), skill)).toEqual({ first: { name: "刀", attackLabel: "S+4" }, extra: [] });
        expect(usageWeaponLabels(actor, usage({ attackWeaponKind: "ranged" }), skill).first).toEqual({ name: "武器なし", attackLabel: "" });
        actor.system.weaponRefs.attackItemId = "B";
        expect(usageWeaponLabels(actor, usage(), skill).first).toEqual({ name: "生身", attackLabel: "I+4" });
    });
    it("追加の武器は、使えない理由があればそれを出す", () => {
        expect(usageWeaponLabels(setup(), usage({ weaponRefs: [{ itemId: "B" }, { itemId: "gone" }] }), skill).extra)
            .toEqual([{ idx: 0, id: "B", name: "拳銃", attackLabel: "攻撃区分が異なります" }, { idx: 1, id: "gone", name: "（不明な武器）", attackLabel: "" }]);
    });
    it("ヴィークルを武器にする攻撃(〈ライドファイト〉)では、準備しているヴィークル。追加の武器は使わないと出す", () => {
        const ride = usage({ skillRefs: [{ itemId: "R" }], weaponRefs: [{ itemId: "A" }] });
        expect(usageWeaponLabels(setup(), ride, skill)).toEqual({ first: { name: "バイク", attackLabel: "P+8" },
            extra: [{ idx: 0, id: "A", name: "刀", attackLabel: "ヴィークルを武器にするため使用しません" }] });
        expect(usageWeaponLabels(setup({ isPrepared: false }), ride, skill).first).toEqual({ name: "ヴィークル", attackLabel: "準備していません" });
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
