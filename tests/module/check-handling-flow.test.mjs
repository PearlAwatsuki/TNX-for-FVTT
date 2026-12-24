/** 判定・攻撃の扱いを変える効果が、判定の流れとダメージのカードに効くか */
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
let Flow, dealtDamageOf;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ dealtDamageOf } = await import("../../scripts/flow/damage-flow.mjs"));
});
afterEach(() => vi.unstubAllGlobals());

const SUITS = { spade: true, heart: true, diamond: true, club: true };
function actorWith(changes, skills = []) {
    const items = new Map(skills.map(([id, key]) => [id, { id, type: "styleSkill", name: key, effects: [], system: { identificationKey: key, style: "", suits: SUITS } }]));
    items[Symbol.iterator] = items.values.bind(items);
    return { id: "a", uuid: "Actor.a", type: "cast", items, system: {},
        effects: [{ id: "e", name: "効果", active: true, flags: {}, changes: changes.map(([key, value = "1"]) => ({ key, value, type: "add" })) }] };
}

describe("制御判定の自動成功・自動失敗", () => {
    const ctx = { type: "controlCheck", validSuits: ["heart"], skillIds: [] };
    it("自動的に失敗させる効果だけなら失敗、両方あれば成功(〈乱気〉「スタイル技能によって成功に変更は可能である」)", () => {
        expect(Flow._controlAutoResult(actorWith([["system.controlCheck.autoFail.life"]]), ctx)).toMatchObject({ ability: "life", success: false });
        expect(Flow._controlAutoResult(actorWith([["system.controlCheck.autoFail.life"], ["system.controlCheck.autoSuccess.life"]]), ctx)).toMatchObject({ success: true });
        expect(Flow._controlAutoResult(actorWith([["system.controlCheck.autoFail.passion"]]), ctx)).toBeNull();
    });
});

describe("攻撃した人の技能による、制御判定の自動失敗(乱気・フォールンエンジェル)", () => {
    const actor = actorWith([]);
    const effects = new Map([["w", { flags: { "tokyo-nova-axleration": { woundCategory: "physical", controlFail: { by: "乱気" } } } }], ["bs", { flags: { "tokyo-nova-axleration": { woundSource: "w" } } }]]);
    effects[Symbol.iterator] = () => [][Symbol.iterator]();
    actor.effects = effects;
    const ctx = id => ({ type: "controlCheck", validSuits: ["heart"], skillIds: [], controlNegate: { effectId: id } });
    it("ダメージで受けた負傷と、負傷が付けた状態の制御判定に失敗する。ほかの制御判定には働かない", () => {
        expect(Flow._controlAutoResult(actor, ctx("w"))).toMatchObject({ success: false, sources: [{ name: "乱気" }] });
        expect(Flow._controlAutoResult(actor, ctx("bs"))).toMatchObject({ success: false });
        expect(Flow._controlAutoResult(actor, { ...ctx("w"), controlNegate: null })).toBeNull();
    });
});

describe("判定を行うときの、消費と対決欄", () => {
    const row = { value: "skillName", name: "evasion", skillDict: "general", skillGroup: "initialSkill", skillSub: "" };
    it("使用回数を消費しない効果も、判定の画面で足した技能を含めて決める(〈不滅の熱情Ⅱ〉)", () => {
        const actor = actorWith([["system.uses.free.undying_passion[combined.undying_passion_2==1]", ""]], [["s1", "undying_passion"], ["s2", "undying_passion_2"]]);
        const plan = [{ kind: "uses", itemId: "s1", amount: 1 }, { kind: "uses", itemId: "s2", amount: 1 }];
        expect(Flow._consumeUsesOf({ type: "skillCheck", skillIds: ["s1"], consumeUses: plan }, actor)).toEqual(plan);
        expect(Flow._consumeUsesOf({ type: "skillCheck", skillIds: ["s1", "s2"], consumeUses: plan }, actor)).toEqual([plan[1]]);
    });
    it("対決不可の効果で、攻撃の対決欄に「不可」を足す", () => {
        const actor = actorWith([["system.check.unopposable"]], [["s1", "melee"]]);
        const ctx = { type: "skillCheck", skillIds: ["s1"], attack: { isAttack: true, confrontation: [row], targets: [] } };
        Flow._settleConfrontation(ctx, actor);
        expect(ctx.attack.confrontation).toEqual([row, { value: "cannot" }]);
    });
});

