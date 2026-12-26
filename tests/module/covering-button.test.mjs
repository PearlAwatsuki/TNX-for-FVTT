/**
 * カバーリングを攻撃のカードのボタンから起動する。
 * 「カバーリング」はダメージカードを出す前なら常に出し、誰でも押せる。押した人が操作しているキャラクターの
 * カバーリング用途で、カバーされていない全対象(そのキャラクター自身を除く)から選んだ対象をカバーする。
 * 命中かどうかは問わない。アイテムからカバーリング用途を使ったときは、ボタンから使うよう知らせる。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

let Attack, Activation, Socket, ChoiceButtonDialog;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    Activation = await import("../../scripts/flow/item-activation.mjs");
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
    ({ ChoiceButtonDialog } = await import("../../scripts/ui/tnx-dialog.mjs"));
});
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const player = { id: "pl", isGM: false };
const categories = selected => Object.fromEntries(["physical", "mental", "social"].map(key => [key, selected.includes(key)]));
function table({ actors = [], messages = [], identity = null } = {}) {
    const docs = [...actors, ...(identity && !actors.includes(identity) ? [identity] : [])];
    const byUuid = uuid => docs.find(a => a.uuid === uuid) ?? null;
    vi.stubGlobal("game", { user: { ...player, character: identity, targets: new Set() }, users: { activeGM: null },
        actors: Object.assign(new Map(docs.map(a => [a.id, a])), { find: fn => docs.find(fn) }),
        messages: Object.assign(new Map(messages.map(m => [m.id, m])), { filter: fn => messages.filter(fn) }),
        system: { id: SYSTEM_ID }, tnx: {} });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }, chat: {} });
    vi.stubGlobal("fromUuid", async uuid => byUuid(uuid));
    vi.stubGlobal("fromUuidSync", uuid => byUuid(uuid));
    return { patch: vi.spyOn(Socket, "applyMessagePatch").mockResolvedValue(true) };
}
/** カバーリング用途を持つ技能「盾」 */
function shield(over = {}) {
    return { id: "k", name: "盾", type: "generalSkill",
        system: { identificationKey: "shield", suits: { spade: true }, actions: [{ _id: "u", settingsVersion: 1, type: "covering", skillRefs: [] }], ...over } };
}
function actorDoc(id, { items = [], ...data } = {}) {
    return resourceDoc({ id, uuid: `Actor.${id}`, name: id, documentName: "Actor", type: "cast", isOwner: true,
        system: { actions: [] }, items: Object.assign([...items], { get: key => items.find(i => i.id === key) ?? null, contents: items }),
        effects: [], statuses: new Set(), testUserPermission: () => true, ...data });
}
const target = (uuid, state, over = {}) => ({ uuid, name: uuid.replace("Actor.", ""), state, reactions: [], selfDecision: null, ...over });
const attackCard = (over = {}) => ({ isAttack: true, state: "active", achievement: 12, category: "physical", damageRolled: false,
    confrontation: [{ value: "dodge" }], targets: [target("Actor.b", "hit")], ...over });
const messageOf = f => ({ id: "atk", content: "", getFlag: (_s, key) => (key === "attackCheck" ? f : undefined) });
function render(message) {
    const d = new JSDOM('<div class="tnx-attack-status"></div>');
    vi.stubGlobal("document", d.window.document);
    Attack.renderAttackCard(message, document.body);
    return d;
}
const buttons = () => [...document.querySelectorAll("button")].map(b => b.textContent.trim());

