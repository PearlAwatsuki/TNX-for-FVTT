import { describe, it, expect } from "vitest";
import { MockBooleanField } from "../setup.mjs";

const { SkillBaseTemplate } = await import("../../scripts/data/item/common/skill-base.mjs");

// 技能のダメージ修正を1つの欄にまとめる(2026-12-12 計画 タスク1)。増加は正・軽減は負の式で記録し、
// どこで効くかは技能が加わった用途の種類で決まる。リアクションの「ダメージ軽減」欄はこの欄へ移す。
const migrate = source => SkillBaseTemplate.migrateData(structuredClone(source));
const reactionTiming = [{ value: "action", actionName: "reaction" }];

describe("技能のダメージ修正の欄", () => {
    const schema = SkillBaseTemplate.defineSchema();

    it("「値を使うときに入力する」の欄があり、既定はオフ", () => {
        expect(schema.damageBonusManual).toBeInstanceOf(MockBooleanField);
        expect(schema.damageBonusManual.options.initial).toBe(false);
    });

    it("リアクションの「ダメージ軽減」の3欄は無い", () => {
        for (const key of ["damageReductionSelf", "damageReductionCategories", "damageReductionSelfStackable"]) {
            expect(schema).not.toHaveProperty(key);
        }
    });
});

describe("旧リアクション軽減の移行", () => {
    it("旧リアクション軽減を、負の式にしてダメージ修正へ移す", () => {
        const out = migrate({
            timing: reactionTiming,
            damageReductionSelf: "@skill.x.level + 2",
            damageReductionCategories: { physical: true, mental: false, social: false },
            damageReductionSelfStackable: true,
        });
        expect(out.damageBonusSelf).toBe("-(@skill.x.level + 2)");
        expect(out.damageBonusCategories).toEqual({ physical: true, mental: false, social: false });
        expect(out.damageBonusSelfStackable).toBe(true);
        for (const key of ["damageReductionSelf", "damageReductionCategories", "damageReductionSelfStackable"]) {
            expect(out).not.toHaveProperty(key);
        }
    });

    it("両方に値があり、タイミングがリアクションなら旧軽減を採る", () => {
        const out = migrate({ timing: reactionTiming, damageBonusSelf: "3", damageReductionSelf: "5" });
        expect(out.damageBonusSelf).toBe("-(5)");
    });

    it("両方に値があり、タイミングがリアクションでなければ今のダメージ修正を残す", () => {
        const out = migrate({ timing: [{ value: "action", actionName: "major" }], damageBonusSelf: "3", damageReductionSelf: "5",
            damageReductionCategories: { physical: false, mental: true, social: true } });
        expect(out.damageBonusSelf).toBe("3");
        expect(out.damageBonusCategories).toBeUndefined();
        expect(out).not.toHaveProperty("damageReductionSelf");
        expect(out).not.toHaveProperty("damageReductionCategories");
    });

    it("旧欄が空なら何もしない", () => {
        const out = migrate({ damageReductionSelf: "", damageBonusSelf: "3" });
        expect(out.damageBonusSelf).toBe("3");
        expect(out).not.toHaveProperty("damageReductionSelf");
    });
});
