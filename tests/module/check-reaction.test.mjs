import { beforeAll, afterEach, describe, it, expect, vi } from "vitest";
import { JSDOM } from "jsdom";
import { TnxSocketHandler } from "../../scripts/core/tnx-socket-handler.mjs";
import { checkReactionOutcome, canAcceptCheckReaction, CHECK_REACTION_FAILURE } from "../../scripts/rules/reaction.mjs";
import { updateCheckResultContent } from "../../scripts/chat/update-check-result.mjs";

const P = "flags.tokyo-nova-axleration.";
let Flow, completeCheckReaction;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.utils.deepClone = structuredClone;
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ completeCheckReaction } = await import("../../scripts/flow/check-reaction-flow.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const R = (achievement, over = {}) => ({ reactorUuid: `Actor.${achievement}`, reactorName: "R", mode: "other",
    achievement, established: true, ...over });

describe("checkReactionOutcome()（判定へのリアクションの勝敗・6-5）", () => {
    it("リアクションが無ければ達成値そのまま", () => {
        expect(checkReactionOutcome(12, [])).toEqual({ failed: false, effective: null, achievement: 12 });
    });
    it("受動有利: 同値はリアクションの勝ち=判定は失敗し達成値 0", () => {
        expect(checkReactionOutcome(12, [R(12)])).toMatchObject({ failed: true, achievement: 0 });
    });
    it("判定が上回ればリアクションの負け", () => {
        expect(checkReactionOutcome(13, [R(12)])).toMatchObject({ failed: false, achievement: 13 });
    });
    it("成立しなかったリアクションは数えない・成立の最高値1件で比べる", () => {
        expect(checkReactionOutcome(10, [R(15, { established: false })])).toMatchObject({ failed: false });
        expect(checkReactionOutcome(10, [R(5), R(11)]).effective.achievement).toBe(11);
    });
});

describe("canAcceptCheckReaction()（受付の可否）", () => {
    const base = { checkResult: { result: { achievement: 10 } }, checkRecheck: { type: "skillCheck" } };
    it("通常の判定・リアクションの判定のカードは受け付けられる", () => {
        expect(canAcceptCheckReaction(base)).toBe(true);
    });
    it("既にリアクションを受けた判定にも、別のキャラクターがリアクションできる(2026-12-12)", () => {
        expect(canAcceptCheckReaction({ ...base, checkReaction: { reactions: [{}], failed: false } })).toBe(true);
    });
    it.each([
        ["攻撃・対決のカード", { attackCheck: {} }],
        ["リアクションで失敗した判定", { checkReaction: { reactions: [{}], failed: true } }],
        ["制御判定", { checkRecheck: { type: "controlCheck" } }],
        ["ファンブル", { checkResult: { result: { fumble: true } } }],
        ["スート不一致", { checkResult: { result: { suitMismatch: true } } }],
        ["判定のカードでない", { checkRecheck: null }],
    ])("%s は受け付けない", (_label, over) => {
        expect(canAcceptCheckReaction({ ...base, ...over })).toBe(false);
    });
});

describe("updateCheckResultContent()（リアクションによる失敗の表示）", () => {
    const content = '<div class="tnx-card__body"><div class="tnx-card__field"><span class="tnx-card__field-label">達成値</span><span class="tnx-card__field-value--total">12</span></div></div>';
    it("目標値の無い判定にも失敗の行と理由を足し、覆れば外す", () => {
        const dom = new JSDOM();
        vi.stubGlobal("document", dom.window.document);
        const failed = updateCheckResultContent(content, { achievement: 0, success: false, reactionFailed: CHECK_REACTION_FAILURE },
            { showSuccess: true, removeBanner: true });
        const host = document.createElement("div"); host.innerHTML = failed;
        expect(host.querySelector(".tnx-card__result--failure").textContent).toContain(CHECK_REACTION_FAILURE);
        expect(host.querySelector(".tnx-card__field-value--total").textContent).toBe("0");
        const restored = updateCheckResultContent(failed, { achievement: 12, success: null, reactionFailed: null },
            { showSuccess: false, removeBanner: true });
        host.innerHTML = restored;
        expect(host.querySelector(".tnx-card__result--failure, .tnx-card__result--success")).toBeNull();
        expect(host.querySelector(".tnx-card__field-value--total").textContent).toBe("12");
        dom.window.close();
    });
});