describe("軽減も減少もできないダメージ", () => {
    const f = { category: "physical", damageType: "P", attackPower: 20, cards: [], mods: [], manualMod: 0,
        targets: [{ uuid: "Actor.x", name: "x", parryGuard: 5, damageReduction: 3, bonusRows: [], mods: [] }] };
    it("受け値も軽減も引かない(スーサイドアタック「防御力や受け値は無効となる」)", () => {
        vi.stubGlobal("fromUuidSync", () => null);
        expect(dealtDamageOf(f)).toBe(12);
        expect(dealtDamageOf({ ...f, noReduction: { by: "スーサイドアタック" } })).toBe(20);
    });
});

describe("組み合わせた技能の記録", () => {
    it("攻撃にもリアクションにも、判定に組み合わせた技能を残す(条件 combined.*・reaction.combined.*。スタントスタッフ)", () => {
        const actor = actorWith([], [["s1", "melee"], ["s2", "yaegaki"]]);
        const reaction = { type: "skillCheck", skillIds: ["s1", "s2"], reaction: { mode: "parry" } };
        Flow._recordSkillKeys(actor, reaction);
        expect(reaction.reaction.skillKeys).toEqual(["melee", "yaegaki"]);
        const attack = { type: "skillCheck", skillIds: ["s1"], attack: { isAttack: true } };
        Flow._recordSkillKeys(actor, attack);
        expect(attack.attack.attackSkillKeys).toEqual(["melee"]);
        expect(attack.reaction).toBeUndefined();
    });
    it("攻撃でない対決の判定にも、組み合わせた技能・スタイル・タイミングを残し、リアクションが読む(マグネスキン「〈電脳〉判定へのリアクションに+2」)", () => {
        const actor = actorWith([], [["s1", "cybertech"]]);
        actor.items.get("s1").system.style = "neuro";
        const timing = { value: "action", actionName: "major" };
        const ctx = { type: "skillCheck", skillIds: ["s1"], usageTiming: timing, attack: { isAttack: false } };
        Flow._recordSkillKeys(actor, ctx);
        expect(ctx.attack).toMatchObject({ attackSkillKeys: ["cybertech"], attackSkillStyles: ["neuro"], attackTiming: timing });
        vi.stubGlobal("game", { ...globalThis.game, messages: new Map([["m", { getFlag: () => ctx.attack }]]) });
        expect(Flow._checkContext(actor, { type: "skillCheck", skillIds: [], usageTiming: { value: "action", actionName: "reaction" }, reaction: { attackMessageId: "m" } }))
            .toMatchObject({ againstSkillKeys: ["cybertech"], againstSkillStyles: ["neuro"], againstTiming: timing, timing: { actionName: "reaction" } });
        // “生身”でパリーしたか(条件 parry.flesh)は、リアクションのときだけ入る
        const parried = parryWeapons => Flow._checkContext(actor, { type: "skillCheck", skillIds: [], reaction: { attackMessageId: "m", mode: "parry", parryWeapons } }).parryFlesh;
        expect([parried([{ itemId: "", unarmed: true }]), parried([{ itemId: "s1", unarmed: false }]), parried(undefined)]).toEqual([true, false, false]);
        expect(Flow._checkContext(actor, ctx)).not.toHaveProperty("parryFlesh");
        // 自分から行なう判定には、相手の判定が無い
        expect(Flow._checkContext(actor, ctx)).toMatchObject({ againstSkillKeys: [], againstSkillStyles: [], againstTiming: null });
    });
});

describe("目標値が対象の制御値の判定で、対象の効果の制御値への修正(system.controlAgainst.all)を足す", () => {
    const target = actorWith([["system.controlAgainst.all[against.timing.major==0]", "4"], ["system.controlAgainst.physical", "9"]]);
    target.system = { reason: { totalControl: 8 } };
    const value = (timing, more = {}) => Flow._controlTargetValue(target, "reason", actorWith([], [["s1", "negotiation"]]),
        { type: "skillCheck", skillIds: ["s1"], usageTiming: timing, ...more });
    it("〈継承式〉「メジャーアクション以外の判定に対する制御値」", () => {
        expect(value({ value: "process", processName: "setup" })).toBe(12);
        expect(value({ value: "action", actionName: "major" })).toBe(8);
    });
    it("正体を看破する判定では、その判定だけの修正も足す", () => {
        const masked = actorWith([["system.controlAgainst.all", "4"]]);
        masked.effects.push({ id: "e2", name: "ミメティック", active: true, flags: {}, changes: [{ key: "system.controlAgainst.identityDetect", value: "2", type: "add" }] });
        masked.system = { reason: { totalControl: 8 } };
        const ctx = { type: "skillCheck", skillIds: [] };
        expect(Flow._controlTargetValue(masked, "reason", actorWith([]), { ...ctx, controlAgainstKind: "identityDetect" })).toBe(14);
        expect(Flow._controlTargetValue(masked, "reason", actorWith([]), ctx)).toBe(12);
    });
});
