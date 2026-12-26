/**
 * 対象のある対決判定へのリアクションの入口は、カードの「リアクション」(と、同じ処理の右クリックメニュー)だけ。
 * 自分のキャラクターが対象なら行うかスキップするか、そうでなければ代わりに行う相手を確かめ、そのまま技能の一覧を出す。
 * 間のカードは出さず、結果が出たときに、リアクションの結果のカードを全体に出す。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

vi.mock("../../scripts/core/next-check-expiry.mjs", () => ({
    expireNextCheckEffects: vi.fn(async () => {}), expireResolvedAttackEffects: vi.fn(async () => {}),
    attackResolutionComplete: () => false, registerNextCheckExpiryHooks: () => {},
}));

let Attack, Activation, Miracle, Flow, ChoiceButtonDialog;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    Activation = await import("../../scripts/flow/item-activation.mjs");
    Miracle = await import("../../scripts/flow/miracle-flow.mjs");
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ ChoiceButtonDialog } = await import("../../scripts/ui/tnx-dialog.mjs"));
});
afterEach(() => { Flow._clickState = null; vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const evasion = () => ({ id: "ev", name: "回避", type: "generalSkill", system: { identificationKey: "evasion", isAction: true, level: 1,
    suits: { spade: true }, actionQualifications: ["dodge"], actions: [{ _id: "u", type: "reaction", skillRefs: [] }] } });
function actorDoc(id, skills = [evasion()]) {
    return resourceDoc({ id, uuid: `Actor.${id}`, name: id, documentName: "Actor", type: "cast", isOwner: true, system: { actions: [] },
        items: Object.assign([...skills], { get: key => skills.find(i => i.id === key) ?? null, contents: skills }),
        effects: [], statuses: new Set(), testUserPermission: () => true });
}
const target = (id, over = {}) => ({ uuid: `Actor.${id}`, name: id, controlValue: 10, state: "pending", resolution: null,
    reactions: [], selfDecision: null, ...over });
const reactionBy = id => ({ reactorUuid: `Actor.${id}`, reactorName: id, isSelf: false, mode: "dodge", achievement: 5, established: true, messageId: `r-${id}` });
const card = (targets, over = {}) => ({ isAttack: true, attackerUuid: "Actor.atk", attackerName: "攻撃者", state: "active", achievement: 12, suit: "spade",
    category: "physical", usageType: "physicalAttack", damageRolled: false, confrontation: [{ value: "dodge" }], targets, ...over });

/**
 * 卓。me=押した人が操作しているキャラクター。press=確認の画面で順に押すボタンの名前、pick=選ぶ画面で順に選ぶ項目
 * (関数なら、画面が出ている間に起きることを行って、選ぶ項目を返す。無い項目は画面を閉じたのと同じ)。
 */
function table(attackCheck, { me = actorDoc("b"), press = [], pick = [] } = {}) {
    const attack = resourceDoc({ id: "atk", isAuthor: true, content: "", flags: { [SYSTEM_ID]: { attackCheck } } });
    const messages = [attack];
    vi.stubGlobal("game", { user: { id: "pl", isGM: false, character: me, targets: new Set() }, users: Object.assign([], { activeGM: null }),
        actors: Object.assign(new Map([[me.id, me]]), { find: fn => [me].find(fn) }),
        messages: Object.assign(messages, { get: id => messages.find(m => m.id === id), contents: messages }), system: { id: SYSTEM_ID }, tnx: {} });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }, chat: {} });
    vi.stubGlobal("fromUuid", async uuid => (uuid === me.uuid ? me : null));
    vi.stubGlobal("fromUuidSync", uuid => (uuid === me.uuid ? me : null));
    vi.stubGlobal("ChatMessage", { getSpeaker: () => ({ alias: me.name }), create: vi.fn(async data => {
        const m = resourceDoc({ id: `m${messages.length}`, isAuthor: true, ...data });
        messages.push(m);
        return m;
    }) });
    foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "本文") };
    const wait = vi.fn(async options => {
        const label = press.shift();
        const button = options.buttons.find(b => b.label === label);
        if (label !== undefined && !button) throw new Error(`「${label}」のボタンがありません（${options.buttons.map(b => b.label).join("・")}）`);
        return button ? button.callback() : options.close();
    });
    foundry.applications.api.DialogV2 = { wait };
    const choose = vi.spyOn(ChoiceButtonDialog, "prompt").mockImplementation(async options => {
        const next = pick.shift();
        const body = typeof next === "function" ? next(attack) : next;
        return options.groups.flatMap(g => g.options).find(o => o.body === body)?.value ?? null;
    });
    const activate = vi.spyOn(Activation, "activateItemCheck").mockResolvedValue(undefined);
    return { me, attack, messages, wait, choose, activate,
        flags: () => attack.getFlag(SYSTEM_ID, "attackCheck"),
        /** 出た選ぶ画面(題名と項目) */
        lists: () => choose.mock.calls.map(([o]) => ({ title: o.title, options: o.groups.flatMap(g => g.options).map(x => `${x.prefix ?? ""}${x.body}`) })) };
}
const press = async t => Attack.handleCardReactionClick(t.attack);
const labels = options => options.buttons.map(b => b.label);
const SKILLS = { title: "リアクション: 使用技能の選択", options: ["ドッジ：〈回避〉"] };

