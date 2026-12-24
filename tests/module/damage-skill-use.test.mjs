import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

// ダメージのカードの「このダメージを修正する技能・アイテムを使う」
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
    it("通常のカードには、GM でなくても「このダメージを修正する技能・アイテムを使う」を出す", () => {
        expect(render({})).toBe("このダメージを修正する技能・アイテムを使う");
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
    it("技能・アイテムは「ダメージを修正する技能・アイテムを選ぶ」、対象は「ダメージを修正する対象を選ぶ」で選ばせる", async () => {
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
        expect(choice.mock.calls[0][0].title).toBe("ダメージを修正する技能・アイテムを選ぶ");
        expect(list.mock.calls[0][0].title).toBe("ダメージを修正する対象を選ぶ");
    });
});

describe("「対象：自身」の［ダメージ増加技能］(〈カミカゼ〉「あなたが行なう物理攻撃のダメージ算出の時に使用する」)", () => {
    const use = async (attackerUuid) => {
        const f = fixture({ roll: { attackerUuid } });
        const kamikaze = { id: "k", uuid: "Actor.a.Item.k", type: "styleSkill", name: "カミカゼ", documentName: "Item", effects: [], actor: f.actor, postDescriptionCard: vi.fn(async () => {}),
            system: { identificationKey: "kamikaze", level: 1, levelTotal: 1, unique: "damageIncrease", damageBonusSelf: "7", target: "self", timing: [{ value: "onCalcDmage" }], comboSkill: [],
                actions: [{ _id: "u", type: "declaration", settingsVersion: 1, target: "self", consumeTargets: [] }] } };
        f.actor.items = Object.assign([kamikaze], { get: id => (id === "k" ? kamikaze : null) });
        vi.stubGlobal("canvas", { tokens: { controlled: [{ actor: f.actor }] } });
        const { TnxCheckFlow } = await import("../../scripts/flow/tnx-check-flow.mjs");
        const notice = vi.spyOn(TnxCheckFlow, "noticeBlocked").mockResolvedValue();
        const { openDamageSkillUse } = await import("../../scripts/flow/damage-skill-use.mjs");
        await openDamageSkillUse(f.message);
        return { values: f.roll.targets.map(t => (t.mods ?? []).map(m => m.value)), notice };
    };
    it("自分が与えるダメージなら、対象を選ばずに全員のダメージへ乗る", async () => {
        expect((await use("Actor.a")).values).toEqual([[7], [7]]);
    });
    it("ほかの人が与えるダメージには使えない。理由をダイアログで知らせる", async () => {
        const { values, notice } = await use("Actor.b");
        expect(values).toEqual([[], []]);
        expect(notice).toHaveBeenCalledWith("あなたが与えるダメージではありません。");
    });
});

