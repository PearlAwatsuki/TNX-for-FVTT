import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 案3(2026-12-14): プレアクトで獲得する報酬点への修正 system.bounty.preact(GPウィナー、別れた家族 ほか)
const { parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs");
const { buildPreActInit } = await import("../../scripts/rules/session.mjs");

describe("プレアクトで獲得する報酬点への修正", () => {
  it("キーを読む", () => {
    expect(parseEffectTargetKey("system.bounty.preact")).toMatchObject({ scope: "bountyPreact" });
  });
  it("プレアクトの報酬点は【外界】に修正を足した値", () => {
    expect(buildPreActInit({ mundane: { total: 7 }, bountyPreactMod: 3 })["system.bountyBase"]).toBe(10);
    expect(buildPreActInit({ mundane: { total: 7 }, bountyPreactMod: -2 })["system.bountyBase"]).toBe(5);
  });
  it("0未満にはしない", () => {
    expect(buildPreActInit({ mundane: { total: 1 }, bountyPreactMod: -5 })["system.bountyBase"]).toBe(0);
  });
});
