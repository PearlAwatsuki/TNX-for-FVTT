/** 「1回だけ行う処理」のデータ: 技能・アウトフィットが持ち、用途・キャスト・神業は持たない。 */
import { describe, it, expect } from "vitest";
import { MockArrayField } from "../../../setup.mjs";

const { SkillBaseTemplate } = await import("../../../../scripts/data/item/common/skill-base.mjs");
const { OutfitBaseTemplate } = await import("../../../../scripts/data/item/common/outfit-base.mjs");
const { UsageTemplate } = await import("../../../../scripts/data/item/common/usage.mjs");

describe("system.processes", () => {
    it.each([["技能", SkillBaseTemplate], ["アウトフィット", OutfitBaseTemplate]])("%sに置く", (_name, Template) => {
        const field = Template.defineSchema().processes;
        expect(field).toBeInstanceOf(MockArrayField);
        expect(Object.keys(field.element.fields).sort()).toEqual(["_id", "categories", "category", "condition", "draws", "formula",
            "irreducible", "kind", "name", "outfits", "resource", "skills", "status", "target"]);
        expect(field.element.fields.kind.options).toMatchObject({ initial: "outfitStatus",
            choices: ["outfitStatus", "resource", "damage", "uses", "suit", "damageModify", "appearanceTarget"] });
    });
    it("用途には置かない(用途は、どれを行うかを選ぶだけ)", () => {
        const schema = UsageTemplate.defineSchema();
        expect(schema).not.toHaveProperty("processes");
        expect(schema.actions.element.fields).not.toHaveProperty("processes");
    });
});
