import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 判定の対象になったときの、自分の制御値への修正(system.controlAgainst.all)
const { parseEffectTargetKey, gatherControlAgainstSources, conditionTextMet, againstContext, attackRecordContext } = await import("../../scripts/data/item/helpers.mjs");

const fx = (name, ...changes) => ({ identity: name, name, active: true, flags: {}, changes: changes.map(([key, value]) => ({ key, type: "add", value })) });
const values = (effects, category, context = null) => gatherControlAgainstSources(effects, category, Number, context).map(r => [r.name, r.value]);

describe("system.controlAgainst.all", () => {
    const list = [fx("護部", ["system.controlAgainst.physical", "3"]), fx("継承式", ["system.controlAgainst.all", "4"]), fx("ミメティック", ["system.controlAgainst.identityDetect", "2"])];

    it("キーとして読める", () => {
        expect(parseEffectTargetKey("system.controlAgainst.all")).toMatchObject({ scope: "controlAgainst", selector: "all" });
    });

    it("どの系統の攻撃でも、正体を看破する判定でも働く", () => {
        expect(values(list, "physical")).toEqual([["護部", 3], ["継承式", 4]]);
        expect(values(list, "mental")).toEqual([["継承式", 4]]);
        expect(values(list, "identityDetect")).toEqual([["継承式", 4], ["ミメティック", 2]]);
    });

    it("攻撃でない判定(系統なし)には、これだけが働く", () => {
        expect(values(list, null)).toEqual([["継承式", 4]]);
    });
});

describe("相手の判定のタイミングの条件(against.timing)", () => {
    const met = (text, timing) => conditionTextMet(text, { bearer: null }, againstContext({ timing }));

    it("〈継承式〉「メジャーアクション以外の判定に対する制御値」", () => {
        expect(met("against.timing.major==0", { value: "process", processName: "setup" })).toBe(true);
        expect(met("against.timing.major==0", { value: "action", actionName: "major" })).toBe(false);
        expect(met("against.timing.major==1", { value: "action", actionName: "major" })).toBe(true);
        // イニシアチブプロセスのメインプロセスで行なうメジャーアクション
        expect(met("against.timing.major==1", { value: "initiativeMajor" })).toBe(true);
        expect(met("against.timing.reaction==1", { value: "action", actionName: "reaction" })).toBe(true);
    });

    it("攻撃の記録からも読める", () => {
        const rec = attackRecordContext({ attackSkillKeys: ["melee"], attackTiming: { value: "action", actionName: "major" } });
        expect(conditionTextMet("against.timing.major==1;against.combined.melee==1", { bearer: null }, againstContext(rec))).toBe(true);
        expect(conditionTextMet("against.timing.major==0", { bearer: null }, againstContext(rec))).toBe(false);
    });

    it("自分の判定のタイミング(timing.*)とは別に読む", () => {
        expect(conditionTextMet("timing.major==1", { bearer: null }, againstContext({ timing: { value: "action", actionName: "major" } }))).toBe(false);
    });
});