function render(message) {
    const d = new JSDOM('<div class="tnx-attack-status"></div>');
    vi.stubGlobal("document", d.window.document);
    Attack.renderAttackCard(message, document.body);
    return d;
}

describe("対象の名前", () => {
    it.each([["リアクション待ち", {}], ["ファンブル", { state: "fumble" }], ["失敗", { state: "failed" }]])(
        "%s のカードで対象の名前を押しても、リアクションは始まらない", async (_label, over) => {
            const t = table(card([target("b"), target("c")], over));
            const d = render(t.attack);
            try {
                for (const row of document.querySelectorAll(".tnx-attack-target")) row.click();
                await new Promise(r => setTimeout(r, 0));
            } finally { d.window.close(); }
            expect(t.wait).not.toHaveBeenCalled();
            expect(t.choose).not.toHaveBeenCalled();
        });

    it("神業で回避する攻撃を選んでいる間だけ、対象の名前を押すと回避する", async () => {
        const t = table(card([target("c"), target("b")]));
        const evade = vi.spyOn(Miracle, "handleAttackEvadeClick").mockResolvedValue(undefined);
        const d = render(t.attack);
        try {
            const row = document.querySelectorAll(".tnx-attack-target")[1];
            row.click();
            await new Promise(r => setTimeout(r, 0));
            expect(evade).not.toHaveBeenCalled();
            Flow._clickState = { kind: "evade", actorId: "b", skillItemId: "m" };
            row.click();
            await vi.waitFor(() => expect(evade).toHaveBeenCalledWith(t.attack, 1));
        } finally { d.window.close(); }
    });

    it("神業で回避する攻撃を選んでいる間に対象のチェックを付け外ししても、回避は始まらない", async () => {
        const t = table(card([target("b")]));
        const evade = vi.spyOn(Miracle, "handleAttackEvadeClick").mockResolvedValue(undefined);
        Flow._clickState = { kind: "evade", actorId: "b", skillItemId: "m" };
        const d = render(t.attack);
        try {
            document.querySelector(".tnx-attack-target input[type=checkbox]").click();
            await new Promise(r => setTimeout(r, 0));
        } finally { d.window.close(); }
        expect(evade).not.toHaveBeenCalled();
    });

    it("神業で回避する攻撃を選んでいる間だけ、対象の行を押せると分かる印を画面に付ける", () => {
        const d = new JSDOM("");
        vi.stubGlobal("document", d.window.document);
        vi.stubGlobal("ui", { notifications: { info: vi.fn() } });
        const start = (kind, id) => Flow.startAchievementAction(kind, { id: "b" }, { id, name: id });
        try {
            start("evade", "脱出");
            expect([...document.body.classList]).toEqual(["tnx-click-pending", "tnx-click-pending--evade"]);
            start("negate", "奇跡");
            expect([...document.body.classList]).toEqual(["tnx-click-pending", "tnx-click-pending--negate"]);
            Flow.cancelAchievementAction();
            expect([...document.body.classList]).toEqual([]);
        } finally { d.window.close(); }
    });
});

