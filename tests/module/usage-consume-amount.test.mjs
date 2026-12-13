import { describe, it, expect } from "vitest";
import "../setup.mjs";
import { resolveConsumeAmount, resolveConsumeRows, buildConsumptionPlan, consumedAmountsOf,
    afterConsumptionApplies, buildAfterConsumptionPlan } from "../../scripts/flow/usage-consumption.mjs";
import { buildCheckFormulaData } from "../../scripts/rules/tnx-formula.mjs";

// 消費行の量を式で書く・任意の点数(@any)・消費した点数の参照(@consumed.<行番号>)・解決前／解決後(2026-12-13 ユーザー指示)
const evaluate = (f) => {
    const js = String(f).replace(/@abilities\.mundane\.value/g, "3").replace(/@achievement/g, "12")
        .replace(/@consumed\.(\d+)/g, (_m, i) => `(${{ 0: 6 }[i] ?? 0})`);
    if (/@/.test(js)) return null;
    try { return Function("min", "max", `return (${js});`)(Math.min, Math.max); } catch { return null; }
};
const parentItem = { id: "p1", type: "styleSkill", name: "技能", system: { uses: { isLimit: true, type: "act", max: "9", spent: 0 } } };
const bounty = { available: 20 };

describe("消費数の式", () => {
    it("文字の \"2\" も数の 2 も 2 を消費する", () => {
        expect(resolveConsumeAmount("2", evaluate)).toEqual({ amount: 2 });
        expect(resolveConsumeAmount(2, evaluate)).toEqual({ amount: 2 });
    });
    it("空は 1", () => {
        expect(resolveConsumeAmount("", evaluate)).toEqual({ amount: 1 });
    });
    it("能力値を参照する式はその値を消費する", () => {
        expect(resolveConsumeAmount("@abilities.mundane.value", evaluate)).toEqual({ amount: 3 });
    });
    it("@any は点数が決まるまで量が無い", () => {
        expect(resolveConsumeAmount("min(@any, 6)", evaluate)).toEqual({ amount: null, needsAny: true });
    });
    it("min(@any, 6) に 9 を入れると 6", () => {
        expect(resolveConsumeAmount("min(@any, 6)", evaluate, 9)).toEqual({ amount: 6 });
    });
    it("評価できない式は error", () => {
        expect(resolveConsumeAmount("@unknown", evaluate)).toEqual({ amount: null, error: true });
    });
    it("端数は切り捨てる", () => {
        expect(resolveConsumeAmount("7/2", evaluate)).toEqual({ amount: 3 });
    });
});

describe("消費行の解決と計画", () => {
    it("行は配列番号を持つ", () => {
        const rows = resolveConsumeRows([{ type: "bounty", amount: "1" }, { type: "bounty", amount: "2" }],
            { parentItem, getItem: () => null, bounty, evaluateAmount: evaluate });
        expect(rows.map(r => r.index)).toEqual([0, 1]);
    });
    it("@any の行は点数を入れると量が決まり、計画に点数が残る", () => {
        const [row] = resolveConsumeRows([{ type: "bounty", amount: "min(@any, 6)" }],
            { parentItem, getItem: () => null, bounty, evaluateAmount: evaluate });
        expect(row.needsAny).toBe(true);
        const [fixed] = resolveConsumeRows([{ type: "bounty", amount: "min(@any, 6)" }],
            { parentItem, getItem: () => null, bounty, evaluateAmount: evaluate, anyValues: { 0: 9 } });
        expect(fixed.amount).toBe(6);
        const { plan } = buildConsumptionPlan([fixed], new Set(["@bounty"]), "a1");
        expect(plan).toEqual([{ actorId: "a1", itemId: "@bounty", kind: "bounty", amount: 6, index: 0, anyValue: 9 }]);
        expect(consumedAmountsOf(plan, 1)).toEqual({ 0: 6 });
    });
    it("消費しなかった行の @consumed は 0", () => {
        expect(consumedAmountsOf([{ kind: "bounty", amount: 2, index: 1 }], 3)).toEqual({ 0: 0, 1: 2, 2: 0 });
    });
    it("同じ行から開いた複数の行(使用武器ごと)は合計する", () => {
        expect(consumedAmountsOf([{ kind: "ammo", amount: 1, index: 0 }, { kind: "ammo", amount: 1, index: 0 }], 1)).toEqual({ 0: 2 });
    });
    it("評価できない式の行は消費されない(設定不備)", () => {
        const [row] = resolveConsumeRows([{ type: "bounty", amount: "@unknown" }],
            { parentItem, getItem: () => null, bounty, evaluateAmount: evaluate });
        expect(row.problem).toBe("amount");
    });
});

