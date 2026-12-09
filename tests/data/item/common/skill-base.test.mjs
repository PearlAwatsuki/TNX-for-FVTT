import { describe, it, expect } from "vitest";
import { MockNumberField, MockBooleanField, MockSchemaField } from "../../../setup.mjs";

const { SkillBaseTemplate } = await import("../../../../scripts/data/item/common/skill-base.mjs");

describe("SkillBaseTemplate.defineSchema()", () => {
  const schema = SkillBaseTemplate.defineSchema();

  it("スキーマを取得できる", () => {
    expect(schema).toBeDefined();
  });

  describe("トップレベルフィールドがすべて存在する", () => {
    for (const key of ["level", "suits", "isAction"]) {
      it(`schema.${key} が存在する`, () => {
        expect(schema).toHaveProperty(key);
      });
    }
  });

  it("level は NumberField で initial が 0", () => {
    expect(schema.level).toBeInstanceOf(MockNumberField);
    expect(schema.level.options.initial).toBe(0);
  });

  describe("suits (SchemaField) の構造が正しい", () => {
    it("suits は SchemaField である", () => {
      expect(schema.suits).toBeInstanceOf(MockSchemaField);
    });

    for (const suit of ["spade", "heart", "diamond", "club"]) {
      it(`suits.${suit} は BooleanField で initial が false`, () => {
        expect(schema.suits.fields[suit]).toBeInstanceOf(MockBooleanField);
        expect(schema.suits.fields[suit].options.initial).toBe(false);
      });
    }
  });

  it("isAction は BooleanField で initial が false", () => {
    expect(schema.isAction).toBeInstanceOf(MockBooleanField);
    expect(schema.isAction.options.initial).toBe(false);
  });
});

describe("SkillBaseTemplate#_preUpdate(用途の書き換えに行動資格を載せる)", () => {
  const preUpdate = (source, changes, options = { diff: true }) =>
    SkillBaseTemplate.prototype._preUpdate.call({ _source: source }, changes, options, {}).then(() => ({ changes, options }));

  it("用途を書き換えると、手元の資格を載せて差分を取らずに送る(保存データに資格が無い技能で資格が化けないように)", async () => {
    const { changes, options } = await preUpdate({ actionQualifications: ["dodge"] },
      { system: { actions: [{ type: "reaction" }] } });
    expect(changes.system.actionQualifications).toEqual(["dodge"]);
    expect(options.diff).toBe(false);
  });

  it("資格を一緒に書き換える更新はそのまま", async () => {
    const { changes, options } = await preUpdate({ actionQualifications: ["dodge"] },
      { system: { actions: [], actionQualifications: ["parry"] } });
    expect(changes.system.actionQualifications).toEqual(["parry"]);
    expect(options.diff).toBe(true);
  });

  it("用途を書き換えない更新はそのまま", async () => {
    const { changes, options } = await preUpdate({ actionQualifications: ["dodge"] }, { system: { level: 2 } });
    expect(changes.system).not.toHaveProperty("actionQualifications");
    expect(options.diff).toBe(true);
  });
});
