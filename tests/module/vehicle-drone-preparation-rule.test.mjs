import { afterEach, describe, expect, it, vi } from "vitest";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { mustUnprepareForDroneAppearance, normalizeGhostOutfitPreparation, registerVehicleHooks } from "../../scripts/session/vehicle-state.mjs";
afterEach(() => { vi.unstubAllGlobals(); });
const item = (id, type, system = {}) => ({ id, type, system: { isPrepared: true, ...system } });
describe("ドローン登場時の準備制限", () => {
    it("搭載兵器は維持し、通常武器・生身武器・防具は解除対象にする", () => {
        expect(mustUnprepareForDroneAppearance(item("mounted", "weapon", { minorCategory: "mounted" }))).toBe(false);
        expect(mustUnprepareForDroneAppearance(item("weapon", "weapon", { minorCategory: "melee" }))).toBe(true);
        expect(mustUnprepareForDroneAppearance(item("flesh", "general", { isFleshChange: true }))).toBe(true);
        expect(mustUnprepareForDroneAppearance(item("cyborg", "cyborg", { minorCategory: "fullCyborg" }))).toBe(true);
        expect(mustUnprepareForDroneAppearance(item("armor", "armor"))).toBe(true);
    });
    it("武器と防具以外のアウトフィットは維持する", () => {
        expect(mustUnprepareForDroneAppearance(item("tap", "tap"))).toBe(false);
        expect(mustUnprepareForDroneAppearance(item("software", "general", { minorCategory: "software" }))).toBe(false);
        expect(mustUnprepareForDroneAppearance(item("cyber", "general", { majorCategory: "cyberware" }))).toBe(false);
        expect(mustUnprepareForDroneAppearance(item("psycho", "general", { minorCategory: "psychoApp" }))).toBe(false);
    });
    it("正規化では禁止対象だけを一括解除する", async () => {
        const rows = [
            item("drone", "vehicle", { minorCategory: "drone" }),
            item("mounted", "weapon", { minorCategory: "mounted" }),
            item("weapon", "weapon", { minorCategory: "melee" }),
            item("flesh", "general", { isFleshChange: true }),
            item("armor", "armor"),
            item("tap", "tap"),
        ];
        const actor = { items: rows, updateEmbeddedDocuments: vi.fn(async () => []) };
        const invalid = await normalizeGhostOutfitPreparation(actor, rows[0]);
        expect(invalid.map(i => i.id)).toEqual(["weapon", "flesh", "armor"]);
    });
    it("「ゴーストでも準備可能」のものは解除しない(ラグウェアー・ヒューマンドローンの武器と防具・レディバードの片手持ち)", async () => {
        const kept = { ghostPreparableTotal: true };
        expect(mustUnprepareForDroneAppearance(item("weapon", "weapon", { minorCategory: "melee", ...kept }))).toBe(false);
        expect(mustUnprepareForDroneAppearance(item("armor", "armor", kept))).toBe(false);
        const actor = { items: [item("rag", "armor", kept), item("armor", "armor")], updateEmbeddedDocuments: vi.fn(async () => []) };
        expect((await normalizeGhostOutfitPreparation(actor, null)).map(i => i.id)).toEqual(["armor"]);
    });
    it("登場したときに解除したら、何を外したかを知らせる", async () => {
        const warn = vi.fn();
        vi.stubGlobal("ui", { notifications: { warn } });
        const named = (id, type, name) => ({ ...item(id, type), name });
        const actor = { items: [named("a", "armor", "アーマー"), named("w", "weapon", "拳銃"), named("t", "tap", "タップ")], updateEmbeddedDocuments: vi.fn(async () => []) };
        await normalizeGhostOutfitPreparation(actor, item("drone", "vehicle"));
        expect(warn.mock.calls).toEqual([["ドローンで登場しているため、「アーマー」「拳銃」の準備を外しました。"]]);
        warn.mockClear();
        await normalizeGhostOutfitPreparation(actor, null);
        expect(warn.mock.calls).toEqual([["ゴーストで登場しているため、「アーマー」の準備を外しました。"]]);
    });
    it("登場しているあいだに準備しようとしたら、準備した人に理由を知らせる", () => {
        const handlers = {};
        const warn = vi.fn();
        vi.stubGlobal("Hooks", { on: (name, fn) => { (handlers[name] ??= []).push(fn); } });
        vi.stubGlobal("ui", { notifications: { warn } });
        vi.stubGlobal("foundry", { ...globalThis.foundry, applications: { instances: new Map() } });
        vi.stubGlobal("canvas", { tokens: { placeables: [] } });
        const user = { id: "me" };
        vi.stubGlobal("game", { user, users: { activeGM: { id: "gm" } }, actors: { contents: [] } });
        registerVehicleHooks();
        const drone = item("drone", "vehicle", { minorCategory: "drone", isCarrying: true });
        const actor = { system: { isGhost: true }, items: [drone], getFlag: (s, k) => s === SYSTEM_ID && k === "appearing" };
        const prepare = (target, by) => handlers.updateItem.forEach(fn => fn(Object.assign(target, { actor, update: vi.fn() }), { system: { isPrepared: true } }, {}, by));
        const armor = { ...item("armor", "armor"), name: "アーマー" };
        prepare(armor, "me");
        expect(warn.mock.calls).toEqual([["ドローンで登場しているため、「アーマー」は準備できません。"]]);
        expect(armor.update).not.toHaveBeenCalled(); // 外すのは RL 側
        prepare(armor, "other");
        prepare({ ...item("tap", "tap"), name: "タップ" }, "me");
        expect(warn).toHaveBeenCalledTimes(1);
    });
});
