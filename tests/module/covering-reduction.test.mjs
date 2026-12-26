/** カバーの判定に組み合わせた技能の「ダメージ修正」が、代わりに受けるダメージに働くか(〈女神の慈愛〉〈最後の砦〉) */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ArithmeticRoll } from "../helpers/arithmetic-roll.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

const S = "tokyo-nova-axleration";
let Flow, Damage, Attack, Socket, resolveUsageSettings;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    Damage = await import("../../scripts/flow/damage-flow.mjs");
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
    ({ resolveUsageSettings } = await import("../../scripts/rules/usage-skill-sync.mjs"));
});
beforeEach(() => vi.stubGlobal("Roll", ArithmeticRoll));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const SUITS = { spade: true, heart: true, diamond: true, club: true };
const ALL = { physical: true, mental: true, social: true };
const skill = (id, system = {}) => ({ id, type: "styleSkill", name: id, effects: [], system: { identificationKey: id, style: "", suits: SUITS, level: 2, levelTotal: 2,
    damageBonusCategories: ALL, ...system } });
const compassion = () => skill("compassion", { damageBonusSelf: "-(@skill.compassion.level + 2)" });
const bastion = () => skill("bastion", { damageBonusSelf: "-(@skill.bastion.level + 1)", unique: "damageReduction" });
const itemsOf = list => { const items = new Map(list.map(i => [i.id, i])); items[Symbol.iterator] = items.values.bind(items); items.find = fn => list.find(fn); items.filter = fn => list.filter(fn); return items; };
function actorOf(skills, { effects = [], system = {}, id = "a" } = {}) {
    const actor = resourceDoc({ id, uuid: `Actor.${id}`, name: id, documentName: "Actor", type: "cast", isOwner: true, system: { actions: [], ...system },
        effects: Object.assign([...effects], { get: key => effects.find(e => e.id === key) }), items: itemsOf(skills), statuses: new Set(), testUserPermission: () => true, getFlag: () => undefined });
    for (const i of skills) i.actor = i.parent = actor;
    return actor;
}
const covering = (more = {}) => ({ settingsVersion: 1, type: "covering", skillRefs: [], ...more });
const rowsOf = (parent, ...skills) => resolveUsageSettings(covering({ skillRefs: skills.map(s => ({ itemId: s.id })) }), parent, id => skills.find(s => s.id === id));

/** カバーの判定が成立したときに、攻撃のカードの対象に付く印 */
async function coveredBy(actor, payload, { category = "physical", result = {} } = {}) {
    const f = { isAttack: true, category, damageRolled: false, targets: [{ uuid: "Actor.b", name: "守られる人", state: "hit" }] };
    const message = resourceDoc({ id: "atk", isAuthor: true, flags: { [S]: { attackCheck: f } } });
    const user = { id: "gm", isGM: true };
    vi.stubGlobal("game", { actors: new Map([[actor.id, actor]]), messages: new Map([["atk", message]]), tnx: {}, user, users: { activeGM: user }, system: { id: S } });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn() } });
    const patch = vi.spyOn(Socket, "applyMessagePatch").mockResolvedValue(true);
    await Attack.completeCoveringFromCheck({ attackMessageId: "atk", targetUuid: "Actor.b", ...payload }, { success: true, cardValue: 7, ...result }, { coverer: actor });
    const mark = patch.mock.calls[0][1].targets[0].coveredBy;
    patch.mockRestore();
    return mark;
}
const payloadOf = (parent, ...skills) => ({ damageReductions: rowsOf(parent, ...skills).effective.damageReductions, damageReductionSourceItemId: parent.id,
    skillKeys: [parent, ...skills].map(s => s.id) });

