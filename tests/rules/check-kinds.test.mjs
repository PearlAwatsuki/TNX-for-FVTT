import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 判定の種類で、制御値・達成値を変える(2026-12-13 計画 タスク28)
const { parseEffectTargetKey, checkChangeMatches, gatherControlKindSources } = await import("../../scripts/data/item/helpers.mjs");
const { checkCriteria } = await import("../../scripts/rules/next-check-expiry.mjs");
const { CHECK_KINDS, usageCheckKind, controlTargetRef } = await import("../../scripts/rules/check-kinds.mjs");

const buff = (name, key, value) => ({ identity: name, name, active: true, changes: [{ key, value: String(value) }] });
const actor = { items: new Map() };
const crit = (ctx) => checkCriteria(actor, { type: "abilityCheck", ...ctx }, "reason");

describe("判定の種類", () => {
    it("選べるのは看破・正体を隠す・住宅オプションの解除", () => {
        expect(CHECK_KINDS).toEqual({ unmask: "正体を看破する判定", disguise: "正体を隠す判定", housingOption: "住宅オプションを解除する判定" });
    });
    it("用途の判定の種類。購入の用途は選ばない", () => {
        expect(usageCheckKind({ type: "check", checkKind: "unmask" })).toBe("unmask");
        expect(usageCheckKind({ type: "check", checkKind: "" })).toBeNull();
        expect(usageCheckKind({ type: "purchase", checkKind: "unmask" })).toBeNull();
    });
    it("判定の基準に判定の種類が載る", () => {
        expect(crit({ checkKind: "unmask" }).checkKind).toBe("unmask");
        expect(crit({}).checkKind).toBeNull();
    });
});

describe("system.check.kind.<種類>", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.check.kind.housingOption")).toMatchObject({ scope: "kindCheck", kind: "housingOption" });
        expect(parseEffectTargetKey("system.check.kind")).toBeNull();
    });
    it("その種類の判定でだけ達成値に乗る", () => {
        expect(checkChangeMatches("system.check.kind.housingOption", crit({ checkKind: "housingOption" }))).toBe(true);
        expect(checkChangeMatches("system.check.kind.housingOption", crit({ checkKind: "disguise" }))).toBe(false);
        expect(checkChangeMatches("system.check.kind.housingOption", crit({}))).toBe(false);
    });
    it("技能判定でも乗り、制御判定には乗らない", () => {
        const skill = checkCriteria({ items: new Map([["s", { id: "s", type: "generalSkill", system: { identificationKey: "stealth" } }]]) },
            { type: "skillCheck", skillIds: ["s"], checkKind: "disguise" }, "reason");
        expect(checkChangeMatches("system.check.kind.disguise", skill)).toBe(true);
        expect(checkChangeMatches("system.check.kind.disguise", checkCriteria(actor, { type: "controlCheck", checkKind: "disguise" }, "reason"))).toBe(false);
    });
    it("購入の判定は用途の種類のキー(check.purchase)で乗る", () => {
        expect(checkChangeMatches("system.check.purchase", crit({ usageType: "purchase" }))).toBe(true);
        expect(checkChangeMatches("system.check.purchase", crit({ usageType: "check" }))).toBe(false);
    });
});

describe("system.control.<種類>", () => {
    it("キーの解析。能力値の制御値のキーはそのまま", () => {
        expect(parseEffectTargetKey("system.control.unmask")).toMatchObject({ scope: "controlKind", selector: "unmask" });
        expect(parseEffectTargetKey("system.control.reason")).toMatchObject({ scope: "control", path: "reason" });
    });
    it("看破の判定の目標値になるときだけ足す", () => {
        const effects = [buff("人化", "system.control.unmask", 8), buff("ミメティック", "system.control.unmask", 2)];
        expect(gatherControlKindSources(effects, "unmask").map(r => r.value)).toEqual([8, 2]);
        expect(gatherControlKindSources(effects, "disguise")).toEqual([]);
        expect(gatherControlKindSources(effects, null)).toEqual([]);
    });
});

describe("制御値が目標値になる対象", () => {
    const ref = { uuid: "Actor.a", name: "あ" };
    const usage = { type: "check", targetValue: "control", confrontation: [] };
    it("目標値「制御値」の、攻撃でも対決でもない用途で、対象が1体のとき", () => {
        expect(controlTargetRef(usage, [ref])).toBe(ref);
    });
    it("対象が1体でなければ決まらない", () => {
        expect(controlTargetRef(usage, [])).toBeNull();
        expect(controlTargetRef(usage, [ref, { uuid: "Actor.b", name: "い" }])).toBeNull();
    });
    it("目標値が制御値でない・攻撃・対決の用途では決まらない", () => {
        expect(controlTargetRef({ ...usage, targetValue: "number" }, [ref])).toBeNull();
        expect(controlTargetRef({ ...usage, type: "physicalAttack" }, [ref])).toBeNull();
        expect(controlTargetRef({ ...usage, confrontation: [{ value: "skillName", name: "知覚" }] }, [ref])).toBeNull();
    });
});
