/** 「使用不可にする技能」(効果の flags.blockedSkills)に、識別キーのほか、技能の絞り込みを書く */
import { describe, it, expect, beforeAll, vi } from "vitest";
import "../setup.mjs";

const SYS = "tokyo-nova-axleration";
let skillUseBlocks, gatherSkillUseWarnings, Flow, resolveMiracleRewrite, useMiracleWithoutUsage;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    ({ skillUseBlocks } = await import("../../scripts/rules/skill-use-blocks.mjs"));
    ({ gatherSkillUseWarnings } = await import("../../scripts/rules/conditions.mjs"));
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ resolveMiracleRewrite, useMiracleWithoutUsage } = await import("../../scripts/flow/miracle-flow.mjs"));
});

const timing = (value, more = {}) => [{ value, actionName: "blank", processName: "blank", timingOther: "", ...more }];
const skill = (key, style, system = {}) => ({ id: key, type: style === "general" ? "generalSkill" : "styleSkill", documentName: "Item", name: key, effects: [],
    system: { identificationKey: key, ...(style === "general" ? {} : { style }), timing: timing("action", { actionName: "major" }), unique: "none", ...system } });
const block = (blockedSkills, more = {}) => ({ id: "e", name: "使用不可", active: true, disabled: false, transfer: true, changes: [], flags: { [SYS]: { blockedSkills, ...more } } });
function actorOf(items, effects = []) {
    const actor = { id: "a", uuid: "Actor.a", documentName: "Actor", effects, system: {}, getFlag: () => undefined };
    actor.items = Object.assign([...items], { get: id => items.find(i => i.id === id) });
    for (const i of items) { i.parent = actor; i.actor = actor; }
    return actor;
}
/** 使えない技能の識別キー */
const blocked = actor => actor.items.filter(i => gatherSkillUseWarnings([], [i.system.identificationKey], skillUseBlocks(actor)).length).map(i => i.id);
const skills = () => [skill("melee", "general"), skill("puppet", "kugutsu"), skill("personal_barrier", "tatara", { timing: timing("explanation"), unique: "damageReduction" }),
    skill("advice", "tatara", { timing: timing("explanation") }), skill("lecture", "tatara"), skill("iai", "katana"), skill("tenacity", "common")];