describe("自分のキャラクターが対象のとき", () => {
    it("対象が自分だけなら、行うかスキップするかを選ぶ", async () => {
        const t = table(card([target("b")]));
        await press(t);
        expect(t.wait).toHaveBeenCalledOnce();
        expect(t.wait.mock.calls[0][0].content).toContain("リアクションを行いますか？");
        expect(labels(t.wait.mock.calls[0][0])).toEqual(["決定", "スキップ"]);
        expect(t.flags().targets[0].selfDecision).toBeNull();
    });

    it("決定すると、間のカードを出さずに技能の一覧を出し、選ぶとそのまま判定に進む", async () => {
        const t = table(card([target("a"), target("b")]), { press: ["決定"], pick: ["〈回避〉"] });
        await press(t);
        expect(t.lists()).toEqual([SKILLS]);
        expect(t.activate).toHaveBeenCalledOnce();
        const [actor, item, { usageId, reaction }] = t.activate.mock.calls[0];
        expect([actor.id, item.id, usageId]).toEqual(["b", "ev", "u"]);
        expect(reaction).toMatchObject({ attackMessageId: "atk", targetUuid: "Actor.b", open: false, mode: "dodge",
            activeUsageType: "physicalAttack", activeAttackCategory: "physical", reactorUuid: "Actor.b", reactorName: "b", isSelf: true });
        expect(ChatMessage.create).not.toHaveBeenCalled();
    });

    it("スキップすると、制御値で受ける", async () => {
        const t = table(card([target("a"), target("b")]), { press: ["スキップ"] });
        await press(t);
        expect(t.flags().targets[1]).toMatchObject({ selfDecision: "skipped", state: "hit", resolution: "none" });
        expect(t.flags().targets[0].state).toBe("pending");
        expect(t.choose).not.toHaveBeenCalled();
    });

    it("ほかにも対象がいれば、ほかの対象の代わりに行うことも選べる", async () => {
        const t = table(card([target("b"), target("c")]), { press: ["ほかの対象の代わりに行う", "確認"], pick: ["〈回避〉"] });
        await press(t);
        expect(labels(t.wait.mock.calls[0][0])).toEqual(["決定", "スキップ", "ほかの対象の代わりに行う"]);
        expect(t.lists()).toEqual([SKILLS]);
        expect(t.activate.mock.calls[0][2].reaction).toMatchObject({ targetUuid: "Actor.c", reactorUuid: "Actor.b", isSelf: false });
    });

    it.each([["スキップ", { selfDecision: "skipped" }], ["リアクション", { selfDecision: "reacted", reactions: [{ ...reactionBy("b"), isSelf: true }] }]])(
        "自分の分を%sしたあとは、ほかの対象の代わりに行うかを確かめる", async (_label, over) => {
            const t = table(card([target("b", over), target("c")]), { press: ["確認"], pick: ["〈回避〉"] });
            await press(t);
            expect(t.wait).toHaveBeenCalledOnce();
            expect(t.activate.mock.calls[0][2].reaction).toMatchObject({ targetUuid: "Actor.c", isSelf: false });
        });

    it("自分の分を決めていて、ほかに代われる対象がいなければ、知らせて終わる", async () => {
        const t = table(card([target("b", { selfDecision: "skipped" }), target("c", { coveredBy: { uuid: "Actor.d", name: "d" } })]));
        await press(t);
        expect(ui.notifications.info).toHaveBeenCalledWith("既にリアクションを選択済みです。");
        expect(t.wait).not.toHaveBeenCalled();
    });
});

