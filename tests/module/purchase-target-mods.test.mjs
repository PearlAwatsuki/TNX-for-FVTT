/** 購入判定の目標値への修正(大盛り＝フーズを購入する判定の目標値＋5)は、いつでも入手できるか・カードを出さずに買えるかにも働く */
import { beforeAll, afterEach, describe, it, expect, vi } from "vitest";
import { resourceDoc } from "../helpers/resource-documents.mjs";
import { decidePurchasePath } from "../../scripts/rules/purchase.mjs";

const S = "tokyo-nova-axleration";
let startPurchaseFromBrowser, startPurchaseWithUsage, Flow;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.applications.sheets = { ...foundry.applications.sheets, ItemSheetV2: class {} };
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ startPurchaseFromBrowser, startPurchaseWithUsage } = await import("../../scripts/flow/purchase-flow.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); foundry.applications.handlebars = undefined; });

const nextCheck = (id, name, key, value) => { const data = { _id: id, name, transfer: false, disabled: false, flags: { [S]: { tnxDuration: "nextCheck" } }, changes: [{ key, value, type: "add" }] };
    return { ...data, id, active: true, toObject: () => structuredClone(data) }; };
const large = () => nextCheck("large", "大盛り", "system.check.targetValue[kind.purchase==1;purchase.cat.food==1]", 5);
const plusOne = () => nextCheck("plus", "次の判定＋1", "system.check.all", 1);

function setup({ mundane = 5, bounty = 0, effects = [large(), plusOne()] } = {}) {
    const usage = { _id: "u", type: "purchase", name: "購入", executionForm: "check", effects: [], consumeTargets: [], checkBonuses: [], damageBonuses: [], weaponRefs: [], baseSkillRef: { itemId: "stature" }, skillRefs: [] };
    const stature = { id: "stature", type: "generalSkill", name: "信用", effects: [], flags: {}, getFlag: () => undefined,
        system: { identificationKey: "stature", actions: [usage], suits: { spade: true, club: true, heart: true, diamond: true }, level: 1 } };
    const map = Object.assign(new Map(effects.map(e => [e.id, e])), {}); map[Symbol.iterator] = map.values.bind(map);
    const actor = resourceDoc({ id: "a", uuid: "Actor.a", documentName: "Actor", type: "cast", name: "A", isOwner: true, statuses: new Set(), effects: map, getRollData: () => ({}),
        items: Object.assign([stature], { get: id => (id === "stature" ? stature : undefined) }), system: { actions: [], mundane: { total: mundane }, bountyBase: bounty, bounty: 0 } });
    stature.actor = actor;
    actor.deleteEmbeddedDocuments = vi.fn(async (_type, ids) => { for (const id of ids) map.delete(id); });
    actor.createEmbeddedDocuments = vi.fn(async (_type, [data]) => [data]);
    const user = { id: "gm", isGM: true, character: actor, targets: new Set() };
    vi.stubGlobal("game", { system: { id: S }, actors: new Map([["a", actor]]), user, users: { activeGM: user }, messages: new Map(), settings: { get: () => ({ actStarted: true }) }, tnx: {} });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ChatMessage", { create: vi.fn(), getSpeaker: () => ({}) });
    const render = vi.fn().mockResolvedValue("card");
    foundry.applications.handlebars = { renderTemplate: render };
    const D = foundry.applications.api.DialogV2;
    return { actor, render, left: () => [...map.values()].map(e => e.id), open: vi.spyOn(Flow, "open").mockResolvedValue(undefined),
        confirm: vi.spyOn(D, "confirm").mockResolvedValue(true), wait: vi.spyOn(D, "wait").mockResolvedValue(null), pay: vi.spyOn(Flow, "_promptBountyUsage").mockResolvedValue(bounty) };
}
const buy = (name, value, minorCategory, start = startPurchaseFromBrowser, origin) => {
    const system = { buy: { mode: "value", value }, majorCategory: "item", minorCategory, additionalCategories: [] };
    vi.stubGlobal("fromUuid", async () => ({ name, type: "general", uuid: `Item.${name}`, system, toObject: () => ({ name, system: structuredClone(system) }) }));
    return start(`Item.${name}`, origin);
};
const ORIGIN = { actorId: "a", itemId: "stature", usageId: "u" };

describe("decidePurchasePath(): 目標値への修正", () => {
    it("修正した目標値を外界と比べる。目標値は0より小さくならない", () => {
        const value = v => ({ mode: "value", value: v });
        expect(decidePurchasePath(value(3), 5, 5)).toEqual({ path: "check", targetValue: 8 });
        expect(decidePurchasePath(value(3), 8, 5)).toEqual({ path: "always", targetValue: 8 });
        expect(decidePurchasePath(value(3), 5, -9)).toEqual({ path: "always", targetValue: 0 });
        expect(decidePurchasePath({ mode: "none" }, 5, 5)).toEqual({ path: "unavailable", reason: "none" });
    });
});

describe("大盛りを使ってフーズを買う", () => {
    it("目標値が外界を超えたら、判定しないと手に入らない。カードで判定するときは、元の購入値を渡す(修正は判定の画面が足す)", async () => {
        const { confirm, wait, open, left } = setup();
        wait.mockResolvedValue({ kind: "check", index: 0 });
        await buy("水", 3, "food");
        expect(confirm).not.toHaveBeenCalled();
        expect(wait.mock.calls[0][0].content).toContain("<strong>8</strong>（購入値 3、大盛り +5）");
        expect(open.mock.calls[0][0]).toMatchObject({ targetValue: 3, purchase: { itemName: "水" } });
        expect(left()).toEqual(["large", "plus"]); // 消すのは判定のとき
    });
    it("カードを出さずに買うときも、修正した目標値と比べる。使った大盛りだけがここで消える", async () => {
        for (const [bounty, success] of [[2, false], [3, true]]) {
            const { actor, wait, render, left } = setup({ bounty });
            wait.mockResolvedValue({ kind: "noCard" });
            await buy("水", 3, "food");
            expect(render.mock.lastCall[1]).toMatchObject({ mode: "noCard", buyValue: 3, targetValue: 8, targetMods: [{ name: "大盛り", value: 5 }], bountySpent: bounty, success });
            expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(success ? 1 : 0);
            expect(left()).toEqual(["plus"]);
        }
    });
    it("購入の方法を選ぶ画面を開いたあとに使った大盛りも、カードを出さずに買うときに働く", async () => {
        const { actor, wait, render } = setup({ mundane: 2, effects: [] });
        wait.mockImplementation(async () => { actor.effects.set("large", large()); return { kind: "noCard" }; });
        await buy("水", 3, "food");
        expect(render.mock.lastCall[1]).toMatchObject({ targetValue: 8, success: false });
    });
    it("修正しても外界以下なら、いつでも入手できる。大盛りは、入手したときに消える", async () => {
        const { confirm, render, left } = setup({ mundane: 8 });
        confirm.mockResolvedValueOnce(false);
        await buy("水", 3, "food");
        expect(left()).toEqual(["large", "plus"]); // やめたら残る
        await buy("水", 3, "food");
        expect(confirm.mock.lastCall[0].content).toContain("目標値 8（購入値 3、大盛り +5）は外界（8）以下");
        expect(render.mock.lastCall[1]).toMatchObject({ mode: "always", buyValue: 3, targetValue: 8 });
        expect(left()).toEqual(["plus"]);
    });
    it("いつでも入手できるかの確認を開いている間に使った大盛りも働く。目標値が外界を超えたら、判定に進む", async () => {
        const use = actor => async () => { actor.effects.set("large", large()); return true; };
        const a = setup({ effects: [] });
        a.confirm.mockImplementation(use(a.actor));
        await buy("水", 3, "food");
        expect(a.wait.mock.calls[0][0].content).toContain("<strong>8</strong>");
        const b = setup({ effects: [] });
        b.confirm.mockImplementation(use(b.actor));
        expect(await buy("水", 3, "food", startPurchaseWithUsage, ORIGIN)).toBe(true);
        expect(b.open).toHaveBeenCalledTimes(1);
        for (const { actor, left } of [a, b]) { expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled(); expect(left()).toEqual(["large"]); }
    });
    it("技能の用途から始めた購入も同じ", async () => {
        const { confirm, open } = setup();
        expect(await buy("水", 3, "food", startPurchaseWithUsage, ORIGIN)).toBe(true);
        expect(confirm).not.toHaveBeenCalled();
        expect(open.mock.calls[0][0]).toMatchObject({ targetValue: 3 });
    });
    it("フーズでないものを買うときは働かず、残る。画面の文も今までどおり", async () => {
        const { confirm, left } = setup();
        await buy("工具", 3, "tool");
        expect(confirm.mock.lastCall[0].content).toContain("購入値 3 は外界（5）以下のため、いつでも入手できます。");
        expect(left()).toEqual(["large", "plus"]);
    });
});
