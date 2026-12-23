import { describe, it, expect } from "vitest";
import { join } from "node:path";
import {
  MockArrayField,
  MockBooleanField,
  MockNumberField,
  MockSchemaField,
  MockStringField,
} from "../../setup.mjs";

const { StyleSkillDataModel } = await import("../../../scripts/data/item/style-skill.mjs");

it("moves legacy acquisition modification to the skill without overwriting an explicit formula", () => {
  const legacy = { actions: [{ type: "purchase", acquireModified: true }] };
  const migrated = StyleSkillDataModel.migrateData(structuredClone(legacy));
  expect(migrated.acquisitionModification).toBe("@item.self.system.levelTotal");
  expect(StyleSkillDataModel.migrateData({ ...structuredClone(legacy), acquisitionModification: "2" }).acquisitionModification).toBe("2");
  expect(StyleSkillDataModel.migrateData({ ...structuredClone(legacy), acquisitionModification: "" }).acquisitionModification).toBe("");
});

it("リアクション・カバーの切り替えは、資格に値があればオンにし、オフには決してしない(資格だけを見る)", () => {
  const m = src => StyleSkillDataModel.migrateData(structuredClone(src));
  expect(m({ actionQualifications: ["dodge"] }).reacts).toBe(true);
  // 受け値・判定失敗・軽減・改造値は組み合わせた判定への修正で、資格ではない
  expect(m({ guardBonusSelf: "2" }).reacts).toBeUndefined();
  expect(m({ reactionFailsCheck: true }).reacts).toBeUndefined();
  expect(m({ damageReductionCategories: { physical: true, mental: false, social: true } }).reacts).toBeUndefined();
  expect(m({ actionQualifications: [""], guardBonusSelf: " " }).reacts).toBeUndefined();
  expect(m({ coverCategories: { physical: true, mental: false, social: false } }).covers).toBe(true);
  expect(m({ coverCategories: { physical: true, mental: true, social: true } }).covers).toBeUndefined();
  expect(m({ acquisitionModification: "@item.self.system.levelTotal" }).purchases).toBeUndefined();
  // 切り替えを持つデータ(オフにした技能・更新の差分)はそのまま
  expect(m({ reacts: false, actionQualifications: ["dodge"] }).reacts).toBe(false);
  expect(m({ "actions": [] }).reacts).toBeUndefined();
});

it("技能の「ヴィークル準備時」(旧)は、行動ごとの印へ移す", () => {
  const m = src => StyleSkillDataModel.migrateData(structuredClone(src));
  expect(m({ requiresVehicle: true }).vehicleActions).toEqual(["move", "escape", "dodge", "moveBlockReaction", "escapeBlockReaction"]);
  expect(m({ requiresVehicle: false }).vehicleActions).toBeUndefined();
  expect(m({ requiresVehicle: true, vehicleActions: ["move"] }).vehicleActions).toEqual(["move"]);
});

it("やめた欄(判定モード・再判定可能・判定を修正)を、修正の式を残して取り除く", () => {
  const src = StyleSkillDataModel.migrateData({ checkMode: "grant", allowRecheck: true, checkBonusSelf: "2",
    actions: [{ _id: "legacy", type: "check", modifyCheck: true, checkBonusSelf: "3" }] });
  expect(src).not.toHaveProperty("checkMode");
  expect(src).not.toHaveProperty("allowRecheck");
  expect(src.checkBonusSelf).toBe("2");
  expect(src.actions[0]).not.toHaveProperty("modifyCheck");
  expect(src.actions[0].checkBonusSelf).toBe("3");
});