describe("ほかの人の代わりのリアクション", () => {
    const me = () => actorDoc("x");

    it("対象が1人なら、選ぶ画面を出さずに、対象とリアクターの名前を出して確かめる", async () => {
        const t = table(card([target("c")]), { me: me(), press: ["確認"], pick: ["〈回避〉"] });
        await press(t);
        expect(t.lists()).toEqual([SKILLS]);
        const { content } = t.wait.mock.calls[0][0];
        expect(content).toContain("他者への攻撃に対してリアクションを行なおうとしています。よろしいですか？");
        expect(content).toContain("対象: c");
        expect(content).toContain("リアクター: x");
        expect(t.activate.mock.calls[0][2].reaction).toMatchObject({ targetUuid: "Actor.c", reactorUuid: "Actor.x", isSelf: false });
        expect(ChatMessage.create).not.toHaveBeenCalled();
    });

    it("対象が2人以上なら、対象を選んでから確かめる", async () => {
        const t = table(card([target("c"), target("d")]), { me: me(), press: ["確認"], pick: ["d", "〈回避〉"] });
        await press(t);
        expect(t.lists()).toEqual([{ title: "リアクション: 対象の選択", options: ["c", "d"] }, SKILLS]);
        expect(t.wait.mock.calls[0][0].content).toContain("対象: d");
        expect(t.activate.mock.calls[0][2].reaction).toMatchObject({ targetUuid: "Actor.d", isSelf: false });
    });

    it("カバーされた対象と、もうリアクションした対象は、代わりの相手に数えない", async () => {
        const t = table(card([target("c", { reactions: [reactionBy("x")] }), target("d", { coveredBy: { uuid: "Actor.e", name: "e" } }), target("f")]),
            { me: me(), press: ["確認"], pick: ["〈回避〉"] });
        await press(t);
        expect(t.activate.mock.calls[0][2].reaction).toMatchObject({ targetUuid: "Actor.f" });
    });

    it("すべての対象へリアクションしていれば、知らせて終わる", async () => {
        const t = table(card([target("c", { reactions: [reactionBy("x")] })]), { me: me() });
        await press(t);
        expect(ui.notifications.info).toHaveBeenCalledWith("「x」は既にリアクションしています。");
        expect(t.wait).not.toHaveBeenCalled();
    });

    it("すべての対象がカバーされていれば、知らせて終わる", async () => {
        const t = table(card([target("c", { coveredBy: { uuid: "Actor.e", name: "e" } })]), { me: me() });
        await press(t);
        expect(ui.notifications.info).toHaveBeenCalledWith("リアクションできる対象がありません。");
    });

    it("攻撃でない判定へは、攻撃ではなく判定と書いて確かめる", async () => {
        const t = table(card([target("c")], { isAttack: false, category: "", usageType: "check" }), { me: me() });
        await press(t);
        expect(t.wait.mock.calls[0][0].content).toContain("他者への判定に対してリアクションを行なおうとしています。");
    });

    it("確認でやめれば、技能の一覧を出さない", async () => {
        const t = table(card([target("c")]), { me: me(), press: ["キャンセル"] });
        await press(t);
        expect(t.choose).not.toHaveBeenCalled();
        expect(t.activate).not.toHaveBeenCalled();
    });
});

describe("技能の一覧を出したあと", () => {
    it("一覧を閉じれば、何も始めない", async () => {
        const t = table(card([target("b")]), { press: ["決定"], pick: [undefined] });
        await press(t);
        expect(t.lists()).toEqual([SKILLS]);
        expect(t.activate).not.toHaveBeenCalled();
        expect(t.flags().targets[0].selfDecision).toBeNull();
    });

    it("リアクションできる技能が無ければ、知らせて終わる", async () => {
        const t = table(card([target("b")]), { me: actorDoc("b", []), press: ["決定"] });
        await press(t);
        expect(ui.notifications.warn).toHaveBeenCalledWith("リアクションが可能な技能が存在しません。");
        expect(t.activate).not.toHaveBeenCalled();
        expect(ChatMessage.create).not.toHaveBeenCalled();
    });

    it("一覧を出している間にダメージカードが出たら、知らせて始めない", async () => {
        const t = table(card([target("b")]), { press: ["決定"], pick: [attack => {
            attack.flags[SYSTEM_ID].attackCheck.damageRolled = true;
            return "〈回避〉";
        }] });
        await press(t);
        expect(t.activate).not.toHaveBeenCalled();
        expect(ui.notifications.info).toHaveBeenCalledWith("ダメージカードを出した後はリアクションできません。");
    });
});

