import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

// ダメージのカードの「このダメージを修正する技能を使う」(2026-12-12 計画 タスク5)
let renderDamageCard, completeDamageModify, Socket;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    ({ renderDamageCard } = await import("../../scripts/flow/damage-flow.mjs"));
    ({ completeDamageModify } = await import("../../scripts/flow/damage-skill-use.mjs"));
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const target = (uuid, name) => ({ uuid, name });
// Foundry 境界(Roll)だけを代替する。負の参照(-@card)と和だけを扱う
class TestRoll {
    constructor(formula, data) {
        this.isDeterministic = true;
        this.formula = formula.replace(/@([a-z.0-9_-]+)/gi, (_, path) => String(path.split(".").reduce((o, k) => o?.[k], data)));
    }
    async evaluate() { this.total = this.formula.split("+").reduce((sum, v) => sum + Number(v.trim().replace(/^--/, "")), 0); }
}
function fixture({ roll: rollExtra = {}, effects = [] } = {}) {
    vi.stubGlobal("Roll", TestRoll);
    const actor = { id: "a", uuid: "Actor.a", name: "使う人", documentName: "Actor", isOwner: true, system: {},
        items: Object.assign([], { get: () => null }), effects, getFlag: () => undefined };
    const other = { id: "b", uuid: "Actor.b", name: "対象", documentName: "Actor", system: {}, items: [], effects: [],
        getFlag: () => undefined };
    const roll = { category: "physical", cards: [{ name: "カード", value: 8 }],
        targets: [target("Actor.b", "対象"), target("Actor.c", "丙")], ...rollExtra };
    const message = { id: "damage", getFlag: () => roll };
    const user = { id: "u", isGM: false };
    vi.stubGlobal("game", { actors: new Map([["a", actor]]), user, users: { activeGM: user }, messages: new Map([[message.id, message]]),
        system: { id: "tokyo-nova-axleration" }, tnx: {} });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn() } });
    vi.stubGlobal("fromUuid", async uuid => (uuid === "Actor.a" ? actor : other));
    vi.stubGlobal("fromUuidSync", uuid => (uuid === "Actor.a" ? actor : other));
    const patch = vi.spyOn(Socket, "applyMessagePatch").mockImplementation(async (_m, data) => { Object.assign(roll, data); });
    return { actor, roll, message, patch };
}
const cc = (rows, extra = {}) => ({ messageId: "damage", actorId: "a", targetIndices: [0], rows, ...extra });
const row = (label, formula, extra = {}) => ({ label, source: "", formula, stackable: false,
    categories: { physical: true, mental: true, social: true }, manual: false, skillKind: "", ...extra });
const success = { success: true, fumble: false, achievement: 15, cardValue: 4 };
const modsOf = roll => roll.targets[0].mods ?? [];

describe("カードのボタン", () => {
    const render = roll => {
        fixture({ roll });
        const dom = new JSDOM('<div class="tnx-damage-ledger"></div><div class="tnx-damage-status"></div>');
        vi.stubGlobal("document", dom.window.document);
        try {
            renderDamageCard({ id: "damage", getFlag: () => ({ category: "physical", cards: [{ name: "カード", value: 8 }],
                targets: [target("Actor.b", "対象")], ...roll }) }, document.body);
            return document.querySelector(".tnx-damage-skill-btn")?.textContent.trim() ?? false;
        } finally { dom.window.close(); }
    };
    it("通常のカードには、GM でなくても「このダメージを修正する技能を使う」を出す", () => {
        expect(render({})).toBe("このダメージを修正する技能を使う");
    });
    it("神業のダメージカードと、適用済みのカードには出さない", () => {
        expect(render({ miracle: { name: "神の御言葉" }, miracleResult: "dead" })).toBe(false);
        expect(render({ applied: true, appliedResult: { targets: [] } })).toBe(false);
    });
});

