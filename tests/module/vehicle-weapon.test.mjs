/** ヴィークルを武器とした物理攻撃(〈ライドファイト〉〈マシンインファイト〉＝「ダメージ修正」の @override.check.vehicleAsWeapon) */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ArithmeticRoll } from "../helpers/arithmetic-roll.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

const S = "tokyo-nova-axleration";
const NO_VEHICLE = "準備済みのヴィークルが無いため、この判定は行えません。";
let Flow, W, H, overrideBuffs;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    W = await import("../../scripts/rules/attack-weapons.mjs");
    H = await import("../../scripts/data/item/helpers.mjs");
    ({ overrideBuffs } = await import("../../scripts/rules/formula-overrides.mjs"));
});
beforeEach(() => vi.stubGlobal("Roll", ArithmeticRoll));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const SUITS = { spade: true, heart: true, diamond: true, club: true };
const skill = (id, system = {}) => ({ id, type: "styleSkill", name: id, effects: [], system: { identificationKey: id, style: "", suits: SUITS, level: 2, levelTotal: 2,
    damageBonusCategories: { physical: true, mental: true, social: true }, ...system } });
const ride = () => skill("ride", { damageBonusSelf: "@override.check.vehicleAsWeapon" });
const bike = (more = {}) => ({ id: "bike", type: "vehicle", name: "バイク", effects: [], system: { identificationKey: "bike", majorCategory: "vehicle", minorCategory: "groundVehicle",
    isPrepared: true, attack: { value: 6, total: 8, damageType: "P" }, hack: { mode: "value", value: 10 }, ...more } });
const sword = (more = {}) => ({ id: "sword", type: "weapon", name: "刀", effects: [], system: { identificationKey: "sword", isMeleeWeapon: true, isPrepared: true, canStun: true,
    attack: { value: 4, damageType: "S" }, range: { min: "short", max: "none" }, damageBonusSelf: "2", ...more } });
const itemsOf = list => { const items = new Map(list.map(i => [i.id, i])); items[Symbol.iterator] = items.values.bind(items); items.find = fn => list.find(fn); items.filter = fn => list.filter(fn); return items; };
function actorOf(items) {
    const actor = resourceDoc({ id: "a", uuid: "Actor.a", name: "a", documentName: "Actor", type: "cast", isOwner: true, effects: Object.assign([], { get: () => undefined }),
        system: { actions: [], weaponRefs: { attackItemId: "sword" }, baseAttack: { value: 3, mod: 1, damageType: "I" } }, items: itemsOf(items), statuses: new Set(), testUserPermission: () => true, getFlag: () => undefined });
    for (const i of items) i.actor = i.parent = actor;
    vi.stubGlobal("game", { actors: Object.assign(new Map([["a", actor]]), { contents: [actor] }), messages: new Map(), user: { id: "gm", isGM: true, targets: new Set() }, system: { id: S }, tnx: {} });
    return actor;
}
const usage = (...skills) => ({ settingsVersion: 1, type: "physicalAttack", attackWeaponKind: "melee", weaponRefs: [], skillRefs: skills.map(itemId => ({ itemId })) });
const VEHICLE = { weaponAttack: 8, weaponDamageType: "P", attackSourceName: "バイク", attackWeaponIds: ["bike"], attackWeaponLaser: false, attackWeaponFlesh: false,
    attackWeaponHack: true, weaponCanStun: false, attackVehicle: true };
const SWORD = { weaponAttack: 4, weaponDamageType: "S", attackSourceName: "刀", attackWeaponIds: ["sword"], attackWeaponLaser: false, attackWeaponFlesh: false,
    attackWeaponHack: false, weaponCanStun: true, attackVehicle: false };

