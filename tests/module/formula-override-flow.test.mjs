/** 修正の式の上書き(@override.…)が、判定・攻撃・リアクション・ダメージの修正・付ける効果の流れに働くか */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ArithmeticRoll } from "../helpers/arithmetic-roll.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

const S = "tokyo-nova-axleration";
let Flow, Damage, Attack, DamageSkill, Socket, Handler, grantSourceFormulaData, resolveUsageSettings, evaluateOpposingMods, runOnceProcess, resolveConsumeRowsForActor;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    Damage = await import("../../scripts/flow/damage-flow.mjs");
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    DamageSkill = await import("../../scripts/flow/damage-skill-use.mjs");
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
    ({ TnxActionHandler: Handler } = await import("../../scripts/cards/tnx-action-handler.mjs"));
    ({ grantSourceFormulaData } = await import("../../scripts/rules/grant-replacement.mjs"));
    ({ resolveUsageSettings } = await import("../../scripts/rules/usage-skill-sync.mjs"));
    ({ evaluateOpposingMods } = await import("../../scripts/rules/opposing-mods.mjs"));
    ({ runOnceProcess } = await import("../../scripts/flow/once-process.mjs"));
    ({ resolveConsumeRowsForActor } = await import("../../scripts/flow/usage-consumption.mjs"));
});
beforeEach(() => vi.stubGlobal("Roll", ArithmeticRoll));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const SUITS = { spade: true, heart: true, diamond: true, club: true };
const skill = (id, system = {}, type = "styleSkill") => ({ id, type, name: id, effects: [], system: { identificationKey: id, style: "", suits: SUITS, level: 2, levelTotal: 2, ...system } });
const bs = (kind, flags = {}) => ({ id: kind, name: kind, active: true, disabled: false, statuses: new Set([kind]), changes: [], flags: { [S]: { conditionKind: kind, ...flags } } });
/** items は本物の Collection と同じく、並びと get の両方で読める */
const itemsOf = list => { const items = new Map(list.map(i => [i.id, i])); items[Symbol.iterator] = items.values.bind(items); items.find = fn => list.find(fn); items.filter = fn => list.filter(fn); return items; };
function actorOf(skills, { effects = [], system = {} } = {}) {
    const list = Object.assign([...effects], { get: id => effects.find(e => e.id === id) });
    const actor = resourceDoc({ id: "a", uuid: "Actor.a", name: "使う人", documentName: "Actor", type: "cast", isOwner: true, system: { actions: [], ...system }, effects: list,
        items: itemsOf(skills), statuses: new Set(), testUserPermission: () => true, getFlag: () => undefined });
    for (const i of skills) i.actor = i.parent = actor;
    return actor;
}
const row = (formula, itemId, more = {}) => ({ formula, source: itemId, label: itemId, origin: { kind: "skill", itemId, field: "checkBonusSelf" }, ...more });
const game = (actor, more = {}) => {
    const user = { id: "gm", isGM: true };
    vi.stubGlobal("game", { actors: new Map([[actor.id, actor]]), tnx: {}, user, users: { activeGM: user }, messages: new Map(), system: { id: S }, ...more });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn() } });
    vi.stubGlobal("fromUuidSync", uuid => (uuid === actor.uuid ? actor : null));
    vi.stubGlobal("fromUuid", async uuid => (uuid === actor.uuid ? actor : null));
};

