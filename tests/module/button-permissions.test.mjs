/**
 * ボタンの使える人を「RL だけ」「誰でも」の2種にそろえる。
 * RL 専用のもの以外は全員が押せる。キャラクターの持ち主かどうかでは制限しない。
 * 押した人が書き換えられない記録(カード・アクター)への書き込みは RL へ依頼する。
 * 資源を使う操作の支払い元は、押した人が操作しているキャラクター(resolveUserIdentityActor)。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

vi.mock("../../scripts/core/next-check-expiry.mjs", () => ({
    expireNextCheckEffects: vi.fn(async () => {}), expireResolvedAttackEffects: vi.fn(async () => {}),
    attackResolutionComplete: () => false, registerNextCheckExpiryHooks: () => {},
}));
vi.mock("../../scripts/core/authority-request.mjs", async importOriginal => ({
    ...await importOriginal(), requestAuthority: vi.fn(async () => true),
}));

let Damage, Attack, Miracle, Bounty, Flow, Socket, Authority, Expiry, AmountInputDialog;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    Damage = await import("../../scripts/flow/damage-flow.mjs");
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    Miracle = await import("../../scripts/flow/miracle-flow.mjs");
    Bounty = await import("../../scripts/flow/bounty-grant.mjs");
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
    Authority = await import("../../scripts/core/authority-request.mjs");
    Expiry = await import("../../scripts/core/next-check-expiry.mjs");
    ({ AmountInputDialog } = await import("../../scripts/ui/tnx-dialog.mjs"));
});
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const player = { id: "pl", isGM: false };
const gm = { id: "gm", isGM: true };

/** 持ち主でない PL の卓。actors=アクター、identity=押した人が操作しているキャラクター。 */
function table({ user = player, actors = [], messages = [], identity = null, controlled = [] } = {}) {
    const docs = [...actors, ...(identity && !actors.includes(identity) ? [identity] : [])];
    const byUuid = uuid => docs.find(a => a.uuid === uuid) ?? null;
    vi.stubGlobal("game", { user: { ...user, character: identity }, users: { activeGM: gm },
        actors: Object.assign(new Map(docs.map(a => [a.id, a])), { find: fn => docs.find(fn) }),
        messages: new Map(messages.map(m => [m.id, m])), system: { id: SYSTEM_ID }, tnx: {} });
    vi.stubGlobal("canvas", { tokens: { controlled } });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }, chat: {} });
    vi.stubGlobal("fromUuid", async uuid => byUuid(uuid));
    vi.stubGlobal("fromUuidSync", uuid => byUuid(uuid));
    return { patch: vi.spyOn(Socket, "applyMessagePatch").mockResolvedValue(true) };
}
function actorDoc(id, data = {}) {
    return resourceDoc({ id, uuid: `Actor.${id}`, name: id, documentName: "Actor", type: "cast", isOwner: false,
        system: { bountyBase: 3, bounty: 0, heads: { value: 5 }, actions: [] },
        items: Object.assign([], { get: () => null, contents: [] }), effects: [], statuses: new Set(),
        testUserPermission: u => u.isGM, ...data });
}
function dom() {
    const d = new JSDOM('<div class="tnx-damage-ledger"></div><div class="tnx-damage-status"></div>');
    vi.stubGlobal("document", d.window.document);
    return d;
}
const buttons = () => [...document.querySelectorAll("button")].map(b => b.textContent.trim());

