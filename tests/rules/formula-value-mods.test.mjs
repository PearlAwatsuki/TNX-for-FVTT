import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 式の値に足す効果(system.formula.<式の値>): ロックンロール・アームドスカル
const { parseEffectTargetKey, checkContextConditionsMet } = await import("../../scripts/data/item/helpers.mjs");
const { applyFormulaValueMods } = await import("../../scripts/rules/tnx-formula.mjs");

const eff = (name, changes, { stackable = false } = {}) => ({ identity: name, name, active: true, stackable, changes });
const add = (key, value) => ({ key, type: "add", value: String(value) });
const rock = eff("ロックンロール", [add("system.formula.card[combined.rock_and_roll==1;formula.styleSkill==1]", "@abilities.passion.value")]);
const skull = () => eff("アームドスカル", [add("system.formula.abilities.life.value[formula.styleSkill==1]", 2)], { stackable: true });
const base = () => ({ card: 7, check: { card: 7 }, abilities: { life: { value: 5 }, passion: { value: 4 } } });
// 試験の評価: @abilities.passion.value だけ読む
const evaluate = (data) => (v) => (/^@abilities\.passion\.value$/.test(v) ? data.abilities.passion.value : Number(v));

describe("system.formula.<式の値>", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.formula.card")).toMatchObject({ scope: "formulaValue", selector: "card" });
        expect(parseEffectTargetKey("system.formula.abilities.life.value[formula.styleSkill==1]"))
            .toMatchObject({ scope: "formulaValue", selector: "abilities.life.value" });
        expect(parseEffectTargetKey("system.formula")).toBeNull();
    });
    it("条件 formula.styleSkill", () => {
        const own = eff("x", []);
        expect(checkContextConditionsMet("system.formula.card[formula.styleSkill==1]", own, { formulaStyleSkill: true })).toBe(true);
        expect(checkContextConditionsMet("system.formula.card[formula.styleSkill==1]", own, { formulaStyleSkill: false })).toBe(false);
    });
    it("ロックンロール: 組み合わせた判定のスタイル技能の式では［カードの数字］＋【感情】", () => {
        const data = base();
        const out = applyFormulaValueMods(data, [rock], { formulaStyleSkill: true, skillKeys: ["rock_and_roll"] }, evaluate(data));
        expect(out.card).toBe(11);
        expect(out.check.card).toBe(11);
    });
    it("ロックンロールを組み合わせていなければ足さない", () => {
        const data = base();
        expect(applyFormulaValueMods(data, [rock], { formulaStyleSkill: true, skillKeys: [] }, evaluate(data)).card).toBe(7);
    });
    it("スタイル技能の式でなければ足さない", () => {
        const data = base();
        expect(applyFormulaValueMods(data, [rock, skull()], { formulaStyleSkill: false, skillKeys: ["rock_and_roll"] }, evaluate(data))).toEqual(base());
    });
    it("アームドスカル: 【生命】＋2、複数準備すると重複する", () => {
        const data = base();
        expect(applyFormulaValueMods(data, [skull()], { formulaStyleSkill: true }, evaluate(data)).abilities.life.value).toBe(7);
        expect(applyFormulaValueMods(data, [skull(), skull()], { formulaStyleSkill: true }, evaluate(data)).abilities.life.value).toBe(9);
    });
    it("数えて返す式キー(@prepared.…・@target.style.…)は、足したあとのデータでも読める", () => {
        const counted = new Proxy({}, { get: (_o, k) => (typeof k === "string" ? 3 : undefined), has: () => true });
        const data = { ...base(), prepared: counted, target: { style: counted } };
        const out = applyFormulaValueMods(data, [skull()], { formulaStyleSkill: true }, evaluate(data));
        expect(out.abilities.life.value).toBe(7);
        expect(out.prepared.weapon).toBe(3);
        expect(out.target.style.kabuki).toBe(3);
    });
    it("元のデータは書き換えない", () => {
        const data = base();
        applyFormulaValueMods(data, [skull()], { formulaStyleSkill: true }, evaluate(data));
        expect(data.abilities.life.value).toBe(5);
    });
});