describe("判定の画面を出している間に、リアクションできなくなったとき", () => {
    const reason = attackCheck => {
        const t = table(attackCheck);
        return Flow._reactionBlockReason({ actorId: "b", sourceItemId: "ev", sourceUsageId: "u", skillIds: ["ev"],
            reaction: { attackMessageId: t.attack.id, targetUuid: "Actor.b", open: false, mode: "dodge", confrontation: [{ value: "dodge" }],
                reactorUuid: "Actor.b", reactorName: "b" } });
    };
    it("始めたときのままなら、カードを出せる", () => {
        expect(reason(card([target("b")]))).toBeNull();
    });
    it("ダメージカードが出ていれば、カードを使う前に知らせる", () => {
        expect(reason(card([target("b")], { damageRolled: true }))).toBe("ダメージカードを出した後はリアクションできません。");
    });
    it("対象の変更で攻撃から外されていれば、カードを使う前に知らせる", () => {
        expect(reason(card([target("c")]))).toBe("このリアクションの対象は、対象の変更で攻撃から外されました。");
    });
    it("同じキャラクターのリアクションが先に記録されていれば、カードを使う前に知らせる。再判定では止めない", () => {
        const reacted = card([target("b", { selfDecision: "reacted", reactions: [{ ...reactionBy("b"), isSelf: true }] })]);
        expect(reason(reacted)).toBe("「b」は既にリアクションしています。");
        const again = table(reacted);
        const result = resourceDoc({ id: "r-b", flags: { [SYSTEM_ID]: { checkRecheck: { actorId: "b" } } } });
        again.messages.push(result);
        expect(Flow._reactionBlockReason({ actorId: "b", sourceItemId: "ev", sourceUsageId: "u", skillIds: ["ev"], recheckMessageId: "r-b",
            reaction: { attackMessageId: "atk", targetUuid: "Actor.b", open: false, mode: "dodge", confrontation: [{ value: "dodge" }], reactorUuid: "Actor.b", reactorName: "b" } })).toBeNull();
    });
});