describe("解決後の消費", () => {
    const targets = [{ type: "bounty", amount: "-@achievement", timing: "after" }];
    it("判定を行う用途では解決後の行になり、足りるかどうかを先に見ない", () => {
        const [row] = resolveConsumeRows([{ type: "bounty", amount: "30", timing: "after" }],
            { parentItem, getItem: () => null, bounty, evaluateAmount: evaluate, allowAfter: true });
        expect(row.after).toBe(true);
        const { plan } = buildConsumptionPlan([row], new Set(["@bounty"]), "a1");
        expect(plan).toEqual([{ actorId: "a1", itemId: "@bounty", kind: "bounty", amount: 30, index: 0, after: true, key: "@bounty" }]);
    });
    it("判定を行わない用途では解決前として扱う", () => {
        const [row] = resolveConsumeRows([{ type: "bounty", amount: "2", timing: "after" }],
            { parentItem, getItem: () => null, bounty, evaluateAmount: evaluate });
        expect(row.after).toBeUndefined();
        expect(row.amount).toBe(2);
    });
    it("判定前に評価できない量(@achievement)でも設定不備にしない", () => {
        const noResult = (f) => (/@achievement/.test(f) ? null : evaluate(f));
        const [row] = resolveConsumeRows(targets, { parentItem, getItem: () => null, bounty, evaluateAmount: noResult, allowAfter: true });
        expect(row.problem).toBeUndefined();
        expect(row.amount).toBeNull();
    });
    it("判定の結果を読む量は、判定前に 0 と評価されても量を決めない(Foundry は判定前の @achievement を 0 にする)", () => {
        const zero = (f) => evaluate(String(f).replace(/@achievement/g, "0"));
        const [row] = resolveConsumeRows(targets, { parentItem, getItem: () => null, bounty, evaluateAmount: zero, allowAfter: true });
        expect(row.amount).toBeNull();
        const [later] = resolveConsumeRows([{ type: "bounty", amount: "@any + @diff", timing: "after" }],
            { parentItem, getItem: () => null, bounty, evaluateAmount: zero, allowAfter: true });
        expect(later.resolveAny(3)).toBeNull();
    });
    it("成功したときだけ消費する", () => {
        expect(afterConsumptionApplies({ success: true })).toBe(true);
        expect(afterConsumptionApplies({ success: false })).toBe(false);
        expect(afterConsumptionApplies({ success: false, fumble: true })).toBe(false);
    });
    it("目標値の無い判定は、ファンブルとスート不一致を除いて消費する", () => {
        expect(afterConsumptionApplies({ success: null })).toBe(true);
        expect(afterConsumptionApplies({ success: null, fumble: true })).toBe(false);
        expect(afterConsumptionApplies({ success: null, suitMismatch: true })).toBe(false);
    });
    it("報酬点に -@achievement と書くと達成値の分を得る", () => {
        const rows = resolveConsumeRows(targets, { parentItem, getItem: () => null, bounty, evaluateAmount: evaluate });
        const { plan, skipped } = buildAfterConsumptionPlan(rows, [{ index: 0, key: "@bounty" }], "a1");
        expect(skipped).toEqual([]);
        expect(plan).toEqual([{ actorId: "a1", itemId: "@bounty", kind: "bounty", amount: -12, index: 0 }]);
    });
    it("解決後に足りなければ、その行を消費せずに残りを続ける", () => {
        const rows = resolveConsumeRows([{ type: "bounty", amount: "30" }, { type: "item", itemId: "", resource: "uses", amount: "1" }],
            { parentItem, getItem: () => null, bounty, evaluateAmount: evaluate });
        const { plan, skipped } = buildAfterConsumptionPlan(rows, [{ index: 0, key: "@bounty" }, { index: 1, key: "p1:uses" }], "a1");
        expect(skipped.map(s => s.key)).toEqual(["@bounty"]);
        expect(plan.map(p => p.itemId)).toEqual(["p1"]);
    });
    it("同意していない行は消費しない", () => {
        const rows = resolveConsumeRows([{ type: "bounty", amount: "1" }], { parentItem, getItem: () => null, bounty, evaluateAmount: evaluate });
        expect(buildAfterConsumptionPlan(rows, [], "a1")).toEqual({ plan: [], skipped: [] });
    });
});

describe("@consumed を式で読む", () => {
    it("判定結果の式データに consumed が載る", () => {
        expect(buildCheckFormulaData({ consumed: { 0: 6 } }).consumed).toEqual({ 0: 6 });
        expect(buildCheckFormulaData(null).consumed).toEqual({});
    });
});
