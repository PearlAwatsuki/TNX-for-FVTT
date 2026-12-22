import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 修正の欄に着地するキーの、ダウングレード・アップグレード・上書き(system.finalValueRules)を、
// 最後の値を出すところで効かせる
const { buildPreActInit } = await import("../../scripts/rules/session.mjs");
const { addCharacterDefence, defenceAgainstAttack } = await import("../../scripts/rules/damage.mjs");
const { effectiveUnarmedGuardValue } = await import("../../scripts/rules/parry-weapons.mjs");
const { buildEffectivePartSlots } = await import("../../scripts/data/item/part-helpers.mjs");
const { buildSetupConfirmUpdate } = await import("../../scripts/rules/combat-progression.mjs");

const override = (value) => [{ type: "override", value, priority: 50 }];

describe("プレアクトの報酬点", () => {
  it("上書き 0 なら、【外界】と修正に関わらず 0(フォーリングスター)", () => {
    const init = buildPreActInit({ mundane: { total: 6 }, bountyPreactMod: 2, finalValueRules: { bountyPreactMod: override(0) } });
    expect(init["system.bountyBase"]).toBe(0);
  });
  it("規則が無ければ今までどおり【外界】＋修正", () => {
    expect(buildPreActInit({ mundane: { total: 6 }, bountyPreactMod: 2 })["system.bountyBase"]).toBe(8);
  });
});

describe("キャラクターの防御力", () => {
  it("ダウングレードは、防具の合計と加算を足した防御力の上限になる", () => {
    const rules = { "characterDefence.S": [{ type: "downgrade", value: 3, priority: 30 }] };
    expect(addCharacterDefence({ S: 5, P: 2, I: 0 }, { S: 1, P: 0, I: 0 }, rules)).toEqual({ S: 3, P: 2, I: 0 });
  });
  it("攻撃に対する防御力でも効く", () => {
    const armor = { type: "armor", system: { isPrepared: true, S_total: 5, P_total: 0, I_total: 0 } };
    expect(defenceAgainstAttack([armor], { S: 0, P: 0, I: 0 }, "S", {}, { "characterDefence.S": override(1) })).toBe(1);
  });
});

describe("“生身”の受け値", () => {
  it("上書きは、素の受け値と加算を足した値を置き換える", () => {
    const actor = { system: { baseGuard: { value: 2, mod: 1 }, fleshGuard: 3, finalValueRules: { fleshGuard: override(0) } } };
    expect(effectiveUnarmedGuardValue(actor)).toBe(0);
  });
});

describe("部位スロットの数", () => {
  it("上書き 0 で、その部位のスロットが 0 になる", () => {
    const rows = buildEffectivePartSlots([{ key: "hand", value: "片手", count: 2 }], { hand: 1 }, new Map(), { "partSlotDeltas.hand": override(0) });
    expect(rows.find(r => r.key === "hand").count).toBe(0);
  });
  it("無い部位を上書きで 1 以上にすると、行が足される", () => {
    const rows = buildEffectivePartSlots([], {}, new Map(), { "partSlotDeltas.tail": override(1) });
    expect(rows.find(r => r.key === "tail")?.count).toBe(1);
  });
});

describe("セットアップで決まる【CSカレント】", () => {
  it("上書き 0 なら、CS とバフに関わらず 0", () => {
    const sys = { combatSpeed: { valueTotal: 9, currentBuff: 3 }, finalValueRules: { "combatSpeed.currentBuff": override(0) } };
    expect(buildSetupConfirmUpdate(sys)).toEqual({ "system.combatSpeed.current": 0 });
  });
});