describe.skipIf(!process.env.FOUNDRY_APP_PATH)("StyleSkill schema with installed Foundry fields", () => {
  it("accepts default values and weapon-derived damage, while rejecting unknown damage types", async () => {
    await import(/* @vite-ignore */ join(
      process.env.FOUNDRY_APP_PATH, "common/primitives/_module.mjs"
    ).replaceAll("\\", "/"));
    const fields = await import(/* @vite-ignore */ join(
      process.env.FOUNDRY_APP_PATH, "common/data/fields.mjs"
    ).replaceAll("\\", "/"));
    const original = foundry.data.fields;
    let schema;
    try {
      foundry.data.fields = fields;
      schema = new fields.SchemaField(StyleSkillDataModel.defineSchema());
    } finally {
      foundry.data.fields = original;
    }
    const defaults = schema.clean({});
    expect(schema.validate(defaults)).toBeUndefined();
    for (const attackMethod of ["physical", "mental", "social"]) {
      for (const damageType of ["", "reference", "S", "P", "I", "X"]) {
        const data = { ...defaults, dealsDamage: true, attackMethod, damageType };
        expect(schema.validate(data)).toBeUndefined();
      }
    }
    expect(schema.validate({ ...defaults, damageType: "invalid" })).toBeDefined();
    // Reproduce the original failure using Foundry's real StringField, not a mock.
    const previous = new fields.StringField({ initial: "", choices: ["", "S"] });
    expect(previous.validate("")).toBeDefined();
  });
});