describe("カバーの用途のダメージ修正", () => {
    it("リアクションと同じく、正負を反転した軽減の行になる。［ダメージ軽減技能］の印も残す", () => {
        const { contributions, effective } = rowsOf(skill("cover"), compassion(), bastion());
        expect(contributions.damageBonuses).toEqual([]);
        expect(effective.damageReductions).toEqual([
            expect.objectContaining({ source: "compassion", formula: "-(-(@skill.compassion.level + 2))", categories: ALL }),
            expect.objectContaining({ source: "bastion", formula: "-(-(@skill.bastion.level + 1))", categories: ALL, skillKind: "reduction" })]);
        expect(effective.damageReductions[0]).not.toHaveProperty("skillKind");
    });
    it("判定の画面で足した技能の行も、カバーの記録に入れる。上書きの行も読む", () => {
        const base = skill("cover"), rock = skill("rock", { damageBonusSelf: "@override.formula.card(@card + 5)" });
        const actor = actorOf([base, compassion(), rock]);
        const ctx = { actorId: "a", type: "skillCheck", sourceItemId: "cover", skillIds: ["cover", "compassion", "rock"], covering: { attackMessageId: "atk", targetUuid: "Actor.b" },
            usageSettingsInput: covering() };
        Flow._refreshUsageModifiers(ctx, actor);
        expect(ctx.covering.damageReductionSourceItemId).toBe("cover");
        expect(ctx.covering.damageReductions.map(r => r.source)).toEqual(["compassion", "rock"]);
        expect(Flow._overrideRows(ctx).map(r => r.source)).toEqual(["rock"]);
        Flow._recordSkillKeys(actor, ctx);
        expect(ctx.covering.skillKeys).toEqual(["cover", "compassion", "rock"]);
    });
});

describe("カバーの判定が成立したとき", () => {
    it("組み合わせた技能の軽減を、カバーの印に残す(〈女神の慈愛〉レベル2＝4)。技能が無ければ残さない", async () => {
        const base = skill("cover"), goddess = compassion();
        const actor = actorOf([base, goddess]);
        expect(await coveredBy(actor, payloadOf(base, goddess))).toEqual({ uuid: "Actor.a", name: "a", damageReduction: 4 });
        expect(await coveredBy(actor, payloadOf(base))).toEqual({ uuid: "Actor.a", name: "a" });
    });
    it("攻撃の系統が適用系統に入らなければ軽減しない", async () => {
        const base = skill("cover"), mental = { ...compassion() };
        mental.system.damageBonusCategories = { physical: false, mental: true, social: false };
        const actor = actorOf([base, mental]);
        expect(await coveredBy(actor, payloadOf(base, mental))).not.toHaveProperty("damageReduction");
        expect(await coveredBy(actor, payloadOf(base, mental), { category: "mental" })).toMatchObject({ damageReduction: 4 });
    });
    it("［カードの数字］は、カバーの判定に使ったカードの数字。上書きも働く(〈ロックンロール〉)", async () => {
        const base = skill("cover"), wall = skill("wall", { damageBonusSelf: "-(@card)" });
        const actor = actorOf([base, wall]);
        expect(await coveredBy(actor, payloadOf(base, wall))).toMatchObject({ damageReduction: 7 });
        const overrideRows = [{ formula: "@override.formula.card(@card + 5)", source: "rock", label: "rock", origin: { itemId: "wall" } }];
        expect(await coveredBy(actor, payloadOf(base, wall), { result: { overrideRows } })).toMatchObject({ damageReduction: 12 });
    });
    it("［ダメージ軽減技能］は、10の上限のあとに引く修正の行にする。軽減量を増やす効果も足す(〈最後の砦〉)", async () => {
        const base = skill("cover"), last = bastion();
        const actor = actorOf([base, last]);
        expect(await coveredBy(actor, payloadOf(base, last))).toEqual({ uuid: "Actor.a", name: "a", mods: [{ label: "bastion", value: -3, checkMessageId: null, reductionSkill: true }] });
        const resolve = { id: "e", name: "鉄の筋肉", active: true, disabled: false, statuses: new Set(), flags: {},
            changes: [{ key: "system.damage.reductionSkill.physical", value: "2", mode: 2, type: "add" }] };
        const strong = actorOf([base, last], { effects: [resolve] });
        expect((await coveredBy(strong, payloadOf(base, last))).mods).toEqual([
            { label: "bastion", value: -3, checkMessageId: null, reductionSkill: true }, { label: "鉄の筋肉", value: -2, checkMessageId: null, reductionSkill: true }]);
        // 〈女神の慈愛〉は［ダメージ軽減技能］ではないので、増えない
        const goddess = compassion();
        expect(await coveredBy(actorOf([base, goddess], { effects: [resolve] }), payloadOf(base, goddess))).toEqual({ uuid: "Actor.a", name: "a", damageReduction: 4 });
    });
    it("無効にされない［ダメージ軽減技能］(〈アイアンヒーロー〉の効果中)には、あとで外す印を付けない", async () => {
        const base = skill("cover"), last = bastion();
        const hero = { id: "h", name: "アイアンヒーロー", active: true, disabled: false, statuses: new Set(), flags: {},
            changes: [{ key: "system.damage.keepReductionSkill", value: "1", mode: 2, type: "add" }] };
        expect((await coveredBy(actorOf([base, last], { effects: [hero] }), payloadOf(base, last))).mods).toEqual([{ label: "bastion", value: -3, checkMessageId: null }]);
    });
});

