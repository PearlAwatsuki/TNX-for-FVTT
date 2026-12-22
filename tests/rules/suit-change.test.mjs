import { describe, it, expect } from "vitest";
import { suitChangeSourceOf } from "../../scripts/rules/suit-change.mjs";

const item = (id, uses) => ({ documentName: "Item", id, system: { uses } });
const buff = (bearer, { active = true, key = "system.check.suitChange" } = {}) => ({
  active, bearer, changes: [{ key, type: "add", value: "1" }],
});
const actor = { documentName: "Actor", id: "A", system: {} };

describe("スートを変える効果(check.suitChange)の出どころ", () => {
  it("スートを変える効果が無ければ変えられない", () => {
    expect(suitChangeSourceOf([buff(actor, { key: "system.check.all" })])).toBeNull();
    expect(suitChangeSourceOf([buff(actor, { active: false })])).toBeNull();
  });

  it("使用回数の制限が無いアイテム・キャラクターの効果は、何度でも変えられ、何も消費しない", () => {
    expect(suitChangeSourceOf([buff(actor)])).toEqual({ consumeItemId: null });
    expect(suitChangeSourceOf([buff(item("I", { isLimit: false, max: "", spent: 0 }))])).toEqual({ consumeItemId: null });
  });

  it("使用回数の制限があるアイテムの効果は、残りがあれば変えられ、そのアイテムの使用回数を消費する(フォーリングスター)", () => {
    const fs = item("FS", { isLimit: true, type: "act", max: "1", spent: 0 });
    expect(suitChangeSourceOf([buff(fs)])).toEqual({ consumeItemId: "FS" });
  });

  it("残りが無ければ変えられない", () => {
    const fs = item("FS", { isLimit: true, type: "act", max: "1", spent: 1 });
    expect(suitChangeSourceOf([buff(fs)])).toBeNull();
  });

  it("制限の無い出どころがあれば、そちらを使って何も消費しない", () => {
    const fs = item("FS", { isLimit: true, type: "act", max: "1", spent: 0 });
    expect(suitChangeSourceOf([buff(fs), buff(actor)])).toEqual({ consumeItemId: null });
  });
});
