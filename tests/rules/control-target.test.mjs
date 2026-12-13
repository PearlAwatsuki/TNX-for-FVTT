import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 目標値「制御値」の用途で、対象の制御値を目標値にする(攻撃に限らない・2026-12-13 ユーザー指示)
const { controlTargetRef, controlTargetValue } = await import("../../scripts/rules/control-target.mjs");

describe("制御値が目標値になる対象", () => {
    const ref = { uuid: "Actor.a", name: "あ" };
    const usage = { type: "check", targetValue: "control", confrontation: [] };
    it("目標値「制御値」の、攻撃でも対決でもない用途で、対象が1体のとき", () => {
        expect(controlTargetRef(usage, [ref])).toBe(ref);
    });
    it("対象が1体でなければ決まらない", () => {
        expect(controlTargetRef(usage, [])).toBeNull();
        expect(controlTargetRef(usage, [ref, { uuid: "Actor.b", name: "い" }])).toBeNull();
    });
    it("目標値が制御値でない・攻撃・対決の用途では決まらない", () => {
        expect(controlTargetRef({ ...usage, targetValue: "number" }, [ref])).toBeNull();
        expect(controlTargetRef({ ...usage, type: "physicalAttack" }, [ref])).toBeNull();
        expect(controlTargetRef({ ...usage, confrontation: [{ value: "skillName", name: "知覚" }] }, [ref])).toBeNull();
    });
    it("目標値は対象の、その能力値の制御値", () => {
        expect(controlTargetValue({ system: { reason: { totalControl: 8 } } }, "reason")).toBe(8);
        expect(controlTargetValue(null, "reason")).toBe(0);
    });
});