describe("ほかの人が与えるダメージを増やす技能(〈ウェポンフォロー〉「対象が行なう……物理攻撃のダメージ算出の時に使用する」)", () => {
    const use = async ({ roll = {}, system = {}, usage = {} } = {}) => {
        const f = fixture({ roll: { attackerUuid: "Actor.b", ...roll } });
        const follow = { id: "w", uuid: "Actor.a.Item.w", type: "styleSkill", name: "ウェポンフォロー", documentName: "Item", effects: [], actor: f.actor, postDescriptionCard: vi.fn(async () => {}),
            system: { identificationKey: "weapon_follow", level: 1, levelTotal: 1, unique: "damageIncrease", damageBonusSelf: "4", target: "single",
                damageBonusCategories: { physical: true, mental: false, social: false }, timing: [{ value: "onCalcDmage" }], comboSkill: [],
                actions: [{ _id: "u", type: "declaration", settingsVersion: 1, target: "single", consumeTargets: [], ...usage }], ...system } };
        f.actor.items = Object.assign([follow], { get: id => (id === "w" ? follow : null) });
        vi.stubGlobal("canvas", { tokens: { controlled: [{ actor: f.actor }] } });
        const { TnxCheckFlow } = await import("../../scripts/flow/tnx-check-flow.mjs");
        const { ListSelectionDialog } = await import("../../scripts/ui/tnx-dialog.mjs");
        const notice = vi.spyOn(TnxCheckFlow, "noticeBlocked").mockResolvedValue();
        const list = vi.spyOn(ListSelectionDialog, "prompt").mockResolvedValue(null);
        const { openDamageSkillUse } = await import("../../scripts/flow/damage-skill-use.mjs");
        await openDamageSkillUse(f.message);
        return { ...f, item: follow, notice, list, values: f.roll.targets.map(t => (t.mods ?? []).map(m => m.value)) };
    };
    it("修正する対象を選ばせず、その攻撃のダメージを受ける全員の行へ乗せる", async () => {
        const { values, list } = await use();
        expect(values).toEqual([[4], [4]]);
        expect(list).not.toHaveBeenCalled();
    });
    it("自身に適用できない技能を自分の攻撃に使おうとしたら、理由を出して止める", async () => {
        const { values, notice, item } = await use({ roll: { attackerUuid: "Actor.a" }, system: { cannotTargetSelf: true } });
        expect(values).toEqual([[], []]);
        expect(notice).toHaveBeenCalledWith("あなた自身が与えるダメージには使えません。");
        expect(item.postDescriptionCard).not.toHaveBeenCalled();
    });
    it("系統の合わないダメージには、理由を出して止める(使用回数や【AR】を無駄に使わせない)", async () => {
        const { notice, item } = await use({ roll: { category: "mental" } });
        expect(notice).toHaveBeenCalledWith("〈ウェポンフォロー〉は、このダメージには使えません（肉体ダメージのときに使えます）。");
        expect(item.postDescriptionCard).not.toHaveBeenCalled();
    });
    it("ダメージ種別を変える技能は、カードの種別を変える。肉体ダメージでなければ、理由を出して止める(〈腐敗の指先〉)", async () => {
        const system = { unique: "", damageBonusSelf: "", damageType: "X" };
        const { roll, values } = await use({ roll: { damageType: "I" }, system });
        expect(roll.damageType).toBe("X");
        expect(roll.damageTypeChange).toMatchObject({ by: "ウェポンフォロー", from: "I" });
        expect(values).toEqual([[], []]);
        const mental = await use({ roll: { category: "mental", damageType: "" }, system });
        expect(mental.notice).toHaveBeenCalledWith("〈ウェポンフォロー〉は、このダメージには使えません（肉体ダメージのときに使えます）。");
    });
});