describe("判定の文脈", () => {
    it("用途自身の欄・組み合わせた技能の判定修正・ダメージ修正の行から読む", () => {
        const actor = actorOf([skill("a1"), skill("b1")]);
        const keys = ctx => Flow._checkContext(actor, { type: "skillCheck", skillIds: ["a1"], sourceItemId: "a1", ...ctx }).overrides.flatMap(e => e.changes.map(c => `${e.name} ${c.key}`));
        expect(keys({ checkBonusSelf: "1 + @override.ignore.bs", checkBonuses: [row("@override.check.cardValue(A)", "b1"), row("3", "b1")] }))
            .toEqual(["a1 system.ignore.bs", "b1 system.check.cardValue"]);
        expect(keys({ attack: { isAttack: true, targets: [], damageBonusSelf: "@override.damage.dealtNoReduction", damageBonusSelfCondition: { kind: "wet", mode: "exclude", key: "" },
            damageBonuses: [row("@override.damage.dealtControlFail", "b1")] } }))
            .toEqual(["a1 system.damage.dealtNoReduction[target.wet==0]", "b1 system.damage.dealtControlFail"]);
        expect(keys({})).toEqual([]);
    });
    it("判定に使用したカードの数字を変える(ブルズアイ)。制御判定には働かない", () => {
        const actor = actorOf([skill("bullseye")]);
        game(actor);
        const ctx = { actorId: "a", type: "skillCheck", skillIds: ["bullseye"], checkBonuses: [row("@override.check.cardValue(A)", "bullseye")] };
        expect(Flow._cardValueOverride(ctx)).toBe(1);
        expect(Flow._cardValueOverride({ ...ctx, checkBonuses: [] })).toBeNull();
        expect(Flow._cardValueOverride({ ...ctx, type: "controlCheck" })).toBeNull();
    });
    it("バッドステータスによる達成値の修正を受けない(クローズウーンズ)", () => {
        const actor = actorOf([skill("close_wounds")], { effects: [bs("doped-minor")] });
        game(actor);
        const total = checkBonuses => Flow._computeCheckBonus(actor, { type: "skillCheck", skillIds: ["close_wounds"], checkBonuses }, "reason").total;
        expect(total([])).toBeLessThan(0);
        expect(total([row("@override.ignore.bs", "close_wounds")])).toBe(0);
    });
    it("スタイル技能が持つ効果の値も、変えたカードの数字で計算する(ロックンロール)", () => {
        const holder = skill("holder");
        holder.effects = [{ id: "e", name: "holder", active: true, transfer: true, changes: [{ key: "system.check.all", type: "add", value: "@card" }], flags: {} }];
        const actor = actorOf([holder, skill("rock")], { system: { passion: { total: 5, value: 5 } } });
        game(actor);
        const total = checkBonuses => Flow._computeCheckBonus(actor, { type: "skillCheck", skillIds: ["rock"], checkBonuses }, "reason", { result: { cardValue: 7 } }).total;
        expect(total([])).toBe(7);
        expect(total([row("@override.formula.card(@card + @abilities.passion.value)", "rock")])).toBe(12);
    });
});

describe("捕縛された武器での攻撃", () => {
    const weapon = { id: "w", type: "weapon", name: "刀", effects: [], system: { identificationKey: "katana", isPrepared: true, isPreparedEffective: true, minorCategory: "melee" } };
    it("バッドステータスの影響を受けない技能を組み合わせれば、捕縛されている武器でも攻撃できる(ベイルアウト)", () => {
        const actor = actorOf([skill("bailout"), weapon], { effects: [bs("capture", { conditions: { capture: { targetWeapon: "w" } } })] });
        game(actor);
        const reason = checkBonuses => Flow._reactionBlockReason({ actorId: "a", type: "skillCheck", skillIds: ["bailout"], checkBonuses,
            attack: { isAttack: true, category: "physical", attackWeaponIds: ["w"], targets: [] } });
        expect(reason([])).toBe("捕縛されている武器で攻撃することはできません。");
        expect(reason([row("@override.ignore.bs", "bailout")])).toBeNull();
    });
});

