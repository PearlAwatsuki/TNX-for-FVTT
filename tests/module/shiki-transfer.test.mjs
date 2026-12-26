import { beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import { SYSTEM_ID } from "../../scripts/constants.mjs";

// 深化しているときの効果がほかのアウトフィットへ移るとき、深化の選択を変えたら、その場で移し直す
const hooks = new Map();
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    const { registerItemTransferHooks } = await import("../../scripts/core/item-transfer.mjs");
    vi.stubGlobal("Hooks", { on(name, fn) { hooks.set(name, [...(hooks.get(name) ?? []), fn]); } });
    registerItemTransferHooks();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function setup({ selected }) {
    vi.stubGlobal("game", { user: { id: "u" }, combats: [] });
    const shiki = { id: "s", type: "weapon", name: "式神装備", documentName: "Item",
        system: { isShiki: true, shikiSelected: selected, parentItemId: "host", isPrepared: true, identificationKey: "shiki_test" }, effects: [] };
    const host = { id: "host", type: "weapon", name: "準備先", documentName: "Item", system: { isPrepared: true }, effects: [],
        async createEmbeddedDocuments(_type, [data]) { this.effects.push({ ...data, id: "copy" }); },
        async deleteEmbeddedDocuments(_type, ids) { this.effects = this.effects.filter(e => !ids.includes(e.id)); } };
    host.effects.get = () => undefined;
    const skill = { id: "k", type: "styleSkill", name: "覚醒深化", documentName: "Item", system: { level: 1 }, effects: [
        { id: "l", uuid: "Actor.a.Item.k.ActiveEffect.l", name: "覚醒深化", disabled: false, active: true, changes: [{ key: "system.shiki.limit", value: "0" }], flags: {} }] };
    const items = [shiki, host, skill];
    const actor = { id: "a", uuid: "Actor.a", type: "cast", documentName: "Actor", effects: [], system: {}, async update() {},
        items: Object.assign(items, { get: id => items.find(i => i.id === id) }) };
    for (const i of items) { i.actor = actor; i.parent = actor; }
    shiki.effects = [{ id: "e", uuid: "Actor.a.Item.s.ActiveEffect.e", name: "深化（準備先）", type: "enchantment", disabled: false, parent: shiki,
        changes: [{ key: "system.attack.value", value: "3", type: "add" }], flags: { [SYSTEM_ID]: { deepening: true, applyToParent: true } } }];
    const update = async changed => { for (const fn of hooks.get("updateItem") ?? []) await fn(shiki, { system: changed }, {}, "u"); };
    return { shiki, host, update };
}

describe("深化しているときの効果の移し替え", () => {
    it("深化を選んだら移し、選択を外したら消す", async () => {
        const { shiki, host, update } = setup({ selected: true });
        await update({ shikiSelected: true });
        expect(host.effects.map(e => e.name)).toEqual(["深化（準備先）"]);
        shiki.system.shikiSelected = false;
        await update({ shikiSelected: false });
        expect(host.effects).toHaveLength(0);
    });
    it("深化していなければ、準備し直しても移さない", async () => {
        const { host, update } = setup({ selected: false });
        await update({ isPrepared: true });
        expect(host.effects).toHaveLength(0);
    });
});
