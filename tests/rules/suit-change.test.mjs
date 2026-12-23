import { describe, it, expect } from "vitest";
import { canChangeSuit, changesPreviousSuit } from "../../scripts/rules/suit-change.mjs";

const item = (id, uses) => ({ documentName: "Item", id, system: { uses } });
const buff = (bearer, { active = true, key = "system.check.suitChange" } = {}) => ({
  active, bearer, changes: [{ key, type: "add", value: "1" }],
});
const actor = { documentName: "Actor", id: "A", system: {} };

describe("スートを変える効果(check.suitChange)", () => {
  it("スートを変える効果が無ければ変えられない", () => {
    expect(canChangeSuit([buff(actor, { key: "system.check.all" })])).toBe(false);
    expect(canChangeSuit([buff(actor, { active: false })])).toBe(false);
  });

  it("効果があれば変えられる。アイテムの使用回数は見ない(使用回数を使うものは宣言の用途で効果を付ける)", () => {
    expect(canChangeSuit([buff(actor)])).toBe(true);
    expect(canChangeSuit([buff(item("FS", { isLimit: true, type: "act", max: "1", spent: 1 }))])).toBe(true);
  });
});

describe("スートの変更に条件を読ませ、制御判定でも使えるようにする(オペトランク・奇跡の生還)", () => {
    const b = (key) => ({ active: true, bearer: actor, changes: [{ key, value: "1" }] });
    it("条件のある行は、この判定の文脈で合うときだけ(〈スーパードクター〉判定)", () => {
        const buffs = [b("system.check.suitChange[combined.super_doctor==1]")];
        expect(canChangeSuit(buffs, { context: { skillKeys: ["super_doctor"] } })).toBe(true);
        expect(canChangeSuit(buffs, { context: { skillKeys: ["medicine"] } })).toBe(false);
    });
    it("check.suitChange.control は制御判定でだけ。ふつうの check.suitChange は制御判定では使えない", () => {
        const control = [b("system.check.suitChange.control")];
        expect(canChangeSuit(control, { control: true })).toBe(true);
        expect(canChangeSuit(control)).toBe(false);
        const normal = [b("system.check.suitChange")];
        expect(canChangeSuit(normal, { control: true })).toBe(false);
        expect(canChangeSuit(normal)).toBe(true);
    });
    it("check.suitChange.previous(直前の判定のスートを変える。フォーリングスター)は、宣言が読むだけで、これから行う判定には効かない", () => {
        const previous = b("system.check.suitChange.previous");
        expect(canChangeSuit([previous])).toBe(false);
        expect(canChangeSuit([previous], { control: true })).toBe(false);
        expect(changesPreviousSuit(previous.changes)).toBe(true);
        expect(changesPreviousSuit([{ key: "system.check.suitChange" }, { key: "system.check.all" }])).toBe(false);
        expect(changesPreviousSuit(null)).toBe(false);
    });
});