function fixture({ achievement = 12, targetValue = null, checkReaction = { reactions: [], achievement: 12, failed: false }, extra = {} } = {}) {
    const dom = new JSDOM();
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("game", { user: { isGM: true }, actors: new Map(), messages: new Map() });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn() } });
    const flags = {
        checkRecheck: { actorId: "a", type: "skillCheck", skillIds: [], validSuits: ["spade"], targetValue },
        checkResult: { result: { achievement, success: targetValue === null ? null : achievement >= targetValue, targetValue } },
        checkReaction, ...extra,
    };
    const message = { id: "m", getFlag: (_scope, key) => flags[key],
        content: `<div class="tnx-card__body"><div class="tnx-card__field"><span class="tnx-card__field-label">達成値</span><span class="tnx-card__field-value--total">${achievement}</span></div></div>` };
    game.messages.set("m", message);
    const patch = vi.spyOn(TnxSocketHandler, "applyMessagePatch").mockResolvedValue();
    vi.spyOn(TnxSocketHandler, "emitCheckResult").mockImplementation(() => {});
    const rerun = vi.spyOn(Flow, "_rerunContinuation").mockResolvedValue();
    return { dom, message, flags, patch, rerun };
}

describe("判定へのリアクションの適用（_applyCheckModify の再計算）", () => {
    it("リアクションが勝てば判定は失敗・達成値 0、継続処理を失敗の結果で再実行する", async () => {
        const { dom, message, patch, rerun } = fixture();
        await Flow._applyCheckModify(message, { checkReactions: [R(12)] });
        const data = patch.mock.calls[0][1];
        expect(data[P + "checkResult.result.achievement"]).toBe(0);
        expect(data[P + "checkResult.result.success"]).toBe(false);
        expect(data[P + "checkResult.result.reactionFailed"]).toBe(CHECK_REACTION_FAILURE);
        expect(data[P + "checkReaction"]).toMatchObject({ achievement: 12, failed: true, reactions: [R(12)] });
        // 修正の行は積まない
        expect(data[P + "checkMods"]).toBeUndefined();
        expect(rerun.mock.calls[0][1]).toMatchObject({ achievement: 0, success: false, reactionFailed: CHECK_REACTION_FAILURE });
        dom.window.close();
    });
    it("リアクションが負ければ判定はそのまま", async () => {
        const { dom, message, patch } = fixture({ achievement: 14, checkReaction: { reactions: [], achievement: 14, failed: false } });
        await Flow._applyCheckModify(message, { checkReactions: [R(12)] });
        const data = patch.mock.calls[0][1];
        expect(data[P + "checkResult.result.achievement"]).toBe(14);
        expect(data[P + "checkResult.result.reactionFailed"]).toBeNull();
        expect(data[P + "checkReaction"].failed).toBe(false);
        dom.window.close();
    });
    it("事後修正はリアクション前の達成値に足し、勝敗を導き直す（目標値つき）", async () => {
        const { dom, message, patch } = fixture({ achievement: 0, targetValue: 10,
            checkReaction: { reactions: [R(12)], achievement: 12, failed: true } });
        message.getFlag("", "checkResult").result.reactionFailed = CHECK_REACTION_FAILURE;
        await Flow._applyCheckModify(message, { manual: { mod: 3, label: "修正" } });
        const data = patch.mock.calls[0][1];
        expect(data[P + "checkResult.result.achievement"]).toBe(15);
        expect(data[P + "checkResult.result.success"]).toBe(true);
        expect(data[P + "checkResult.result.diff"]).toBe(5);
        expect(data[P + "checkReaction"]).toMatchObject({ achievement: 15, failed: false });
        const host = document.createElement("div"); host.innerHTML = data.content;
        expect(host.querySelector(".tnx-card__result--success")).not.toBeNull();
        dom.window.close();
    });
    it("目標値の無い判定は、失敗が外れると受付時の成否（null）へ戻る", async () => {
        const { dom, message, patch } = fixture({ achievement: 0,
            checkReaction: { reactions: [R(12)], achievement: 12, success: null, failed: true } });
        Object.assign(message.getFlag("", "checkResult").result, { success: false, reactionFailed: CHECK_REACTION_FAILURE });
        await Flow._applyCheckModify(message, { manual: { mod: 3, label: "修正" } });
        const data = patch.mock.calls[0][1];
        expect(data[P + "checkResult.result.achievement"]).toBe(15);
        expect(data[P + "checkResult.result.success"]).toBeNull();
        const host = document.createElement("div"); host.innerHTML = data.content;
        expect(host.querySelector(".tnx-card__result--failure, .tnx-card__result--success")).toBeNull();
        dom.window.close();
    });
    it("21固定の判定もリアクションに負ければ失敗する", async () => {
        const { dom, message, patch } = fixture({ achievement: 21, checkReaction: { reactions: [], achievement: 21, failed: false } });
        message.getFlag("", "checkResult").result.fixedAt21 = true;
        await Flow._applyCheckModify(message, { checkReactions: [R(21)] });
        expect(patch.mock.calls[0][1][P + "checkResult.result.achievement"]).toBe(0);
        dom.window.close();
    });
    it("リアクションの結果カードには成否の行を足さない（欄が被弾/リアクション成功で示す）", async () => {
        const { dom, message, patch } = fixture({ extra: { attackReaction: { attackMessageId: "attack" } } });
        await Flow._applyCheckModify(message, { checkReactions: [R(12)] });
        const host = document.createElement("div"); host.innerHTML = patch.mock.calls[0][1].content;
        expect(host.querySelector(".tnx-card__result--failure")).toBeNull();
        dom.window.close();
    });
});

