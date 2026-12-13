import { describe, it, expect } from "vitest";
import "../../setup.mjs";

// 社会の下位区分の技能による登場判定のキー(2026-12-13 計画 タスク9)
const { parseEffectTargetKey, checkChangeMatches } = await import("../../../scripts/data/item/helpers.mjs");
const { checkCriteria } = await import("../../../scripts/rules/next-check-expiry.mjs");

const item = (id, key, societyClass) => ({ id, type: "generalSkill", system: { identificationKey: key, societyClass } });
const actor = { items: new Map([
    ["i1", item("i1", "society_media", "industry")],
    ["c1", item("c1", "society_nova", "city")],
]) };
const crit = (ids, extra = {}) => checkCriteria(actor, { type: "skillCheck", skillIds: ids, ...extra }, "reason");
const appearance = { appearance: { actorId: "a", area: "shibuya" } };

describe("check.society.<下位区分>.appearance", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("check.society.industry.appearance")).toMatchObject({ scope: "specialCheck", kind: "appearance", societyClass: "industry" });
        // 下位区分だけのキーは従来どおり、その区分の技能の判定
        expect(parseEffectTargetKey("check.society.industry")).toMatchObject({ scope: "skillCheck", group: "society", selector: "industry" });
    });
    it("業界社会の技能の登場判定で乗る", () => {
        expect(checkChangeMatches("check.society.industry.appearance", crit(["i1"], appearance))).toBe(true);
    });
    it("別の区分の技能の登場判定・業界社会の技能の登場判定でない判定では乗らない", () => {
        expect(checkChangeMatches("check.society.industry.appearance", crit(["c1"], appearance))).toBe(false);
        expect(checkChangeMatches("check.society.industry.appearance", crit(["i1"]))).toBe(false);
    });
});