describe("ダメージカードを出す・カードを追加で出す", () => {
    it("攻撃者を持たない PL でも、攻撃カードからダメージのダイアログを開ける", async () => {
        const attacker = actorDoc("atk");
        table({ actors: [attacker] });
        const wait = vi.fn(async () => false);
        foundry.applications.api.DialogV2 = { wait };
        foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "") };
        await Damage.openDamageRollDialog({ id: "atkmsg", getFlag: () => ({ attackerUuid: "Actor.atk", category: "social", targets: [] }) });
        expect(ui.notifications.warn).not.toHaveBeenCalled();
        expect(wait).toHaveBeenCalled();
    });

    it("持ち主でない PL が出したときは、攻撃者の一回性の効果を手元で消さない(RL 側の処理に任せる)", async () => {
        const attacker = actorDoc("atk");
        table({ actors: [attacker] });
        vi.stubGlobal("ChatMessage", { create: vi.fn(), getSpeaker: () => ({}) });
        foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "") };
        const attackMessage = { id: "atkmsg", content: "", getFlag: () => undefined };
        const ctx = { attackMessage, f: { attackerUuid: "Actor.atk", nextCheckExpiry: { actorUuid: "Actor.atk", entries: [{}] } },
            attacker, category: "physical", attackPower: 0, damageBonusRows: [], damageTargets: [], hitTargets: [] };
        await Damage.finalizeDamageRoll(ctx, { manualMod: 0 }, { name: "カード", suit: "spade", value: 5 });
        expect(ChatMessage.create).toHaveBeenCalled();
        expect(Expiry.expireNextCheckEffects).not.toHaveBeenCalled();
    });

    it("ダメージカードには、攻撃者も対象も持たない PL にも「カードを追加で出す」と「ダメージ適用」を出す", () => {
        table({ actors: [actorDoc("atk"), actorDoc("b")] });
        const d = dom();
        try {
            Damage.renderDamageCard({ id: "damage", getFlag: () => ({ category: "mental", attackerUuid: "Actor.atk",
                cards: [{ name: "カード", value: 8 }], targets: [{ uuid: "Actor.b", name: "b" }] }) }, document.body);
            expect(buttons()).toEqual(expect.arrayContaining(["カードを追加で出す", "ダメージ適用"]));
        } finally { d.window.close(); }
    });
});