describe("判定の画面で足す技能", () => {
    it("使えない理由を調べるときも、足す技能の上書きを読む", async () => {
        const base = skill("base", {}, "generalSkill");
        const actor = actorOf([base, skill("close_wounds", { checkBonusSelf: "@override.ignore.bs" })]);
        game(actor, { packs: new Map(), items: [] });
        const seen = [];
        vi.spyOn(Flow, "_activationBlockReason").mockImplementation(ctx => { seen.push(Flow._checkContext(actor, ctx).overrides.map(e => e.name)); return null; });
        vi.spyOn(Flow, "_refreshDialog").mockImplementation(() => {});
        Flow._context = { actorId: "a", type: "skillCheck", sourceItemId: "base", baseSkillIds: ["base"], skillIds: ["base"], dialogAddedSkillIds: [], baseConsumeUses: [],
            usageSettingsInput: { settingsVersion: 1, type: "check", skillRefs: [] } };
        expect(await Flow.addDialogSkill("close_wounds")).toBe(true);
        expect(seen[0]).toEqual(["close_wounds"]);
        Flow._context = null;
    });

    /** 判定の画面を開いた状態にする。card=使っているダメージのカード */
    const opened = (skills, more, card = {}) => {
        const actor = actorOf(skills);
        const record = { category: "physical", damageType: "S", targets: [{ uuid: "Actor.b", name: "b" }], ...card };
        game(actor, { packs: new Map(), items: [], messages: new Map([["d", { getFlag: () => record }]]) });
        vi.spyOn(Flow, "_refreshDialog").mockImplementation(() => {});
        vi.spyOn(Flow, "noticeBlocked").mockResolvedValue(undefined);
        Flow._context = { actorId: "a", type: "skillCheck", sourceItemId: "base", baseSkillIds: ["base"], skillIds: ["base"], dialogAddedSkillIds: [], baseConsumeUses: [],
            usageSettingsInput: { settingsVersion: 1, type: "check", skillRefs: [] }, ...more };
        return Flow._context;
    };
    const armor = { label: "鎧皮", source: "armor", formula: "-5", categories: { physical: true } }; // 1回だけ行う処理の行

    it("ダメージのカードから使う判定では、画面で足した技能のダメージ修正と種別の変更もカードへ積み、外したら戻す(〈戦女神〉＋〈戦女神Ⅱ〉・〈腐敗の指先〉)", async () => {
        const ctx = opened([skill("base", { damageBonusSelf: "3" }), skill("war_goddess_2", { damageBonusSelf: "@override.damage.dealtNoReductionSkill" }), skill("rotting", { damageType: "X" })],
            { damageModify: { messageId: "d", skillIds: ["base"], targetIndices: [0], rows: [row("3", "base"), armor] } });
        expect(await Flow.addDialogSkill("war_goddess_2")).toBe(true);
        expect(ctx.damageModify.rows.map(r => [r.source, r.formula])).toEqual([["base", "3"], ["war_goddess_2", "@override.damage.dealtNoReductionSkill"], ["armor", "-5"]]);
        expect(ctx.damageModify).toMatchObject({ skillIds: ["base", "war_goddess_2"], targetIndices: [0], damageType: "" });
        expect(await Flow.addDialogSkill("rotting")).toBe(true);
        expect(ctx.damageModify.damageType).toBe("X");
        for (const id of ["rotting", "war_goddess_2"]) await Flow.removeDialogSkill(id);
        expect(ctx.damageModify).toMatchObject({ skillIds: ["base"], damageType: "" });
        expect(ctx.damageModify.rows.map(r => r.source)).toEqual(["base", "armor"]);
        Flow._context = null;
    });
    it("［ダメージ軽減技能］を使えないダメージでは、画面で足そうとしたときも知らせて足さない。無効にされない技能は足せる", async () => {
        const reduction = (id, formula) => skill(id, { unique: "damageReduction", damageBonusSelf: formula });
        const ctx = opened([skill("base", { damageBonusSelf: "3" }), reduction("guard", "-5"), reduction("barrier", "-5 + @override.damage.keepReductionSkill")],
            { damageModify: { messageId: "d", skillIds: ["base"], targetIndices: [0], rows: [row("3", "base")] } }, { noReductionSkill: { by: "戦女神Ⅱ" } });
        expect(await Flow.addDialogSkill("guard")).toBe(false);
        expect(Flow.noticeBlocked).toHaveBeenCalledWith("「戦女神Ⅱ」による攻撃のダメージには［ダメージ軽減技能］を使用できません。〈guard〉は使用できません。");
        expect(ctx.damageModify.rows.map(r => r.source)).toEqual(["base"]);
        expect(await Flow.addDialogSkill("barrier")).toBe(true);
        Flow._context = null;
    });
    it("足せなかった技能の軽減は、カバーの判定に残らない", async () => {
        const ctx = opened([skill("base"), skill("rock", { damageBonusSelf: "-5" })],
            { covering: { messageId: "c", index: 0, damageReductions: [] }, usageType: "covering", usageSettingsInput: { settingsVersion: 1, type: "covering", skillRefs: [] } });
        vi.spyOn(Flow, "_activationBlockReason").mockReturnValue("使用できません。");
        expect(await Flow.addDialogSkill("rock")).toBe(false);
        expect(ctx.covering.damageReductions).toEqual([]);
        Flow._context = null;
    });
});