describe("completeDamageModify", () => {
    it("不成立(ファンブル・スート不一致・失敗)なら行を積まない", async () => {
        const { patch } = fixture();
        await completeDamageModify(cc([row("見切り", "-3")]), { ...success, fumble: true });
        await completeDamageModify(cc([row("見切り", "-3")]), success, { suitMismatch: true });
        await completeDamageModify(cc([row("見切り", "-3")]), { ...success, success: false });
        expect(patch).not.toHaveBeenCalled();
    });
    it("組み合わせた2技能の修正を合算する(-3 と -2 で -5)", async () => {
        const { roll } = fixture();
        await completeDamageModify(cc([row("見切り", "-3"), row("烈火の如く", "-2")]), success, { messageId: "chk" });
        expect(modsOf(roll).reduce((s, m) => s + m.value, 0)).toBe(-5);
        expect(modsOf(roll).every(m => m.checkMessageId === "chk")).toBe(true);
        expect(roll.targets[1].mods).toBeUndefined();
    });
    it("同じ式キーの重複は、重複可でなければ1行だけ採る", async () => {
        const { roll } = fixture();
        await completeDamageModify(cc([row("甲", "-@card"), row("乙", "-@card")]), success);
        expect(modsOf(roll)).toEqual([expect.objectContaining({ value: -4 })]);
    });
    it("同じ式キーの軽減が重なれば、軽減の大きいほうを採る", async () => {
        const { roll } = fixture();
        await completeDamageModify(cc([row("甲", "-@card"), row("乙", "-@card+-2")]), success);
        expect(modsOf(roll)).toEqual([expect.objectContaining({ label: "乙", value: -6 })]);
    });
    it("系統の合わない行は足さない", async () => {
        const { roll } = fixture({ roll: { category: "mental" } });
        await completeDamageModify(cc([row("甲", "-3", { categories: { physical: true, mental: false, social: true } }), row("乙", "-1")]), success);
        expect(modsOf(roll).map(m => m.value)).toEqual([-1]);
    });
    it("判定の無い宣言(結果なし)は成立として積む", async () => {
        const { roll } = fixture();
        await completeDamageModify(cc([row("甲", "-2")]), null);
        expect(modsOf(roll).map(m => m.value)).toEqual([-2]);
    });
    it("再判定では、同じ判定の行を置き換える(二重に積まない)", async () => {
        const { roll } = fixture();
        await completeDamageModify(cc([row("甲", "-@card")]), success, { messageId: "chk" });
        await completeDamageModify(cc([row("甲", "-@card")]), { ...success, cardValue: 7 }, { messageId: "chk", rerun: true });
        expect(modsOf(roll)).toEqual([expect.objectContaining({ value: -7, checkMessageId: "chk" })]);
    });
    it("再判定で不成立になれば、その判定の行を取り除く", async () => {
        const { roll } = fixture();
        await completeDamageModify(cc([row("甲", "-3")]), success, { messageId: "chk" });
        await completeDamageModify(cc([row("甲", "-3")]), { ...success, fumble: true }, { messageId: "chk", rerun: true });
        expect(modsOf(roll)).toEqual([]);
    });
    it("判定中に適用された対象には積まず、知らせる", async () => {
        const { roll } = fixture({ roll: { applicationRows: { 0: { status: "done" } } } });
        await completeDamageModify(cc([row("甲", "-3")]), success);
        expect(roll.targets[0].mods).toBeUndefined();
        expect(ui.notifications.info).toHaveBeenCalled();
    });
    it("［ダメージ軽減技能］が参加したときだけ、軽減量の AE を上乗せする", async () => {
        const effects = [{ id: "e1", name: "探偵覚悟", active: true, flags: {}, changes: [{ key: "system.damage.reductionSkill", value: "2" }] }];
        const plain = fixture({ effects });
        await completeDamageModify(cc([row("甲", "-3")]), success);
        expect(modsOf(plain.roll).map(m => m.value)).toEqual([-3]);
        const reduced = fixture({ effects });
        await completeDamageModify(cc([row("甲", "-3", { skillKind: "reduction", source: "mikiri" })]), success);
        expect(modsOf(reduced.roll).map(m => [m.label, m.value])).toEqual([["甲", -3], ["探偵覚悟", -2]]);
    });
});

describe("選ぶ画面の題", () => {
    const skill = (id, extra = {}) => ({ id, type: "styleSkill", name: id, system: { identificationKey: id, level: 1, levelTotal: 1,
        damageBonusSelf: "-3", timing: [{ value: "explanation" }], comboSkill: [], target: "multi", ...extra,
        actions: [{ _id: `u-${id}`, type: "declaration", settingsVersion: 1, consumeTargets: [] }] } });
    it("技能は「ダメージを修正する技能を選ぶ」、対象は「ダメージを修正する対象を選ぶ」で選ばせる", async () => {
        const { actor, message } = fixture();
        const skills = [skill("甲"), skill("乙", { noCombo: true })];
        actor.items = Object.assign(skills, { get: id => skills.find(s => s.id === id) ?? null });
        actor.isOwner = true;
        vi.stubGlobal("canvas", { tokens: { controlled: [{ actor }] } });
        const { ChoiceButtonDialog, ListSelectionDialog } = await import("../../scripts/ui/tnx-dialog.mjs");
        const choice = vi.spyOn(ChoiceButtonDialog, "prompt").mockResolvedValue("0");
        const list = vi.spyOn(ListSelectionDialog, "prompt").mockResolvedValue(null);
        const { openDamageSkillUse } = await import("../../scripts/flow/damage-skill-use.mjs");
        await openDamageSkillUse(message);
        expect(choice.mock.calls[0][0].title).toBe("ダメージを修正する技能を選ぶ");
        expect(list.mock.calls[0][0].title).toBe("ダメージを修正する対象を選ぶ");
    });
});