describe("攻撃のカードの「カバーリング」", () => {
    it.each(["hit", "miss", "pending"])("対象が %s でも出す", state => {
        table({});
        const d = render(messageOf(attackCard({ targets: [target("Actor.b", state)] })));
        try { expect(buttons()).toContain("カバーリング"); } finally { d.window.close(); }
    });

    it("対象が無くても出す", () => {
        table({});
        const d = render(messageOf(attackCard({ state: "open", targets: [], openReactions: [] })));
        try { expect(buttons()).toContain("カバーリング"); } finally { d.window.close(); }
    });

    it("ダメージカードを出した後は出さない", () => {
        table({});
        const d = render(messageOf(attackCard({ damageRolled: true })));
        try { expect(buttons()).not.toContain("カバーリング"); } finally { d.window.close(); }
    });

    it("攻撃でない対決判定には出さない", () => {
        table({});
        const d = render(messageOf(attackCard({ isAttack: false })));
        try { expect(buttons()).not.toContain("カバーリング"); } finally { d.window.close(); }
    });

    it("選べる対象に、押した人のキャラクター自身とカバーされた対象は入らない。選んだ対象でカバーの判定を始める", async () => {
        const item = shield();
        const me = actorDoc("me", { items: [item] });
        const message = messageOf(attackCard({ targets: [target("Actor.me", "hit"), target("Actor.c", "hit", { coveredBy: { uuid: "Actor.x", name: "x" } }),
            target("Actor.b", "hit")] }));
        table({ messages: [message], identity: me });
        const pick = vi.spyOn(ChoiceButtonDialog, "prompt").mockImplementation(async ({ groups }) => groups[0].options[0].value);
        const activate = vi.spyOn(Activation, "activateItemCheck").mockResolvedValue(true);
        await Attack.handleCoverButtonClick(message);
        expect(pick.mock.calls[0][0].groups[0].options.map(o => o.body)).toEqual(["b"]);
        expect(activate).toHaveBeenCalledWith(me, item, { covering: { attackMessageId: "atk", targetUuid: "Actor.b", usageId: "u" } });
    });

    it("カバーリング用途が無ければ知らせる", async () => {
        const me = actorDoc("me");
        const message = messageOf(attackCard());
        table({ messages: [message], identity: me });
        await Attack.handleCoverButtonClick(message);
        expect(ui.notifications.warn).toHaveBeenCalledWith("カバーに使える技能がありません。");
    });

    it("カバーはリアクションの解決の後に行うので、回避した対象とリアクション待ちの対象は選べない", async () => {
        const item = shield();
        const me = actorDoc("me", { items: [item] });
        const message = messageOf(attackCard({ targets: [target("Actor.d", "miss"), target("Actor.e", "pending"), target("Actor.b", "hit")] }));
        table({ messages: [message], identity: me });
        const pick = vi.spyOn(ChoiceButtonDialog, "prompt").mockImplementation(async ({ groups }) => groups[0].options[0].value);
        vi.spyOn(Activation, "activateItemCheck").mockResolvedValue(true);
        await Attack.handleCoverButtonClick(message);
        expect(pick.mock.calls[0][0].groups[0].options.map(o => o.body)).toEqual(["b"]);
    });

    it("選べる対象が無ければ知らせる", async () => {
        const me = actorDoc("me", { items: [shield()] });
        const message = messageOf(attackCard({ targets: [target("Actor.me", "hit")] }));
        table({ messages: [message], identity: me });
        await Attack.handleCoverButtonClick(message);
        expect(ui.notifications.warn).toHaveBeenCalledWith("カバーできる対象がありません。");
    });

    it("カバーできる系統に合わない攻撃は、カバーしないで知らせる", async () => {
        const me = actorDoc("me", { items: [shield({ coverCategories: categories(["mental"]) })] });
        const message = messageOf(attackCard());
        table({ messages: [message], identity: me });
        const activate = vi.spyOn(Activation, "activateItemCheck").mockResolvedValue(true);
        await Attack.handleCoverButtonClick(message);
        expect(ui.notifications.warn).toHaveBeenCalledWith("「盾」では物理攻撃をカバーできません。");
        expect(activate).not.toHaveBeenCalled();
    });
});

describe("カバーの判定の完了", () => {
    it("命中した対象をカバーする", async () => {
        const coverer = actorDoc("me");
        const f = attackCard({ targets: [target("Actor.b", "hit")] });
        const message = resourceDoc({ id: "atk", isAuthor: true, flags: { [SYSTEM_ID]: { attackCheck: f } } });
        const { patch } = table({ messages: [message] });
        await Attack.completeCoveringFromCheck({ attackMessageId: "atk", targetUuid: "Actor.b" }, { success: true }, { coverer });
        expect(patch).toHaveBeenCalled();
        expect(patch.mock.calls[0][1].targets[0].coveredBy).toEqual({ uuid: "Actor.me", name: "me" });
    });
    it("判定の間に対象の並びが変わっても、選んだ人をカバーする。対象から外されていれば、カバーしない", async () => {
        const coverer = actorDoc("me");
        const complete = async targets => {
            const message = resourceDoc({ id: "atk", isAuthor: true, flags: { [SYSTEM_ID]: { attackCheck: attackCard({ targets }) } } });
            const { patch } = table({ messages: [message] });
            await Attack.completeCoveringFromCheck({ attackMessageId: "atk", targetUuid: "Actor.b" }, { success: true }, { coverer });
            return patch.mock.calls[0]?.[1].targets.map(t => t.coveredBy?.uuid ?? null) ?? null;
        };
        expect(await complete([target("Actor.c", "hit"), target("Actor.b", "hit")])).toEqual([null, "Actor.me"]);
        vi.restoreAllMocks();
        expect(await complete([target("Actor.c", "hit")])).toBeNull();
        expect(ui.notifications.warn).toHaveBeenCalledWith("この対象はカバーできません。");
    });
    it("判定の間に対象が命中でなくなっていれば、カバーしない", async () => {
        const coverer = actorDoc("me");
        const f = attackCard({ targets: [target("Actor.b", "miss")] });
        const message = resourceDoc({ id: "atk", isAuthor: true, flags: { [SYSTEM_ID]: { attackCheck: f } } });
        const { patch } = table({ messages: [message] });
        await Attack.completeCoveringFromCheck({ attackMessageId: "atk", targetUuid: "Actor.b" }, { success: true }, { coverer });
        expect(patch).not.toHaveBeenCalled();
        expect(ui.notifications.warn).toHaveBeenCalledWith("この対象はカバーできません。");
    });
});
