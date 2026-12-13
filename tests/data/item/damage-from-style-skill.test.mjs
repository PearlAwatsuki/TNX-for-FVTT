import { describe, it, expect } from "vitest";
import "../../setup.mjs";

// 攻撃に使ったスタイル技能のスタイルで、受けるダメージを変えるキー(2026-12-13 計画 タスク7)
const { parseEffectTargetKey, damageTakenChangeMatches, skillStyleKeys } = await import("../../../scripts/data/item/helpers.mjs");

describe("damage.fromStyleSkill.<スタイル>", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("damage.fromStyleSkill.basara")).toMatchObject({ scope: "damageFrom", group: "styleSkill", selector: "basara" });
        expect(parseEffectTargetKey("damage.fromStyleSkill")).toBeNull();
    });
    it("攻撃に使ったスタイル技能のスタイルで合致し、攻撃者が持つスタイルだけでは合致しない", () => {
        expect(damageTakenChangeMatches("damage.fromStyleSkill.basara", { category: "physical", attackSkillStyles: ["basara"] })).toBe(true);
        expect(damageTakenChangeMatches("damage.fromStyleSkill.basara", { category: "physical", attackerStyles: ["basara"] })).toBe(false);
    });
    it("damage.fromStyle は今までどおり攻撃者が持つスタイルで合致する", () => {
        expect(damageTakenChangeMatches("damage.fromStyle.basara", { category: "physical", attackerStyles: ["basara"] })).toBe(true);
        expect(damageTakenChangeMatches("damage.fromStyle.basara", { category: "physical", attackSkillStyles: ["basara"] })).toBe(false);
    });
    it("古いダメージのカード(記録が無い)は空として扱う", () => {
        expect(damageTakenChangeMatches("damage.fromStyleSkill.basara", { category: "physical" })).toBe(false);
    });
});

describe("skillStyleKeys()", () => {
    it("参加したスタイル技能のスタイルを重複なく並べる(一般技能・スタイル未設定は除く)", () => {
        const skills = [
            { type: "styleSkill", system: { style: "basara" } },
            { type: "styleSkill", system: { style: "basara" } },
            { type: "styleSkill", system: { style: "kabuki" } },
            { type: "styleSkill", system: { style: "-" } },
            { type: "generalSkill", system: {} },
            null,
        ];
        expect(skillStyleKeys(skills)).toEqual(["basara", "kabuki"]);
    });
});
