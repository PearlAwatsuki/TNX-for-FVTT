import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { JSDOM } from "jsdom";
import { resourceDoc } from "../helpers/resource-documents.mjs";

vi.mock("../../scripts/flow/usage-check-context.mjs", async original => ({ ...await original(),
    buildUsageCheckContext: vi.fn(async (actor, item, usage) => ({ actorId: actor.id, type: "skillCheck",
        skillIds: [item.id, ...(usage.skillRefs ?? []).map(r => r.itemId)], sourceItemId: item.id,
        sourceUsageId: usage._id, usageType: usage.type })) }));
vi.mock("../../scripts/session/vehicle-state.mjs", async original => ({ ...await original(),
    ghostCanInteract: () => true, preparedVehicle: () => null }));
let activate, Flow, Sheet;
const { DialogV2 } = foundry.applications.api;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.applications.sheets = { ...foundry.applications.sheets, ItemSheetV2: class {} };
    ({ activateItemCheck: activate } = await import("../../scripts/flow/item-activation.mjs"));
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ TokyoNovaItemSheet: Sheet } = await import("../../scripts/item/tnx-item-sheet.mjs"));
});
beforeEach(() => {
    vi.stubGlobal("game", { system: { id: "tokyo-nova-axleration" }, messages: new Map(), actors: new Map(), packs: new Map() });
    vi.spyOn(Flow, "open").mockResolvedValue(undefined);
    vi.spyOn(ui.notifications, "warn");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); Flow._context = null; });
const use = (id, extra = {}) => ({ _id: id, type: "reaction", name: id, settingsVersion: 1, ...extra });
function fixture(actions = [use("reaction")]) {
    const item = { id: "base", type: "generalSkill", name: "Base", isOwner: true, system: {
        isAction: true, identificationKey: "base", actionQualifications: ["dodge", "parry"], level: 1,
        suits: { spade: true }, actions }, update: vi.fn(async patch => Object.assign(item.system,
            { actionQualifications: patch["system.actionQualifications"] })) };
    const items = [item]; items.get = id => items.find(s => s.id === id); items.has = id => !!items.get(id);
    const actor = { id: "actor", items, system: {}, type: "cast" };
    game.actors.set(actor.id, actor);
    return { actor, item, reaction: { mode: "dodge", confrontation: [{ value: "dodge" }] } };
}

