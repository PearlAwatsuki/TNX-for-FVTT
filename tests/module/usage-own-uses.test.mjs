import { describe, it, expect } from "vitest";
import "../setup.mjs";
import { resolveConsumeRows, buildConsumptionPlan, usageUsesSpendActions, USAGE_USES_TARGET } from "../../scripts/flow/usage-consumption.mjs";
import { TNX_BOUNDARIES, planItemBoundaryUpdates } from "../../scripts/rules/time-boundary.mjs";

// 用途が単独で持つ使用回数(2026-12-13 ユーザー指示「用途が単独で持つ使用回数もあるべき」)
const usage = (id, uses) => ({ _id: id, type: "check", uses, consumeTargets: [] });
const parent = (actions, uses = { isLimit: false, max: "", spent: 0 }) => ({ id: "p1", type: "styleSkill", name: "技能", system: { uses, actions } });

describe("消費先「この用途の使用回数」", () => {
    it("消費先の名前", () => {
        expect(USAGE_USES_TARGET).toEqual({ "@usage": "この用途の使用回数" });
    });
    it("回数「1・アクト」の用途で解決すると、残り1の行になる", () => {
        const u = usage("u1", { type: "act", max: "1", spent: 0 });
        const [row] = resolveConsumeRows([{ type: "item", itemId: "@usage", resource: "uses", amount: 1 }],
            { parentItem: parent([u]), getItem: () => null, usage: u });
        expect(row).toMatchObject({ kind: "usageUses", itemId: "p1", usageId: "u1", key: "p1:usage:u1", remaining: 1, maxDisplay: 1, amount: 1 });
    });
    it("用途に回数が無ければ無消費(inert)", () => {
        const u = usage("u1", { type: "", max: "", spent: 0 });
        const [row] = resolveConsumeRows([{ type: "item", itemId: "@usage", resource: "uses", amount: 1 }],
            { parentItem: parent([u]), getItem: () => null, usage: u });
        expect(row.inert).toBe(true);
    });
    it("使い切っていれば原則ブロック", () => {
        const u = usage("u1", { type: "act", max: "1", spent: 1 });
        const rows = resolveConsumeRows([{ type: "item", itemId: "@usage", resource: "uses", amount: 1 }],
            { parentItem: parent([u]), getItem: () => null, usage: u });
        expect(buildConsumptionPlan(rows, new Set(["p1:usage:u1"]), "a1").shortage).toBeTruthy();
    });
    it("消費の計画に用途の ID が載る", () => {
        const u = usage("u1", { type: "act", max: "2", spent: 0 });
        const rows = resolveConsumeRows([{ type: "item", itemId: "@usage", resource: "uses", amount: 1 }],
            { parentItem: parent([u]), getItem: () => null, usage: u });
        expect(buildConsumptionPlan(rows, new Set(["p1:usage:u1"]), "a1").plan)
            .toEqual([{ actorId: "a1", itemId: "p1", kind: "usageUses", usageId: "u1", amount: 1, index: 0 }]);
    });
    it("消費後は spent が1(他の用途は変えない)", () => {
        const u1 = usage("u1", { type: "act", max: "1", spent: 0 }), u2 = usage("u2", { type: "act", max: "1", spent: 0 });
        const next = usageUsesSpendActions([u1, u2], "u1", 1, 1);
        expect(next.map(u => u.uses.spent)).toEqual([1, 0]);
        expect(u1.uses.spent).toBe(0);
    });
});

describe("区切りで用途の使用回数を戻す", () => {
    it("アクト終了で spent が0", () => {
        const item = parent([usage("u1", { type: "act", max: "1", spent: 1 })]);
        const [patch] = planItemBoundaryUpdates([item], TNX_BOUNDARIES.actEnd);
        expect(patch._id).toBe("p1");
        expect(patch["system.actions"][0].uses.spent).toBe(0);
    });
    it("アクトの回数は退場(シーンの終わり)では戻らない", () => {
        const item = parent([usage("u1", { type: "act", max: "1", spent: 1 })]);
        expect(planItemBoundaryUpdates([item], TNX_BOUNDARIES.exit)).toEqual([]);
    });
    it("アイテムの使用回数と用途の使用回数を並べたとき、両方が減り両方が戻る", () => {
        const u = usage("u1", { type: "act", max: "1", spent: 0 });
        const item = parent([u], { isLimit: true, type: "act", max: "3", spent: 0 });
        const rows = resolveConsumeRows([
            { type: "item", itemId: "", resource: "uses", amount: 1 },
            { type: "item", itemId: "@usage", resource: "uses", amount: 1 }],
            { parentItem: item, getItem: () => null, usage: u });
        const { plan } = buildConsumptionPlan(rows, new Set(rows.map(r => r.key)), "a1");
        expect(plan.map(r => r.kind)).toEqual(["uses", "usageUses"]);
        const spentItem = parent([{ ...u, uses: { ...u.uses, spent: 1 } }], { isLimit: true, type: "act", max: "3", spent: 1 });
        const [patch] = planItemBoundaryUpdates([spentItem], TNX_BOUNDARIES.actEnd);
        expect(patch["system.uses.spent"]).toBe(0);
        expect(patch["system.actions"][0].uses.spent).toBe(0);
    });
});
