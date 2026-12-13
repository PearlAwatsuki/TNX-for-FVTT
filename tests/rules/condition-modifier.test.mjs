import { describe, it, expect } from "vitest";
import "../setup.mjs";

// BSの修正を変える・無視する(案12・2026-12-14)と、［BS：狼狽］の効果(ムーブ不可・メジャーの達成値 -10)
const { parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs");
const { CONDITION_KINDS, getEffectiveConditions, gatherConditionCheckSources, gatherConditionControlPenalty,
    moveActionBlockedBy } = await import("../../scripts/rules/conditions.mjs");

const SYS = "tokyo-nova-axleration";
const bs = (id, kind, extra = {}) => ({ id, disabled: false, active: true, statuses: new Set([kind]), name: kind,
    changes: [], flags: { [SYS]: { conditionKind: kind, ...extra } } });
const buff = (id, name, key, value, type = "add") => ({ id, disabled: false, active: true, statuses: new Set(), name,
    changes: [{ key, value: String(value), type }], flags: {} });
const actorOf = (...effects) => ({ effects, items: [] });
const row = (rows, kind) => rows.find(r => r.kind === kind);

describe("キー system.condition.<種別>.modifier", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.condition.doped-minor.modifier"))
            .toMatchObject({ scope: "conditionModifier", selector: "doped-minor" });
        expect(parseEffectTargetKey("system.condition.dealt.poison")).toMatchObject({ scope: "conditionDealt" });
    });
    it("INSコーヒープレミアム: ［BS：酩酊（小）］の修正を -1、（大）を -3 に変更する", () => {
        const rows = getEffectiveConditions(actorOf(bs("a", "doped-minor"), bs("b", "doped-major"),
            { ...buff("c", "INSコーヒープレミアム", "", 0),
                changes: [{ key: "system.condition.doped-minor.modifier", value: "-1", type: "override" },
                    { key: "system.condition.doped-major.modifier", value: "-3", type: "override" }] }));
        expect(row(rows, "doped-minor").magnitude).toBe(1);
        expect(row(rows, "doped-major").magnitude).toBe(3);
        expect(gatherConditionControlPenalty(rows).all).toBe(4); // 小と大は別のBSで重なる
    });
    it("UDOコーヒー: ［BS：衰弱］の制御値への修正に +1(最大0)", () => {
        const rows = getEffectiveConditions(actorOf(
            bs("a", "weakness", { conditions: { weakness: { magnitude: 3 } } }),
            bs("b", "weakness", { conditions: { weakness: { magnitude: 1 } } }),
            buff("c", "UDOコーヒー", "system.condition.weakness.modifier", 1)));
        expect(rows.filter(r => r.kind === "weakness").map(r => r.magnitude)).toEqual([2, 0]);
    });
    it("ラミアロウアー: ［BS：狼狽］によるメジャーへの修正を0に変更する", () => {
        const rows = getEffectiveConditions(actorOf(bs("a", "confusion"),
            buff("c", "ラミアロウアー", "system.condition.confusion.modifier", 0, "override")));
        expect(row(rows, "confusion").majorCheckPenalty).toBe(0);
        expect(gatherConditionCheckSources(rows, { upward: true, majorAction: true })).toEqual([]);
    });
    it("別の種別のキーは乗らない", () => {
        const rows = getEffectiveConditions(actorOf(bs("a", "doped-minor"),
            buff("c", "x", "system.condition.doped-major.modifier", -1, "override")));
        expect(row(rows, "doped-minor").magnitude).toBe(2);
    });
});

describe("［BS：狼狽］", () => {
    it("メジャーアクションの判定の達成値 -10", () => {
        const rows = getEffectiveConditions(actorOf(bs("a", "confusion")));
        expect(CONDITION_KINDS.confusion.majorCheckPenalty).toBe(10);
        expect(gatherConditionCheckSources(rows, { upward: true, majorAction: true })).toEqual([{ name: "confusion", value: -10 }]);
        expect(gatherConditionCheckSources(rows, { upward: true, majorAction: false })).toEqual([]);
    });
    it("ムーブアクションは行えない", () => {
        const rows = getEffectiveConditions(actorOf(bs("a", "confusion")));
        expect(moveActionBlockedBy(rows, { value: "action", actionName: "move" })).toBe("confusion");
        expect(moveActionBlockedBy(rows, { value: "action", actionName: "major" })).toBeNull();
        expect(moveActionBlockedBy([], { value: "action", actionName: "move" })).toBeNull();
    });
    it("無視されている狼狽は止めない", () => {
        const rows = getEffectiveConditions(actorOf(bs("a", "confusion"), buff("i", "ig", "ignore.bs.confusion", "")))
            .filter(r => !r.effectIgnored);
        expect(moveActionBlockedBy(rows, { value: "action", actionName: "move" })).toBeNull();
    });
});

describe("リアクションの判定だけ無視する ignore.bs.<種別>.reaction", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("ignore.bs.doped-minor.reaction"))
            .toMatchObject({ scope: "ignore", mode: "kind", kind: "doped-minor", reactionOnly: true });
        expect(parseEffectTargetKey("ignore.bs.doped-minor").reactionOnly).toBeFalsy();
    });
    it("〈シェイクオフ〉: リアクションの判定でだけ［BS：酩酊（小）］を無視する", () => {
        const actor = actorOf(bs("a", "doped-minor"), buff("s", "シェイクオフ", "ignore.bs.doped-minor.reaction", ""));
        expect(row(getEffectiveConditions(actor), "doped-minor").effectIgnored).toBe(false);
        expect(row(getEffectiveConditions(actor, { reaction: true }), "doped-minor").effectIgnored).toBe(true);
    });
});