describe("使用不可にする技能を、絞り込みで書く", () => {
    it("style.<スタイル>: そのスタイルのスタイル技能すべて(〈成駒〉「あなたはクグツのスタイル技能を使用できなくなる」)", () => {
        expect(blocked(actorOf(skills(), [block("style.kugutsu")]))).toEqual(["puppet"]);
    });
    it("; で区切ると、全部に合うもの(〈多重人格〉「コモン以外のスタイル技能を使用できなくなる」)。技能の効果に持たせ、上の条件で止める", () => {
        const personality = skill("multiple_personality", "common");
        personality.effects = [block("style;!style.common", { unusableWhen: "effect.multiple_personality==0" })];
        const items = [...skills(), personality];
        expect(blocked(actorOf(items))).toEqual(["puppet", "personal_barrier", "advice", "lecture", "iai"]);
        const using = { id: "g", name: "多重人格", active: true, disabled: false, changes: [], flags: { [SYS]: { grantedFrom: "Actor.a.Item.multiple_personality.ActiveEffect.x" } } };
        expect(blocked(actorOf(items, [using]))).toEqual([]);
    });
    it("timing.<値>・!key.<識別キー>(〈オートバリア〉「〈パーソナルバリア〉以外のタタラの「タイミング：解説参照」のスタイル技能」)", () => {
        expect(blocked(actorOf(skills(), [block("style.tatara;timing.explanation;!key.personal_barrier")]))).toEqual(["advice"]);
        expect(blocked(actorOf(skills(), [block("style.tatara;timing.major|setup")]))).toEqual(["lecture"]);
    });
    it("unique.<値>(2MP「あなたは［ダメージ軽減技能］を使用できない」)。「,」で識別キーと並べて書ける。配列でもよい", () => {
        expect(blocked(actorOf(skills(), [block("unique.damageReduction, melee")]))).toEqual(["melee", "personal_barrier"]);
        expect(blocked(actorOf(skills(), [block(["unique.damageReduction", "me*"])]))).toEqual(["melee", "personal_barrier"]);
    });
    it("判定を始めるときに、使えない理由になる", () => {
        const actor = actorOf(skills(), [block("style.kugutsu")]);
        expect(Flow._conditionBlockReason({ skillIds: ["melee", "puppet"] }, actor)).toBe("「使用不可」により、使おうとした技能は使用できません。");
        expect(Flow._conditionBlockReason({ skillIds: ["melee", "iai"] }, actor)).toBeNull();
    });
    it("攻撃に使う武器の「この条件のとき使えない」は、その武器を使う判定(weapon.self==1)としても見る(アーチェリーHC)", () => {
        const bow = { id: "bow", name: "弓", type: "weapon", system: {}, effects: [{ name: "矢をつがえていない", active: true, disabled: false, flags: { [SYS]: { unusableWhen: "weapon.self==1" } } }] };
        const actor = actorOf([...skills(), bow]);
        expect(Flow._conditionBlockReason({ attack: { attackWeaponIds: ["bow"] } }, actor)).toBe("「矢をつがえていない」により、使おうとした武器は使用できません。");
    });
    it("武器の「この条件のとき使えない」に、組み合わせた技能を書ける(天魔刀「この武器は〈修羅〉を組み合わせた攻撃でしか使用できない」＝weapon.self==1;combined.ikusagami==0)", () => {
        const blade = { id: "blade", name: "天魔刀", type: "weapon", system: {}, effects: [{ name: "天魔刀", active: true, disabled: false, flags: { [SYS]: { unusableWhen: "weapon.self==1;combined.ikusagami==0" } } }] };
        const actor = actorOf([...skills(), skill("ikusagami", "katana"), blade]);
        const reason = (skillIds) => Flow._conditionBlockReason({ skillIds, attack: { isAttack: true, attackWeaponIds: ["blade"], targets: [] } }, actor);
        expect(reason(["melee"])).toBe("「天魔刀」により、使おうとした武器は使用できません。");
        expect(reason(["melee", "ikusagami"])).toBeNull();
        expect(Flow._conditionBlockReason({ skillIds: ["melee"], reaction: { parryWeapons: [{ itemId: "blade" }] } }, actor)).toBe("「天魔刀」により、使おうとした武器は使用できません。");
    });
    it("組み合わせた技能を条件にした武器は、判定の画面を開くときは止めない(画面で〈修羅〉を足せる)。ほかの条件の武器は、開くときに知らせる", () => {
        const weapon = (id, unusableWhen) => ({ id, name: id, type: "weapon", system: {}, effects: [{ name: id, active: true, disabled: false, flags: { [SYS]: { unusableWhen } } }] });
        const actor = actorOf([...skills(), skill("ikusagami", "katana"), weapon("天魔刀", "weapon.self==1;combined.ikusagami==0"), weapon("弓", "weapon.self==1")]);
        vi.stubGlobal("game", { actors: new Map([["a", actor]]), tnx: {}, messages: new Map() });
        const context = (weaponId) => ({ actorId: "a", type: "skillCheck", skillIds: ["melee"], attack: { isAttack: true, attackWeaponIds: [weaponId], targets: [] } });
        expect(Flow._activationBlockReason(context("天魔刀"))).toBeNull();
        expect(Flow._conditionBlockReason(context("天魔刀"), actor)).toBe("「天魔刀」により、使おうとした武器は使用できません。");
        expect(Flow._activationBlockReason(context("弓"))).toBe("「弓」により、使おうとした武器は使用できません。");
        vi.unstubAllGlobals();
    });
    it("ほかの種類のヴィークルでの移動は、足せば動かせる技能(〈マルチドライバー〉)を持っていれば画面を開き、足さずにカードを出すと止める", () => {
        const car = skill("operate_ground", "general", { moves: true, vehicleActions: ["move"] });
        const multi = skill("multi_driver", "kaze", { isSubstitute: true, substituteTarget: ["operate_aircraft"], comboSkill: [{ value: "skillName", name: "@operate" }], timing: timing("blank") });
        const plane = { id: "plane", name: "飛行機", type: "vehicle", effects: [], system: { majorCategory: "vehicle", minorCategory: "aircraft", additionalCategories: [], isPrepared: true } };
        const actor = actorOf([car, multi, plane]), REASON = "ヴィークルを準備しているため、この技能では移動できません。";
        const context = (...skillIds) => ({ actorId: "a", type: "skillCheck", usageType: "move", skillIds });
        const use = who => vi.stubGlobal("game", { actors: Object.assign(new Map([["a", who]]), { contents: [], filter: () => [], find: () => undefined }), tnx: {}, messages: new Map() });
        use(actor);
        expect(Flow._activationBlockReason(context("operate_ground"))).toBeNull();
        expect(Flow._conditionBlockReason(context("operate_ground"), actor)).toBe(`${REASON}〈multi_driver〉を組み合わせると行えます。`);
        expect(Flow._activationBlockReason(context("operate_ground", "multi_driver"))).toBeNull();
        expect(Flow._conditionBlockReason(context("operate_ground", "multi_driver"), actor)).toBeNull();
        const without = actorOf([car, plane]);
        use(without);
        expect(Flow._activationBlockReason(context("operate_ground"))).toBe(REASON);
        vi.unstubAllGlobals();
    });
    it("組み合わせれば使える技能の「使えない条件」(〈天災〉「舞台裏にいる間しか使用できず」と〈帝王の庭〉「組み合わせることで…登場していても使用できる」)", () => {
        const disaster = () => { const s = skill("natural_disaster", "kuromaku"); s.effects = [{ name: "天災", active: true, disabled: false, transfer: true, changes: [], flags: { [SYS]: { unusableWhen: "self.appearing==1;combined.emperors_garden==0" } } }]; return s; };
        const make = (appearing, ...others) => { const a = actorOf([disaster(), skill("melee", "general"), ...others]); a.getFlag = (_s, key) => (key === "appearing" ? appearing : undefined);
            vi.stubGlobal("game", { actors: Object.assign(new Map([["a", a]]), { contents: [], filter: () => [], find: () => undefined }), tnx: {}, messages: new Map() }); return a; };
        const context = (...skillIds) => ({ actorId: "a", type: "skillCheck", skillIds }), REASON = "「天災」により、使おうとした技能は使用できません。";
        // 持っていれば、画面を開いて足せる。足さずにカードを出すと止める
        const owner = make(true, skill("emperors_garden", "kuromaku"));
        expect(blocked(owner)).toEqual([]);
        expect(Flow._activationBlockReason(context("natural_disaster"))).toBeNull();
        expect(Flow._conditionBlockReason(context("natural_disaster"), owner)).toBe(REASON);
        expect(Flow._conditionBlockReason(context("natural_disaster", "emperors_garden"), owner)).toBeNull();
        // 持っていなければ、はじめから止める
        const without = make(true);
        expect(blocked(without)).toEqual(["natural_disaster"]);
        expect(Flow._activationBlockReason(context("natural_disaster"))).toBe(REASON);
        // 舞台裏では、組み合わせなくても使える
        expect(Flow._conditionBlockReason(context("natural_disaster"), make(false))).toBeNull();
        vi.unstubAllGlobals();
    });
    it("神業を使うときの書き換えでも、使えない［神業変更技能］は使えない(〈遂行者〉「あなたのペルソナがイブキの間のみ使用できる」)。使用回数も減らさない", async () => {
        const change = (id, unusableWhen) => { const s = skill(id, "ibuki", { unique: "miracleChange", miracleRewrite: { targetKey: "ascend_life", effect: "own" }, uses: { isLimit: true, max: "1", maxTotal: 1, spent: 0, type: "act" } });
            s.effects = unusableWhen ? [{ name: id, active: true, disabled: false, transfer: true, changes: [], flags: { [SYS]: { unusableWhen } } }] : []; s.uuid = `Actor.a.Item.${id}`; s.update = vi.fn(async () => s); return s; };
        const enforced = change("遂行者", "self.wet==0"), other = change("別の技能", "");
        const miracle = { id: "m", type: "miracle", name: "人命救助", system: { identificationKey: "ascend_life", uses: { isLimit: true, max: "1", maxTotal: 1, spent: 0 } }, effects: [] };
        const actor = actorOf([enforced, other, miracle]);
        const notice = vi.spyOn(Flow, "noticeBlocked").mockResolvedValue(undefined);
        foundry.applications.api.DialogV2 = { wait: vi.fn(async () => "遂行者") };
        expect(await resolveMiracleRewrite(actor, miracle)).toBe("cancel");
        expect(notice).toHaveBeenCalledWith("「遂行者」により、使おうとした技能は使用できません。");
        expect(enforced.update).not.toHaveBeenCalled();
        foundry.applications.api.DialogV2 = { wait: vi.fn(async () => "別の技能") };
        expect(await resolveMiracleRewrite(actor, miracle)).toMatchObject({ source: other, kind: "skill", via: { itemId: "別の技能" } });
        // 選んだだけでは使用回数は減らない(神業を実際に使ったときに一緒に減る)
        expect(other.update).not.toHaveBeenCalled();
        notice.mockRestore();
    });
    it("用途の無い神業に書き換えたときも、神業と書き換えた技能の使用回数が一緒に減る。使用回数の残っていない神業では、どちらも減らない", async () => {
        const item = (id, type, spent = 0) => { const i = { id, type, name: id, uuid: `Actor.a.Item.${id}`, system: { description: "", usageCondition: "", uses: { isLimit: true, max: "1", maxTotal: 1, spent, type: "act" } }, effects: [] }; i.update = vi.fn(async () => i); return i; };
        foundry.applications.ux = { ...foundry.applications.ux, TextEditor: { enrichHTML: async (x) => x } };
        foundry.applications.handlebars = { ...foundry.applications.handlebars, renderTemplate: async () => "" };
        vi.stubGlobal("game", { user: { id: "u" } }); vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
        vi.stubGlobal("ChatMessage", { create: vi.fn(async (d) => d), getSpeaker: () => ({}) });
        const run = async (spent) => { const m = item("m", "miracle", spent), s = item("s", "styleSkill"); m.actor = { items: new Map([["m", m], ["s", s]]) };
            const used = await useMiracleWithoutUsage(m, { asOther: { uuid: s.uuid, name: "s", source: s, kind: "skill", via: { itemId: "s", name: "s" } } });
            return [used, m.update.mock.calls.length, s.update.mock.calls]; };
        expect(await run(0)).toEqual([true, 1, [[{ "system.uses.spent": 1 }]]]);
        expect(await run(1)).toEqual([false, 0, []]);
        vi.unstubAllGlobals();
    });
});
