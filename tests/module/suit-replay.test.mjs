import { resourceDoc } from "../helpers/resource-documents.mjs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// フォーリングスター「判定の直後に使用することで、判定したカードを任意のスートに変更する」:
// 宣言すると、使った人が最後に行った判定の結果カードを、同じカードの数字と選んだスートで出し直す
const S = "tokyo-nova-axleration";
let Flow, Handler, replay;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ TnxActionHandler: Handler } = await import("../../scripts/cards/tnx-action-handler.mjs"));
    replay = await import("../../scripts/flow/suit-replay.mjs");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const played = (extra = {}) => ({ name: "♣7", rank: 7, declared: false, fromDeck: false, suit: "club",
    cardOverride: null, bountyUsed: 0, expired: [], ...extra });
const checkMessage = (id, actorId, { pc = played(), rechecked = false, damageRolled = false } = {}) => {
    const flags = { checkRecheck: { actorId, type: "skillCheck", skillIds: [], validSuits: ["spade"], targetValue: 10,
        rechecked, ...(pc ? { playedCard: pc } : {}) },
        checkResult: { actorId, result: { achievement: 0, suitMismatch: true } },
        ...(damageRolled ? { attackCheck: { damageRolled: true } } : {}) };
    return { id, getFlag: (_s, key) => flags[key], flags };
};

describe("直前の判定を探す・出し直せるか", () => {
    it("使った人が最後に行った判定の結果カードを探す(ほかの人の判定・判定でないカードは飛ばす)", () => {
        const mine = checkMessage("m1", "a"), other = checkMessage("m2", "b"), chat = { id: "m3", getFlag: () => undefined };
        expect(replay.latestCheckMessageOf([mine, other, chat], "a")).toBe(mine);
        expect(replay.latestCheckMessageOf([other, chat], "a")).toBeNull();
    });
    it("出し直せない理由", () => {
        vi.stubGlobal("game", { messages: new Map() });
        expect(replay.suitReplayBlockReason(null)).toBe("スートを変える判定が見つかりません。");
        expect(replay.suitReplayBlockReason(checkMessage("m", "a", { pc: null }))).toBe("この判定は出したカードの記録が無いため、スートを変えられません。");
        expect(replay.suitReplayBlockReason(checkMessage("m", "a", { damageRolled: true }))).toBe("ダメージ算出後はタイミングが合わないため、スートを変えられません。");
        expect(replay.suitReplayBlockReason(checkMessage("m", "a", { pc: played({ name: "♣K", rank: 13, fromDeck: true }) })))
            .toBe("山札から引いた絵札（ファンブル）は、スートを変えても結果が変わりません。");
        // 再判定したカードも、スートは変えられる(再判定は一度だけでも、スートを変えるのは再判定ではない)
        expect(replay.suitReplayBlockReason(checkMessage("m", "a", { rechecked: true }))).toBeNull();
    });
    it("出し直すカードの値は、出したカードの数字のまま(宣言したジョーカーの絵札は10)", () => {
        expect(replay.replayCardCheckValue(played())).toBe(7);
        expect(replay.replayCardCheckValue(played({ rank: 12 }))).toBe(10);
        expect(replay.replayCardCheckValue(played({ rank: 12, fromDeck: true }))).toBe("FUMBLE");
        expect(replay.replayCardCheckValue(played({ rank: 12, fromDeck: true, declared: true }))).toBe(10);
    });
});