describe("使用武器", () => {
    it("組み合わせた技能・用途を持つ技能・用途の「ダメージ修正」のどれに書いても、準備しているヴィークルを武器にする", () => {
        const melee = skill("melee"), actor = actorOf([melee, ride(), bike(), sword({ isMalfunction: true })]);
        const vehicle = actor.items.get("bike");
        for (const [u, parent] of [[usage("ride"), melee], [usage(), actor.items.get("ride")], [{ ...usage(), damageBonusSelf: "1 + @override.check.vehicleAsWeapon" }, melee]]) {
            // 「攻撃で使用」に選んでいる武器は使わないので、故障していても止めない
            expect(W.resolvePhysicalAttackWeapons(actor, u, parent)).toEqual({ weapons: [vehicle], error: null });
            expect(W.usageWeaponItems(actor, u, parent)).toEqual([vehicle]);
        }
        expect(W.usageWeaponItems(actor, usage(), melee)).toEqual([actor.items.get("sword")]);
    });
    it("ヴィークルを準備していなければ、理由を出して止める(生身の攻撃にしない)", () => {
        const melee = skill("melee"), actor = actorOf([melee, ride(), bike({ isPrepared: false }), sword()]);
        expect(W.resolvePhysicalAttackWeapons(actor, usage("ride"), melee)).toEqual({ weapons: [], error: NO_VEHICLE });
        expect(W.usageWeaponItems(actor, usage("ride"), melee)).toEqual([]);
    });
    it("攻撃の記録に入れる値。攻撃力は効果込み、生身は「生身の攻撃力」", () => {
        const actor = actorOf([bike(), sword()]);
        expect(W.attackWeaponRecord(actor, [actor.items.get("bike")], true)).toEqual(VEHICLE);
        expect(W.attackWeaponRecord(actor, [actor.items.get("sword")])).toEqual(SWORD);
        expect(W.attackWeaponRecord(actor, [])).toEqual({ weaponAttack: 4, weaponDamageType: "I", attackSourceName: "生身", attackWeaponIds: [], attackWeaponLaser: false,
            attackWeaponFlesh: true, attackWeaponHack: false, weaponCanStun: true, attackVehicle: false });
    });
    it("操縦しているほかの人のヴィークルは、武器の id には入れない(自分の持ち物から引けないため)", () => {
        const actor = actorOf([sword()]);
        expect(W.attackWeaponRecord(actor, [bike()], true)).toMatchObject({ weaponAttack: 8, attackSourceName: "バイク", attackWeaponIds: [], attackVehicle: true });
    });
});

describe("条件: 白兵武器を使用した攻撃として扱う", () => {
    const met = (text, bearer, context) => H.conditionTextMet(text, { bearer }, context);
    it("weapon.melee==1 に当てはまる。リアクションの文脈(自分のパリーの武器)では見ない", () => {
        const actor = actorOf([bike(), sword()]);
        const context = H.attackRecordContext({ ...VEHICLE, category: "physical" });
        expect(met("weapon.melee==1", actor, context)).toBe(true);
        expect(met("weapon.cat.vehicle==1", actor, context)).toBe(true);
        expect(met("weapon.flesh==1", actor, context)).toBe(false);
        expect(met("weapon.melee==1", actor, { ...context, weaponIds: [], parryFlesh: false })).toBe(false);
    });
    it("〈纏気〉を組み合わせると、ほかの白兵武器と同じく、スタイル技能の条件では“生身”になる", () => {
        const fist = skill("kenpo"), actor = actorOf([skill("aura"), fist, bike()]);
        const overrides = overrideBuffs([{ formula: "@override.check.meleeAsFlesh", origin: { itemId: "aura" } }], actor);
        expect(met("weapon.flesh==1", fist, { ...H.attackRecordContext(VEHICLE), overrides })).toBe(true);
    });
});