describe("判定の結果への記録", () => {
    it("上書きを書いた行を、判定の結果に残す。無ければ残さない", async () => {
        const run = async (more) => {
            const actor = actorOf([skill("s"), skill("t")], { system: { bountyBase: 0, bounty: 0 } });
            game(actor);
            vi.spyOn(Flow, "_closeDialog").mockImplementation(() => {});
            vi.spyOn(Flow, "_buildAbilitiesCtx").mockReturnValue({ reason: { totalValue: 5, totalControl: 10 } });
            vi.spyOn(Handler, "playCard").mockResolvedValue(true);
            vi.spyOn(Handler, "autoReplenishHand").mockResolvedValue(undefined);
            const post = vi.spyOn(Flow, "_postResultChat").mockResolvedValue({ id: "m" });
            await Flow._execute({ ctx: { type: "skillCheck", actorId: "a", skillIds: ["s"], validSuits: ["spade"], targetValue: 10, sourceItemId: "s", ...more },
                card: { id: "c", name: "♠7", value: 7 }, suit: "spade", cardCheckValue: 7 });
            return post.mock.calls[0][0].result;
        };
        const result = await run({ checkBonuses: [row("2 + @override.ignore.bs", "t"), row("3", "s")] });
        expect(result.overrideRows).toEqual([{ formula: "2 + @override.ignore.bs", source: "t", label: "t", origin: { itemId: "t" } }]);
        expect(result.achievement).toBe(17);
        vi.restoreAllMocks();
        expect(await run({ checkBonuses: [row("3", "s")] })).not.toHaveProperty("overrideRows");
    });
});