describe("completeCheckReaction()（リアクションの判定の完了）", () => {
    it("キャラごとに1回記録し、再解決（allowResolved）は同じリアクターを置き換える", async () => {
        const { dom, message, patch } = fixture();
        const payload = { reactorUuid: "Actor.r", reactorName: "R", mode: "other" };
        await completeCheckReaction(message, payload, { achievement: 13 });
        expect(patch.mock.calls[0][1][P + "checkReaction"].reactions).toEqual([
            { reactorUuid: "Actor.r", reactorName: "R", mode: "other", achievement: 13, established: true, suitMismatch: false }]);
        message.getFlag("", "checkReaction").reactions = patch.mock.calls[0][1][P + "checkReaction"].reactions;
        await completeCheckReaction(message, payload, { achievement: 20 });
        expect(patch).toHaveBeenCalledTimes(1);
        await completeCheckReaction(message, payload, { achievement: 9 }, { allowResolved: true });
        const last = patch.mock.lastCall[1];
        expect(last[P + "checkReaction"].reactions[0].achievement).toBe(9);
        expect(last[P + "checkReaction"].failed).toBe(false);
        dom.window.close();
    });
    it("ファンブル・スート不一致・リアクションを受けて失敗した判定は不成立", async () => {
        const { dom, message, patch } = fixture();
        await completeCheckReaction(message, { reactorUuid: "Actor.r" }, { achievement: 0, reactionFailed: CHECK_REACTION_FAILURE });
        expect(patch.mock.calls[0][1][P + "checkReaction"].reactions[0].established).toBe(false);
        expect(patch.mock.calls[0][1][P + "checkReaction"].failed).toBe(false);
        dom.window.close();
    });
});

describe("再判定（リアクションのやり直しはしない）", () => {
    it("保存済みのリアクションで勝敗を導き直す", async () => {
        const { dom, patch } = fixture({ achievement: 0, checkReaction: { reactions: [R(12)], achievement: 12, failed: true } });
        vi.spyOn(Flow, "_renderResultContent").mockResolvedValue("new");
        await Flow._applyRecheckReplacement({ ctx: { recheckMessageId: "m", actorId: "a", targetValue: null },
            card: { id: "c" }, suit: "spade", result: { achievement: 15, success: null } });
        const data = patch.mock.lastCall[1];
        expect(data[P + "checkResult"].result).toMatchObject({ achievement: 15, reactionFailed: null });
        expect(data[P + "checkReaction"]).toMatchObject({ achievement: 15, failed: false });
        await Flow._applyRecheckReplacement({ ctx: { recheckMessageId: "m", actorId: "a", targetValue: null },
            card: { id: "c" }, suit: "spade", result: { achievement: 11, success: null } });
        expect(patch.mock.lastCall[1][P + "checkResult"].result).toMatchObject({ achievement: 0, success: false,
            reactionFailed: CHECK_REACTION_FAILURE });
        dom.window.close();
    });
});