describe("リアクション用途の起動とダイアログ操作", () => {
    it("1件なら自動選択し、攻撃・非表示用途を候補に混ぜない", async () => {
        const { actor, item, reaction } = fixture([use("attack", { type: "physicalAttack" }), use("hidden", { hideFromUsageSelection: true }), use("visible")]);
        const wait = vi.spyOn(DialogV2, "wait");
        await activate(actor, item, { reaction });
        expect(wait).not.toHaveBeenCalled();
        expect(Flow.open).toHaveBeenCalledWith(expect.objectContaining({ sourceUsageId: "visible", reaction }));
    });
    it("複数用途は用途だけを選択し、選んだ手段を変更しない", async () => {
        const { actor, item, reaction } = fixture([use("first"), use("second"), use("check", { type: "check" })]);
        vi.spyOn(DialogV2, "wait").mockImplementationOnce(async config => {
            expect(config.buttons.map(b => b.label)).toEqual(["first", "second", "キャンセル"]);
            return config.buttons[1].callback();
        });
        await activate(actor, item, { reaction });
        expect(Flow.open).toHaveBeenCalledWith(expect.objectContaining({ sourceUsageId: "second", reaction }));
    });
    it.each([false, null])("用途選択を中止(%s)すると起動しない", async cancel => {
        const { actor, item, reaction } = fixture([use("first"), use("second")]);
        vi.spyOn(DialogV2, "wait").mockResolvedValueOnce(cancel);
        await activate(actor, item, { reaction });
        expect(Flow.open).not.toHaveBeenCalled();
    });
    it("直接指定では非表示用途も使用できるが、他種用途は起動しない", async () => {
        const { actor, item, reaction } = fixture([use("hidden", { hideFromUsageSelection: true }), use("attack", { type: "physicalAttack" })]);
        await activate(actor, item, { reaction, usageId: "hidden" });
        expect(Flow.open).toHaveBeenCalledOnce();
        await activate(actor, item, { reaction, usageId: "attack" });
        expect(Flow.open).toHaveBeenCalledOnce();
    });
    it("統合用途でもパリー文脈だけが受け値を取得する", async () => {
        const { actor, item } = fixture();
        actor.system.unarmed = { guard: { mode: "value", value: 4 } };
        await activate(actor, item, { reaction: { mode: "parry", confrontation: [{ value: "parry" }] } });
        expect(Flow.open).toHaveBeenCalledWith(expect.objectContaining({ reaction: expect.objectContaining({ mode: "parry", parryWeapons: expect.any(Array) }) }));
        Flow.open.mockClear();
        await activate(actor, item, { reaction: { mode: "dodge", confrontation: [{ value: "dodge" }] } });
        const ctx = Flow.open.mock.calls[0][0];
        expect(ctx.reaction.mode).toBe("dodge");
        expect(ctx.reaction).not.toHaveProperty("parryWeapons");
    });
    it("組み合わせ追加で実行可能となり、削除すれば実行前に止める", async () => {
        const { actor, item, reaction } = fixture();
        item.system.actionQualifications = ["parry"];
        const grant = { id: "grant", type: "styleSkill", system: { identificationKey: "grant", level: 1, isAction: false,
            actionQualifications: ["dodge"], suits: { spade: true }, comboSkill: [{ value: "skillName", name: "base" }] } };
        actor.items.push(grant);
        const ctx = { actorId: actor.id, sourceItemId: item.id, sourceUsageId: "reaction", skillIds: [item.id], reaction };
        Flow._context = ctx;
        expect(await Flow.executeFromHand("never-consumed")).toBe(false);
        expect(Flow._context).toBe(ctx);
        ctx.skillIds.push(grant.id);
        expect(Flow._reactionBlockReason(ctx)).toBeNull();
        ctx.skillIds.pop();
        expect(await Flow.executeFromDeck()).toBe(false);
    });
    it("固定値リアクションも実参加資格を検証し、不足時は結果を投稿しない", async () => {
        const { actor, item, reaction } = fixture([use("fixed", { fixedResult: 12 })]);
        item.system.actionQualifications = ["parry"];
        actor.items.push({ id: "grant", type: "styleSkill", system: { identificationKey: "grant", level: 1,
            isAction: false, actionQualifications: ["dodge"], suits: { spade: true } } });
        const create = vi.fn();
        vi.stubGlobal("ChatMessage", { create, getSpeaker: () => ({}) });
        await activate(actor, item, { reaction });
        expect(create).not.toHaveBeenCalled();
        expect(ui.notifications.warn).toHaveBeenCalledWith(expect.stringContaining("組み合わせ"));
    });
    it.each([["対象のあるリアクションは、リアクションの結果のカードだけを出す", false, ["attackReaction", "checkResult"]],
        ["対象のない対決へのリアクションは、判定の結果のカードを出す", true, ["checkResult"]]])(
        "固定値リアクション: %s", async (_label, open, cardFlags) => {
            const { actor, item, reaction } = fixture([use("fixed", { fixedResult: 12 })]);
            const target = { uuid: "Actor.t", name: "t", controlValue: 5, state: "pending", reactions: [], selfDecision: null };
            const attack = resourceDoc({ id: "attack", isAuthor: true, flags: { "tokyo-nova-axleration": { attackCheck: { state: open ? "open" : "active", achievement: 14,
                confrontation: [{ value: "dodge" }], ...(open ? { targets: [], openReactions: [] } : { targets: [target] }) } } } });
            game.messages.set("attack", attack);
            game.user = { isGM: true };
            const create = vi.fn(async () => ({ id: "posted" }));
            vi.stubGlobal("ChatMessage", { create, getSpeaker: () => ({}) });
            vi.stubGlobal("fromUuid", async () => actor);
            foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "") };
            await activate(actor, item, { reaction: { ...reaction, attackMessageId: "attack", targetUuid: open ? undefined : "Actor.t", open,
                selectionMode: "dodge", reactorUuid: "Actor.actor", reactorName: "a" } });
            expect(create).toHaveBeenCalledOnce();
            const flags = create.mock.calls[0][0].flags["tokyo-nova-axleration"];
            expect(Object.keys(flags).sort()).toEqual(cardFlags);
            expect(flags.checkResult).toMatchObject({ actorId: "actor", result: { achievement: 12, fixed: true } });
            const f = attack.getFlag("tokyo-nova-axleration", "attackCheck");
            expect((open ? f.openReactions : f.targets[0].reactions).map(r => r.achievement)).toEqual([12]);
        });
    it("旧リアクションカードのAE照合は能動側カードの分類を参照する", () => {
        const { actor, item } = fixture();
        game.messages.set("attack", { getFlag: () => ({ usageType: "mentalAttack", category: "mental",
            confrontation: [{ value: "mentalReaction" }, { value: "socialReaction" }] }) });
        const ctx = { type: "skillCheck", skillIds: [item.id], usageType: "reaction",
            reaction: { mode: "reaction", attackMessageId: "attack" } };
        expect(Flow._checkCriteria(actor, ctx, "reason").reactionCheckTypes).toEqual(["reaction", "mentalReaction"]);
        expect(ctx.reaction).not.toHaveProperty("activeUsageType");
        ctx.reaction.mode = "parry";
        expect(Flow._checkCriteria(actor, ctx, "reason").reactionCheckTypes).toEqual(["reaction", "mentalReaction", "parry"]);
    });
    // 設定タブの行動資格: その場のチェック。変更のたびに全チェックを配列で保存する
    const qualificationSheet = (item, { edit = true, checked = ["dodge", "parry"] } = {}) => {
        const keys = ["dodge", "parry", "mentalReaction", "socialReaction", "moveBlockReaction", "escapeBlockReaction"];
        const dom = new JSDOM(keys.map(k =>
            `<input type="checkbox" data-action-qualification="${k}"${checked.includes(k) ? " checked" : ""}>`).join(""));
        const sheet = Object.assign(Object.create(Sheet.prototype), { item, _isEditMode: edit });
        Object.defineProperty(sheet, "element", { value: dom.window.document.body });
        const inputs = [...dom.window.document.querySelectorAll("input")];
        const change = input => ({ currentTarget: input, stopPropagation: vi.fn() });
        return { sheet, inputs, change, dom };
    };
    it("共通の資格編集UIはチェックを保持し、空選択を保存できる", async () => {
        const { item } = fixture();
        const { sheet, inputs, change, dom } = qualificationSheet(item);
        inputs[2].checked = true;
        await sheet._onActionQualificationChange(change(inputs[2]));
        expect(item.update).toHaveBeenLastCalledWith({ "system.actionQualifications": ["dodge", "parry", "mentalReaction"] });
        for (const input of inputs) input.checked = false;
        const event = change(inputs[0]);
        await sheet._onActionQualificationChange(event);
        expect(item.update).toHaveBeenLastCalledWith({ "system.actionQualifications": [] });
        // チェックは name を持たないので、フォームの自動送信へ伝播させない
        expect(event.stopPropagation).toHaveBeenCalled();
        dom.window.close();
    });
    it("閲覧モードの資格の変更は保存しない", async () => {
        const { item } = fixture();
        const { sheet, inputs, change, dom } = qualificationSheet(item, { edit: false });
        inputs[0].checked = false;
        await sheet._onActionQualificationChange(change(inputs[0]));
        expect(item.update).not.toHaveBeenCalled();
        dom.window.close();
    });
});