describe("式の上書き(@override.…)が変える、カード全体の扱い(〈戦女神Ⅱ〉「［ダメージ軽減技能］で軽減できなくなる」)", () => {
    const rows = [row("戦女神", "3"), row("戦女神Ⅱ", "@override.damage.dealtNoReductionSkill", { categories: { physical: true, mental: false, social: false } })];
    it("成立したらカードに書き、再判定で成立しなくなったら消す", async () => {
        const { roll } = fixture({ roll: { attackerUuid: "Actor.b" } });
        await completeDamageModify(cc(rows, { targetIndices: [0, 1] }), { ...success, overrideRows: [{ formula: rows[1].formula, label: "戦女神Ⅱ", source: "", origin: { itemId: "" }, categories: rows[1].categories }] }, { messageId: "chk" });
        expect(roll.targets.map(t => t.mods.map(m => m.value))).toEqual([[3], [3]]);
        expect(roll.noReductionSkill).toEqual({ by: "戦女神Ⅱ", checkMessageId: "chk" });
        await completeDamageModify(cc(rows, { targetIndices: [0, 1] }), { ...success, fumble: true }, { messageId: "chk", rerun: true });
        expect(roll.noReductionSkill).toBeNull();
        expect(roll.targets.map(t => t.mods)).toEqual([[], []]);
    });
    it("系統が合わなければ書かない。宣言で使ったときも読む", async () => {
        const mental = fixture({ roll: { category: "mental" } });
        await completeDamageModify(cc(rows), null);
        expect(mental.roll.noReductionSkill).toBeUndefined();
        const physical = fixture();
        await completeDamageModify(cc(rows), null);
        expect(physical.roll.noReductionSkill).toEqual({ by: "戦女神Ⅱ", checkMessageId: null });
    });
    it("カバーの判定に組み合わせた［ダメージ軽減技能］(〈最後の砦〉)の軽減も外す。ほかの軽減は残す", async () => {
        const cover = { uuid: "Actor.b", name: "対象", coveringFor: "丙", mods: [{ label: "最後の砦", value: -3, reductionSkill: true }, { label: "鎧皮", value: -5 }] };
        const { roll } = fixture({ roll: { targets: [cover] } });
        await completeDamageModify(cc(rows), null);
        expect(roll.targets[0].mods.map(m => m.label)).toEqual(["鎧皮", "戦女神"]);
    });
    it("再判定で成立しなくなったら、外したカバーの軽減も戻す。もう一度成立すれば、また外す", async () => {
        const cover = { uuid: "Actor.b", name: "対象", coveringFor: "丙", mods: [{ label: "最後の砦", value: -3, reductionSkill: true }, { label: "鎧皮", value: -5 }] };
        const { roll } = fixture({ roll: { attackerUuid: "Actor.b", targets: [cover] } });
        const hit = { ...success, overrideRows: [{ formula: rows[1].formula, label: "戦女神Ⅱ", source: "", origin: { itemId: "" }, categories: rows[1].categories }] };
        const labels = () => roll.targets[0].mods.map(m => m.label).sort();
        await completeDamageModify(cc(rows), hit, { messageId: "chk" });
        expect(labels()).toEqual(["戦女神", "鎧皮"].sort());
        await completeDamageModify(cc(rows), { ...success, fumble: true }, { messageId: "chk", rerun: true });
        expect(labels()).toEqual(["最後の砦", "鎧皮"].sort());
        await completeDamageModify(cc(rows), hit, { messageId: "chk", rerun: true });
        expect(labels()).toEqual(["戦女神", "鎧皮"].sort());
    });
    it("攻撃がはじめから軽減できないものなら、再判定で成立しなくなっても、カバーの軽減は戻らない", async () => {
        const cover = { uuid: "Actor.b", name: "対象", coveringFor: "丙", mods: [{ label: "鎧皮", value: -5 }] };
        const { roll } = fixture({ roll: { attackerUuid: "Actor.b", noReductionSkill: { by: "ノベンバーレイン" }, targets: [cover] } });
        await completeDamageModify(cc(rows), success, { messageId: "chk" });
        await completeDamageModify(cc(rows), { ...success, fumble: true }, { messageId: "chk", rerun: true });
        expect(roll.targets[0].mods.map(m => m.label)).toEqual(["鎧皮"]);
        expect(roll.noReductionSkill).toEqual({ by: "ノベンバーレイン" });
    });
});

describe("無効にされない［ダメージ軽減技能］(〈障壁〉「この［ダメージ軽減技能］はスタイル技能やアウトフィットで無効にできない」)", () => {
    const use = async ({ roll = {}, formula = "-3", effects = [] } = {}) => {
        const f = fixture({ roll: { targets: [target("Actor.a", "使う人")], ...roll }, effects });
        const barrier = { id: "b", uuid: "Actor.a.Item.b", type: "styleSkill", name: "障壁", documentName: "Item", effects: [], actor: f.actor, postDescriptionCard: vi.fn(async () => {}),
            system: { identificationKey: "barrier", level: 1, levelTotal: 1, unique: "damageReduction", damageBonusSelf: formula, target: "self", timing: [{ value: "explanation" }], comboSkill: [],
                actions: [{ _id: "u", type: "declaration", settingsVersion: 1, target: "self", consumeTargets: [] }] } };
        f.actor.items = Object.assign([barrier], { get: id => (id === "b" ? barrier : null) });
        vi.stubGlobal("canvas", { tokens: { controlled: [{ actor: f.actor }] } });
        const { TnxCheckFlow } = await import("../../scripts/flow/tnx-check-flow.mjs");
        const notice = vi.spyOn(TnxCheckFlow, "noticeBlocked").mockResolvedValue();
        const { openDamageSkillUse } = await import("../../scripts/flow/damage-skill-use.mjs");
        await openDamageSkillUse(f.message);
        return { values: (f.roll.targets[0].mods ?? []).map(m => m.value), notice };
    };
    const KEEP = "-3 + @override.damage.keepReductionSkill";
    it("［ダメージ軽減技能］で軽減できないダメージにも、軽減、減少できないダメージにも使える", async () => {
        for (const roll of [{ noReductionSkill: { by: "霞斬り" } }, { noReduction: { by: "覚醒者" } }]) {
            const plain = await use({ roll });
            expect(plain.values).toEqual([]);
            expect(plain.notice).toHaveBeenCalled();
            const kept = await use({ roll, formula: KEEP });
            expect(kept.values).toEqual([-3]);
            expect(kept.notice).not.toHaveBeenCalled();
        }
    });
    it("自分の効果(〈アイアンヒーロー〉「あなたが使用する［ダメージ軽減技能］は…無効にできない」)でも使える", async () => {
        const hero = { id: "h", name: "アイアンヒーロー", active: true, flags: {}, changes: [{ key: "system.damage.keepReductionSkill", value: "1" }] };
        const kept = await use({ roll: { noReductionSkill: { by: "霞斬り" } }, effects: [hero] });
        expect(kept.values).toEqual([-3]);
        expect(kept.notice).not.toHaveBeenCalled();
    });
});