describe("判定の結果に、出したカードを残す", () => {
    function fixture() {
        const actor = resourceDoc({ id: "a", uuid: "Actor.a", documentName: "Actor", isOwner: true,
            system: { bountyBase: 5, bounty: -1 }, items: new Map([["combo", { id: "combo", type: "generalSkill", system: { usesBounty: true } }]]), effects: [] });
        const user = { id: "gm", isGM: true };
        vi.stubGlobal("game", { actors: new Map([["a", actor]]), tnx: {}, user, users: { activeGM: user }, messages: new Map() });
        vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
        vi.spyOn(Flow, "_closeDialog").mockImplementation(() => {});
        vi.spyOn(Flow, "_buildAbilitiesCtx").mockReturnValue({ reason: { totalValue: 5, totalControl: 10 } });
        vi.spyOn(Flow, "_computeCheckBonus").mockImplementation(() => ({ total: 0, sources: [] }));
        const prompt = vi.spyOn(Flow, "_promptBountyUsage").mockImplementation(async () => 2);
        const post = vi.spyOn(Flow, "_postResultChat").mockResolvedValue({});
        const replace = vi.spyOn(Flow, "_applyRecheckReplacement").mockResolvedValue(true);
        const play = vi.spyOn(Handler, "playCard").mockResolvedValue();
        vi.spyOn(Handler, "autoReplenishHand").mockResolvedValue();
        const ctx = { actorId: "a", type: "skillCheck", skillIds: ["combo"], validSuits: ["spade"], manualMod: 0, targetValue: 10 };
        return { actor, ctx, prompt, post, replace, play };
    }

    it("カードの名前・数字・スート・山札か・使った報酬点を、再判定のスナップショットに残す", async () => {
        const { ctx, post } = fixture();
        await Flow._execute({ ctx, card: { id: "c", name: "♠7", value: 7 }, suit: "spade", cardCheckValue: 7 });
        expect(post.mock.lastCall[0].recheckCtx.playedCard).toMatchObject({ name: "♠7", rank: 7, declared: false,
            fromDeck: false, suit: "spade", bountyUsed: 2 });
    });

    it("スートを変えた判定は、元のカードのスートを残す", async () => {
        const { ctx, post } = fixture();
        await Flow._execute({ ctx, card: { id: "c", name: "♣7", value: 7 }, suit: "spade", cardCheckValue: 7, suitChangedFrom: "club" });
        expect(post.mock.lastCall[0].recheckCtx.playedCard).toMatchObject({ suit: "club" });
    });

    it("出し直すときは、カードを手札から出さず、使った報酬点をそのまま使い(払い直さない)、元のカードを置き換える", async () => {
        const { ctx, prompt, replace, play, actor } = fixture();
        const card = played({ bountyUsed: 3 });
        game.messages.set("m", checkMessage("m", "a", { rechecked: true }));
        await Flow._execute({ ctx: { ...ctx, isRecheck: true, recheckMessageId: "m", suitReplay: { suit: "spade", card } },
            card: { id: null, name: card.name, value: 7 }, suit: "spade", cardCheckValue: 7, suitChangedFrom: "club" });
        expect(play).not.toHaveBeenCalled();
        expect(prompt).not.toHaveBeenCalled();
        expect(actor.update).not.toHaveBeenCalled();
        const args = replace.mock.lastCall[0];
        expect(args.result).toMatchObject({ bountyUsed: 3, suitChangedFrom: "club" });
        expect(args.ctx.playedCard).toMatchObject({ name: "♣7", suit: "club", bountyUsed: 3 });
    });

    it("元の判定で報酬点を使っていなければ、出し直しで使うかを聞く", async () => {
        const { ctx, prompt, replace } = fixture();
        game.messages.set("m", checkMessage("m", "a", { rechecked: true }));
        await Flow._execute({ ctx: { ...ctx, isRecheck: true, recheckMessageId: "m", suitReplay: { suit: "spade", card: played() } },
            card: { id: null, name: "♣7", value: 7 }, suit: "spade", cardCheckValue: 7, suitChangedFrom: "club" });
        expect(prompt).toHaveBeenCalled();
        expect(replace.mock.lastCall[0].result).toMatchObject({ bountyUsed: 2 });
    });
});

