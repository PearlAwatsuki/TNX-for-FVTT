/**
 * 判定へのリアクションの入口。右クリックメニューの「この判定にリアクションを行う」を、
 * 対決でない判定に加えて、対決判定のカード(攻撃を含む)にも出す。対決判定では、カードの「リアクション」
 * ボタンと同じ処理(handleCardReactionClick)に入る。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

// メニューの登録だけを見る(シートの読み込みは要らない)
vi.mock("../../scripts/journal/tnx-scenario-sheet.mjs", () => ({ TnxScenarioSheet: class {} }));
vi.mock("../../scripts/journal/tnx-focus-system-sheet.mjs", () => ({ TnxFocusSystemSheet: class {} }));
vi.mock("../../scripts/app/tnx-record-sheet.mjs", () => ({ TnxRecordSheet: class {} }));
vi.mock("../../scripts/app/part-slot-preset-app.mjs", () => ({ getPartSlotPreset: () => null }));

let Attack, CheckReaction, Register, ChoiceButtonDialog;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    CheckReaction = await import("../../scripts/flow/check-reaction-flow.mjs");
    Register = await import("../../scripts/core/register-ui-injections.mjs");
    ({ ChoiceButtonDialog } = await import("../../scripts/ui/tnx-dialog.mjs"));
});
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const player = { id: "pl", isGM: false };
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
}
function actorDoc(id, data = {}) {
    return resourceDoc({ id, uuid: `Actor.${id}`, name: id, documentName: "Actor", type: "cast", isOwner: false,
        system: { actions: [] }, items: Object.assign([], { get: () => null, contents: [] }), effects: [], statuses: new Set(),
        testUserPermission: u => u.isGM, ...data });
}
const opposedCard = (over = {}) => ({ isAttack: true, state: "active", achievement: 12, damageRolled: false,
    confrontation: [{ value: "dodge" }], targets: [{ uuid: "Actor.b", name: "b", state: "pending", reactions: [], selfDecision: null }], ...over });
const messageOf = flags => ({ id: "m", content: "", getFlag: (_s, key) => flags[key] });

/** 右クリックメニューの「この判定にリアクションを行う」を取り出す。 */
function reactionMenuItem() {
    const hooks = {};
    vi.stubGlobal("Hooks", { on: (name, fn) => { hooks[name] = fn; }, once: () => {} });
    Register.registerUiInjections();
    const options = [];
    hooks.getChatMessageContextOptions(null, options);
    return options.find(o => o.label === "この判定にリアクションを行う");
}
function liFor(message) {
    const d = new JSDOM(`<li data-message-id="${message.id}"></li>`);
    vi.stubGlobal("Element", d.window.Element);
    return d.window.document.querySelector("li");
}

describe("右クリックメニュー「この判定にリアクションを行う」", () => {
    it.each([
        ["対決でない判定", { checkResult: { result: { achievement: 10 } }, checkRecheck: { type: "skillCheck" } }],
        ["対象のない対決判定", { attackCheck: opposedCard({ state: "open", targets: [], openReactions: [] }) }],
        ["対象のある対決判定", { attackCheck: opposedCard() }],
    ])("%s のカードに出す", (_label, flags) => {
        const message = messageOf(flags);
        table({ messages: [message] });
        const item = reactionMenuItem();
        expect(item).toBeDefined();
        expect(item.visible(liFor(message))).toBe(true);
    });

    it("ダメージカードを出した後の対決判定には出さない", () => {
        const message = messageOf({ attackCheck: opposedCard({ damageRolled: true }) });
        table({ messages: [message] });
        expect(reactionMenuItem().visible(liFor(message))).toBe(false);
    });

    it("対決でない攻撃(対決欄なし)には出さない", () => {
        const message = messageOf({ attackCheck: opposedCard({ confrontation: [] }) });
        table({ messages: [message] });
        expect(reactionMenuItem().visible(liFor(message))).toBe(false);
    });
});