describe("ダメージ適用", () => {
    const roll = () => ({ category: "mental", attackerUuid: "Actor.atk", cards: [{ name: "カード", value: 8 }],
        targets: [{ uuid: "Actor.b", name: "b" }] });

    it("持っていない対象の行は、RL へ適用を依頼する", async () => {
        const target = actorDoc("b");
        const f = roll();
        const message = { id: "damage", getFlag: () => f };
        table({ actors: [actorDoc("atk"), target], messages: [message] });
        foundry.applications.api.DialogV2 = { wait: vi.fn(async () => [{ manual: 0 }]) };
        const d = dom();
        try {
            Damage.renderDamageCard(message, document.body);
            [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "ダメージ適用").click();
            await vi.waitFor(() => expect(Authority.requestAuthority).toHaveBeenCalled());
        } finally { d.window.close(); }
        const [kind, data] = Authority.requestAuthority.mock.calls[0];
        expect(kind).toBe("damageApply");
        expect(data).toMatchObject({ messageId: "damage", index: 0, input: expect.objectContaining({ name: "b", final: 8 }) });
        expect(target.update).not.toHaveBeenCalled();
    });

    it("ダメージの代わりに状態を与えることを選べる(〈点穴〉。20点以上のときだけ選択に出る)", async () => {
        const apply = async (value, taken) => {
            const f = { ...roll(), category: "physical", cards: [{ name: "カード", value }], conditionChoices: [{ kind: "faint", min: 20, by: "点穴" }] };
            const message = { id: "damage", getFlag: () => f };
            table({ actors: [actorDoc("atk"), actorDoc("b")], messages: [message] });
            const wait = vi.fn(async () => [{ manual: 0, taken }]);
            foundry.applications.api.DialogV2 = { wait };
            const d = dom();
            try {
                Damage.renderDamageCard(message, document.body);
                Authority.requestAuthority.mockClear();
                [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "ダメージ適用").click();
                await vi.waitFor(() => expect(Authority.requestAuthority).toHaveBeenCalled());
            } finally { d.window.close(); }
            return { content: wait.mock.calls[0][0].content, input: Authority.requestAuthority.mock.calls[0][1].input };
        };
        const chosen = await apply(21, "as:0");
        expect(chosen.content).toContain("点穴（ダメージの代わりに［気絶］を与える）");
        expect(chosen.input).toMatchObject({ final: 21, asCondition: { kind: "faint", magnitude: 0, by: "点穴" } });
        expect((await apply(21, "")).input).not.toHaveProperty("asCondition");
        expect((await apply(19, "")).content).not.toContain("点穴");
    });

    it("手動の状況軽減で最終ダメージが変わると、選べるものも変わる(〈点穴〉。20点を下回れば選べず、20点に届けば選べる)", async () => {
        /** 画面で、軽減と選択をこの順に入れて適用する */
        const apply = async (value, steps) => {
            const f = { ...roll(), category: "physical", cards: [{ name: "カード", value }], conditionChoices: [{ kind: "faint", min: 20, by: "点穴" }] };
            const message = { id: "damage", getFlag: () => f };
            table({ actors: [actorDoc("atk"), actorDoc("b")], messages: [message] });
            const d = dom();
            const seen = [];
            foundry.applications.api.DialogV2 = { wait: vi.fn(async options => {
                const element = document.createElement("div");
                element.innerHTML = options.content;
                document.body.appendChild(element);
                options.render(null, { element });
                const listed = () => [...element.querySelectorAll('[name="taken-0"] option')].map(o => o.value).filter(Boolean);
                seen.push(listed());
                for (const [name, v] of steps) {
                    const input = element.querySelector(`[name="${name}-0"]`);
                    input.value = v;
                    input.dispatchEvent(new d.window.Event("input", { bubbles: true }));
                    seen.push(listed());
                }
                const note = element.querySelector('[data-note="0"]').textContent;
                const result = options.buttons[0].callback(null, null, { element });
                seen.push(note);
                return result;
            }) };
            try {
                Damage.renderDamageCard(message, document.body);
                Authority.requestAuthority.mockClear();
                [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "ダメージ適用").click();
                await vi.waitFor(() => expect(Authority.requestAuthority).toHaveBeenCalled());
            } finally { d.window.close(); }
            return { seen, input: Authority.requestAuthority.mock.calls[0][1].input };
        };
        const lowered = await apply(21, [["taken", "as:0"], ["manual", "5"]]);
        expect(lowered.seen.slice(0, 3)).toEqual([["as:0"], ["as:0"], []]);
        expect(lowered.input).toMatchObject({ final: 16 });
        expect(lowered.input).not.toHaveProperty("asCondition");
        expect(ui.notifications.info).toHaveBeenCalledWith(expect.stringContaining("点穴"));
        const raised = await apply(18, [["manual", "-2"], ["taken", "as:0"]]);
        expect(raised.seen.slice(0, 2)).toEqual([[], ["as:0"]]);
        expect(raised.seen.at(-1)).toContain("気絶");
        expect(raised.input).toMatchObject({ final: 20, asCondition: { kind: "faint" } });
    });

    it("ダメージの代わりに与えた戦闘不能の表示は、［ ］を二重にしない(〈点穴〉の［気絶］)", async () => {
        const target = actorDoc("b", { effects: [], createEmbeddedDocuments: vi.fn(async () => []) });
        const f = { category: "physical", cards: [{ value: 9 }], targets: [{ uuid: target.uuid, name: "b" }] };
        const message = resourceDoc({ id: "damage", isAuthor: false, flags: { [SYSTEM_ID]: { damageRoll: f } } });
        table({ user: gm, actors: [target], messages: [message] });
        const { damageRevision } = await import("../../scripts/flow/damage-application.mjs");
        await Damage.applyDelegatedDamageRow({ messageId: "damage", index: 0, revision: damageRevision(f, 0),
            input: { name: "b", applyCategory: "physical", final: 26, stage: 26, asCondition: { kind: "faint", magnitude: 0, by: "点穴" } } }, player);
        expect(target.createEmbeddedDocuments).toHaveBeenCalled();
        expect(message.getFlag(SYSTEM_ID, "damageRoll").applicationRows[0].result.applyText).toBe("ダメージの代わりに［気絶］を与えた（点穴）");
    });

    it("依頼を受けた RL が、その行を適用して記帳する", async () => {
        const troop = actorDoc("t", { type: "troop", system: { troopMode: "troop", heads: { value: 5 } } });
        const f = { category: "physical", cards: [{ value: 5 }], targets: [{ uuid: troop.uuid, name: "t" }] };
        const message = resourceDoc({ id: "damage", isAuthor: false, flags: { [SYSTEM_ID]: { damageRoll: f } } });
        table({ user: gm, actors: [troop], messages: [message] });
        const { damageRevision } = await import("../../scripts/flow/damage-application.mjs");
        const done = await Damage.applyDelegatedDamageRow({ messageId: "damage", index: 0,
            revision: damageRevision(f, 0), input: { name: "t", applyCategory: "physical", final: 2, stage: 2 } }, player);
        expect(done).toBe(true);
        expect(troop.system.heads.value).toBe(3);
        expect(message.getFlag(SYSTEM_ID, "damageRoll").applicationRows[0]).toMatchObject({ status: "done" });
    });
});