describe("攻撃のダメージ", () => {
    const roll = async (overrideRows, damageBonuses = []) => {
        const actor = actorOf([skill("rock"), skill("claws")], { system: { passion: { total: 5, value: 5 } } });
        game(actor);
        foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "") };
        vi.spyOn(Socket, "applyMessagePatch").mockResolvedValue(true);
        const create = vi.fn(async () => {});
        vi.stubGlobal("ChatMessage", { getSpeaker: () => ({}), create });
        const flags = { checkResult: { result: { overrideRows } } };
        await Damage.finalizeDamageRoll({ attackMessage: { id: "m", getFlag: (_s, k) => flags[k] ?? null }, f: { category: "physical", damageBonuses, cardValue: 7 }, attacker: actor,
            category: "physical", attackPower: 3, damageBonusRows: [], damageTargets: [], hitTargets: [] }, { manualMod: 0 }, { value: 7 });
        return create.mock.calls[0][0].flags[S].damageRoll;
    };
    it("［ダメージ軽減技能］で軽減できない・与える状態の置き換えを、ダメージのカードに入れる", async () => {
        const flags = await roll([row("@override.damage.dealtNoReductionSkill + @override.damage.dealtReplaceTag.stupor(dominated)", "claws")]);
        expect(flags.noReductionSkill).toEqual({ by: "claws" });
        expect(flags.tagMods).toEqual({ replace: { stupor: "dominated" }, add: {} });
        expect(flags.overrideRows).toHaveLength(1);
    });
    it("上書きが無ければ入れない", async () => {
        const flags = await roll(undefined);
        expect(flags.noReductionSkill ?? null).toBeNull();
        expect(flags.overrideRows ?? []).toEqual([]);
    });
    it("ダメージ修正の式の［カードの数字］も変わる(ロックンロール)", async () => {
        const actor = actorOf([skill("rock"), skill("hit")], { system: { passion: { total: 5, value: 5 } } });
        game(actor);
        const f = { attackerUuid: "Actor.a", category: "physical", targets: [], damageBonuses: [row("@card", "hit")], cardValue: 7, weaponAttack: 0 };
        const shown = async overrideRows => {
            let bonus = null;
            foundry.applications.handlebars = { renderTemplate: vi.fn(async (_t, data) => { bonus = data.damageBonus; return ""; }) };
            foundry.applications.api.DialogV2 = { wait: vi.fn(async () => false) };
            await Damage.openDamageRollDialog({ id: "m", getFlag: (_s, k) => ({ attackCheck: f, checkResult: { result: { overrideRows } } })[k] });
            return bonus;
        };
        expect(await shown(undefined)).toBe(7);
        expect(await shown([row("@override.formula.card(@card + @abilities.passion.value)", "rock")])).toBe(12);
    });
    it("攻撃1回だけ、武器の攻撃力を括弧内の値にする。対象ごとに、武器の名前の行で足す(アンダーテイカー＝アヤカシに攻撃する場合)", async () => {
        const knife = { id: "knife", type: "weapon", name: "アンダーテイカー", effects: [], system: { identificationKey: "undertaker", isMeleeWeapon: true,
            attack: { value: 5, total: 7, damageType: "S" }, brackets: [{ param: "attack", value: 8 }], bracketOn: {} } };
        const actor = actorOf([skill("melee"), knife], { system: { weaponRefs: { attackItemId: "knife" } } });
        const foe = (id, style) => Object.assign(actorOf([{ id: `${id}-style`, type: "style", name: style, effects: [], system: { identificationKey: style, level: 1 } }]), { id, uuid: `Actor.${id}`, name: id });
        const foes = [foe("bat", "ayakashi"), foe("man", "kabuki")];
        game(actor);
        vi.stubGlobal("fromUuid", async uuid => [actor, ...foes].find(a => a.uuid === uuid) ?? null);
        vi.stubGlobal("fromUuidSync", uuid => [actor, ...foes].find(a => a.uuid === uuid) ?? null);
        foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "") };
        foundry.applications.api.DialogV2 = { wait: vi.fn(async () => ({ manualMod: 0 })) };
        vi.spyOn(Handler, "flipFromDeck").mockResolvedValue({ name: "♠7", suit: "spade", value: 7 });
        vi.spyOn(Socket, "applyMessagePatch").mockResolvedValue(true);
        const create = vi.fn(async () => {});
        vi.stubGlobal("ChatMessage", { getSpeaker: () => ({}), create });
        const overrideRows = [row("@override.bracket.attack[target.style.ayakashi==1]", "knife")];
        const f = { attackerUuid: "Actor.a", category: "physical", damageBonuses: overrideRows, attackWeaponIds: ["knife"], attackSkillKeys: ["melee"], weaponAttack: 7,
            targets: foes.map(a => ({ uuid: a.uuid, name: a.name, included: true })) };
        await Damage.openDamageRollDialog({ id: "m", getFlag: (_s, k) => ({ attackCheck: f, checkResult: { result: { overrideRows } } })[k] ?? null });
        const { targets } = create.mock.calls[0][0].flags[S].damageRoll;
        expect(targets.map(t => t.bonusRows)).toEqual([[{ name: "アンダーテイカー（「攻」をカッコ内に変更）", value: 3 }], []]);
    });
});