describe("対決判定では、項目とカードの「リアクション」ボタンが同じ処理に入る", () => {
    const pressButton = async message => {
        const d = new JSDOM('<div class="tnx-attack-status"></div>');
        vi.stubGlobal("document", d.window.document);
        Attack.renderAttackCard(message, document.body);
        [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "リアクション").click();
        return d;
    };

    it("対象のある対決判定で、押した人のキャラクターが対象にいなければ、どちらも代わりにリアクションする対象を選ぶ", async () => {
        const me = actorDoc("c", { isOwner: true });
        const row = id => ({ uuid: `Actor.${id}`, name: id, state: "pending", reactions: [], selfDecision: null });
        const message = messageOf({ attackCheck: opposedCard({ targets: [row("b"), row("d")] }) });
        table({ actors: [actorDoc("b"), actorDoc("d")], messages: [message], identity: me });
        const pick = vi.spyOn(ChoiceButtonDialog, "prompt").mockResolvedValue(null);
        await reactionMenuItem().onClick(liFor(message));
        const d = await pressButton(message);
        try {
            await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2));
        } finally { d.window.close(); }
        const shown = pick.mock.calls.map(([o]) => ({ title: o.title, targets: o.groups[0].options.map(x => x.body) }));
        expect(shown).toEqual([{ title: "リアクション: 対象の選択", targets: ["b", "d"] }, { title: "リアクション: 対象の選択", targets: ["b", "d"] }]);
    });

    it("対象のある対決判定で、押した人のキャラクターが対象にいれば、どちらも自分の分のリアクションを行うかを選ぶ", async () => {
        const me = actorDoc("b", { isOwner: true });
        const message = messageOf({ attackCheck: opposedCard() });
        table({ messages: [message], identity: me });
        const wait = vi.fn(async () => null);
        foundry.applications.api.DialogV2 = { wait };
        await reactionMenuItem().onClick(liFor(message));
        const d = await pressButton(message);
        try {
            await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2));
        } finally { d.window.close(); }
        for (const call of wait.mock.calls) expect(call[0].content).toContain("リアクションを行いますか？");
    });

    it("対象のない対決判定では、どちらも押した人のキャラクターの技能の一覧を開こうとする", async () => {
        const me = actorDoc("c", { isOwner: true });
        const message = messageOf({ attackCheck: opposedCard({ state: "open", targets: [], openReactions: [] }) });
        table({ messages: [message], identity: me });
        await reactionMenuItem().onClick(liFor(message));
        const d = await pressButton(message);
        try {
            await vi.waitFor(() => expect(ui.notifications.warn).toHaveBeenCalledTimes(2));
        } finally { d.window.close(); }
        expect(ui.notifications.warn.mock.calls).toEqual([["リアクションが可能な技能が存在しません。"], ["リアクションが可能な技能が存在しません。"]]);
    });
});

describe("canReactToCheck()", () => {
    it("対決判定のカードはカードの「リアクション」ボタンと同じ条件で出す", () => {
        table({});
        expect(CheckReaction.canReactToCheck(messageOf({ attackCheck: opposedCard({ insensibleBy: { name: "不可知" } }) }))).toBe(false);
        expect(CheckReaction.canReactToCheck(messageOf({ attackCheck: opposedCard({ state: "fumble" }) }))).toBe(true);
    });
});

describe("判定のカードの右クリックメニューの名前", () => {
    it("判定のカードに、達成値を修正する技能を使う項目は出さない", () => {
        table();
        const hooks = {};
        vi.stubGlobal("Hooks", { on: (name, fn) => { hooks[name] = fn; }, once: () => {} });
        Register.registerUiInjections();
        const options = [];
        hooks.getChatMessageContextOptions(null, options);
        const labels = options.map(o => o.label);
        expect(labels).not.toContain("この判定の達成値を修正する技能を使う");
        expect(labels).not.toContain("技能を使う");
    });
});
