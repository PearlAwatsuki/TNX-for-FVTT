/**
 * 判定の結果・対象の有無によるボタンの出し分けをやめる。
 * ボタン・入口は、判定の結果(命中・成否・成立)でも、対象の有無でも出し分けない。
 * 進行による締め切り(ダメージカードを出した後・適用済み)は残す。
 * 状態: ミス(スート不一致)・失敗・ファンブル・リアクション待ち・全員が防がれた(外れた)・対象なし。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

vi.mock("../../scripts/core/next-check-expiry.mjs", () => ({
    expireNextCheckEffects: vi.fn(async () => {}), expireResolvedAttackEffects: vi.fn(async () => {}),
    attackResolutionComplete: () => false, registerNextCheckExpiryHooks: () => {},
}));

let Damage, Attack, Effects, Socket, Reaction, CheckReaction, AmountInputDialog, ChoiceButtonDialog;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    Damage = await import("../../scripts/flow/damage-flow.mjs");
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    Effects = await import("../../scripts/flow/usage-effects.mjs");
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
    Reaction = await import("../../scripts/rules/reaction.mjs");
    CheckReaction = await import("../../scripts/flow/check-reaction-flow.mjs");
    ({ AmountInputDialog, ChoiceButtonDialog } = await import("../../scripts/ui/tnx-dialog.mjs"));
});
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const player = { id: "pl", isGM: false };
const gm = { id: "gm", isGM: true };

function table({ actors = [], messages = [], identity = null, targets = [] } = {}) {
    const docs = [...actors, ...(identity && !actors.includes(identity) ? [identity] : [])];
    const byUuid = uuid => docs.find(a => a.uuid === uuid) ?? null;
    vi.stubGlobal("game", { user: { ...player, character: identity, targets: new Set(targets) }, users: { activeGM: gm },
        actors: Object.assign(new Map(docs.map(a => [a.id, a])), { find: fn => docs.find(fn) }),
        messages: Object.assign(new Map(messages.map(m => [m.id, m])), { filter: fn => messages.filter(fn) }),
        system: { id: SYSTEM_ID }, tnx: {} });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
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
const buttons = () => [...document.querySelectorAll("button")].map(b => b.textContent.trim());

// 攻撃カードの状態(postAttackCard の state と対象の state)
const target = (state, over = {}) => ({ uuid: "Actor.b", name: "b", state, reactions: [], selfDecision: null, controlValue: 5, ...over });
const STATES = {
    "ミス": { state: "miss", targets: [target("miss")] },
    "失敗": { state: "failed", targets: [target("miss")] },
    "ファンブル": { state: "fumble", targets: [target("miss")] },
    "リアクション待ち": { state: "active", targets: [target("pending")] },
    "全員が防がれた": { state: "active", targets: [target("miss", { reactions: [{ established: true }], selfDecision: "decided" })] },
    "対象なし": { state: "open", targets: [], openReactions: [] },
};
const attackFlags = (name, over = {}) => ({ isAttack: true, attackerUuid: "Actor.atk", achievement: 12, category: "physical",
    confrontation: [{ value: "dodge" }], damageRolled: false, ...structuredClone(STATES[name]), ...over });
function renderAttack(f) {
    const d = new JSDOM('<div class="tnx-attack-status"></div>');
    vi.stubGlobal("document", d.window.document);
    const message = { id: "atk", content: "", getFlag: (_s, key) => (key === "attackCheck" ? f : undefined) };
    Attack.renderAttackCard(message, document.body);
    return { d, message };
}

describe("攻撃カードのボタン", () => {
    it.each(Object.keys(STATES))("%s でも「ダメージカードを出す」と「リアクション」を出す", name => {
        table({ actors: [actorDoc("atk"), actorDoc("b")] });
        const { d } = renderAttack(attackFlags(name));
        try {
            expect(buttons()).toEqual(expect.arrayContaining(["ダメージカードを出す", "リアクション"]));
        } finally { d.window.close(); }
    });

    it.each(["ミス", "ファンブル"])("%s の対象の行に、リアクションしていない対象の達成値を出さない", name => {
        table({ actors: [actorDoc("atk"), actorDoc("b")] });
        const { d } = renderAttack(attackFlags(name, { targets: [target("miss", { resolution: null, reactionAchievement: null })] }));
        try {
            expect(document.querySelector(".tnx-attack-target__val").textContent).toBe("");
        } finally { d.window.close(); }
    });

    it.each(Object.keys(STATES))("%s で、ダメージカードを出した後は「ダメージカードを出す」も「リアクション」も出さない", name => {
        table({ actors: [actorDoc("atk"), actorDoc("b")] });
        const { d } = renderAttack(attackFlags(name, { damageRolled: true }));
        try {
            expect(buttons()).not.toContain("ダメージカードを出す");
            expect(buttons()).not.toContain("リアクション");
        } finally { d.window.close(); }
    });

    it.each(["ミス", "失敗", "ファンブル", "リアクション待ち", "全員が防がれた"])("%s でも対象の行をクリックでき、リアクションの入口になる", async name => {
        const me = actorDoc("b", { isOwner: true });
        table({ actors: [actorDoc("atk")], identity: me });
        const wait = vi.fn(async () => null);
        foundry.applications.api.DialogV2 = { wait };
        const { d } = renderAttack(attackFlags(name, { targets: [target(STATES[name].targets[0].state)] }));
        try {
            const row = document.querySelector(".tnx-attack-target");
            expect(row.classList.contains("tnx-attack-clickable")).toBe(true);
            row.click();
            await vi.waitFor(() => expect(wait).toHaveBeenCalled());
        } finally { d.window.close(); }
    });

    it("対象のある対決判定の「リアクション」は、押した人のキャラクターが対象にいれば、その対象の行のクリックと同じ", async () => {
        const me = actorDoc("b", { isOwner: true });
        table({ actors: [actorDoc("atk")], identity: me });
        const wait = vi.fn(async () => null);
        foundry.applications.api.DialogV2 = { wait };
        const { d } = renderAttack(attackFlags("ファンブル"));
        try {
            [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "リアクション").click();
            await vi.waitFor(() => expect(wait).toHaveBeenCalled());
        } finally { d.window.close(); }
        expect(wait.mock.calls[0][0].content).toContain("リアクションを行いますか？");
    });

    it("対象のある対決判定の「リアクション」は、押した人のキャラクターが対象にいなければ、リアクションする対象を選ぶ", async () => {
        const me = actorDoc("c", { isOwner: true });
        table({ actors: [actorDoc("atk"), actorDoc("b")], identity: me });
        const pick = vi.spyOn(ChoiceButtonDialog, "prompt").mockResolvedValue(null);
        const { d } = renderAttack(attackFlags("リアクション待ち"));
        try {
            [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "リアクション").click();
            await vi.waitFor(() => expect(pick).toHaveBeenCalled());
        } finally { d.window.close(); }
        expect(pick.mock.calls[0][0].groups[0].options.map(o => o.body)).toEqual(["b"]);
    });

    it("ファンブルの対象のない対決判定の「リアクション」も、リアクションの技能の一覧を開こうとする", async () => {
        const me = actorDoc("c", { isOwner: true });
        table({ actors: [actorDoc("atk")], identity: me });
        const { d } = renderAttack(attackFlags("対象なし", { state: "fumble", openReactions: undefined }));
        try {
            [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "リアクション").click();
            await vi.waitFor(() => expect(ui.notifications.warn).toHaveBeenCalledWith("リアクションが可能な技能が存在しません。"));
        } finally { d.window.close(); }
    });
});

describe("対象の変更", () => {
    it.each(Object.keys(STATES))("%s でも、ダメージカードを出す前なら変えられる", name => {
        expect(Attack.canEditAttackTargets(attackFlags(name))).toBe(true);
    });
    it("ダメージカードを出した後は変えられない", () => {
        expect(Attack.canEditAttackTargets(attackFlags("リアクション待ち", { damageRolled: true }))).toBe(false);
    });
});

describe("効果の適用欄", () => {
    const effects = [{ name: "毒", data: { name: "毒" }, timing: "hit" }];
    const renderTray = async (flags) => {
        const d = new JSDOM('<div class="tnx-card"></div>');
        vi.stubGlobal("document", d.window.document);
        foundry.applications.handlebars = { renderTemplate: async (_p, data) =>
            data.targets.map(t => `<div class="tnx-effect-target-row">${t.name}</div>`).join("")
            + (data.hasApplyButton ? '<button type="button" data-action="trayApply">効果を適用</button>' : "") };
        const message = { id: "m", getFlag: (_s, key) => flags[key] };
        await Effects.renderUsageEffectButton(message, document.body);
        return { d, message };
    };

    it.each(Object.keys(STATES))("攻撃の %s でも出す", async name => {
        table({ actors: [actorDoc("b")] });
        const { d } = await renderTray({ usageEffects: { effects, targets: [] }, attackCheck: attackFlags(name) });
        try {
            expect(buttons()).toContain("効果を適用");
        } finally { d.window.close(); }
    });

    it.each(Object.keys(STATES))("対決判定(攻撃でない)の %s でも出す", async name => {
        table({ actors: [actorDoc("b")] });
        const { d } = await renderTray({ usageEffects: { effects, targets: [] }, attackCheck: attackFlags(name, { isAttack: false }) });
        try {
            expect(buttons()).toContain("効果を適用");
        } finally { d.window.close(); }
    });

    it("対象の行が無いカードは、押した時点で押した人がターゲットしているキャラクターへ適用する", async () => {
        const b = actorDoc("b", { createEmbeddedDocuments: vi.fn() });
        table({ actors: [b], targets: [{ actor: b, isVisible: true, document: { uuid: "Token.b" } }] });
        const { d } = await renderTray({ usageEffects: { effects, targets: [] }, attackCheck: attackFlags("対象なし") });
        try {
            document.querySelector('[data-action="trayApply"]').click();
            // 持っていないキャラクターなので付与は断られる(＝ターゲットしたキャラクターが適用先になった)
            await vi.waitFor(() => expect(ui.notifications.warn).toHaveBeenCalledWith("「b」への効果付与は対象の操作者（か RL）が行います。"));
        } finally { d.window.close(); }
    });

    describe("対象の行に、チェックの付いた人がいないとき", () => {
        const enemy = over => target("miss", { uuid: "Actor.e", name: "e", included: false, ...over });
        const press = async ({ targets, rows, list = effects }) => {
            const [e, b, me] = ["e", "b", "me"].map(id => actorDoc(id, { createEmbeddedDocuments: vi.fn() }));
            table({ actors: [e, b, me], targets: targets.map(id => ({ actor: { e, b }[id], isVisible: true, document: { uuid: `Token.${id}` } })) });
            const { d } = await renderTray({ usageEffects: { effects: list, targets: [], sourceActorUuid: "Actor.me" }, attackCheck: { ...attackFlags("リアクション待ち", { isAttack: false }), targets: rows } });
            document.querySelector('[data-action="trayApply"]').click();
            await vi.waitFor(() => expect(ui.notifications.warn).toHaveBeenCalled());
            const said = ui.notifications.warn.mock.calls.map(c => c[0]);
            d.window.close();
            return said;
        };
        it("押した人がターゲットしている、対象の行にいないキャラクターへ適用する(〈ロックオン〉＝相棒)", async () => {
            expect(await press({ targets: ["e", "b"], rows: [enemy()] })).toEqual(["「b」への効果付与は対象の操作者（か RL）が行います。"]);
        });
        it("対象の行にいる人しかターゲットしていなければ、適用せずに知らせる", async () => {
            expect(await press({ targets: ["e"], rows: [enemy()] })).toEqual([expect.stringContaining("チェックの付いた対象がいません。")]);
        });
        it("チェックの付いた人がいれば、ターゲットしている人には適用しない", async () => {
            expect(await press({ targets: ["b"], rows: [enemy({ included: true })] })).toEqual(["「e」への効果付与は対象の操作者（か RL）が行います。"]);
        });
        it("自分に付ける効果もあるときは、知らせて止めずに自分へ適用する", async () => {
            expect(await press({ targets: [], rows: [enemy()], list: [...effects, { name: "代償", data: { name: "代償" }, timing: "hit", self: true }] }))
                .toEqual(["「me」への効果付与は対象の操作者（か RL）が行います。"]);
        });
    });

    it("対象の行が無く、ターゲットもしていなければ知らせる", async () => {
        table({ actors: [actorDoc("b")] });
        const { d } = await renderTray({ usageEffects: { effects, targets: [] } });
        try {
            document.querySelector('[data-action="trayApply"]').click();
            await vi.waitFor(() => expect(ui.notifications.warn).toHaveBeenCalledWith("ターゲットしているキャラクターがいません。"));
        } finally { d.window.close(); }
    });

    it("attackCardEffectMode は隠す状態を返さない", () => {
        expect(Effects.attackCardEffectMode({ isAttack: false, state: "active", targets: [{ state: "pending" }] })).toBe("button");
        expect(Effects.attackCardEffectMode({ isAttack: false, state: "open", targets: [], openReaction: { resolved: false } })).toBe("button");
    });
});

describe("ダメージカードのボタン", () => {
    function renderDamage(f, message = { id: "damage", getFlag: () => f }) {
        const d = new JSDOM('<div class="tnx-damage-ledger"></div><div class="tnx-damage-status"></div>');
        vi.stubGlobal("document", d.window.document);
        Damage.renderDamageCard(message, document.body);
        return d;
    }
    const roll = over => ({ category: "physical", attackerUuid: "Actor.atk", cards: [{ name: "カード", value: 8 }],
        targets: [{ uuid: "Actor.b", name: "b" }], ...over });

    it("全員が防がれても「カードを追加で出す」と「ダメージ適用」を出す", () => {
        table({ actors: [actorDoc("atk"), actorDoc("b")] });
        const d = renderDamage(roll({ targets: [{ uuid: "Actor.b", name: "b", protectedBy: { name: "難攻不落" } }] }));
        try {
            expect(buttons()).toEqual(expect.arrayContaining(["カードを追加で出す", "ダメージ適用"]));
        } finally { d.window.close(); }
    });

    it("対象が無くても「ダメージ適用」を出す", () => {
        table({ actors: [actorDoc("atk")] });
        const d = renderDamage(roll({ targets: [] }));
        try {
            expect(buttons()).toEqual(expect.arrayContaining(["カードを追加で出す", "ダメージ適用"]));
            expect(document.body.textContent).not.toContain("対象未選択");
        } finally { d.window.close(); }
    });

    it("神業のダメージカードも、対象が無くても「適用」を出す", () => {
        table({ actors: [actorDoc("atk")] });
        const d = renderDamage(roll({ targets: [], miracle: { name: "死の舞踏" }, miracleResult: "death" }));
        try {
            expect(buttons()).toContain("適用");
        } finally { d.window.close(); }
    });

    it("対象の無いカードの「ダメージ適用」は、押した人がターゲットしているキャラクターを対象にする", async () => {
        const b = actorDoc("b");
        const f = roll({ targets: [] });
        const message = { id: "damage", getFlag: () => f };
        const { patch } = table({ actors: [actorDoc("atk"), b], messages: [message],
            targets: [{ actor: b, isVisible: true, document: { uuid: "Token.b" } }] });
        foundry.applications.api.DialogV2 = { wait: vi.fn(async () => null) };
        const d = renderDamage(f, message);
        try {
            [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "ダメージ適用").click();
            await vi.waitFor(() => expect(patch).toHaveBeenCalled());
        } finally { d.window.close(); }
        expect(patch.mock.calls[0][1].targets).toEqual([expect.objectContaining({ uuid: "Actor.b", name: "b" })]);
    });

    it("対象の無いカードで、ターゲットもしていなければ知らせる", async () => {
        const f = roll({ targets: [] });
        const message = { id: "damage", getFlag: () => f };
        const { patch } = table({ actors: [actorDoc("atk")], messages: [message] });
        const d = renderDamage(f, message);
        try {
            [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "ダメージ適用").click();
            await vi.waitFor(() => expect(ui.notifications.warn).toHaveBeenCalledWith("ターゲットしているキャラクターがいません。"));
        } finally { d.window.close(); }
        expect(patch).not.toHaveBeenCalled();
    });

    it("全対象を適用し終えたら「ダメージ適用」は出さない", () => {
        table({ actors: [actorDoc("atk"), actorDoc("b")] });
        const d = renderDamage(roll({ applicationRows: [{ status: "done", result: { final: 3, applyText: "済" } }] }));
        try {
            expect(buttons()).not.toContain("ダメージ適用");
        } finally { d.window.close(); }
    });
});

describe("報酬点による軽減", () => {
    it("リアクションが成立していない社会ダメージの対象も、数字を押して軽減できる", async () => {
        const payer = actorDoc("me", { isOwner: true, testUserPermission: u => u.isGM || u.id === player.id });
        const f = { category: "social", attackerUuid: "Actor.atk", cards: [{ name: "カード", value: 8 }],
            targets: [{ uuid: "Actor.b", name: "b", reactionEstablished: false }] };
        const message = resourceDoc({ id: "damage", isAuthor: false, flags: { [SYSTEM_ID]: { damageRoll: f } } });
        table({ actors: [actorDoc("atk"), actorDoc("b"), payer], messages: [message], identity: payer });
        vi.spyOn(AmountInputDialog, "prompt").mockResolvedValue(2);
        const d = new JSDOM('<div class="tnx-damage-ledger"></div><div class="tnx-damage-status"></div>');
        vi.stubGlobal("document", d.window.document);
        try {
            Damage.renderDamageCard(message, document.body);
            const num = document.querySelector(".tnx-damage-status .tnx-click-target.tnx-card__field-value--total");
            expect(num).not.toBeNull();
            num.click();
            await vi.waitFor(() => expect(payer.system.bounty).toBe(-2));
        } finally { d.window.close(); }
    });
});

describe("判定へのリアクション(右クリックメニュー)", () => {
    const base = { checkResult: { result: { achievement: 10 } }, checkRecheck: { type: "skillCheck" } };
    it.each([
        ["ファンブル", { checkResult: { result: { fumble: true } } }],
        ["スート不一致", { checkResult: { result: { suitMismatch: true } } }],
        ["リアクションで失敗した判定", { checkReaction: { reactions: [{}], failed: true } }],
    ])("%s にも出す", (_label, over) => {
        expect(Reaction.canAcceptCheckReaction({ ...base, ...over })).toBe(true);
    });
    it("制御判定には出さない", () => {
        expect(Reaction.canAcceptCheckReaction({ ...base, checkRecheck: { type: "controlCheck" } })).toBe(false);
    });
    it("スート不一致の判定のカードにも出す", () => {
        table({ actors: [] });
        const flags = { checkResult: { result: { suitMismatch: true } }, checkRecheck: { type: "skillCheck" } };
        const message = { id: "chk", content: "", getFlag: (_s, key) => flags[key] };
        expect(CheckReaction.canReactToCheck(message)).toBe(true);
    });
});