describe("リアクションの結果", () => {
    const payload = (over = {}) => ({ attackMessageId: "atk", targetUuid: "Actor.b", open: false, mode: "dodge",
        reactorUuid: "Actor.b", reactorName: "b", isSelf: true, ...over });
    const result = (over = {}) => ({ achievement: 14, fumble: false, suitMismatch: false, ...over });
    const recheckCtx = { actorId: "b", skillIds: ["ev"] };
    const complete = (t, p = payload(), r = result(), env = {}) => Attack.completeReactionFromCheck(p, r,
        { actorId: "b", recheckCtx, render: { skillLabel: "〈回避〉", card: { name: "スペードの8" }, suit: "spade" }, ...env });

    it("結果のカードを1枚、全体に出し、攻撃のカードの対象に記録する", async () => {
        const t = table(card([target("a"), target("b")]));
        await complete(t);
        expect(ChatMessage.create).toHaveBeenCalledOnce();
        const [data] = ChatMessage.create.mock.calls[0];
        expect(data.whisper ?? []).toEqual([]);
        expect(data.content).toBe("本文");
        const posted = t.messages.at(-1);
        expect(posted.getFlag(SYSTEM_ID, "attackReaction")).toMatchObject({ attackMessageId: "atk", targetUuid: "Actor.b", targetName: "b",
            attackerName: "攻撃者", reactorUuid: "Actor.b", reactorName: "b", isSelf: true, isAttack: true, suit: "spade", achievement: 12,
            resolved: true, contentResolved: true, resolution: "dodge", reactionAchievement: 14, hit: false });
        expect(posted.getFlag(SYSTEM_ID, "checkResult")).toEqual({ actorId: "b", result: result() });
        expect(posted.getFlag(SYSTEM_ID, "checkRecheck")).toEqual(recheckCtx);
        expect(t.flags().targets[1]).toMatchObject({ state: "miss", selfDecision: "reacted", resolution: "dodge", reactionAchievement: 14 });
        expect(t.flags().targets[1].reactions[0].messageId).toBe(posted.id);
        expect(t.flags().targets[0].state).toBe("pending");
    });

    it("用途の適用効果があれば、結果のカードに載せる", async () => {
        const t = table(card([target("b")]));
        await complete(t, payload(), result(), { recheckCtx: { ...recheckCtx, usageEffects: { effects: [], targets: [] } } });
        expect(t.messages.at(-1).getFlag(SYSTEM_ID, "usageEffects")).toEqual({ effects: [], targets: [] });
    });

    it("判定の間に対象の並びが変わっても、同じ人の行に記録する", async () => {
        const t = table(card([target("c"), target("d"), target("b")]));
        await complete(t);
        expect(t.flags().targets.map(x => x.reactions.length)).toEqual([0, 0, 1]);
    });

    it("判定の間に対象から外されたら、知らせて、カードも記録も残さない", async () => {
        const t = table(card([target("c")]));
        await complete(t);
        expect(ui.notifications.warn).toHaveBeenCalledWith("このリアクションの対象は、対象の変更で攻撃から外されました。");
        expect(ChatMessage.create).not.toHaveBeenCalled();
        expect(t.flags().targets[0].reactions).toEqual([]);
    });

    it("同じキャラクターが同じ対象へ2回目のリアクションをしても、知らせて、記録しない", async () => {
        const t = table(card([target("b")]));
        await complete(t);
        await complete(t, payload(), result({ achievement: 3 }));
        expect(ChatMessage.create).toHaveBeenCalledOnce();
        expect(t.flags().targets[0].reactions).toHaveLength(1);
        expect(ui.notifications.warn).toHaveBeenCalledWith("「b」は既にリアクションしています。");
    });

    it("対象から外されて加え直されたあとの再判定は、新しい行に記録しない", async () => {
        const t = table(card([target("b")]));
        await complete(t);
        const posted = t.messages.at(-1);
        t.attack.flags[SYSTEM_ID].attackCheck.targets = [target("b")];
        await Attack.completeReactionFromCheck(payload(), result({ achievement: 20 }), { allowResolved: true, messageId: posted.id });
        expect(t.flags().targets[0].reactions).toEqual([]);
        expect(posted.getFlag(SYSTEM_ID, "attackReaction").reactionAchievement).toBe(14);
    });

    it("再判定・達成値の修正では、そのカードの記録と攻撃のカードを書き換え、新しいカードは出さない", async () => {
        const t = table(card([target("b")]));
        await complete(t);
        const posted = t.messages.at(-1);
        await Attack.completeReactionFromCheck(payload(), result({ achievement: 8 }), { allowResolved: true, messageId: posted.id });
        expect(ChatMessage.create).toHaveBeenCalledOnce();
        expect(posted.getFlag(SYSTEM_ID, "attackReaction")).toMatchObject({ hit: true, reactionAchievement: 8, diff: 4 });
        expect(t.flags().targets[0]).toMatchObject({ state: "hit", reactionAchievement: 8 });
        expect(t.flags().targets[0].reactions).toHaveLength(1);
    });
});

describe("リアクションの結果のカード", () => {
    const show = flags => {
        const d = new JSDOM('<div class="tnx-card__section"></div><div class="tnx-reaction-status"></div>');
        vi.stubGlobal("document", d.window.document);
        Attack.renderReactionCard({ getFlag: (_s, key) => (key === "attackReaction" ? flags : undefined) }, document.body);
        const text = document.body.textContent;
        const buttons = document.querySelectorAll("button").length;
        d.window.close();
        return { text, buttons };
    };
    it("以前の版で残った、結果の出ていないカードには、成否を出さない", () => {
        expect(show({ resolved: false, isAttack: true })).toEqual({ text: "", buttons: 0 });
    });
    it("成否と差分値を出し、ボタンは置かない", () => {
        const { text, buttons } = show({ resolved: true, contentResolved: true, isAttack: true, resolution: "dodge", hit: true, diff: 4 });
        expect(text).toContain("被弾");
        expect(text).toContain("+4");
        expect(buttons).toBe(0);
    });
});
