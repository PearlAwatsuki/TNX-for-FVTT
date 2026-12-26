/** 判定で、選んだアウトフィットを得る・作り出す技能(〈サバイバルサーチ〉〈レプリカ〉〈瞬間適応〉)。購入判定ではない */
import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { acquisitionFilterOf } from "../../scripts/rules/acquisition-modification.mjs";
import { purchaseCardInfo } from "../../scripts/rules/purchase.mjs";
import { checkKindOf } from "../../scripts/rules/check-kinds.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

const picker = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("../../scripts/app/tnx-dictionary-browser.mjs", () => ({ TnxDictionaryBrowser: { openOutfitPicker: picker.open } }));
// RL への代行の頼み。このファイルでは、頼んだらその場で RL の側の処理を動かす
const authority = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../../scripts/core/authority-request.mjs", async original => ({ ...await original(), requestAuthority: authority.request }));

let activate, Flow, startPurchaseWithUsage, enumeratePurchaseUsages, resolvePurchaseFromCheck, settleAcquiredOutfit, ListSelectionDialog, warn, info;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.applications.sheets = { ...foundry.applications.sheets, ItemSheetV2: class {} };
    ({ activateItemCheck: activate } = await import("../../scripts/flow/item-activation.mjs"));
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ startPurchaseWithUsage, enumeratePurchaseUsages, resolvePurchaseFromCheck, settleAcquiredOutfit } = await import("../../scripts/flow/purchase-flow.mjs"));
    ({ ListSelectionDialog } = await import("../../scripts/ui/tnx-dialog.mjs"));
});
beforeEach(() => { picker.open.mockClear(); warn = vi.fn(); info = vi.fn(); vi.stubGlobal("ui", { notifications: { warn, info, error: vi.fn() } }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const suits = { spade: true, club: true, heart: true, diamond: true };
const skill = (id, type, extra = {}) => ({ id, type, name: id, effects: [], getFlag: () => undefined, flags: {},
    system: { identificationKey: id, actions: [], suits, level: 2, ...extra } });
const usage = (extra = {}) => ({ _id: "u", type: "check", name: "", executionForm: "check", effects: [], consumeTargets: [], checkBonuses: [],
    damageBonuses: [], weaponRefs: [], baseSkillRef: { itemId: "base" }, skillRefs: [], ...extra });

function setup({ filter = "cat.drug|food", base = {} } = {}) {
    const parent = skill("search", "styleSkill", { acquisitionFilter: filter, actions: [usage()] });
    const items = [skill("base", "generalSkill", base), parent];
    const actor = { id: "a", type: "cast", name: "A", effects: [], system: { actions: [], mundane: { total: 10 } }, getFlag: () => undefined, statuses: new Set(),
        items: Object.assign(items, { get: id => items.find(i => i.id === id) }), getRollData: () => ({}) };
    for (const i of items) i.actor = actor;
    vi.stubGlobal("game", { system: { id: "tokyo-nova-axleration" }, messages: new Map(), actors: new Map([["a", actor]]), user: { targets: new Set() } });
    return { actor, parent, open: vi.spyOn(Flow, "open").mockResolvedValue(undefined) };
}
const outfit = (name, buy, minorCategory = "food") => ({ name, type: "general", uuid: `Item.${name}`, system: { buy, majorCategory: "item", minorCategory, additionalCategories: [] } });
const choose = (doc, origin) => { vi.stubGlobal("fromUuid", async uuid => (uuid === doc.uuid ? doc : null)); return startPurchaseWithUsage(doc.uuid, origin); };
const ORIGIN = { actorId: "a", itemId: "search", usageId: "u" };

describe("選べるアウトフィットの絞り込み(技能の acquisitionFilter)", () => {
    const parentOf = (acquisitionFilter, ...others) => { const parent = skill("p", "styleSkill", { acquisitionFilter });
        parent.actor = { items: Object.assign([...others], { get: id => others.find(o => o.id === id) }) }; return parent; };
    const refs = { baseSkillRef: { itemId: "c1" }, skillRefs: [{ itemId: "c2" }] };
    it("用途の親・ベース・組み合わせた技能のどれかが持っていれば、購入判定でなく、判定で得る", () => {
        expect(acquisitionFilterOf(parentOf("cat.biotech"), {})).toBe("cat.biotech");
        expect(acquisitionFilterOf(parentOf("", skill("c2", "styleSkill", { acquisitionFilter: "cat.food" })), refs)).toBe("cat.food");
        expect(acquisitionFilterOf(parentOf(""), refs)).toBeNull();
        expect(acquisitionFilterOf(skill("old", "styleSkill"), {})).toBeNull();
    });
    it("craft: 組み合わせた〈製作〉の対応分類(〈レプリカ〉)。決まらなければ、どれも選べない", () => {
        const tron = skill("c1", "generalSkill", { craftCategory: "tron" });
        expect(acquisitionFilterOf(parentOf("craft", tron), refs)).toBe("cat.tron");
        expect(acquisitionFilterOf(parentOf("craft", tron, skill("c2", "generalSkill", { craftCategory: "tool" })), refs)).toBe("cat.tron|tool");
        expect(acquisitionFilterOf(parentOf("craft", skill("c1", "generalSkill")), refs)).toBe("");
    });
    it("craft: 用途に〈製作〉が組み合わせてなければ、持っている〈製作〉の対応分類をまとめて並べる", () => {
        const owned = [skill("x1", "generalSkill", { craftCategory: "tron" }), skill("x2", "generalSkill", { craftCategory: "food" }), skill("x3", "generalSkill")];
        expect(acquisitionFilterOf(parentOf("craft", ...owned), {})).toBe("cat.tron|food");
        expect(acquisitionFilterOf(parentOf("craft", owned[2]), {})).toBe("");
    });
});

describe("使うと、辞典の画面で選んでから判定する", () => {
    it("判定の用途を使うと、絞り込んだ辞典の画面を開く。まだ判定は始めない", async () => {
        const { actor, parent, open } = setup();
        await activate(actor, parent);
        expect(picker.open).toHaveBeenCalledWith({ ...ORIGIN, itemName: "search", filter: "cat.drug|food" });
        expect(open).not.toHaveBeenCalled();
    });
    it("技能の組み合わせとして保存した用途でも同じ", async () => {
        const { actor, open } = setup();
        actor.system.actions = [usage({ _id: "combo", skillRefs: [{ itemId: "search" }] })];
        await activate(actor, actor.items[0], { usageId: "combo" });
        const origin = picker.open.mock.calls[0][0];
        expect(origin).toMatchObject({ itemId: "base", usageId: "combo", filter: "cat.drug|food" });
        expect(await choose(outfit("水", { mode: "value", value: 3 }), origin)).toBe(true);
        expect(open.mock.calls[0][0]).toMatchObject({ skillIds: ["base", "search"], targetValue: 3, purchase: { acquire: true } });
    });
    it("〈製作〉の対応分類が決まらなければ、選べるものが無いことを知らせる", async () => {
        const { actor, parent } = setup({ filter: "craft" });
        await activate(actor, parent);
        expect(picker.open).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
    });
    it("判定要求への応答などでは選ばせず、ふつうの判定をする", async () => {
        const { actor, parent, open } = setup();
        await activate(actor, parent, { requestMessageId: "m" });
        expect(picker.open).not.toHaveBeenCalled();
        expect(open).toHaveBeenCalledTimes(1);
    });
    it("選んだものの購入値を目標値に判定する。購入値が外界以下でも、判定なしでは手に入らない", async () => {
        const { open } = setup();
        expect(await choose(outfit("水", { mode: "value", value: 3 }), ORIGIN)).toBe(true);
        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0][0]).toMatchObject({ targetValue: 3, usageType: "check", purchase: { actorId: "a", uuid: "Item.水", itemName: "水", acquire: true, item: { minorCategory: "food" } } });
    });
    it("絞り込みに合わないもの・購入値が無くて目標値の決まらないものは、理由を知らせて選び直させる", async () => {
        const { open } = setup();
        expect(await choose(outfit("工具", { mode: "value", value: 3 }, "tool"), ORIGIN)).toBe(false);
        expect(await choose(outfit("特別な水", { mode: "none" }), ORIGIN)).toBe(false);
        expect(warn.mock.calls.map(c => c[0])).toEqual(["「工具」は、〈search〉では得られません。", "購入値が「ー」のため、目標値が決まりません。"]);
        expect(open).not.toHaveBeenCalled();
    });
    it("〈レプリカ〉は、選んだものに合う〈製作〉を組み合わせた判定にする。いくつも合えば、どれを使うかを選ぶ", async () => {
        const { actor, parent, open } = setup({ filter: "craft" });
        parent.system.actions = [usage({ baseSkillRef: { itemId: "search" } })];
        const craft = (id, craftCategory) => Object.assign(skill(id, "generalSkill", { craftCategory, isAction: true }), { actor });
        actor.items.push(craft("tron", "tron"), craft("food", "food"));
        expect(await choose(outfit("水", { mode: "value", value: 3 }), ORIGIN)).toBe(true);
        expect(open.mock.calls[0][0]).toMatchObject({ skillIds: ["food", "search"], purchase: { itemName: "水", acquire: true } });
        expect(open.mock.calls[0][0].purchase).not.toHaveProperty("usage");
        actor.items.push(craft("item", "item"));
        const wait = vi.spyOn(foundry.applications.api.DialogV2, "wait").mockResolvedValueOnce({ picked: "item" }).mockResolvedValueOnce(null);
        expect(await choose(outfit("水", { mode: "value", value: 3 }), ORIGIN)).toBe(true);
        expect(open.mock.calls[1][0].skillIds).toEqual(["item", "search"]);
        // 選ぶのをやめたら判定しない(辞典の画面は開いたまま)
        expect(await choose(outfit("水", { mode: "value", value: 3 }), ORIGIN)).toBe(false);
        expect(open).toHaveBeenCalledTimes(2);
        expect(wait).toHaveBeenCalledTimes(2);
    });
    it("判定の画面で組み合わせに足したときは、選ぶ画面が出ないので、技能の用途から始めることを知らせる", async () => {
        const { open } = setup();
        open.mockRestore();
        game.tnx = {};
        vi.spyOn(Flow, "_activationBlockReason").mockReturnValue(null);
        vi.spyOn(Flow, "_rebuildDialogSkillContext").mockResolvedValue(undefined);
        vi.spyOn(Flow, "_refreshDialog").mockImplementation(() => {});
        const add = async (more = {}) => { info.mockClear(); Flow._context = { type: "skillCheck", actorId: "a", skillIds: ["base"], baseSkillIds: ["base"], dialogAddedSkillIds: [], ...more };
            const added = await Flow.addDialogSkill("search"); Flow._context = null; return [added, info.mock.calls.map(c => c[0])]; };
        expect(await add()).toEqual([true, ["アウトフィットを選んで得るときは、〈search〉の用途から始めてください。"]]);
        expect(await add({ purchase: { acquire: true } })).toEqual([true, []]);
    });
    it("購入ボタンから選べる購入の用途には並ばない", () => {
        const { actor } = setup();
        expect(enumeratePurchaseUsages(actor)).toEqual([]);
    });
});

describe("購入判定ではない", () => {
    it("判定の種類は購入判定にならない(購入判定の達成値への修正は乗らない)", () => {
        expect(checkKindOf({ usageType: "check", purchase: { uuid: "x", acquire: true } })).toBe("");
        expect(checkKindOf({ purchase: { uuid: "x" } })).toBe("purchase");
    });
    it("カードには、購入でなく、得る・作り出すものとして出す", () => {
        expect(purchaseCardInfo({ itemName: "水", acquire: true }, { success: true })).toEqual({ itemName: "水", granted: true, modText: null, acquire: true });
    });
});

describe("対象のいる用途では、対象が手に入れる(〈差し入れ〉「「大分類：フーズ」のアウトフィットを作成し、対象に取得させる」)", () => {
    const S = "tokyo-nova-axleration";
    const water = () => outfit("水", { mode: "value", value: 3 });
    it("選んだ相手を、渡す相手にする。自分だけが対象・対象の無い用途では、自分が手に入れる", async () => {
        const { actor, parent, open } = setup({ filter: "cat.food" });
        Object.assign(parent.system, { targetAbsent: true, cannotTargetSelf: true, actions: [usage({ settingsVersion: 1, target: "other" })] });
        actor.uuid = "Actor.a";
        game.actors = Object.assign([actor, { uuid: "Actor.b", name: "ビル", type: "cast" }, { uuid: "Actor.c", name: "アン", type: "guest" }], { get: id => [actor].find(x => x.id === id) });
        const prompt = vi.spyOn(ListSelectionDialog, "prompt").mockResolvedValue(["Actor.b", "Actor.c"]);
        expect(await choose(water(), ORIGIN)).toBe(true);
        expect(prompt.mock.calls[0][0].options.map(o => o.label)).toEqual(["ビル", "アン"]);
        expect(open.mock.calls[0][0].purchase).toMatchObject({ actorId: "a", acquire: true, recipients: [{ uuid: "Actor.b", name: "ビル" }, { uuid: "Actor.c", name: "アン" }] });
        Object.assign(parent.system, { targetAbsent: false, cannotTargetSelf: false });
        for (const target of ["self", "blank"]) {
            parent.system.actions = [usage({ settingsVersion: 1, target })];
            actor.getActiveTokens = () => [];
            await choose(water(), ORIGIN);
            expect(open.mock.lastCall[0].purchase, target).not.toHaveProperty("recipients");
        }
        // 相手を選ぶのをやめたら、判定しない
        Object.assign(parent.system, { targetAbsent: true });
        prompt.mockResolvedValue(null);
        const calls = open.mock.calls.length;
        await choose(water(), ORIGIN);
        expect(open).toHaveBeenCalledTimes(calls);
    });

    function handing({ gm = false } = {}) {
        const person = (id, name, isOwner) => { const doc = resourceDoc({ id, uuid: `Actor.${id}`, documentName: "Actor", name, isOwner, items: [], testUserPermission: user => user.isGM || isOwner });
            doc.createEmbeddedDocuments = vi.fn(async (_type, [data]) => { const made = { id: `${id}-${doc.items.length}`, ...data }; doc.items.push(made); return [made]; }); return doc; };
        const people = [person("a", "作った人", true), person("b", "ビル", true), person("c", "アン", false)];
        const cc = { actorId: "a", uuid: "Item.水", itemName: "水", acquire: true, recipients: [{ uuid: "Actor.b", name: "ビル" }, { uuid: "Actor.c", name: "アン" }] };
        const message = { id: "m", getFlag: (_s, key) => (key === "checkRecheck" ? { purchase: cc } : undefined) };
        const user = { id: "u", isGM: gm };
        vi.stubGlobal("game", { user, actors: new Map(people.map(p => [p.id, p])), messages: new Map([["m", message]]) });
        vi.stubGlobal("fromUuid", async uuid => (uuid === "Item.水" ? { ...water(), toObject: () => ({ name: "水", system: {} }) } : people.find(p => p.uuid === uuid) ?? null));
        authority.request.mockReset().mockImplementation(async (_kind, data, handler) => { user.isGM = true; try { return await handler(data, { id: "u" }); } finally { user.isGM = gm; } });
        return { cc, people, names: () => people.map(p => p.items.map(i => i.name)) };
    }
    it("成功すると、相手それぞれのシートに入る。作った人には入らない。持ち主でない相手の分は RL に頼む", async () => {
        const { cc, people, names } = handing();
        await resolvePurchaseFromCheck(cc, { success: false }, { messageId: "m" });
        expect(names()).toEqual([[], [], []]);
        await resolvePurchaseFromCheck(cc, { success: true }, { messageId: "m" });
        expect(names()).toEqual([[], ["水"], ["水"]]);
        expect(people[1].items[0].system.isCheckAcquired).toBe(true);
        expect(authority.request.mock.calls.map(c => c.slice(0, 2))).toEqual([["acquiredOutfit", { messageId: "m", uuid: "Actor.c" }]]);
        expect(info).toHaveBeenCalledWith("ビル、アン は「水」を入手した。");
        // 事後の修正などで成功しなおしても、同じカードからはひとり1回だけ
        await resolvePurchaseFromCheck(cc, { success: true }, { messageId: "m" });
        expect(names()).toEqual([[], ["水"], ["水"]]);
    });
    it("RL の代行は、カードの記録にある相手にだけ渡す", async () => {
        const { names } = handing({ gm: true });
        await expect(settleAcquiredOutfit({ messageId: "m", uuid: "Actor.a" })).rejects.toThrow("相手");
        await expect(settleAcquiredOutfit({ messageId: "x", uuid: "Actor.b" })).rejects.toThrow("相手");
        await settleAcquiredOutfit({ messageId: "m", uuid: "Actor.b" });
        expect(names()).toEqual([[], ["水"], []]);
    });
    it("渡せなかった相手は、理由と一緒に知らせる(RL がいない など)。ほかの相手には渡す", async () => {
        const { cc, names } = handing();
        authority.request.mockRejectedValue(new Error("記帳を依頼できるRLが接続していません。"));
        await resolvePurchaseFromCheck(cc, { success: true }, { messageId: "m" });
        expect(names()).toEqual([[], ["水"], []]);
        expect(warn).toHaveBeenCalledWith("「アン」に「水」を渡せませんでした（記帳を依頼できるRLが接続していません。）。");
        expect(info).toHaveBeenCalledWith("ビル は「水」を入手した。");
    });
    it("結果のカードに、渡す相手の名前を出す", () => {
        const cc = { itemName: "水", acquire: true, recipients: [{ uuid: "Actor.b", name: "ビル" }, { uuid: "Actor.c", name: "アン" }] };
        expect(purchaseCardInfo(cc, { success: true })).toEqual({ itemName: "水", granted: true, modText: null, acquire: true, recipients: "ビル、アン" });
        expect(purchaseCardInfo({ itemName: "水", acquire: true }, { success: true })).not.toHaveProperty("recipients");
        expect(S).toBeTruthy();
    });
});