describe("出し直しの実行", () => {
    it("元の判定で消えた「次の判定まで」の効果を戻してから出し直す(戻すのは無くなったものだけ)", async () => {
        const create = vi.fn().mockResolvedValue([]), itemCreate = vi.fn().mockResolvedValue([]);
        const item = { id: "i", effects: new Map(), createEmbeddedDocuments: itemCreate };
        const actor = { isOwner: true, effects: new Map([["kept", {}]]), items: new Map([["i", item]]), createEmbeddedDocuments: create };
        await replay.restoreExpiredEffects(actor, [{ itemId: "", data: { _id: "gone" } }, { itemId: "", data: { _id: "kept" } },
            { itemId: "i", data: { _id: "x" } }, { itemId: "lost", data: { _id: "y" } }]);
        expect(create).toHaveBeenCalledWith("ActiveEffect", [{ _id: "gone" }], { keepId: true });
        expect(itemCreate).toHaveBeenCalledWith("ActiveEffect", [{ _id: "x" }], { keepId: true });
    });

    it("元の判定の構成で、同じカードの数字と選んだスートで出し直す(ダイアログは開かない)", async () => {
        vi.stubGlobal("game", { actors: new Map([["a", { id: "a", items: new Map() }]]) });
        const open = vi.spyOn(Flow, "open").mockResolvedValue(true);
        const message = checkMessage("m", "a");
        expect(await Flow.replayWithSuit(message, "spade")).toBe(true);
        expect(open.mock.calls[0][0]).toMatchObject({ isRecheck: true, recheckMessageId: "m", consumeUses: [],
            suitReplay: { suit: "spade", card: { name: "♣7", rank: 7 } } });
    });

    it.each([
        ["合うスート", "spade", played(), { cardCheckValue: 7 }],
        ["合わないスート", "heart", played(), { cardCheckValue: null, suitMismatch: true }],
    ])("%s", async (_label, suit, card, expected) => {
        const execute = vi.spyOn(Flow, "_execute").mockResolvedValue(true);
        const ctx = { type: "skillCheck", validSuits: ["spade"], suitReplay: { suit, card } };
        Flow._context = ctx;
        expect(await Flow._executeSuitReplay(ctx)).toBe(true);
        expect(execute.mock.calls[0][0]).toMatchObject({ suit, suitChangedFrom: "club", card: { name: "♣7" }, ...expected });
        Flow._context = null;
    });

    it("A は 11 か 21固定かを選び直す。やめたら判定を閉じる", async () => {
        const ace = vi.spyOn(Flow, "_handleAceChoice").mockResolvedValue(false);
        vi.spyOn(Flow, "_closeDialog").mockImplementation(() => {});
        vi.stubGlobal("game", { tnx: {} });
        const cancel = vi.spyOn(Flow, "cancel");
        const ctx = { type: "skillCheck", validSuits: ["spade"], suitReplay: { suit: "spade", card: played({ name: "♣A", rank: 1 }) } };
        Flow._context = ctx;
        expect(await Flow._executeSuitReplay(ctx)).toBe(false);
        expect(ace).toHaveBeenCalled();
        expect(cancel).toHaveBeenCalled();
        Flow._context = null;
    });
});

