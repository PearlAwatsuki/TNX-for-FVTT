import { describe, it, expect } from "vitest";
import { timingConflict, timingConflictMessage } from "../../scripts/rules/usage-parameters.mjs";
import { resolveReactionQualification } from "../../scripts/rules/reaction-qualification.mjs";
import { resolveUsageSettings } from "../../scripts/rules/usage-skill-sync.mjs";

const action = actionName => ({ value: "action", actionName, processName: "blank", timingOther: "" });
const process = processName => ({ value: "process", actionName: "blank", processName, timingOther: "" });
const style = (name, timing, extra = {}) => ({ id: name, name, type: "styleSkill",
    system: { identificationKey: name, level: 1, suits: { spade: true }, timing, ...extra } });
const general = name => ({ id: name, name, type: "generalSkill",
    system: { identificationKey: name, level: 1, suits: { spade: true }, isAction: true, actionQualifications: ["dodge"] } });

describe("組み合わせの条件「全技能のタイミングが同じ」", () => {
    it("同じタイミングどうしは合い、違えば両方の名前を返す", () => {
        expect(timingConflict([style("A", [action("major")]), style("B", [action("major")])])).toBeNull();
        expect(timingConflict([style("A", [action("major")]), style("B", [action("minor")])])).toEqual(["A", "B"]);
        expect(timingConflict([style("A", [process("setup")]), style("B", [action("major")])])).toEqual(["A", "B"]);
    });
    it("一般技能と、タイミングが決まっていない技能は加わらない", () => {
        expect(timingConflict([general("G"), style("A", [action("major")])])).toBeNull();
        for (const open of [[], [{ value: "blank" }], [{ value: "other", timingOther: "解説参照" }], [{ value: "explanation" }],
            [action("blank")], [action("other")]]) {
            expect(timingConflict([style("A", [action("major")]), style("B", open)])).toBeNull();
        }
    });
    it("タイミングを複数持つ技能は、共通のタイミングがあれば合う", () => {
        expect(timingConflict([style("A", [action("major"), action("reaction")]), style("B", [action("reaction")])])).toBeNull();
        expect(timingConflict([style("A", [action("major"), action("reaction")]), style("B", [action("minor")])])).toEqual(["A", "B"]);
    });
    it("リアクションの判定は、リアクションを含まない技能だけを返す", () => {
        const skills = [style("A", [action("major"), action("reaction")]), style("B", [action("major")]), style("C", [])];
        expect(timingConflict(skills, { reaction: true })).toEqual(["B"]);
        expect(timingConflict([style("A", [action("reaction")])], { reaction: true })).toBeNull();
    });
    it("参加した技能のどれかが「組み合わせた技能のタイミングを問わない」を持てば確かめない", () => {
        const free = style("F", [process("setup")], { ignoresComboTiming: true });
        expect(timingConflict([free, style("B", [action("major")])])).toBeNull();
        expect(timingConflict([style("B", [action("major")]), free], { reaction: true })).toBeNull();
        expect(timingConflict([style("A", [action("minor")]), style("B", [action("major")])])).toEqual(["A", "B"]);
    });
    it("知らせる文", () => {
        expect(timingConflictMessage(["A", "B"])).toBe("タイミングが合わない技能は組み合わせられません（〈A〉〈B〉）。");
    });
});

describe("タイミングの条件を確かめる場所", () => {
    it("リアクションの資格: リアクションを含まないスタイル技能を組み合わせると成り立たない", () => {
        const base = general("回避");
        const usage = { _id: "u", type: "reaction", skillRefs: [] };
        const args = { base, usage, mode: "dodge", rows: [{ value: "dodge", name: "" }] };
        expect(resolveReactionQualification({ ...args, participants: [style("R", [action("reaction")])] }).ok).toBe(true);
        const result = resolveReactionQualification({ ...args, participants: [style("M", [action("major")])] });
        expect(result).toEqual({ ok: false, reason: "タイミングが合わない技能は組み合わせられません（〈M〉）。" });
    });
    it("用途の設定: 合わない組み合わせは誤りとして診断する", () => {
        const a = style("A", [action("major")]), b = style("B", [action("minor")]);
        const usage = { _id: "u", type: "check", settingsVersion: 1, baseSkillRef: { itemId: "A" }, skillRefs: [{ itemId: "B" }] };
        const items = { A: a, B: b };
        const { diagnostics } = resolveUsageSettings(usage, a, id => items[id]);
        expect(diagnostics).toContainEqual(expect.objectContaining({ code: "timing-conflict", error: true }));
        const same = resolveUsageSettings({ ...usage, skillRefs: [] }, a, id => items[id]);
        expect(same.diagnostics.some(d => d.code === "timing-conflict")).toBe(false);
    });
    it("用途の設定: リアクションのタイプはリアクションを含まない技能を誤りにする", () => {
        const a = style("A", [action("major"), action("reaction")]);
        const usage = { _id: "u", type: "reaction", settingsVersion: 1, baseSkillRef: { itemId: "A" }, skillRefs: [] };
        expect(resolveUsageSettings(usage, a, () => null).diagnostics.some(d => d.code === "timing-conflict")).toBe(false);
        const m = style("M", [action("major")]);
        expect(resolveUsageSettings({ ...usage, baseSkillRef: { itemId: "M" } }, m, () => null).diagnostics
            .some(d => d.code === "timing-conflict")).toBe(true);
    });
});
