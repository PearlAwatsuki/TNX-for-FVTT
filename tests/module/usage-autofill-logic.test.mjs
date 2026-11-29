import { describe, it, expect } from "vitest";
import "../setup.mjs";

const { normalizeUsageExplanation } = await import("../../scripts/rules/usage-autofill.mjs");

// 組み合わせ後の対象・射程・目標値・タイミングの解決のテストは usage-parameters.test.mjs(2026-11-29 移設)。
// 解説参照/その他の「その他」への変換は KI-033(2026-07-19 ユーザー裁定)。

describe("normalizeUsageExplanation()（保存済み用途の解説参照→その他の冪等正規化）", () => {
    it("対象・射程・目標値・タイミング(値/サブ選択)の解説参照を「その他」へ変換する", () => {
        const usage = {
            target: "explanation", range: "explanation", targetValue: "explanation",
            timing: { value: "explanation", actionName: "explanation", processName: "explanation", timingOther: "" },
            targetValueOther: "@system.reason.value",
        };
        expect(normalizeUsageExplanation(usage)).toBe(true);
        expect(usage.target).toBe("other");
        expect(usage.range).toBe("other");
        expect(usage.targetValue).toBe("other");
        expect(usage.timing).toEqual({ value: "other", actionName: "other", processName: "other", timingOther: "" });
        // 目標値の式欄は両値で共用のため保持される
        expect(usage.targetValueOther).toBe("@system.reason.value");
    });

    it("解説参照が無ければ何も変えず false", () => {
        const usage = { target: "single", range: "close", targetValue: "number", timing: { value: "action" } };
        const before = JSON.parse(JSON.stringify(usage));
        expect(normalizeUsageExplanation(usage)).toBe(false);
        expect(usage).toEqual(before);
    });

    it("冪等(2回目は変更なし)・timing 欠落データも安全", () => {
        const usage = { target: "explanation" };
        expect(normalizeUsageExplanation(usage)).toBe(true);
        expect(normalizeUsageExplanation(usage)).toBe(false);
        expect(usage.target).toBe("other");
    });
});