describe("フォーリングスターを宣言する", () => {
    function fixture(messages) {
        vi.stubGlobal("game", { messages: { contents: messages, get: id => messages.find(m => m.id === id) } });
        const actor = { id: "a", name: "キャスト" };
        const item = { id: "fs", name: "フォーリングスター", postDescriptionCard: vi.fn() };
        const usage = { _id: "u", type: "declaration", changesLastCheckSuit: true, consumeTargets: [{ type: "item", itemId: "", resource: "uses", amount: 1 }] };
        const deps = {
            chooseSuit: vi.fn().mockResolvedValue("spade"),
            planConsumption: vi.fn().mockResolvedValue([{ itemId: "fs", kind: "uses", amount: 1 }]),
            applyConsumption: vi.fn().mockResolvedValue(),
            notice: vi.fn().mockResolvedValue(),
            replayWithSuit: vi.fn().mockResolvedValue(true),
        };
        return { actor, item, usage, deps };
    }
    it("直前の判定を出し直してから使用回数を消費し、アイテムのカードを出す", async () => {
        const message = checkMessage("m", "a");
        const { actor, item, usage, deps } = fixture([message]);
        expect(await replay.useLastCheckSuitChange(actor, item, usage, deps)).toBe(true);
        expect(deps.chooseSuit).toHaveBeenCalledWith(message.flags.checkRecheck.playedCard);
        expect(deps.replayWithSuit).toHaveBeenCalledWith(message, "spade");
        expect(deps.applyConsumption).toHaveBeenCalled();
        expect(item.postDescriptionCard).toHaveBeenCalled();
    });
    it("出し直せないときは、理由を出して止め、何も消費しない", async () => {
        const { actor, item, usage, deps } = fixture([]);
        expect(await replay.useLastCheckSuitChange(actor, item, usage, deps)).toBe(false);
        expect(deps.notice).toHaveBeenCalledWith("スートを変える判定が見つかりません。");
        expect(deps.planConsumption).not.toHaveBeenCalled();
        expect(deps.applyConsumption).not.toHaveBeenCalled();
    });
    it("スートを選ばなかった・出し直しをやめたときは、何も消費しない", async () => {
        const message = checkMessage("m", "a");
        const a = fixture([message]);
        a.deps.chooseSuit.mockResolvedValue(null);
        expect(await replay.useLastCheckSuitChange(a.actor, a.item, a.usage, a.deps)).toBe(false);
        expect(a.deps.planConsumption).not.toHaveBeenCalled();
        const b = fixture([message]);
        b.deps.replayWithSuit.mockResolvedValue(false);
        expect(await replay.useLastCheckSuitChange(b.actor, b.item, b.usage, b.deps)).toBe(false);
        expect(b.deps.applyConsumption).not.toHaveBeenCalled();
        expect(b.item.postDescriptionCard).not.toHaveBeenCalled();
    });
});

describe("出し直しの置き換え", () => {
    it("再判定したカードでも置き換えられ、再判定の印は付けない。出したカードの記録を更新する", async () => {
        const { TnxSocketHandler } = await import("../../scripts/core/tnx-socket-handler.mjs");
        const message = checkMessage("m", "a", { rechecked: true });
        message.content = "<div></div>";
        vi.stubGlobal("game", { user: { isGM: true }, messages: new Map([["m", message]]), actors: new Map() });
        const patch = vi.spyOn(TnxSocketHandler, "applyMessagePatch").mockResolvedValue();
        vi.spyOn(Flow, "_rerunContinuation").mockResolvedValue();
        vi.spyOn(Flow, "_renderResultContent").mockResolvedValue("new");
        vi.spyOn(Flow, "_resolveReactionEffects").mockResolvedValue();
        const pc = played({ bountyUsed: 1 });
        expect(await Flow._applyRecheckReplacement({ ctx: { recheckMessageId: "m", actorId: "a", suitReplay: { suit: "spade", card: pc }, playedCard: pc },
            suit: "spade", result: { achievement: 12, success: true } })).toBe(true);
        const data = patch.mock.calls[0][1];
        expect(data).not.toHaveProperty(`flags.${S}.checkRecheck.rechecked`);
        expect(data[`flags.${S}.checkRecheck.playedCard`]).toEqual(pc);
    });
});

describe("宣言の用途から使う", () => {
    it("「直前の判定のカードのスートを変える」の宣言は、対象を決めずに出し直しへ進む(判定が無ければ理由を出して止める)", async () => {
        const { useDeclarationUsage } = await import("../../scripts/flow/item-activation.mjs");
        vi.stubGlobal("game", { messages: { contents: [] }, user: { targets: new Set() } });
        const notice = vi.spyOn(Flow, "noticeBlocked").mockResolvedValue();
        const item = { id: "fs", name: "フォーリングスター", postDescriptionCard: vi.fn() };
        const usage = { _id: "u", type: "declaration", changesLastCheckSuit: true, consumeTargets: [] };
        expect(await useDeclarationUsage({ id: "a" }, item, usage)).toBe(false);
        expect(notice).toHaveBeenCalledWith("スートを変える判定が見つかりません。");
        expect(item.postDescriptionCard).not.toHaveBeenCalled();
    });
});