describe("ダメージのカード", () => {
    const hit = coveredBy => [{ uuid: "Actor.b", name: "守られる人", parryGuard: 5, damageReduction: 9, reactionEstablished: true, coveredBy: { uuid: "Actor.a", name: "a", ...coveredBy } }];
    it("カバーした人の行に、カバーの軽減を入れる。守られる人の受け値と軽減は入れない", () => {
        expect(Damage.buildDamageTargets(hit({ damageReduction: 4 }))).toEqual([
            { uuid: "Actor.a", name: "a", parryGuard: 0, damageReduction: 4, reactionEstablished: false, coveringFor: "守られる人" }]);
        expect(Damage.buildDamageTargets(hit({ mods: [{ label: "bastion", value: -3, checkMessageId: null }] }))).toEqual([
            { uuid: "Actor.a", name: "a", parryGuard: 0, damageReduction: 0, reactionEstablished: false, coveringFor: "守られる人",
                mods: [{ label: "bastion", value: -3, checkMessageId: null }] }]);
        expect(Damage.buildDamageTargets(hit({}))[0]).not.toHaveProperty("mods");
    });
    const roll = async (key) => {
        const effects = key ? [{ id: "e", name: "虚無", active: true, disabled: false, statuses: new Set(), flags: {}, changes: [{ key, value: "1", mode: 5, type: "override" }] }] : [];
        const attacker = actorOf([], { effects, id: "x" });
        const user = { id: "gm", isGM: true };
        vi.stubGlobal("game", { actors: new Map([["x", attacker]]), messages: new Map(), tnx: {}, user, users: { activeGM: user }, system: { id: S } });
        vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn() } });
        vi.stubGlobal("fromUuid", async uuid => (uuid === "Actor.x" ? attacker : null));
        vi.stubGlobal("fromUuidSync", () => null);
        foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "") };
        vi.spyOn(Socket, "applyMessagePatch").mockResolvedValue(true);
        const create = vi.fn(async () => {});
        vi.stubGlobal("ChatMessage", { getSpeaker: () => ({}), create });
        const hitTargets = hit({ mods: [{ label: "bastion", value: -3, checkMessageId: null, reductionSkill: true }, { label: "無効にされない軽減", value: -2, checkMessageId: null }] });
        await Damage.finalizeDamageRoll({ attackMessage: { id: "m", getFlag: () => null }, f: { category: "physical", damageBonuses: [], cardValue: 7 }, attacker,
            category: "physical", attackPower: 3, damageBonusRows: [], damageTargets: Damage.buildDamageTargets(hitTargets), hitTargets }, { manualMod: 0 }, { value: 7 });
        return create.mock.calls[0][0].flags[S].damageRoll;
    };
    it("［ダメージ軽減技能］で軽減できないダメージ・軽減できないダメージからは、カバーに使った［ダメージ軽減技能］の分も引かない", async () => {
        expect((await roll(null)).targets[0].mods).toHaveLength(2);
        for (const key of ["system.damage.dealtNoReductionSkill", "system.damage.dealtNoReduction"])
            expect((await roll(key)).targets[0].mods.map(m => m.label)).toEqual(["無効にされない軽減"]);
    });
});
