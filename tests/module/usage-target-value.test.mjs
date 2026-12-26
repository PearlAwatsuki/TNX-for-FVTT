import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "../setup.mjs";
import { ArithmeticRoll } from "../helpers/arithmetic-roll.mjs";

const { resolveUsageTargetValue } = await import("../../scripts/rules/usage-target-value.mjs");
const { setSceneFactsProvider } = await import("../../scripts/rules/scene-facts.mjs");

describe("resolveUsageTargetValue()（目標値の解決）", () => {
  it("数字: 特定の目標値が必ず入る=そのまま目標値", async () => {
    expect(await resolveUsageTargetValue({ targetValue: "number", targetValueNumber: 15 }, null, null)).toBe(15);
  });

  it("解説参照/その他: 自由記入欄の式(数値)を目標値に解決する", async () => {
    expect(await resolveUsageTargetValue({ targetValue: "other", targetValueOther: "12" }, null, null)).toBe(12);
    expect(await resolveUsageTargetValue({ targetValue: "explanation", targetValueOther: "20" }, null, null)).toBe(20);
  });

  it("解説参照/その他: 空欄は目標値なし", async () => {
    expect(await resolveUsageTargetValue({ targetValue: "other", targetValueOther: "" }, null, null)).toBeNull();
    expect(await resolveUsageTargetValue({ targetValue: "explanation" }, null, null)).toBeNull();
  });

  it("制御値/達成値/登場目標値/なし: 具体値は引かない(別メカニクス)", async () => {
    for (const tv of ["control", "total", "enterDifficulty", "none", "blank", undefined]) {
      expect(await resolveUsageTargetValue({ targetValue: tv, targetValueNumber: 99, targetValueOther: "99" }, null, null)).toBeNull();
    }
  });
});

describe("舞台の住宅施設のセキュリティを目標値にする（〈誘いの扉〉「目標値はその場所のセキュリティレートとなる。特に設定されてない場所では「目標値：10」となる」）", () => {
  const usage = { targetValue: "other", targetValueOther: "max(@scene.stage.cyberSecurity, @scene.stage.analogSecurity) + 10 * @scene.stage.noSecurity" };
  const stage = (system, ref = "a:h") => setSceneFactsProvider(() => ({ stage: ref, stageOwner: ref ? { items: new Map([["h", { system }]]) } : null }));
  const rate = (cyber, analog, more = {}) => ({ cyberSecurityMode: cyber === null ? "none" : "value", cyberSecurity: cyber ?? 0,
    analogSecurityMode: analog === null ? "none" : "value", analogSecurity: analog ?? 0, ...more });
  const value = () => resolveUsageTargetValue(usage, null, null);
  beforeEach(() => vi.stubGlobal("Roll", ArithmeticRoll));
  afterEach(() => { vi.unstubAllGlobals(); setSceneFactsProvider(null); });

  it("電脳とアナログの高いほう。効果や改造を含む値に、住宅エリアの修正を足す", async () => {
    stage(rate(12, 10));
    expect(await value()).toBe(12);
    vi.stubGlobal("fromUuid", async uuid => (uuid === "area" ? { type: "housingArea", system: { cyberSecurityMod: -2, analogSecurityMod: 3 } } : null));
    stage(rate(12, 10, { analogSecurityTotal: 11, housingArea: "area" }));
    expect(await value()).toBe(14);
  });
  it("片方が「－」なら、もう片方", async () => {
    stage(rate(null, 7));
    expect(await value()).toBe(7);
  });
  it("どちらも「－」の住宅施設・舞台に住宅施設を選んでいないシーン・その住宅施設が無くなったときは10", async () => {
    stage(rate(null, null));
    expect(await value()).toBe(10);
    stage(null, "");
    expect(await value()).toBe(10);
    stage(rate(12, 10), "a:gone");
    expect(await value()).toBe(10);
  });
  it("セキュリティが数値の0なら、設定されている（0）", async () => {
    stage(rate(0, 0));
    expect(await value()).toBe(0);
  });
});
