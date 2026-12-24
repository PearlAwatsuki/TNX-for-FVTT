/** 受けるダメージの種別を別の種別として防御力を使う効果(〈超硬質ボディ〉「レーザー武器による攻撃を受けた時、ダメージの種別をXではなくPとして防御力を使用できる」) */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const S = "tokyo-nova-axleration";
let Damage, parseEffectTargetKey;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    Damage = await import("../../scripts/flow/damage-flow.mjs");
    ({ parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs"));
});
afterEach(() => vi.unstubAllGlobals());

const KEY = "system.damage.takenType.X[weapon.laser==1]";
/** カード10＋攻撃力5のダメージを、防御力 S1・P4・I2 の人が受ける */
function dealt({ damageType = "X", laser = true, key = KEY, value = "P" } = {}) {
    const armor = { id: "ar", type: "armor", name: "防具", documentName: "Item", effects: [], system: { isPrepared: true, part: [], additionalCategories: [],
        defence: { mode: "value", S_defence: 1, P_defence: 4, I_defence: 2 } } };
    const effects = key ? [{ id: "e", name: "超硬質ボディ", active: true, disabled: false, flags: {}, changes: [{ key, value, type: "override" }] }] : [];
    const actor = { id: "a", uuid: "Actor.a", name: "受ける人", documentName: "Actor", type: "cast", system: {}, effects, getFlag: () => undefined,
        items: Object.assign([armor], { get: id => (id === "ar" ? armor : undefined) }) };
    armor.actor = armor.parent = actor;
    vi.stubGlobal("game", { actors: new Map([["a", actor]]), system: { id: S }, tnx: {}, user: { isGM: true }, messages: new Map() });
    vi.stubGlobal("fromUuidSync", uuid => (uuid === "Actor.a" ? actor : null));
    return Damage.dealtDamageOf({ category: "physical", damageType, attackPower: 5, cards: [{ value: 10 }], attackWeaponLaser: laser, targets: [{ uuid: "Actor.a", name: "受ける人" }] });
}

describe("受けるダメージの種別を別の種別として、防御力を使う", () => {
    it("キーを読む。種別は S・P・I・X だけ", () => {
        expect(parseEffectTargetKey(KEY)).toMatchObject({ scope: "damageTakenType", damageType: "X" });
        expect(parseEffectTargetKey("system.damage.takenType.Z")).toBeNull();
        expect(parseEffectTargetKey("system.damage.takenType")).toBeNull();
    });
    it("レーザー武器のX種別のダメージに、Pの防御力を使う", () => {
        expect(dealt({ key: "" })).toBe(15);
        expect(dealt()).toBe(11);
        expect(dealt({ laser: false })).toBe(15);
    });
    it("元の種別の防御力のほうが高ければ、そのまま使う(「できる」)", () => {
        expect(dealt({ damageType: "I", key: "system.damage.takenType.I", value: "S" })).toBe(13);
        expect(dealt({ damageType: "I", key: "system.damage.takenType.I", value: "P" })).toBe(11);
        expect(dealt({ damageType: "S" })).toBe(14);
    });
});
