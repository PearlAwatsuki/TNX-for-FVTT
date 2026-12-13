import { describe, it, expect } from "vitest";
import "../../setup.mjs";

// スタイル技能の「特殊」「組み合わせ」で判定を指すキー(2026-12-13 計画 タスク29・案5)
const { parseEffectTargetKey, checkChangeMatches } = await import("../../../scripts/data/item/helpers.mjs");
const { checkCriteria } = await import("../../../scripts/rules/next-check-expiry.mjs");

const skill = (id, key, system = {}) => ({ id, type: "styleSkill", system: { identificationKey: key, style: "-", ...system } });
const actorWith = (items) => ({ items: new Map(items.map(i => [i.id, i])) });

describe("check.unique.<特殊> / check.comboSkill.single", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("check.unique.troopAcquire")).toMatchObject({ scope: "skillCheck", group: "unique", selector: "troopAcquire" });
        expect(parseEffectTargetKey("check.comboSkill.single")).toMatchObject({ scope: "skillCheck", group: "comboSkill", selector: "single" });
    });
    it("判定条件の技能に「特殊」と「組み合わせ」が載る", () => {
        const actor = actorWith([skill("s1", "kogetsu", { unique: "troopAcquire", comboSkill: [{ value: "single" }] })]);
        const c = checkCriteria(actor, { type: "skillCheck", skillIds: ["s1"] }, "reason");
        expect(c.skills[0]).toMatchObject({ unique: "troopAcquire", comboSkill: ["single"] });
    });
    it("トループ取得技能の判定でだけ乗る", () => {
        const troop = checkCriteria(actorWith([skill("s1", "a", { unique: "troopAcquire" })]), { type: "skillCheck", skillIds: ["s1"] }, "reason");
        const other = checkCriteria(actorWith([skill("s1", "a", { unique: "none" })]), { type: "skillCheck", skillIds: ["s1"] }, "reason");
        expect(checkChangeMatches("check.unique.troopAcquire", troop)).toBe(true);
        expect(checkChangeMatches("check.unique.troopAcquire", other)).toBe(false);
    });
    it("単独の技能の判定でだけ乗る", () => {
        const alone = checkCriteria(actorWith([skill("s1", "a", { comboSkill: [{ value: "single" }] })]), { type: "skillCheck", skillIds: ["s1"] }, "reason");
        const combo = checkCriteria(actorWith([skill("s1", "a", { comboSkill: [{ value: "skillName", name: "melee" }] })]), { type: "skillCheck", skillIds: ["s1"] }, "reason");
        expect(checkChangeMatches("check.comboSkill.single", alone)).toBe(true);
        expect(checkChangeMatches("check.comboSkill.single", combo)).toBe(false);
    });
});
