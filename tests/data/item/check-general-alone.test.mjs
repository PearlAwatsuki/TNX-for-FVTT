import { describe, it, expect } from "vitest";
import "../../setup.mjs";

// 一般技能だけで、組み合わせない判定のキー(2026-12-13 計画 タスク9)
const { parseEffectTargetKey, checkChangeMatches } = await import("../../../scripts/data/item/helpers.mjs");
const { checkCriteria } = await import("../../../scripts/rules/next-check-expiry.mjs");

const item = (id, type, key) => ({ id, type, system: { identificationKey: key, style: type === "styleSkill" ? "-" : undefined } });
const actor = { items: new Map([
    ["g1", item("g1", "generalSkill", "melee")],
    ["g2", item("g2", "generalSkill", "ranged")],
    ["s1", item("s1", "styleSkill", "kogetsu")],
]) };
const crit = (ids) => checkCriteria(actor, { type: "skillCheck", skillIds: ids }, "reason");

describe("check.general.alone", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("check.general.alone")).toMatchObject({ scope: "skillCheck", group: "generalAlone" });
    });
    it("一般技能1つの判定で乗る", () => {
        expect(checkChangeMatches("check.general.alone", crit(["g1"]))).toBe(true);
    });
    it("組み合わせた判定では乗らない", () => {
        expect(checkChangeMatches("check.general.alone", crit(["g1", "g2"]))).toBe(false);
        expect(checkChangeMatches("check.general.alone", crit(["g1", "s1"]))).toBe(false);
    });
    it("スタイル技能1つの判定・能力値判定では乗らない", () => {
        expect(checkChangeMatches("check.general.alone", crit(["s1"]))).toBe(false);
        expect(checkChangeMatches("check.general.alone", checkCriteria(actor, { type: "abilityCheck" }, "reason"))).toBe(false);
    });
});
