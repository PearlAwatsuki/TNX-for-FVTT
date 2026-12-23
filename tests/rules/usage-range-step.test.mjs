import { describe, it, expect } from "vitest";
import "../setup.mjs";

const { parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs");
const { usageRangeBonusesOf, shiftUsageRange, usageRangeText } = await import("../../scripts/rules/usage-range.mjs");
const buff = (name, key, active = true) => ({ name, active, changes: [{ key, value: "1" }] });

describe("判定・攻撃の射程を段階で延ばす(〈念動手〉〈狙撃体勢〉プロジェクトボール「射程を1段階延長する（最大で遠）」)", () => {
    it("キー system.usageRange.stepUpTo.<上限の射程> を読む", () => {
        expect(parseEffectTargetKey("system.usageRange.stepUpTo.long")).toMatchObject({ scope: "usageRangeStep", max: "long" });
        expect(parseEffectTargetKey("system.usageRange.stepUpTo.far")).toBeNull();
    });
    it("条件はこの判定の文脈で読む(組み合わせた技能・攻撃の種類)", () => {
        const buffs = [buff("念動手", "system.usageRange.stepUpTo.long[combined.invisible_hand==1;attack.category.physical==1]"),
            buff("止めた効果", "system.usageRange.stepUpTo.long", false)];
        expect(usageRangeBonusesOf(buffs, { skillKeys: ["invisible_hand"], attackCategory: "physical" })).toEqual([{ name: "念動手", value: 1, max: "long" }]);
        expect(usageRangeBonusesOf(buffs, { skillKeys: ["invisible_hand"], attackCategory: "mental" })).toEqual([]);
    });
    it("上限までしか延ばさない。もとから上限以上なら変えない。幅のある射程は両端を延ばす", () => {
        const b = [{ name: "念動手", value: 1, max: "long" }];
        expect(shiftUsageRange({ range: "short", rangeMax: "none" }, b)).toEqual({ range: "middle", rangeMax: "none" });
        expect(shiftUsageRange({ range: "long", rangeMax: "none" }, b)).toEqual({ range: "long", rangeMax: "none" });
        expect(shiftUsageRange({ range: "superLong", rangeMax: "none" }, b)).toEqual({ range: "superLong", rangeMax: "none" });
        expect(shiftUsageRange({ range: "close", rangeMax: "middle" }, b)).toEqual({ range: "short", rangeMax: "long" });
        expect(shiftUsageRange({ range: "self", rangeMax: "none" }, b)).toEqual({ range: "self", rangeMax: "none" });
    });
    it("射程の表示", () => {
        expect(usageRangeText({ range: "middle", rangeMax: "none" })).toBe("中");
        expect(usageRangeText({ range: "close", rangeMax: "long" })).toBe("至近～遠");
        expect(usageRangeText({ range: "other", rangeOther: "視界" })).toBe("視界");
        expect(usageRangeText({ range: "blank" })).toBe("");
    });
});

describe("射程「武器」は、攻撃に使う武器の射程にしてから延ばす(〈狙撃体勢〉の〈射撃〉)", async () => {
    const { weaponUsageRange, shiftUsageRange: shift } = await import("../../scripts/rules/usage-range.mjs");
    it("武器の射程(至近～なし＝至近、近～中)を使う。武器が無ければそのまま", () => {
        expect(weaponUsageRange({ range: "weapon", rangeMax: "none" }, [{ system: { range: { min: "short", max: "middle" } } }]))
            .toEqual({ range: "short", rangeMax: "middle", rangeOther: "" });
        expect(weaponUsageRange({ range: "weapon", rangeMax: "none" }, [{ system: { range: { min: "middle", max: "none" } } }]))
            .toEqual({ range: "middle", rangeMax: "none", rangeOther: "" });
        expect(weaponUsageRange({ range: "weapon", rangeMax: "none" }, [])).toEqual({ range: "weapon", rangeMax: "none" });
        expect(weaponUsageRange({ range: "middle", rangeMax: "none" }, [{ system: { range: { min: "close" } } }])).toEqual({ range: "middle", rangeMax: "none" });
        expect(shift(weaponUsageRange({ range: "weapon" }, [{ system: { range: { min: "middle", max: "none" } } }]), [{ value: 1, max: "long" }]))
            .toMatchObject({ range: "long" });
    });
});

describe("射程の表示", async () => {
    const { usageRangeText } = await import("../../scripts/rules/usage-range.mjs");
    it("両端が同じなら1つだけ出す(中～遠を延ばした遠～遠＝遠)", () => {
        expect(usageRangeText({ range: "long", rangeMax: "long" })).toBe("遠");
        expect(usageRangeText({ range: "middle", rangeMax: "long" })).toBe("中～遠");
    });
});
