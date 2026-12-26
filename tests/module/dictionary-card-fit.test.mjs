import { describe, expect, it } from "vitest";
import { largestFittingScale, squeezeRatio } from "../../scripts/ui/dictionary-card-fit.mjs";

describe("辞典カードのパラメータの値を1行に収める倍率", () => {
    it("収まっていれば縮めない", () => {
        expect(squeezeRatio(80, 100)).toBe(1);
        expect(squeezeRatio(100, 100)).toBe(1);
    });
    it("はみ出した分だけ横に縮める", () => expect(squeezeRatio(200, 100)).toBe(0.5));
    it("幅が測れないとき(非表示など)は縮めない", () => {
        expect(squeezeRatio(0, 100)).toBe(1);
        expect(squeezeRatio(100, 0)).toBe(1);
    });
});

describe("効果文を枠に収める文字の大きさ", () => {
    it("元の大きさで収まれば縮めない", () => expect(largestFittingScale(() => true)).toBe(1));
    it("収まる中でなるべく大きくし、収まらない大きさは返さない", () => {
        const scale = largestFittingScale((s) => s <= 0.62);
        expect(scale).toBeLessThanOrEqual(0.62);
        expect(scale).toBeGreaterThan(0.61);
    });
    it("どうやっても収まらなければ下限で止まる", () => expect(largestFittingScale(() => false)).toBe(0.3));
});
