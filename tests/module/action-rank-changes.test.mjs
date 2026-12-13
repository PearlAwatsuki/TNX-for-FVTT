import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 用途の「【AR】・【CSカレント】の増減」(2026-12-13 計画 タスク11)
const { planResourceChanges, resourceChangePatch } = await import("../../scripts/rules/resource-changes.mjs");
const { resolveUsageSettings } = await import("../../scripts/rules/usage-skill-sync.mjs");

const row = (extra = {}) => ({ name: "ドミナンス", resource: "actionRank", recipient: "target", mode: "add", when: "damage", value: -1, ...extra });
const target = (extra = {}) => ({ actorUuid: "A", ar: 2, cs: 5, inCut: true, damageDealt: 3, ...extra });

describe("planResourceChanges", () => {
    it("「1点以上のダメージを与えたとき・－1」: 与えたダメージが0の対象は変わらず、3の対象は【AR】が2→1", () => {
        const out = planResourceChanges([row()], { targets: [target({ actorUuid: "zero", damageDealt: 0 }), target({ actorUuid: "three" })] });
        expect(out).toEqual([{ actorUuid: "three", resource: "actionRank", before: 2, after: 1, name: "ドミナンス" }]);
    });
    it("【AR】0の対象は0のまま", () => {
        expect(planResourceChanges([row()], { targets: [target({ ar: 0 })] })).toEqual([]);
    });
    it("カット進行外の対象は変わらない", () => {
        expect(planResourceChanges([row()], { targets: [target({ inCut: false })] })).toEqual([]);
    });
    it("「命中したとき」の行は与えたダメージによらず効く", () => {
        const out = planResourceChanges([row({ when: "hit" })], { targets: [target({ damageDealt: 0 })] });
        expect(out.map(r => r.after)).toEqual([1]);
    });
    it("【CSカレント】は0未満にもなり、「その値にする」で置き換える", () => {
        expect(planResourceChanges([row({ resource: "combatSpeed", value: -7, when: "hit" })], { targets: [target()] })[0])
            .toMatchObject({ resource: "combatSpeed", before: 5, after: -2 });
        expect(planResourceChanges([row({ resource: "combatSpeed", mode: "set", value: -1, when: "hit" })], { targets: [target()] })[0])
            .toMatchObject({ before: 5, after: -1 });
    });
    it("同じ対象への複数の行は順に重ねる", () => {
        const out = planResourceChanges([row({ when: "hit" }), row({ when: "hit", value: -1, name: "呪縛" })], { targets: [target()] });
        expect(out).toEqual([{ actorUuid: "A", resource: "actionRank", before: 2, after: 0, name: "ドミナンス・呪縛" }]);
    });
});

describe("resourceChangePatch", () => {
    it("アクターの更新を作る", () => {
        expect(resourceChangePatch([{ resource: "actionRank", after: 1 }, { resource: "combatSpeed", after: -1 }]))
            .toEqual({ "system.actionRank.value": 1, "system.combatSpeed.current": -1 });
    });
});

describe("技能の行を用途に集める", () => {
    const all = { spade: true, club: true, heart: true, diamond: true };
    const dominance = { id: "d", name: "ドミナンス", type: "styleSkill", system: { identificationKey: "dominance", suits: all,
        resourceChanges: [{ resource: "actionRank", recipient: "target", mode: "add", amount: "-1", when: "damage" }] } };
    const parent = { id: "p", name: "白兵", type: "generalSkill", system: { identificationKey: "melee", suits: all } };
    const usage = (extra = {}) => ({ _id: "u", settingsVersion: 1, type: "physicalAttack", executionForm: "check",
        baseSkillRef: { itemId: "" }, skillRefs: [{ itemId: "d" }], resourceChanges: [], ...extra });
    it("〈ドミナンス〉が参加した用途で、〈ドミナンス〉の行が効く", () => {
        const eff = resolveUsageSettings(usage(), parent, id => (id === "d" ? dominance : null)).effective;
        expect(eff.resourceChanges).toEqual([expect.objectContaining({ label: "ドミナンス", amount: "-1", when: "damage", resource: "actionRank" })]);
    });
    it("参加していなければ効かない。用途自身の行はそのまま残る", () => {
        const own = { resource: "combatSpeed", recipient: "self", mode: "set", amount: "-1", when: "hit" };
        const eff = resolveUsageSettings(usage({ skillRefs: [], resourceChanges: [own] }), parent, () => null).effective;
        expect(eff.resourceChanges).toEqual([expect.objectContaining({ ...own, origin: expect.objectContaining({ kind: "usage" }) })]);
    });
});