describe("報酬点による軽減", () => {
    const social = () => ({ category: "social", attackerUuid: "Actor.atk", cards: [{ name: "カード", value: 8 }],
        targets: [{ uuid: "Actor.b", name: "b", reactionEstablished: true }] });
    const clickNumber = async message => {
        const d = dom();
        try {
            Damage.renderDamageCard(message, document.body);
            const num = document.querySelector(".tnx-damage-status .tnx-click-target.tnx-card__field-value--total");
            expect(num).not.toBeNull();
            num.click();
            await new Promise(r => setTimeout(r, 0));
        } finally { d.window.close(); }
    };

    it("対象を持たない PL も押せ、報酬点は押した人が操作しているキャラクターから払う", async () => {
        const target = actorDoc("b");
        const payer = actorDoc("me", { isOwner: true, testUserPermission: u => u.isGM || u.id === player.id });
        const f = social();
        const message = resourceDoc({ id: "damage", isAuthor: false, flags: { [SYSTEM_ID]: { damageRoll: f } } });
        table({ actors: [actorDoc("atk"), target, payer], messages: [message], identity: payer });
        vi.spyOn(AmountInputDialog, "prompt").mockResolvedValue(2);
        await clickNumber(message);
        await vi.waitFor(() => expect(payer.system.bounty).toBe(-2));
        expect(target.update).not.toHaveBeenCalled();
    });

    it("操作しているキャラクターが無ければ、知らせて止める", async () => {
        const f = social();
        const message = resourceDoc({ id: "damage", isAuthor: false, flags: { [SYSTEM_ID]: { damageRoll: f } } });
        table({ user: gm, actors: [actorDoc("atk"), actorDoc("b")], messages: [message] });
        const prompt = vi.spyOn(AmountInputDialog, "prompt").mockResolvedValue(2);
        await clickNumber(message);
        await vi.waitFor(() => expect(ui.notifications.warn).toHaveBeenCalledWith(expect.stringContaining("操作しているキャラクターがありません")));
        expect(prompt).not.toHaveBeenCalled();
    });
});

describe("リアクション", () => {
    it("対象のキャラクターを持たない PL も、自分が操作しているキャラクターで代わりにリアクションできる", async () => {
        const me = actorDoc("me", { isOwner: true });
        const attack = { id: "atk", getFlag: () => ({ state: "active", confrontation: [{ value: "dodge" }],
            targets: [{ uuid: "Actor.r", name: "r", state: "pending", reactions: [], selfDecision: null }] }) };
        table({ actors: [actorDoc("r"), me], messages: [attack], identity: me });
        foundry.applications.api.DialogV2 = { wait: vi.fn(async options => options.buttons.find(b => b.label === "確認").callback()) };
        await Attack.handleCardReactionClick(attack);
        expect(ui.notifications.warn).not.toHaveBeenCalledWith(expect.stringContaining("権限"));
        // 自分のキャラクターの技能の一覧を開こうとした(技能が無いので知らせて止まる)
        expect(ui.notifications.warn).toHaveBeenCalledWith("リアクションが可能な技能が存在しません。");
    });
});

