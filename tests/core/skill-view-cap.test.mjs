import { describe, it, expect } from "vitest";
import "../setup.mjs";

// シートの「上限」欄: キャラクターが持つ技能では、効果込みの上限を出し、越えていれば印を付ける(B-7)
const { TnxSkillUtils } = await import("../../scripts/core/tnx-skill-utils.mjs");

const options = TnxSkillUtils.getSkillOptions();
describe("説明タブの「対決」", () => {
    it("「組み合わせ不可の技能」の行は、ルールブックの対決欄の記載ではないので出さない", () => {
        const rows = [{ value: "blank", name: "" }, { value: "forbidSkill", name: "perception" }];
        expect(view({ confrontation: rows }).confrontation).toBe("-");
        expect(view({ confrontation: rows.slice(1) }).confrontation).toBe("-");
    });
});
const view = (system) => TnxSkillUtils.prepareStyleSkillView({ comboSkill: [], confrontation: [], timing: [], ...system }, options);

describe("上限の欄", () => {
    it("「数字」で効果が無ければ、その数だけ", () => {
        expect(view({ maxLevel: "number", maxLevelNumber: 4, level: 2, maxLevelKnown: true, maxLevelTotal: 4 }).maxLevel).toBe(4);
    });
    it("効果で変わっていれば、効果込みの上限を並べる(〈二刀流Ⅱ〉)", () => {
        expect(view({ maxLevel: "number", maxLevelNumber: 4, level: 2, maxLevelKnown: true, maxLevelTotal: 6 }).maxLevel).toBe("4（6）");
    });
    it("「SL」はそのときの数を並べる", () => {
        expect(view({ maxLevel: "sl", level: 2, maxLevelKnown: true, maxLevelTotal: 3 }).maxLevel).toBe("SL（3）");
    });
    it("辞典(キャラクターが持たない)は今までどおり", () => {
        expect(view({ maxLevel: "sl" }).maxLevel).toBe("SL");
    });
    it("素のレベルが上限を越えていれば印を付ける", () => {
        const v = view({ maxLevel: "number", maxLevelNumber: 4, level: 5, maxLevelKnown: true, maxLevelTotal: 4 });
        expect(v.overCap).toBe(true);
        expect(v.overCapTitle).toBe("レベルが上限（4）を越えています");
        expect(view({ maxLevel: "number", maxLevelNumber: 4, level: 4, maxLevelKnown: true, maxLevelTotal: 4 }).overCap).toBe(false);
    });
});
