import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 与える／受けるBSの強度への加算キー(2026-12-13 計画 タスク9)
const { parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs");
const { applyConditionMagnitudeMods } = await import("../../scripts/rules/conditions.mjs");

const SYS = "tokyo-nova-axleration";
const jamming = (magnitude) => ({ name: "電子妨害", statuses: ["interference"],
    flags: { [SYS]: { conditionKind: "interference", conditions: { interference: { magnitude } } } } });
const buff = (name, key, value) => ({ identity: name, name, active: true, changes: [{ key, value: String(value) }] });
const magOf = (data) => data.flags[SYS].conditions.interference.magnitude;

describe("system.condition.dealt / taken.<種別>", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.condition.dealt.interference")).toMatchObject({ scope: "conditionDealt", selector: "interference" });
        expect(parseEffectTargetKey("system.condition.taken.poison")).toMatchObject({ scope: "conditionTaken", selector: "poison" });
        expect(parseEffectTargetKey("system.condition.other.poison")).toBeNull();
    });
    it("与える［BS：電子妨害］の強度が増える", () => {
        const out = applyConditionMagnitudeMods(jamming(2), { dealt: [buff("テクノマンサー", "system.condition.dealt.interference", 1)] });
        expect(magOf(out)).toBe(3);
    });
    it("別の種別のキーは乗らない", () => {
        const out = applyConditionMagnitudeMods(jamming(2), { dealt: [buff("毒", "system.condition.dealt.poison", 1)] });
        expect(magOf(out)).toBe(2);
    });
    it("受ける強度は0未満にならない", () => {
        const out = applyConditionMagnitudeMods(jamming(2), { taken: [buff("コート", "system.condition.taken.interference", -5)] });
        expect(magOf(out)).toBe(0);
    });
    it("与える側と受ける側を合わせる", () => {
        const out = applyConditionMagnitudeMods(jamming(2), {
            dealt: [buff("テクノマンサー", "system.condition.dealt.interference", 2)],
            taken: [buff("コート", "system.condition.taken.interference", -1)] });
        expect(magOf(out)).toBe(3);
    });
    it("元のデータは書き換えない", () => {
        const data = jamming(2);
        applyConditionMagnitudeMods(data, { dealt: [buff("テクノマンサー", "system.condition.dealt.interference", 1)] });
        expect(magOf(data)).toBe(2);
    });
    it("数字がまだ決まっていない衰弱(カードで決める)には足さない", () => {
        const weak = { name: "衰弱", statuses: ["weakness"], flags: { [SYS]: { conditionKind: "weakness" } } };
        const out = applyConditionMagnitudeMods(weak, { dealt: [buff("x", "system.condition.dealt.weakness", 1)] });
        expect(out.flags[SYS].conditions?.weakness?.magnitude ?? 0).toBe(0);
    });
});
