import { describe, it, expect } from "vitest";
import { resolveUsageSettings } from "../../scripts/rules/usage-skill-sync.mjs";
import { usageWeaponItems } from "../../scripts/rules/attack-weapons.mjs";

// 武器の「判定修正」「ダメージ修正」の欄を、その武器が用途の使用武器のとき修正行として加える
const parent = { id: "p", name: "技能", type: "styleSkill", system: { identificationKey: "p" } };
const weapon = (id, system = {}) => ({ id, name: `武器${id}`, type: "weapon", system: {
    identificationKey: `w-${id}`, isMeleeWeapon: true, checkBonusSelf: "", damageBonusSelf: "", ...system } });
const usage = (type, extra = {}) => ({ settingsVersion: 1, type, skillRefs: [], checkBonuses: [], damageBonuses: [], ...extra });
const weaponRows = (rows) => rows.filter(r => r.origin?.kind === "weapon");

describe("武器の修正欄を、使用武器のとき用途の修正行に加える", () => {
    it("判定修正「1」の武器を渡すと、判定の修正に武器の行が1つ加わる", () => {
        const A = weapon("A", { checkBonusSelf: "1" });
        const { effective } = resolveUsageSettings(usage("physicalAttack"), parent, () => null, { weapons: [A] });
        const rows = weaponRows(effective.checkBonuses);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ formula: "1", source: "w-A", label: "武器A", origin: { kind: "weapon", itemId: "A", field: "checkBonusSelf" } });
    });
    it("ダメージ修正「2」は攻撃の用途では加わり、パリーの用途では加わらない", () => {
        const A = weapon("A", { damageBonusSelf: "2" });
        const atk = resolveUsageSettings(usage("physicalAttack"), parent, () => null, { weapons: [A] }).effective;
        expect(weaponRows(atk.damageBonuses).map(r => r.formula)).toEqual(["2"]);
        const parry = resolveUsageSettings(usage("reaction"), parent, () => null, { weapons: [A] }).effective;
        expect(weaponRows(parry.damageBonuses ?? [])).toEqual([]);
        expect(weaponRows(parry.damageReductions ?? [])).toEqual([]);
    });
    it("判定修正はパリーの用途では加わらない(本文の多くは「この武器による攻撃」)", () => {
        const A = weapon("A", { checkBonusSelf: "1" });
        const parry = resolveUsageSettings(usage("reaction"), parent, () => null, { weapons: [A] }).effective;
        expect(weaponRows(parry.checkBonuses)).toEqual([]);
    });
    it("「パリーの判定にも加える」がオンの武器は、パリーの用途でも判定修正が加わる(ストームレイド)", () => {
        const A = weapon("A", { checkBonusSelf: "1", checkBonusSelfParry: true });
        const parry = resolveUsageSettings(usage("reaction"), parent, () => null, { weapons: [A] }).effective;
        expect(weaponRows(parry.checkBonuses).map(r => r.formula)).toEqual(["1"]);
    });
    it("武器の欄の条件を行に写す(判定修正・ダメージ修正のそれぞれ)。条件が空なら写さない", () => {
        const A = weapon("A", { checkBonusSelf: "2", checkBonusSelfWhen: "attack.fullAuto==1",
            damageBonusSelf: "3", damageBonusSelfWhen: " stun.declared==1 " });
        const eff = resolveUsageSettings(usage("physicalAttack"), parent, () => null, { weapons: [A] }).effective;
        expect(weaponRows(eff.checkBonuses)[0].when).toBe("attack.fullAuto==1");
        expect(weaponRows(eff.damageBonuses)[0].when).toBe("stun.declared==1");
        const B = weapon("B", { checkBonusSelf: "1" });
        const plain = resolveUsageSettings(usage("physicalAttack"), parent, () => null, { weapons: [B] }).effective;
        expect("when" in weaponRows(plain.checkBonuses)[0]).toBe(false);
    });
    it("武器を2本渡すと、両方の行が加わる", () => {
        const A = weapon("A", { checkBonusSelf: "1" }), B = weapon("B", { checkBonusSelf: "2" });
        const { effective } = resolveUsageSettings(usage("physicalAttack"), parent, () => null, { weapons: [A, B] });
        expect(weaponRows(effective.checkBonuses).map(r => r.origin.itemId)).toEqual(["A", "B"]);
    });
    it("式の @item.self は、その武器の識別キーに置き換わる", () => {
        const A = weapon("A", { checkBonusSelf: "@item.self.system.attack.total" });
        const { effective } = resolveUsageSettings(usage("physicalAttack"), parent, () => null, { weapons: [A] });
        expect(weaponRows(effective.checkBonuses)[0].formula).toBe("@item.w-A.system.attack.total");
    });
    it("重複可・対象条件を行に写す", () => {
        const cond = { kind: "style", mode: "only", key: "kabuto" };
        const A = weapon("A", { damageBonusSelf: "3", damageBonusSelfStackable: true, damageBonusSelfCondition: cond });
        const row = weaponRows(resolveUsageSettings(usage("physicalAttack"), parent, () => null, { weapons: [A] }).effective.damageBonuses)[0];
        expect(row).toMatchObject({ stackable: true, targetCondition: cond });
    });
});

describe("持ち替え", () => {
    it("1本目をAからCに替えて解決し直すと、Aの行が消えCの行になる", () => {
        const A = weapon("A", { checkBonusSelf: "1" }), C = weapon("C", { checkBonusSelf: "5" });
        const items = [A, C];
        const actor = { system: { weaponRefs: { attackItemId: "A" } }, items: Object.assign([...items], { get: id => items.find(i => i.id === id) }) };
        const u = usage("physicalAttack", { attackWeaponKind: "melee" });
        const before = resolveUsageSettings(u, parent, () => null, { weapons: usageWeaponItems(actor, u, parent) }).effective;
        expect(weaponRows(before.checkBonuses).map(r => r.origin.itemId)).toEqual(["A"]);
        actor.system.weaponRefs.attackItemId = "C";
        const after = resolveUsageSettings(u, parent, () => null, { weapons: usageWeaponItems(actor, u, parent) }).effective;
        expect(weaponRows(after.checkBonuses).map(r => r.origin.itemId)).toEqual(["C"]);
    });
    it("攻撃の区分に合わない1本目(白兵攻撃で射撃専用の武器)は使用武器にならず、行も加わらない", () => {
        const R = weapon("R", { isMeleeWeapon: false, isRangedWeapon: true, checkBonusSelf: "1" });
        const items = [R];
        const actor = { system: { weaponRefs: { attackItemId: "R" } }, items: Object.assign([...items], { get: id => items.find(i => i.id === id) }) };
        expect(usageWeaponItems(actor, usage("physicalAttack", { attackWeaponKind: "melee" }), parent)).toEqual([]);
    });
});
