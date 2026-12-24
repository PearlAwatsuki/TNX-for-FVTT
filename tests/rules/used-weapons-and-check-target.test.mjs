import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../setup.mjs";
import { ArithmeticRoll } from "../helpers/arithmetic-roll.mjs";

// 式 @weapons.<絞り込み>(この判定・攻撃に使った武器の数。〈一器当千〉「「タイプ：攻撃」の式神装備を使用していた場合、達成値に＋1」)と、
// 条件 check.single(この判定の用途の「対象」が「単体」。19MIX「「対象：単体」の判定の達成値に＋2」)
let Flow, evaluateBonusRows, evaluateSelfBonus, checkContextConditionsMet;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.utils.deepClone = structuredClone;
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ evaluateBonusRows, evaluateSelfBonus } = await import("../../scripts/rules/tnx-formula.mjs"));
    ({ checkContextConditionsMet } = await import("../../scripts/data/item/helpers.mjs"));
});
beforeEach(() => vi.stubGlobal("Roll", ArithmeticRoll));
afterEach(() => vi.unstubAllGlobals());

const shiki = (id, shikiType) => ({ id, type: "weapon", name: id, effects: [], system: { identificationKey: id, isShiki: true, shikiType, part: [], additionalCategories: [] } });
const items = [shiki("attacker", "attack"), shiki("guard", "defense"),
    { id: "s1", type: "styleSkill", name: "一器当千", effects: [], system: { identificationKey: "one_vessel_army", level: 2, style: "shikigami" } }];
const actor = { id: "a", documentName: "Actor", effects: [], system: {}, items: Object.assign([...items], { get: id => items.find(i => i.id === id) }) };
const FORMULA = "min(1, @weapons.shikiType.attack)";

describe("式 @weapons.<絞り込み>", () => {
    it("判定・攻撃に使った武器のうち、絞り込みに合うものを数える", async () => {
        const row = [{ formula: FORMULA, origin: { itemId: "s1" } }];
        const total = async weaponIds => (await evaluateBonusRows(row, actor, null, null, null, null, { context: { weaponIds } })).total;
        expect(await total(["attacker"])).toBe(1);
        expect(await total(["guard"])).toBe(0);
        expect(await total([])).toBe(0);
        expect((await evaluateSelfBonus(FORMULA, actor, null, null, items[2], null, { context: { weaponIds: ["guard", "attacker"] } })).value).toBe(1);
    });
    it("使った武器が分からない所(準備の計算など)では 0", async () => {
        expect((await evaluateBonusRows([{ formula: `5 + ${FORMULA}` }], actor)).total).toBe(5);
    });
});

describe("条件 check.single", () => {
    const own = { identity: "x", name: "19MIX", active: true, bearer: actor, changes: [] };
    const key = "system.check.all[check.single==1]";
    it("この判定の「対象」が「単体」のときだけ当たる", () => {
        expect(checkContextConditionsMet(key, own, { checkTarget: "single" })).toBe(true);
        expect(checkContextConditionsMet(key, own, { checkTarget: "area" })).toBe(false);
        expect(checkContextConditionsMet(key, own, {})).toBe(false);
    });
    it("用途の「対象」を判定の文脈が持ち、再判定の記録にも残す", () => {
        const ctx = { type: "skillCheck", skillIds: [], usageTarget: "single" };
        expect(Flow._checkContext(actor, ctx).checkTarget).toBe("single");
        const rc = Flow._buildRecheckContext(ctx);
        expect(rc.usageTarget).toBe("single");
        expect(Flow._recheckOpenOptions({ id: "m" }, { ...rc, skillIds: [] }, actor).usageTarget).toBe("single");
    });
});