describe("判定の画面", () => {
    const contextOf = (skillIds, more = {}) => ({ actorId: "a", type: "skillCheck", usageType: "physicalAttack", sourceItemId: "melee", skillIds, usageSettingsInput: usage(...skillIds),
        attack: { isAttack: true, category: "physical", targets: [], damageType: "S", stunCapable: true, stunDeclared: false, ...SWORD }, ...more });
    const setup = (vehicle = bike()) => actorOf([skill("melee"), ride(), vehicle, sword()]);

    it("技能を足すとヴィークルの攻撃力・ダメージ種別になり、外すと元の武器に戻る。武器の「ダメージ修正」も、使う武器のものだけになる", () => {
        const actor = setup(), ctx = contextOf(["melee", "ride"]);
        Flow._refreshUsageModifiers(ctx, actor);
        expect(ctx.attack).toMatchObject({ ...VEHICLE, damageType: "P", stunCapable: false });
        expect(ctx.attack.damageBonuses.map(r => r.source)).toEqual(["ride"]);
        ctx.skillIds = ["melee"];
        Flow._refreshUsageModifiers(ctx, actor);
        expect(ctx.attack).toMatchObject({ ...SWORD, damageType: "S", stunCapable: true });
        expect(ctx.attack.damageBonuses.map(r => r.source)).toEqual(["sword"]);
    });
    it("技能を外したら、攻撃を始めたときの武器に戻る。その間に持ち替えた武器・無くなった武器で、生身やほかの武器の攻撃にしない", () => {
        const actor = setup(), ctx = contextOf(["melee", "ride"]);
        Flow._refreshUsageModifiers(ctx, actor);
        actor.system.weaponRefs.attackItemId = "";
        ctx.skillIds = ["melee"];
        Flow._refreshUsageModifiers(ctx, actor);
        expect(ctx.attack).toMatchObject(SWORD);
        ctx.skillIds = ["melee", "ride"];
        Flow._refreshUsageModifiers(ctx, actor);
        actor.items.delete("sword");
        ctx.skillIds = ["melee"];
        Flow._refreshUsageModifiers(ctx, actor);
        expect(ctx.attack.attackWeaponIds).toEqual(["sword"]);
        expect(Flow._reactionBlockReason(ctx)).toContain("参照先が見つかりません");
    });
    it("操縦しているほかの人のヴィークルが持つ、武器としての修正の欄は、判定の画面で計算し直しても残る", () => {
        const actor = actorOf([skill("melee"), ride(), sword()]), car = { ...bike({ opposingDodgeBonus: "-2" }), uuid: "Actor.b.Item.bike" };
        game.actors.contents.push({ id: "v", type: "vehicle", system: { outfitUuid: car.uuid, crew: [{ actorUuid: actor.uuid, role: "driver" }] } });
        vi.stubGlobal("fromUuidSync", uuid => (uuid === car.uuid ? car : null));
        const ctx = contextOf(["melee", "ride"]);
        for (const _again of [1, 2]) {
            Flow._refreshUsageModifiers(ctx, actor);
            expect(ctx.attack).toMatchObject({ attackSourceName: "バイク", attackWeaponIds: [], attackVehicle: true });
            expect(ctx.attack.opposingDodgeBonuses.map(r => r.source)).toEqual(["bike"]);
        }
    });
    it("用途の「ダメージ種別」は、ヴィークルのダメージ種別より優先する", () => {
        const actor = setup(), ctx = contextOf(["melee", "ride"]);
        ctx.usageSettingsInput.damageType = "X";
        Flow._refreshUsageModifiers(ctx, actor);
        expect(ctx.attack).toMatchObject({ weaponDamageType: "P", damageType: "X" });
    });
    it("再判定では、元の攻撃の武器のまま(そのあとに壊れたヴィークル・持ち替えた武器に変えない)", () => {
        const actor = setup(bike({ isPrepared: false }));
        const again = contextOf(["melee", "ride"], { isRecheck: true });
        Object.assign(again.attack, VEHICLE, { damageType: "P" });
        Flow._refreshUsageModifiers(again, actor);
        expect(again.attack).toMatchObject({ ...VEHICLE, damageType: "P" });
        const plain = contextOf(["melee"], { isRecheck: true });
        actor.system.weaponRefs.attackItemId = "";
        Flow._refreshUsageModifiers(plain, actor);
        expect(plain.attack).toMatchObject(SWORD);
        expect(plain.attack.damageBonuses.map(r => r.source)).toEqual(["sword"]);
    });
    it("射程「武器」の物理攻撃は、使う武器の射程を出す。生身とヴィークルは至近。精神攻撃の射程「武器」はそのまま", () => {
        const melee = skill("melee"), actor = actorOf([melee, ride(), bike(), sword()]);
        melee.system.actions = [{ _id: "u", type: "physicalAttack", range: "weapon", rangeMax: "none" }];
        const text = (category, attackWeaponIds) => Flow.rangeInfoOf({ actorId: actor.id, sourceItemId: "melee", sourceUsageId: "u", attack: { isAttack: true, category, attackWeaponIds } })?.text;
        expect([text("physical", ["sword"]), text("physical", []), text("physical", ["bike"]), text("mental", [])]).toEqual(["近", "至近", "至近", "武器"]);
    });
    it("ヴィークルを準備していなければ、技能を足すときに理由を出して止める", () => {
        setup(bike({ isPrepared: false }));
        expect(Flow._activationBlockReason(contextOf(["melee", "ride"]))).toBe(NO_VEHICLE);
        expect(Flow._activationBlockReason(contextOf(["melee"]))).toBeNull();
    });
});
