import { describe, it, expect } from "vitest";
import "../../setup.mjs";

// その能力値を使った判定(技能判定を含む)のキー(2026-12-13 計画 タスク9)
const { parseEffectTargetKey, checkChangeMatches, gatherCheckBonusSources } = await import("../../../scripts/data/item/helpers.mjs");
const { checkCriteria } = await import("../../../scripts/rules/next-check-expiry.mjs");

const skill = (id, key) => ({ id, type: "generalSkill", system: { identificationKey: key } });
const actor = { items: new Map([["s1", skill("s1", "melee")]]) };

describe("check.withAbility.<能力>", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("check.withAbility.reason")).toMatchObject({ scope: "withAbilityCheck", ability: "reason" });
        expect(parseEffectTargetKey("check.withAbility.nothing")).toBeNull();
    });
    it("技能判定の条件にもカードで決まった能力値が載る", () => {
        expect(checkCriteria(actor, { type: "skillCheck", skillIds: ["s1"] }, "reason").ability).toBe("reason");
    });
    it("【理性】のスートで判定したときだけ乗る(技能判定・能力値判定とも)", () => {
        const reasonSkill = checkCriteria(actor, { type: "skillCheck", skillIds: ["s1"] }, "reason");
        const lifeSkill = checkCriteria(actor, { type: "skillCheck", skillIds: ["s1"] }, "life");
        const reasonAbility = checkCriteria(actor, { type: "abilityCheck" }, "reason");
        expect(checkChangeMatches("check.withAbility.reason", reasonSkill)).toBe(true);
        expect(checkChangeMatches("check.withAbility.reason", reasonAbility)).toBe(true);
        expect(checkChangeMatches("check.withAbility.reason", lifeSkill)).toBe(false);
    });
    it("制御判定には乗らない", () => {
        const control = checkCriteria(actor, { type: "controlCheck" }, "reason");
        expect(checkChangeMatches("check.withAbility.reason", control)).toBe(false);
    });
    it("修正の内訳に効果名で載る", () => {
        const effects = [{ identity: "e1", name: "天の衣", active: true, changes: [{ key: "system.check.withAbility.reason", value: "2" }] }];
        const reason = checkCriteria(actor, { type: "skillCheck", skillIds: ["s1"] }, "reason");
        const life = checkCriteria(actor, { type: "skillCheck", skillIds: ["s1"] }, "life");
        expect(gatherCheckBonusSources(effects, reason)).toEqual([expect.objectContaining({ name: "天の衣", value: 2 })]);
        expect(gatherCheckBonusSources(effects, life)).toEqual([]);
    });
});