describe("StyleSkillDataModel.defineSchema()", () => {
  const schema = StyleSkillDataModel.defineSchema();

  it.each([["", false], ["  ", false], ["0", true], ["3", true], ["@item.self.system.levelTotal", true]])(
    "使用回数の制限は最大値 %s から決まり、旧フラグには依存しない", (max, limited) => {
      const system = Object.assign(Object.create(StyleSkillDataModel.prototype), {
        level: 2, uses: { max, spent: 1, isLimit: !limited },
      });
      system.prepareDerivedData();
      expect(system.uses.isLimit).toBe(limited);
      expect(system.uses.spent).toBe(1);
    });

  it("攻撃方法は物理・精神・社会で、判定・ダメージの初期値を保持する", () => {
    expect(schema.attackMethod.options.choices).toEqual(["physical", "mental", "social"]);
    expect(schema.dealsDamage.options.initial).toBe(false);
    expect(schema.damageType.options.initial).toBe("");
    expect(schema.damageType.options.blank).toBe(true);
    expect(schema.checkMode).toBeUndefined();
    expect(schema.allowRecheck).toBeUndefined();
    expect(schema.damageBonusSelf.options.initial).toBe("");
    expect(schema.damageBonusSelfCondition.fields.kind.options.initial).toBe("none");
  });

  it("スキーマを取得できる", () => {
    expect(schema).toBeDefined();
  });

  // ------------------------------------------------------------------
  // mixin 合成確認
  // ------------------------------------------------------------------

  describe("BaseTemplate のフィールドが含まれる", () => {
    it("schema.description が存在する", () => {
      expect(schema).toHaveProperty("description");
    });
  });

  describe("UsageTemplate のフィールドが含まれる", () => {
    it("schema.actions が ArrayField で存在する", () => {
      expect(schema.actions).toBeInstanceOf(MockArrayField);
    });
  });

  describe("SkillBaseTemplate のフィールドが含まれる", () => {
    it("schema.level が NumberField で initial が 0", () => {
      expect(schema.level).toBeInstanceOf(MockNumberField);
      expect(schema.level.options.initial).toBe(0);
    });

    it("schema.suits が SchemaField で存在する", () => {
      expect(schema.suits).toBeInstanceOf(MockSchemaField);
    });

    it("suits に spade / heart / diamond / club が含まれる", () => {
      expect(schema.suits.fields).toHaveProperty("spade");
      expect(schema.suits.fields).toHaveProperty("heart");
      expect(schema.suits.fields).toHaveProperty("diamond");
      expect(schema.suits.fields).toHaveProperty("club");
    });

    it("schema.isAction が BooleanField で initial が false", () => {
      expect(schema.isAction).toBeInstanceOf(MockBooleanField);
      expect(schema.isAction.options.initial).toBe(false);
    });
  });

  // ------------------------------------------------------------------
  // スカラーフィールド
  // ------------------------------------------------------------------

  describe("カテゴリ・分類フィールド", () => {
    it("styleSkillCategory は StringField で initial が 'special'", () => {
      expect(schema.styleSkillCategory).toBeInstanceOf(MockStringField);
      expect(schema.styleSkillCategory.options.initial).toBe("special");
    });

    it("unique は StringField で initial が 'none'", () => {
      expect(schema.unique).toBeInstanceOf(MockStringField);
      expect(schema.unique.options.initial).toBe("none");
    });

    it("style は StringField で initial が '-'", () => {
      expect(schema.style).toBeInstanceOf(MockStringField);
      expect(schema.style.options.initial).toBe("-");
    });
  });

  describe("上限レベルフィールド", () => {
    it("maxLevel は StringField で initial が 'blank'", () => {
      expect(schema.maxLevel).toBeInstanceOf(MockStringField);
      expect(schema.maxLevel.options.initial).toBe("blank");
    });
    it("キャラクターが持つ技能では、上限を数にして maxLevelTotal に置く(「SL」はスタイルのレベル)", () => {
      const actor = { items: [{ type: "style", system: { identificationKey: "katana", level: 3 } }] };
      const make = (extra) => Object.assign(Object.create(StyleSkillDataModel.prototype), {
        level: 2, uses: { max: "" }, style: "katana", parent: { actor }, ...extra });
      const sl = make({ maxLevel: "sl" });
      sl.prepareDerivedData();
      expect(sl.maxLevelKnown).toBe(true);
      expect(sl.maxLevelTotal).toBe(3);
      const unknown = make({ maxLevel: "explanation" });
      unknown.prepareDerivedData();
      expect(unknown.maxLevelKnown).toBe(false);
      expect(unknown.maxLevelTotal).toBe(0);
    });
  });

  describe("対象・射程・目標値フィールド", () => {
    it("target は StringField で initial が 'blank'", () => {
      expect(schema.target).toBeInstanceOf(MockStringField);
      expect(schema.target.options.initial).toBe("blank");
    });

    it("range は StringField で initial が 'blank'", () => {
      expect(schema.range).toBeInstanceOf(MockStringField);
      expect(schema.range.options.initial).toBe("blank");
    });

    it("targetValue は StringField で initial が 'blank'", () => {
      expect(schema.targetValue).toBeInstanceOf(MockStringField);
      expect(schema.targetValue.options.initial).toBe("blank");
    });
  });

  describe("Boolean フラグフィールド", () => {
    it("isFixedRange は BooleanField で initial が false", () => {
      expect(schema.isFixedRange).toBeInstanceOf(MockBooleanField);
      expect(schema.isFixedRange.options.initial).toBe(false);
    });

    it("isFixedTarget は BooleanField で initial が false", () => {
      expect(schema.isFixedTarget).toBeInstanceOf(MockBooleanField);
      expect(schema.isFixedTarget.options.initial).toBe(false);
    });

    it("isEssentialSkill は BooleanField で initial が false", () => {
      expect(schema.isEssentialSkill).toBeInstanceOf(MockBooleanField);
      expect(schema.isEssentialSkill.options.initial).toBe(false);
    });

    it("isSubstitute は BooleanField で initial が false", () => {
      expect(schema.isSubstitute).toBeInstanceOf(MockBooleanField);
      expect(schema.isSubstitute.options.initial).toBe(false);
    });

    for (const key of ["usesBounty", "noCombo"]) {
      it(`${key} は BooleanField で initial が false (10-3 代用/組み合わせ不可)`, () => {
        expect(schema[key]).toBeInstanceOf(MockBooleanField);
        expect(schema[key].options.initial).toBe(false);
      });
    }

    it("weaponUseMandatory は BooleanField で initial が false (武器使用義務)", () => {
      expect(schema.weaponUseMandatory).toBeInstanceOf(MockBooleanField);
      expect(schema.weaponUseMandatory.options.initial).toBe(false);
    });

    it("取得アイテムを出すスイッチ(旧 acquiresOutfit)は持たない", () => {
      expect(schema.acquiresOutfit).toBeUndefined();
    });

    for (const key of ["expFree", "excludeFromCount"]) {
      it(`${key} は BooleanField で initial が false (10-3 取得・経験点)`, () => {
        expect(schema[key]).toBeInstanceOf(MockBooleanField);
        expect(schema[key].options.initial).toBe(false);
      });
    }
  });

  describe("レベル自動参照フィールド", () => {
    it("levelRef は SchemaField で存在する", () => {
      expect(schema.levelRef).toBeInstanceOf(MockSchemaField);
    });

    it("levelRef.enabled は BooleanField で initial が false", () => {
      expect(schema.levelRef.fields.enabled).toBeInstanceOf(MockBooleanField);
      expect(schema.levelRef.fields.enabled.options.initial).toBe(false);
    });

    it("levelRef.fromDictionary(辞典から参照)は BooleanField で initial が false", () => {
      expect(schema.levelRef.fields.fromDictionary).toBeInstanceOf(MockBooleanField);
      expect(schema.levelRef.fields.fromDictionary.options.initial).toBe(false);
    });

    it("levelRef.key は StringField で initial が ''", () => {
      expect(schema.levelRef.fields.key).toBeInstanceOf(MockStringField);
      expect(schema.levelRef.fields.key.options.initial).toBe("");
    });
  });

  describe("自動取得フィールド", () => {
    it("autoAcquireItems は {uuid, name} の ArrayField", () => {
      expect(schema.autoAcquireItems).toBeInstanceOf(MockArrayField);
      expect(schema.autoAcquireItems.element.fields.uuid).toBeInstanceOf(MockStringField);
      expect(schema.autoAcquireItems.element.fields.name).toBeInstanceOf(MockStringField);
    });

    it("autoAcquireActors を持たない（取得対象は NPC取得用途側で設定）", () => {
      expect(schema).not.toHaveProperty("autoAcquireActors");
    });
  });

  describe("神業書き換え(神業と同じタイミングで使い、その1回の効果を書き換える)", () => {
    it("miracleRewrite.targetKey は書き換える神業の識別キー（空＝すべての神業）", () => {
      expect(schema.miracleRewrite).toBeInstanceOf(MockSchemaField);
      expect(schema.miracleRewrite.fields.targetKey).toBeInstanceOf(MockStringField);
      expect(schema.miracleRewrite.fields.targetKey.options.initial).toBe("");
      expect(schema.miracleRewrite.fields).not.toHaveProperty("target");
    });

    it("effect は StringField で initial が ''（未設定＝書き換えを申し出ない）", () => {
      expect(schema.miracleRewrite.fields.effect).toBeInstanceOf(MockStringField);
      expect(schema.miracleRewrite.fields.effect.options.initial).toBe("");
    });

    it("refUuid は「別の神業と同じ効果」にするときの書き換え先", () => {
      expect(schema.miracleRewrite.fields.refUuid).toBeInstanceOf(MockStringField);
      expect(schema.miracleRewrite.fields.refUuid.options.initial).toBe("");
    });

    it("効果文を書き換えるかの選択は持たない（効果が書き換わる以上、効果文は必ず書き換わる）", () => {
      expect(schema.miracleRewrite.fields).not.toHaveProperty("rewriteDescription");
    });

    it("description は独自効果型の効果文（技能の解説とは別）", () => {
      expect(schema.miracleRewrite.fields.description).toBeInstanceOf(MockStringField);
      expect(schema.miracleRewrite.fields.description.options.initial).toBe("");
    });

    it("rewriteCondition は経験点の取得条件も書き換えるか（既定はオフ＝元の神業のまま）", () => {
      expect(schema.miracleRewrite.fields.rewriteCondition).toBeInstanceOf(MockBooleanField);
      expect(schema.miracleRewrite.fields.rewriteCondition.options.initial).toBe(false);
    });

    it("condition は独自効果型で取得条件も書き換えるときの条件文", () => {
      expect(schema.miracleRewrite.fields.condition).toBeInstanceOf(MockStringField);
      expect(schema.miracleRewrite.fields.condition.options.initial).toBe("");
    });

    it("旧・書き換え神業フィールドは持たない", () => {
      expect(schema).not.toHaveProperty("RewrittenTarget");
      expect(schema).not.toHaveProperty("rewritingMiracleName");
      expect(schema).not.toHaveProperty("rewritingMiracleId");
    });
  });

  // ------------------------------------------------------------------
  // 「その他」の自由入力欄(8 個)
  // ------------------------------------------------------------------

  describe("「その他」の自由入力欄", () => {
    it("maxLevelNumber が NumberField で initial が 0", () => {
      expect(schema.maxLevelNumber).toBeInstanceOf(MockNumberField);
      expect(schema.maxLevelNumber.options.initial).toBe(0);
    });

    it("maxLevelOther が StringField で initial が ''", () => {
      expect(schema.maxLevelOther).toBeInstanceOf(MockStringField);
      expect(schema.maxLevelOther.options.initial).toBe("");
    });

    it("targetOther が StringField で initial が ''", () => {
      expect(schema.targetOther).toBeInstanceOf(MockStringField);
      expect(schema.targetOther.options.initial).toBe("");
    });

    it("rangeOther が StringField で initial が ''", () => {
      expect(schema.rangeOther).toBeInstanceOf(MockStringField);
      expect(schema.rangeOther.options.initial).toBe("");
    });

    it("targetValueNumber が NumberField で initial が 0", () => {
      expect(schema.targetValueNumber).toBeInstanceOf(MockNumberField);
      expect(schema.targetValueNumber.options.initial).toBe(0);
    });

    it("targetValueOther が StringField で initial が ''", () => {
      expect(schema.targetValueOther).toBeInstanceOf(MockStringField);
      expect(schema.targetValueOther.options.initial).toBe("");
    });

    it("comboSkillOther が StringField で initial が ''(ensureArray 互換フィールド)", () => {
      expect(schema.comboSkillOther).toBeInstanceOf(MockStringField);
      expect(schema.comboSkillOther.options.initial).toBe("");
    });

    it("confrontationOther が StringField で initial が ''(ensureArray 互換フィールド)", () => {
      expect(schema.confrontationOther).toBeInstanceOf(MockStringField);
      expect(schema.confrontationOther.options.initial).toBe("");
    });
  });

  // ------------------------------------------------------------------
  // 配列フィールド
  // ------------------------------------------------------------------

  describe("comboSkill 配列フィールド", () => {
    it("schema.comboSkill が ArrayField で存在する", () => {
      expect(schema.comboSkill).toBeInstanceOf(MockArrayField);
    });

    it("comboSkill 要素は SchemaField(value / name / isMandatory)", () => {
      expect(schema.comboSkill.element).toBeInstanceOf(MockSchemaField);
      expect(schema.comboSkill.element.fields).toHaveProperty("value");
      expect(schema.comboSkill.element.fields).toHaveProperty("name");
      expect(schema.comboSkill.element.fields).toHaveProperty("isMandatory");
    });

    it("comboSkill 要素の value は StringField で initial が 'blank'", () => {
      expect(schema.comboSkill.element.fields.value).toBeInstanceOf(MockStringField);
      expect(schema.comboSkill.element.fields.value.options.initial).toBe("blank");
    });

    it("comboSkill 要素の name は StringField で initial が ''", () => {
      expect(schema.comboSkill.element.fields.name).toBeInstanceOf(MockStringField);
      expect(schema.comboSkill.element.fields.name.options.initial).toBe("");
    });

    it("comboSkill 要素の isMandatory は BooleanField で initial が false", () => {
      expect(schema.comboSkill.element.fields.isMandatory).toBeInstanceOf(MockBooleanField);
      expect(schema.comboSkill.element.fields.isMandatory.options.initial).toBe(false);
    });
  });

  describe("confrontation 配列フィールド", () => {
    it("schema.confrontation が ArrayField で存在する", () => {
      expect(schema.confrontation).toBeInstanceOf(MockArrayField);
    });

    it("confrontation 要素は SchemaField(value / name)", () => {
      expect(schema.confrontation.element).toBeInstanceOf(MockSchemaField);
      expect(schema.confrontation.element.fields).toHaveProperty("value");
      expect(schema.confrontation.element.fields).toHaveProperty("name");
    });

    it("confrontation 要素の value は StringField で initial が 'blank'", () => {
      expect(schema.confrontation.element.fields.value).toBeInstanceOf(MockStringField);
      expect(schema.confrontation.element.fields.value.options.initial).toBe("blank");
    });

    it("confrontation 要素の name は StringField で initial が ''", () => {
      expect(schema.confrontation.element.fields.name).toBeInstanceOf(MockStringField);
      expect(schema.confrontation.element.fields.name.options.initial).toBe("");
    });
  });

  describe("timing 配列フィールド", () => {
    it("schema.timing が ArrayField で存在する", () => {
      expect(schema.timing).toBeInstanceOf(MockArrayField);
    });

    it("timing 要素は SchemaField(value / actionName / processName / timingOther)", () => {
      expect(schema.timing.element).toBeInstanceOf(MockSchemaField);
      expect(schema.timing.element.fields).toHaveProperty("value");
      expect(schema.timing.element.fields).toHaveProperty("actionName");
      expect(schema.timing.element.fields).toHaveProperty("processName");
      expect(schema.timing.element.fields).toHaveProperty("timingOther");
    });

    it("timing 要素の value は StringField で initial が 'blank'", () => {
      expect(schema.timing.element.fields.value).toBeInstanceOf(MockStringField);
      expect(schema.timing.element.fields.value.options.initial).toBe("blank");
    });

    it("timing 要素の actionName は StringField で initial が 'blank'", () => {
      expect(schema.timing.element.fields.actionName).toBeInstanceOf(MockStringField);
      expect(schema.timing.element.fields.actionName.options.initial).toBe("blank");
    });

    it("timing 要素の processName は StringField で initial が 'blank'", () => {
      expect(schema.timing.element.fields.processName).toBeInstanceOf(MockStringField);
      expect(schema.timing.element.fields.processName.options.initial).toBe("blank");
    });

    it("timing 要素の timingOther は StringField で initial が ''", () => {
      expect(schema.timing.element.fields.timingOther).toBeInstanceOf(MockStringField);
      expect(schema.timing.element.fields.timingOther.options.initial).toBe("");
    });
  });

  describe("substituteTarget 配列フィールド", () => {
    it("schema.substituteTarget が ArrayField で存在する", () => {
      expect(schema.substituteTarget).toBeInstanceOf(MockArrayField);
    });

    it("substituteTarget 要素は StringField(単純な文字列配列)", () => {
      expect(schema.substituteTarget.element).toBeInstanceOf(MockStringField);
    });
  });

  // ------------------------------------------------------------------
  // ネスト SchemaField
  // ------------------------------------------------------------------

  describe("uses SchemaField", () => {
    it("schema.uses が SchemaField で存在する", () => {
      expect(schema.uses).toBeInstanceOf(MockSchemaField);
    });

    it("uses.isLimit は BooleanField で initial が false", () => {
      expect(schema.uses.fields.isLimit).toBeInstanceOf(MockBooleanField);
      expect(schema.uses.fields.isLimit.options.initial).toBe(false);
    });

    it("uses.spent は NumberField で initial が 0", () => {
      expect(schema.uses.fields.spent).toBeInstanceOf(MockNumberField);
      expect(schema.uses.fields.spent.options.initial).toBe(0);
    });

    it("uses.max は StringField で initial が空文字(数値も式も受ける)", () => {
      expect(schema.uses.fields.max).toBeInstanceOf(MockStringField);
      expect(schema.uses.fields.max.options.initial).toBe("");
    });

    it("migrateData: 旧 uses.value(残り) → uses.spent(消費済み) に移行する", () => {
      const src = StyleSkillDataModel.migrateData({ uses: { value: 1, max: 3 } });
      expect(src.uses.spent).toBe(2); // 3 - 1
      expect(src.uses.value).toBeUndefined();
    });

    it("migrateData: 数値の uses.max を文字列へ移行する(spent 移行の後に走る)", () => {
      const src = StyleSkillDataModel.migrateData({ uses: { value: 1, max: 3 } });
      expect(src.uses.spent).toBe(2); // 数値のまま max を読めている＝順序が正しい
      expect(src.uses.max).toBe("3");
    });
  });

  describe("special SchemaField", () => {
    it("schema.special が SchemaField で存在する", () => {
      expect(schema.special).toBeInstanceOf(MockSchemaField);
    });

    it("special.expCost は NumberField で initial が 10", () => {
      expect(schema.special.fields.expCost).toBeInstanceOf(MockNumberField);
      expect(schema.special.fields.expCost.options.initial).toBe(10);
    });

    it("special.works は SchemaField で存在する", () => {
      expect(schema.special.fields.works).toBeInstanceOf(MockSchemaField);
    });

    it("special.works.organization は StringField で initial が ''(組織名プルダウンの空・非表示にしたときの戻し先と同じ)", () => {
      expect(schema.special.fields.works.fields.organization).toBeInstanceOf(MockStringField);
      expect(schema.special.fields.works.fields.organization.options.initial).toBe("");
    });

    it("migrateData: 旧初期値の組織名 '-' を '' へ移す(組織の識別キーはそのまま)", () => {
      expect(StyleSkillDataModel.migrateData({ special: { works: { organization: "-" } } }).special.works.organization).toBe("");
      expect(StyleSkillDataModel.migrateData({ special: { works: { organization: "ORG-abc" } } }).special.works.organization).toBe("ORG-abc");
      expect(StyleSkillDataModel.migrateData({ special: { expCost: 10 } }).special).toEqual({ expCost: 10 });
    });

    it("special.works.isDepartment（部署技能）は initial false", () => {
      expect(schema.special.fields.works.fields.isDepartment.options.initial).toBe(false);
    });
  });

  describe("performance / secret / mystery SchemaField", () => {
    it("schema.performance が SchemaField で存在し expCost の initial が 2", () => {
      expect(schema.performance).toBeInstanceOf(MockSchemaField);
      expect(schema.performance.fields.expCost).toBeInstanceOf(MockNumberField);
      expect(schema.performance.fields.expCost.options.initial).toBe(2);
    });

    it("schema.secret が SchemaField で存在し expCost の initial が 20", () => {
      expect(schema.secret).toBeInstanceOf(MockSchemaField);
      expect(schema.secret.fields.expCost).toBeInstanceOf(MockNumberField);
      expect(schema.secret.fields.expCost.options.initial).toBe(20);
    });

    it("schema.mystery が SchemaField で存在し expCost の initial が 50", () => {
      expect(schema.mystery).toBeInstanceOf(MockSchemaField);
      expect(schema.mystery.fields.expCost).toBeInstanceOf(MockNumberField);
      expect(schema.mystery.fields.expCost.options.initial).toBe(50);
    });
  });

  // ------------------------------------------------------------------
  // styleSkill に含まれないフィールド
  // ------------------------------------------------------------------

  describe("styleSkill に含まれないフィールド", () => {
    it("outfitBase 由来の isPrepared が含まれない", () => {
      expect(schema).not.toHaveProperty("isPrepared");
    });

    it("outfitBase 由来の isCyber が含まれない", () => {
      expect(schema).not.toHaveProperty("isCyber");
    });
  });
});
