import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { comboRefusal, neverCombines } from "../../scripts/rules/usage-parameters.mjs";
import { resolveReactionQualification } from "../../scripts/rules/reaction-qualification.mjs";
import { resolveUsageSettings } from "../../scripts/rules/usage-skill-sync.mjs";
import { enumerateDamageSkillOptions, DAMAGE_CARD_TIMINGS } from "../../scripts/rules/damage-skill-use-logic.mjs";

// 「技能：宣言」の技能は判定をしないので、どの判定にも組み合わせられない(Usage_System「スタイル技能の「技能」欄」)。
// 「組み合わせ不可」の技能(〈ユニバーサルドローン〉)は、単独の判定だけに使う
const style = (id, extra = {}) => ({ id, name: id, type: "styleSkill",
    system: { identificationKey: id, level: 1, levelTotal: 1, suits: { spade: true }, timing: [], comboSkill: [], ...extra } });
const general = id => ({ id, name: id, type: "generalSkill",
    system: { identificationKey: id, level: 1, suits: { spade: true }, isAction: true, actionQualifications: ["dodge"] } });
const declared = (id, extra = {}) => style(id, { comboSkill: [{ value: "declaration" }], ...extra });

const DECLARED = "「技能：宣言」の技能は判定をしないので、組み合わせられません（〈発現〉）。";
const ALONE = "組み合わせ不可の技能は、ほかの技能と組み合わせられません（〈ドローン〉）。";

describe("組み合わせられない技能", () => {
    it("「技能：宣言」と「組み合わせ不可」の技能だけが当たる(「単独」は、組み合わせられると書かれた技能があるので当たらない)", () => {
        expect(neverCombines(declared("発現"))).toBe(true);
        expect(neverCombines(style("ドローン", { noCombo: true }))).toBe(true);
        expect(neverCombines(style("単独", { comboSkill: [{ value: "single" }] }))).toBe(false);
        expect(neverCombines(general("知覚"))).toBe(false);
    });
    it("ほかの技能といっしょなら理由を返し、1つだけで使うときは返さない", () => {
        expect(comboRefusal([general("知覚"), declared("発現")])).toBe(DECLARED);
        expect(comboRefusal([style("ドローン", { noCombo: true }), style("甲")])).toBe(ALONE);
        expect(comboRefusal([declared("発現")])).toBeNull();
        expect(comboRefusal([style("ドローン", { noCombo: true })])).toBeNull();
        expect(comboRefusal([general("知覚"), style("甲")])).toBeNull();
    });
    it("同じ技能が2度入っていても1つと数える", () => {
        const skill = declared("発現");
        expect(comboRefusal([skill, skill])).toBeNull();
    });
});

describe("組み合わせられない技能を断る場所", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("リアクションの判定", () => {
        const args = { base: general("回避"), usage: { _id: "u", type: "reaction", skillRefs: [] }, mode: "dodge", rows: [{ value: "dodge", name: "" }] };
        expect(resolveReactionQualification({ ...args, participants: [declared("発現")] })).toEqual({ ok: false, reason: DECLARED });
        expect(resolveReactionQualification({ ...args, participants: [style("ドローン", { noCombo: true })] })).toEqual({ ok: false, reason: ALONE });
    });
    it("用途の設定: 誤りとして診断する。宣言の技能を1つだけで使う宣言の用途は誤りにしない", () => {
        const items = { 知覚: general("知覚"), 発現: declared("発現") };
        const usage = { _id: "u", type: "check", settingsVersion: 1, baseSkillRef: { itemId: "知覚" }, skillRefs: [{ itemId: "発現" }] };
        expect(resolveUsageSettings(usage, items.知覚, id => items[id]).diagnostics)
            .toContainEqual({ code: "combo-refused", error: true, message: DECLARED });
        const own = { _id: "u", type: "declaration", settingsVersion: 1, baseSkillRef: { itemId: "" }, skillRefs: [] };
        expect(resolveUsageSettings(own, items.発現, id => items[id]).diagnostics.some(d => d.code === "combo-refused")).toBe(false);
    });
    it("ダメージのカード: 宣言の技能は1つだけで並べ、ほかの技能の組み合わせには足さない", () => {
        const damage = { damageBonusSelf: "-3", timing: [{ value: "preDamage" }] };
        const check = style("甲", { ...damage, actions: [{ _id: "u1", type: "check", skillRefs: [] }] });
        const alone = declared("発現", { ...damage, actions: [{ _id: "u2", type: "declaration", skillRefs: [] }] });
        const options = enumerateDamageSkillOptions({ skills: [check, alone], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => o.skillIds.join("+"))).toEqual(["甲", "発現"]);
    });
});

describe("判定の画面で技能を足す", () => {
    let Flow;
    beforeAll(async () => {
        foundry.applications.api.ApplicationV2 = class {};
        foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
        ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("「技能：宣言」の技能は足さずに、理由を知らせる", async () => {
        const skills = [general("知覚"), declared("発現")];
        const actor = { id: "actor", system: {}, effects: [], statuses: new Set(), items: Object.assign([...skills], { get: id => skills.find(s => s.id === id) }) };
        for (const skill of skills) skill.actor = actor;
        vi.stubGlobal("game", { actors: new Map([["actor", actor]]), packs: new Map(), items: [], tnx: {} });
        vi.spyOn(Flow, "_refreshDialog").mockImplementation(() => {});
        const notice = vi.spyOn(Flow, "noticeBlocked").mockResolvedValue();
        const ctx = { actorId: "actor", type: "skillCheck", sourceItemId: "知覚", baseSkillIds: ["知覚"], skillIds: ["知覚"],
            dialogAddedSkillIds: [], baseConsumeUses: [] };
        Flow._context = ctx;
        expect(await Flow.addDialogSkill("発現")).toBe(false);
        expect(notice).toHaveBeenCalledWith(DECLARED);
        expect(ctx.skillIds).toEqual(["知覚"]);
    });
});
