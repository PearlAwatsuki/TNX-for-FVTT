import { describe, it, expect } from "vitest";
import { enumerateCheckSkillOptions, isOwnCheckModifyRow } from "../../scripts/rules/check-skill-use-logic.mjs";

// 判定のカードの右クリックメニュー「この判定の達成値を修正する技能を使う」で出す用途(〈声援〉「“あなた以外の対象がなんらかの判定を行なった時”に
// 使用する。その判定の達成値に＋［レベル×2］する」)
const skill = (id, { level = 1, cb = "@skill.x.level * 2", timing = "explanation", actions = [{ _id: `${id}u`, type: "declaration" }], type = "styleSkill" } = {}) => ({
    id, type, name: id, system: { level, levelTotal: level, checkBonusSelf: cb, timing: [{ value: timing }], actions },
});

describe("判定のカードから使える技能の一覧", () => {
    it("判定の修正を持つ、タイミングが解説参照などの技能の宣言の用途", () => {
        expect(enumerateCheckSkillOptions([skill("cheer")])).toEqual([{ itemId: "cheer", usageId: "cheeru", usageName: "", executionForm: "declaration" }]);
    });
    it("判定を行う用途(技能：単独の〈声援〉など)も出す", () => {
        expect(enumerateCheckSkillOptions([skill("a", { actions: [{ _id: "x", type: "check" }] })]))
            .toEqual([{ itemId: "a", usageId: "x", usageName: "", executionForm: "check" }]);
    });
    it("判定の修正が空・レベル0・タイミングがメジャーなどの技能は出さない", () => {
        expect(enumerateCheckSkillOptions([skill("a", { cb: "" }), skill("b", { level: 0 }), skill("c", { timing: "action" })])).toEqual([]);
    });
    it("一覧から隠した用途・攻撃などの用途は出さない", () => {
        expect(enumerateCheckSkillOptions([skill("a", { actions: [{ _id: "x", type: "physicalAttack" }, { _id: "y", type: "declaration", hideFromUsageSelection: true }] })])).toEqual([]);
    });
    it("その技能自身の判定の修正の行だけを見分ける(元の判定へ積む値)", () => {
        expect(isOwnCheckModifyRow({ origin: { kind: "skill", itemId: "a", field: "checkBonusSelf" } }, "a")).toBe(true);
        expect(isOwnCheckModifyRow({ origin: { kind: "skill", itemId: "b", field: "checkBonusSelf" } }, "a")).toBe(false);
        expect(isOwnCheckModifyRow({ origin: { kind: "usage", field: "checkBonuses", index: 0 } }, "a")).toBe(false);
    });
    it("用途が2つ以上なら用途名を付ける", () => {
        const s = skill("a", { actions: [{ _id: "x", type: "declaration", name: "強" }, { _id: "y", type: "declaration", name: "弱" }] });
        expect(enumerateCheckSkillOptions([s]).map(o => o.usageName)).toEqual(["強", "弱"]);
    });
});