describe("神業のカード", () => {
    const miracleCard = mf => ({ id: "mc", getFlag: (_s, key) => (key === "miracle" ? { itemId: "x", ...mf } : undefined) });
    const render = message => {
        const d = new JSDOM('<div class="tnx-miracle-card"><div class="tnx-card__body"></div></div>');
        vi.stubGlobal("document", d.window.document);
        Miracle.renderMiracleCard(message, document.body);
        return d;
    };

    it("対象を持たない PL にも「破壊を適用」「適用」を出し、押すと RL へ依頼する", async () => {
        const outfit = { id: "o", update: vi.fn() };
        const target = actorDoc("b", { items: Object.assign([outfit], { get: id => (id === "o" ? outfit : null), contents: [outfit] }) });
        const message = miracleCard({ name: "破壊", destroy: { targetUuid: target.uuid, targetName: "b", itemId: "o", itemName: "銃", applied: false } });
        table({ actors: [target], messages: [message] });
        const d = render(message);
        try {
            expect(buttons()).toContain("破壊を適用");
            [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "破壊を適用").click();
            await vi.waitFor(() => expect(Authority.requestAuthority).toHaveBeenCalledWith("miracleCard",
                { messageId: "mc", part: "destroy" }, expect.any(Function)));
        } finally { d.window.close(); }
        expect(outfit.update).not.toHaveBeenCalled();
    });

    it("「《神業》を使う」は、押した人が操作しているキャラクターの神業を使う", async () => {
        const target = actorDoc("b");
        const own = { id: "m1", name: "神業", type: "miracle" };
        const me = actorDoc("me", { isOwner: true, items: Object.assign([own], { get: id => (id === "m1" ? own : null), contents: [own] }) });
        const message = miracleCard({ name: "プリーズ", request: { targetUuid: target.uuid, targetName: "b", miracles: [{ id: "m1", name: "神業" }], used: null } });
        table({ actors: [target, me], messages: [message], identity: me });
        const activation = await import("../../scripts/flow/item-activation.mjs");
        const activate = vi.spyOn(activation, "activateItemCheck").mockResolvedValue(false);
        const d = render(message);
        try {
            [...document.querySelectorAll("button")].find(b => b.textContent.includes("を使う")).click();
            await vi.waitFor(() => expect(activate).toHaveBeenCalled());
        } finally { d.window.close(); }
        expect(activate.mock.calls[0].slice(0, 2)).toEqual([me, own]);
    });
});

describe("再判定と達成値の修正", () => {
    it("判定者を持たない PL も再判定を始められ、メニューも出る", async () => {
        const actor = actorDoc("a");
        table({ actors: [actor] });
        const message = { id: "chk", content: "", getFlag: (_s, key) => (key === "checkRecheck"
            ? { actorId: "a", skillIds: [] } : undefined) };
        vi.spyOn(Flow, "recheckBlockReason").mockReturnValue(null);
        const open = vi.spyOn(Flow, "open").mockResolvedValue();
        expect(Flow.canManageCheckResult(message)).toBe(true);
        await Flow.startRecheck(message);
        expect(ui.notifications.warn).not.toHaveBeenCalled();
        expect(open).toHaveBeenCalledOnce();
    });
});

describe("報酬点の配布カード", () => {
    const grantCard = () => {
        const f = { amount: 2, received: {}, targets: [{ uuid: "Actor.b", name: "b" }] };
        return resourceDoc({ id: "grant", flags: { [SYSTEM_ID]: { bountyGrant: f } } });
    };

    it("そのキャラクターを持たない PL にもボタンを出す", () => {
        const actor = actorDoc("b");
        const message = grantCard();
        table({ actors: [actor], messages: [message] });
        const d = new JSDOM(`<div class="tnx-card__target" data-uuid="${actor.uuid}"><div class="tnx-card__target-status"></div></div>`);
        vi.stubGlobal("document", d.window.document);
        vi.stubGlobal("HTMLElement", d.window.HTMLElement);
        try {
            Bounty.renderBountyGrantCard(message, document.body);
            expect(buttons()).toEqual(["受け取る"]);
        } finally { d.window.close(); }
    });

    it("持っていないキャラクターの受け取りは RL へ依頼し、RL がそのキャラクターに足す", async () => {
        const actor = actorDoc("b");
        const message = grantCard();
        table({ actors: [actor], messages: [message] });
        await Bounty.receiveBounty(message, actor.uuid);
        expect(Authority.requestAuthority).toHaveBeenCalledWith("bountyGrant", { messageId: "grant", uuid: actor.uuid }, expect.any(Function));
        expect(actor.update).not.toHaveBeenCalled();

        const handler = Authority.requestAuthority.mock.calls[0][2];
        game.user = gm;
        await handler({ messageId: "grant", uuid: actor.uuid }, player);
        expect(actor.system.bounty).toBe(2);
        await handler({ messageId: "grant", uuid: actor.uuid }, player);
        expect(actor.system.bounty).toBe(2);
    });
});
