import { describe, it, expect } from "vitest";
import "../../setup.mjs";

// 射程を段階で足すキー(2026-12-13 計画 タスク33・ロングボウ「射程に＋1段階する（最大で中）」)
const { effectiveWeaponRange, resolveItemTotalPath, computeItemEffectiveValues } = await import("../../../scripts/data/item/helpers.mjs");
const { resolveAttackRangeSpan } = await import("../../../scripts/rules/attack-weapons.mjs");

const range = (min, max, stepTotal = 0, stepMaxTotal = "") => ({ min, max, stepTotal, stepMaxTotal });

describe("effectiveWeaponRange()", () => {
    it("近に＋1段階で中", () => {
        expect(effectiveWeaponRange({ range: range("short", "none", 1, "middle") })).toEqual({ min: "middle", max: "none" });
    });
    it("上限を超えては足さない", () => {
        expect(effectiveWeaponRange({ range: range("short", "none", 2, "middle") })).toEqual({ min: "middle", max: "none" });
        expect(effectiveWeaponRange({ range: range("middle", "none", 1, "middle") })).toEqual({ min: "middle", max: "none" });
    });
    it("もとから上限より長い射程は短くしない", () => {
        expect(effectiveWeaponRange({ range: range("close", "long", 1, "middle") })).toEqual({ min: "short", max: "long" });
    });
    it("上限が無ければ超遠まで", () => {
        expect(effectiveWeaponRange({ range: range("long", "none", 3) })).toEqual({ min: "superLong", max: "none" });
    });
    it("段階が無い・射程が無い・解説参照はそのまま", () => {
        expect(effectiveWeaponRange({ range: range("short", "none") })).toEqual({ min: "short", max: "none" });
        expect(effectiveWeaponRange({ range: range("none", "none", 1, "middle") })).toEqual({ min: "none", max: "none" });
        expect(effectiveWeaponRange({ range: range("reference", "none", 1, "middle") })).toEqual({ min: "reference", max: "none" });
    });
});

describe("効果の着地先", () => {
    it("range.step と range.stepMax は実効値へ着地する", () => {
        expect(resolveItemTotalPath("range.step")).toBe("range.stepTotal");
        expect(resolveItemTotalPath("range.stepMax")).toBe("range.stepMaxTotal");
    });
    it("実効値の初期値は 0 と空", () => {
        const system = { range: { min: "short", max: "none" } };
        computeItemEffectiveValues(system);
        expect(system.range).toMatchObject({ stepTotal: 0, stepMaxTotal: "" });
    });
});

describe("攻撃の射程", () => {
    it("使用武器の射程は段階を足した射程", () => {
        expect(resolveAttackRangeSpan([{ system: { range: range("short", "none", 1, "middle") } }])).toEqual({ min: "middle", max: "none" });
    });
});