describe("リアクションの軽減", () => {
    it("リアクションに組み合わせた技能の上書きが、軽減の式に働く(ロックンロール)", async () => {
        const actor = actorOf([skill("rock"), skill("guard")], { system: { passion: { total: 5, value: 5 } } });
        const run = async overrideRows => {
            let flags = { isAttack: true, state: "active", achievement: 12, category: "physical", confrontation: [{ value: "dodge" }],
                targets: [{ uuid: "Actor.a", name: "a", controlValue: 10, state: "pending", resolution: null, reactions: [], selfDecision: null }] };
            const attack = { id: "atk", getFlag: (_s, k) => (k === "attackCheck" ? flags : undefined) };
            game(actor, { messages: new Map([["atk", attack]]), user: { id: "gm", isGM: true, targets: new Set() }, users: { activeGM: null } });
            vi.stubGlobal("ChatMessage", { getSpeaker: () => ({}), create: vi.fn(async () => ({ id: "r" })) });
            foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "") };
            vi.spyOn(Socket, "applyMessagePatch").mockImplementation(async (_m, data) => { flags = { ...flags, ...data }; return true; });
            await Attack.completeReactionFromCheck({ attackMessageId: "atk", targetUuid: "Actor.a", reactorUuid: "Actor.a", reactorName: "a", isSelf: true, mode: "dodge",
                damageReductions: [row("-(-(@card))", "guard")] }, { achievement: 5, fumble: false, suitMismatch: false, cardValue: 7, overrideRows });
            return flags.targets[0].reactions[0].damageReduction;
        };
        expect(await run(undefined)).toBe(7);
        expect(await run([row("@override.formula.card(@card + @abilities.passion.value)", "rock")])).toBe(12);
    });
});

describe("ダメージを修正する技能", () => {
    it("組み合わせた技能の上書きが、軽減の式に働く(ロックンロール)", async () => {
        const actor = actorOf([skill("rock"), skill("guard")], { system: { passion: { total: 5, value: 5 } } });
        const run = async overrideRows => {
            const damage = { category: "physical", cards: [{ name: "カード", value: 8 }], targets: [{ uuid: "Actor.a", name: "a" }] };
            const message = { id: "d", getFlag: () => damage };
            game(actor, { messages: new Map([["d", message]]) });
            vi.spyOn(Socket, "applyMessagePatch").mockImplementation(async (_m, data) => { Object.assign(damage, data); });
            await DamageSkill.completeDamageModify({ messageId: "d", actorId: "a", sourceItemId: "guard", skillIds: ["guard", "rock"], targetIndices: [0],
                rows: [row("-(@card)", "guard", { categories: { physical: true, mental: true, social: true }, manual: false, skillKind: "" })] },
            { success: true, fumble: false, achievement: 15, cardValue: 4, overrideRows });
            return damage.targets[0].mods.reduce((sum, m) => sum + m.value, 0);
        };
        expect(await run(undefined)).toBe(-4);
        expect(await run([row("@override.formula.card(@card + @abilities.passion.value)", "rock")])).toBe(-9);
    });
});

describe("付ける効果の強度", () => {
    it("スタイル技能の効果なら、変えたカードの数字で決める(ロックンロール)。アウトフィットの効果には働かない", () => {
        const poison = skill("poison"), gun = skill("gun", {}, "weapon");
        const actor = actorOf([skill("rock"), poison, gun], { system: { passion: { total: 5, value: 5 } } });
        for (const i of [poison, gun]) i.documentName = "Item";
        vi.stubGlobal("fromUuidSync", uuid => ({ parent: uuid.includes("gun") ? gun : poison }));
        const card = (from, overrideRows) => grantSourceFormulaData({ flags: { [S]: { grantedFrom: `Actor.a.Item.${from}.ActiveEffect.x` } } },
            { sourceActor: actor, result: { cardValue: 7, overrideRows } }).card;
        const rows = [row("@override.formula.card(@card + @abilities.passion.value)", "rock")];
        expect(card("poison", rows)).toBe(12);
        expect(card("poison", undefined)).toBe(7);
        expect(card("gun", rows)).toBe(7);
    });
});

