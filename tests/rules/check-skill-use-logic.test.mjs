import { describe, it, expect } from "vitest";
import { enumerateCheckSkillOptions } from "../../scripts/rules/check-skill-use-logic.mjs";

// 判定のカードの右クリックメニュー「技能を使う」で出す用途(〈声援〉「“あなた以外の対象がなんらかの判定を行なった時”に
// 使用する。その判定の達成値に＋［レベル×2］する」)
const skill = (id, { level = 1, cb = "@skill.x.level * 2", timing = "explanation", actions = [{ _id: `${id}u`, type: "declaration" }], type = "styleSkill" } = {}) => ({
    id, type, name: id, system: { level, levelTotal: level, checkBonusSelf: cb, timing: [{ value: timing }], actions },
});

describe("判定のカードから使える技能の一覧", () => {
    it("判定の修正を持つ、タイミングが解説参照などの技能の宣言の用途", () => {
        expect(enumerateCheckSkillOptions([skill("cheer")])).toEqual([{ itemId: "cheer", usageId: "cheeru", usageName: "" }]);
    });
    it("判定の修正が空・レベル0・タイミングがメジャーなどの技能は出さない", () => {
        expect(enumerateCheckSkillOptions([skill("a", { cb: "" }), skill("b", { level: 0 }), skill("c", { timing: "action" })])).toEqual([]);
    });
    it("判定を行う用途・一覧から隠した用途は出さない(宣言だけ)", () => {
        expect(enumerateCheckSkillOptions([skill("a", { actions: [{ _id: "x", type: "check" }, { _id: "y", type: "declaration", hideFromUsageSelection: true }] })])).toEqual([]);
    });
    it("用途が2つ以上なら用途名を付ける", () => {
        const s = skill("a", { actions: [{ _id: "x", type: "declaration", name: "強" }, { _id: "y", type: "declaration", name: "弱" }] });
        expect(enumerateCheckSkillOptions([s]).map(o => o.usageName)).toEqual(["強", "弱"]);
    });
});