describe("アウトフィットの「そのダメージだけを増減する」処理", () => {
    async function outfitFixture({ process = {}, roll = {} } = {}) {
        const f = fixture({ roll });
        const item = { id: "o", uuid: "Actor.a.Item.o", name: "鎧皮", type: "general", documentName: "Item", effects: Object.assign([], { get: () => null }), actor: f.actor,
            system: { identificationKey: "yoroi", majorCategory: "protector", minorCategory: "armor", consumeTargets: [],
                processes: [{ _id: "p", kind: "damageModify", formula: "-5", categories: { physical: true, mental: false, social: false }, condition: "", ...process }],
                actions: [{ _id: "u", type: "declaration", settingsVersion: 1, target: "self", effects: [{ itemId: "", effectId: "p" }], consumeTargets: [] }] },
            postDescriptionCard: vi.fn(async () => {}) };
        f.actor.items = Object.assign([item], { get: id => (id === "o" ? item : null) });
        vi.stubGlobal("canvas", { tokens: { controlled: [{ actor: f.actor }] } });
        game.messages.contents = [f.message];
        const { TnxCheckFlow } = await import("../../scripts/flow/tnx-check-flow.mjs");
        const notice = vi.spyOn(TnxCheckFlow, "noticeBlocked").mockResolvedValue();
        const { openDamageSkillUse } = await import("../../scripts/flow/damage-skill-use.mjs");
        const { useDeclarationUsage } = await import("../../scripts/flow/item-activation.mjs");
        return { ...f, item, notice, openDamageSkillUse, declare: () => useDeclarationUsage(f.actor, item, item.system.actions[0]) };
    }
    const mine = { targets: [target("Actor.b", "対象"), target("Actor.a", "使う人")] };

    it("ダメージのカードから宣言すると、使った人の行だけを減らし、アイテムのカードを出す", async () => {
        const { roll, message, item, openDamageSkillUse } = await outfitFixture({ roll: mine });
        await openDamageSkillUse(message);
        expect(roll.targets.map(t => t.mods ?? [])).toEqual([[], [{ label: "鎧皮", value: -5, checkMessageId: null }]]);
        expect(item.postDescriptionCard).toHaveBeenCalledTimes(1);
    });
    it("シートから宣言したときも、適用していない一番新しいダメージのカードを減らす", async () => {
        const { roll, declare } = await outfitFixture({ roll: mine });
        await declare();
        expect(roll.targets[1].mods).toEqual([{ label: "鎧皮", value: -5, checkMessageId: null }]);
    });
    it("ダメージのカードが無ければ、理由を出して止める", async () => {
        const { notice, item, declare } = await outfitFixture({ roll: { ...mine, applied: true } });
        await declare();
        expect(notice).toHaveBeenCalledWith("「鎧皮」で修正するダメージのカードがありません。");
        expect(item.postDescriptionCard).not.toHaveBeenCalled();
    });
    it("系統・攻撃の条件に合わないダメージには、理由を出して止める(封傷符「バサラの攻撃」)", async () => {
        const a = await outfitFixture({ roll: { ...mine, category: "mental" } });
        await a.openDamageSkillUse(a.message);
        expect(a.notice).toHaveBeenCalledWith("「鎧皮」は、このダメージには使えません（肉体ダメージのときに使えます）。");
        const b = await outfitFixture({ roll: mine, process: { condition: "style.basara==1" } });
        await b.openDamageSkillUse(b.message);
        expect(b.notice).toHaveBeenCalledWith("「鎧皮」は、このダメージには使えません（攻撃が条件に合いません）。");
        expect(b.item.postDescriptionCard).not.toHaveBeenCalled();
    });
});