describe("判定のあとに読む式", () => {
    const passion = { system: { passion: { total: 5, value: 5 }, bountyBase: 0, bounty: 0 } };
    const rows = [row("@override.formula.card(@card + @abilities.passion.value)", "rock")];
    it("1回だけ行う処理の式(〈カミカゼ〉の自分へのダメージ)", async () => {
        const kamikaze = skill("kamikaze");
        const actor = actorOf([skill("rock"), kamikaze], passion);
        game(actor);
        vi.stubGlobal("fromUuid", async uuid => (uuid === "Actor.a" ? actor : kamikaze));
        vi.spyOn(Socket, "applyMessagePatch").mockResolvedValue(true);
        foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "") };
        const create = vi.fn(async () => {});
        vi.stubGlobal("ChatMessage", { getSpeaker: () => ({}), create });
        const process = { kind: "damage", target: "self", formula: "@card", category: "physical", hostUuid: "Item.k" };
        await runOnceProcess({ name: "カミカゼ", process }, { refs: [{ uuid: "Actor.a", name: "a" }], sourceActor: actor,
            resultFor: () => ({ cardValue: 7, overrideRows: rows }), damageFor: () => 0 });
        expect(JSON.stringify(create.mock.calls[0][0])).toContain('"value":12');
    });
    it("解決後の消費の式(〈無名の長者〉の［カードの数字］点の報酬点)", () => {
        const elder = skill("elder", { actions: [{ _id: "u", consumeTargets: [] }] });
        const actor = actorOf([skill("rock"), elder], passion);
        game(actor);
        const amount = overrideRows => resolveConsumeRowsForActor(actor, elder, [{ type: "bounty", itemId: "", amount: "-(@card)", timing: "after" }],
            { formulaResult: { cardValue: 7, overrideRows } })[0].amount;
        expect(amount(undefined)).toBe(-7);
        expect(amount(rows)).toBe(-12);
    });
    it("攻撃の相手への修正の式", async () => {
        const wall = skill("wall");
        const actor = actorOf([skill("rock"), wall], passion);
        game(actor);
        const attack = { isAttack: true, targets: [], opposingParryGuardBonuses: [row("-(@card)", "wall")], damageBonuses: rows };
        const context = Flow._checkContext(actor, { type: "skillCheck", skillIds: ["wall", "rock"], attack });
        expect((await evaluateOpposingMods(attack, actor, { cardValue: 7 }, wall)).parryGuard[0].value).toBe(-7);
        expect((await evaluateOpposingMods(attack, actor, { cardValue: 7 }, wall, context)).parryGuard[0].value).toBe(-12);
    });
    it("攻撃の相手への修正の欄に書いた上書きも読む", () => {
        const actor = actorOf([skill("a1")]);
        const overrides = Flow._checkContext(actor, { type: "skillCheck", skillIds: ["a1"],
            attack: { isAttack: true, targets: [], opposingParryGuardBonuses: [row("-3 + @override.damage.dealtNoReduction", "a1")] } }).overrides;
        expect(overrides.map(e => e.changes[0].key)).toEqual(["system.damage.dealtNoReduction"]);
    });
});

describe("用途の設定の解決", () => {
    const usage = (more = {}) => ({ settingsVersion: 1, type: "physicalAttack", skillRefs: [], ...more });
    const errors = resolution => resolution.diagnostics.filter(d => d.error).map(d => d.message);
    it("読めない上書きは、黙って無視せずエラーにする", () => {
        const a = skill("a", { checkBonusSelf: "@override.ignore.bss", damageBonusSelf: "2" });
        expect(errors(resolveUsageSettings(usage(), a))).toEqual(["「a」の修正の式: 「@override.ignore.bss」は、修正の式の上書きには使えません。"]);
        expect(errors(resolveUsageSettings(usage({ checkBonusSelf: "@override.check.cardValue" }), skill("a"))))
            .toEqual(["「この用途」の修正の式: 「@override.check.cardValue」には、（ ）の中にカードの数字（A・2〜10・J・Q・K）を書いてください。"]);
        const weapon = { id: "w", name: "刀", type: "weapon", system: { identificationKey: "w", damageBonusSelf: "@override.damage.dealtNoReduction(1)" } };
        expect(errors(resolveUsageSettings(usage(), skill("a"), () => null, { weapons: [weapon] })))
            .toEqual(["「刀」の修正の式: 「@override.damage.dealtNoReduction」に（ ）は要りません。"]);
    });
    it("読める上書きにはエラーを出さない", () => {
        const a = skill("a", { checkBonusSelf: "1 + @override.ignore.bs", damageBonusSelf: "@override.damage.dealtReplaceTag.stupor(dominated)" });
        expect(errors(resolveUsageSettings(usage(), a))).toEqual([]);
    });
});
