import { beforeAll, afterEach, describe, it, expect, vi } from "vitest";
import { JSDOM } from "jsdom";
import { TnxSocketHandler } from "../../scripts/core/tnx-socket-handler.mjs";
import { AmountInputDialog } from "../../scripts/ui/tnx-dialog.mjs";
let Flow, render;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.utils.deepClone = structuredClone;
    ({ TnxCheckFlow: Flow, renderRecheckButton: render } = await import("../../scripts/flow/tnx-check-flow.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function fixture(achievement = 8, extra = {}) {
    const dom = new JSDOM();
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("game", { user: { isGM: false }, actors: new Map([["a", { isOwner: true, items: new Map() }]]) });
    const flags = { checkRecheck: { actorId: "a", type: "skillCheck", skillIds: [], validSuits: ["spade"],
        allowRecheck: true, targetValue: 10, requestMessageId: "request" },
        checkResult: { result: { achievement, success: achievement >= 10, targetValue: 10 } }, ...extra };
    const message = { id: "m", getFlag: (_scope, key) => flags[key],
        content: `<div class="tnx-card"><div class="tnx-card__field"><span class="tnx-card__field-label">達成値</span><span class="tnx-card__field-value--total">${achievement}</span></div><div class="tnx-card__result tnx-card__result--failure">失敗</div></div>` };
    const patch = vi.spyOn(TnxSocketHandler, "applyMessagePatch").mockResolvedValue();
    const emit = vi.spyOn(TnxSocketHandler, "emitCheckResult").mockImplementation(() => {});
    vi.spyOn(Flow, "_rerunContinuation").mockResolvedValue();
    return { dom, message, patch, emit };
}
describe("manual result correction", () => {
    it("writes rechecked damage contributions to the attack used for damage resolution", async () => {
        const { dom, message, patch } = fixture(8, { attackCheck: { state: "open", targets: [],
            damageType: "I", damageBonuses: [{ formula: "1" }] } });
        game.messages = new Map([[message.id, message]]);
        const previous = foundry.applications.handlebars;
        foundry.applications.handlebars = { renderTemplate: vi.fn().mockResolvedValue("attack") };
        try {
            const rows = [{ formula: "5", source: "skill" }];
            await Flow._applyRecheckReplacement({ ctx: { recheckMessageId: message.id, actorId: "a",
                attack: { isAttack: true, category: "physical", damageType: "X", damageBonuses: rows, damageTypeOptions: ["X"] } },
                suit: "spade", result: { achievement: 12, fumble: false }, cardCheckValue: 5 });
            const updated = patch.mock.calls[0][1];
            expect(updated["flags.tokyo-nova-axleration.attackCheck.damageBonuses"]).toEqual(rows);
            expect(updated["flags.tokyo-nova-axleration.attackCheck.damageType"]).toBe("X");
            expect(updated["flags.tokyo-nova-axleration.attackCheck.achievement"]).toBe(12);
        } finally { foundry.applications.handlebars = previous; dom.window.close(); }
    });
    it.each(["flag", "legacy"])("keeps a mismatch immutable but allows a fresh card (%s)", async format => {
        const { dom, message, patch, emit } = fixture(0, { checkResult: { result: {
            achievement: 0, success: false, ...(format === "flag" ? { suitMismatch: true } : {}),
        } } });
        if (format === "legacy") message.content += '<span class="cr-badge cr-badge--mismatch">スート不一致</span>';
        vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
        const prompt = vi.spyOn(AmountInputDialog, "prompt");
        const open = vi.spyOn(Flow, "open").mockResolvedValue();
        expect(Flow.recheckBlockReason(message)).toBeNull();
        await Flow.startRecheck(message);
        expect(open.mock.calls[0][0]).toMatchObject({ isRecheck: true, recheckMessageId: message.id, consumeUses: [] });
        await Flow.manualEditAchievement(message);
        await Flow._applyCheckModify(message, { manual: { mod: 12, overrideTo: 12 } });
        await Flow._applyCheckModify(message, { consumeUses: [{ itemId: "limited" }] });
        expect(prompt).not.toHaveBeenCalled();
        expect(patch).not.toHaveBeenCalled();
        expect(emit).not.toHaveBeenCalled();
        dom.window.close();
    });
    it.each(["mismatch", "fumble"])("replaces a failed attack and reopens its first defense (%s)", async cause => {
        const { dom, message, patch } = fixture(0, {
            attackCheck: { state: cause === "mismatch" ? "miss" : "fumble",
                targets: [{ uuid: "defender", state: "miss", resolution: null, controlValue: 4 }] },
            checkResult: { result: { achievement: 0, suitMismatch: cause === "mismatch", fumble: cause === "fumble" } },
        });
        vi.stubGlobal("fromUuid", vi.fn().mockResolvedValue({ system: { life: { totalControl: 7 } } }));
        game.messages = new Map([[message.id, message]]);
        const previous = foundry.applications.handlebars;
        foundry.applications.handlebars = { renderTemplate: vi.fn().mockResolvedValue("new attack") };
        try {
            const result = { achievement: 12, suitMismatch: false, fumble: false };
            await Flow._applyRecheckReplacement({ ctx: { recheckMessageId: "m", actorId: "a",
                attack: { isAttack: true, confrontation: [{ value: "dodge" }] } },
                suit: "heart", result, cardCheckValue: 8 });
            const data = patch.mock.calls[0][1];
            const prefix = "flags.tokyo-nova-axleration.";
            expect(data[prefix + "checkRecheck.rechecked"]).toBe(true);
            expect(data[prefix + "checkResult"].result).toEqual(result);
            expect(data[prefix + "attackCheck.state"]).toBe("active");
            expect(data[prefix + "attackCheck.targets"][0]).toMatchObject({ state: "pending", controlValue: 7, diff: null });
            expect(data.content).toBe("new attack");
        } finally { foundry.applications.handlebars = previous; dom.window.close(); }
    });
    it.each([{ rechecked: true }, { damageRolled: true }])("preserves timing and once-only restrictions %j", flags => {
        const { dom, message } = fixture(0, { checkRecheck: flags, attackCheck: flags,
            checkResult: { result: { suitMismatch: true } } });
        expect(Flow.recheckBlockReason(message)).toMatch(/再判定済み|ダメージ算出後/);
        dom.window.close();
    });
    it("resolves an unopposed attack against the new suit's control on recovery", async () => {
        const { rebuildRecheckedTargets } = await import("../../scripts/flow/attack-flow.mjs");
        vi.stubGlobal("fromUuid", vi.fn().mockResolvedValue({ system: { life: { totalControl: 7 } } }));
        const targets = await rebuildRecheckedTargets([{ uuid: "defender", state: "miss", resolution: null, controlValue: 4 }],
            { achievement: 12, suit: "heart", controlOnly: true, isAttack: true });
        expect(targets[0]).toMatchObject({ state: "hit", resolution: "none", controlValue: 7, diff: 5 });
    });
    it.each(["reaction", "covering"])("checks the parent attack's damage timing for %s", async key => {
        const { dom, message, patch } = fixture(0, { checkRecheck: { actorId: "a", [key]: { attackMessageId: "attack" } } });
        game.messages = new Map([["attack", { getFlag: () => ({ damageRolled: true }) }]]);
        vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
        expect(Flow.recheckBlockReason(message)).toContain("ダメージ算出後");
        await Flow._applyCheckModify(message);
        expect(patch).not.toHaveBeenCalled();
        dom.window.close();
    });
    it.each([true, false])("replaces the result and rendered card with the new suit outcome (mismatch=%s)", async mismatch => {
        const { dom, message, patch } = fixture(0, { checkResult: { result: { suitMismatch: true, success: false, achievement: 0 } } });
        game.messages = new Map([["m", message]]);
        const renderResult = vi.spyOn(Flow, "_renderResultContent").mockResolvedValue("new result");
        const result = { achievement: mismatch ? 0 : 15, success: !mismatch, diff: mismatch ? null : 5, suitMismatch: mismatch };
        await Flow._applyRecheckReplacement({ ctx: { recheckMessageId: "m", actorId: "a", targetValue: 10 },
            card: { id: "new" }, suit: mismatch ? "heart" : "spade", result, suitMismatch: mismatch });
        const data = patch.mock.lastCall[1];
        expect(renderResult.mock.lastCall[0]).toMatchObject({ isRecheck: true, result, suitMismatch: mismatch });
        expect(data["flags.tokyo-nova-axleration.checkResult"].result).toEqual(result);
        expect(data["flags.tokyo-nova-axleration.checkRecheck.rechecked"]).toBe(true);
        expect(data.content).toBe("new result");
        dom.window.close();
    });
    it("再判定は、作者でない人の依頼を RL が書き込むときも事後修正を消す", async () => {
        const { dom, message, patch } = fixture(8, { checkMods: { rows: [{ label: "事後修正", value: 3 }] } });
        game.messages = new Map([["m", message]]);
        vi.spyOn(Flow, "_renderResultContent").mockResolvedValue("new result");
        await Flow._applyRecheckReplacement({ ctx: { recheckMessageId: "m", actorId: "a", targetValue: 10 },
            card: { id: "new" }, suit: "spade", result: { achievement: 12, success: true } });
        const update = vi.fn();
        game.messages.set("m", { ...message, update });
        await TnxSocketHandler.commitMessagePatch({ messageId: "m", patch: patch.mock.lastCall[1] });
        expect(update.mock.lastCall[0]).toHaveProperty(["flags.tokyo-nova-axleration.checkMods"]);
        dom.window.close();
    });
    it("requires an ability for an owner's recheck and accepts a declaration grant", async () => {
        const { dom, message } = fixture(0);
        message.getFlag("", "checkRecheck").allowRecheck = false;
        vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
        const open = vi.spyOn(Flow, "open").mockResolvedValue();
        await Flow.startRecheck(message);
        expect(open).not.toHaveBeenCalled();
        await Flow.startRecheck(message, { granted: true });
        expect(open).toHaveBeenCalledOnce();
        dom.window.close();
    });
    it("uses the played card name as the grant target when a fumble has no achievement", async () => {
        const { dom, message } = fixture(0, { checkResult: { result: { fumble: true } } });
        document.body.innerHTML = '<div class="tnx-card"><span class="cr-card-name">♠K</span></div>';
        render(message, document.body);
        render(message, document.body);
        const clicked = vi.spyOn(Flow, "_onGrantAchievementClick").mockResolvedValue();
        const name = document.querySelector(".cr-card-name");
        name.click();
        expect(clicked).not.toHaveBeenCalled();
        vi.spyOn(Flow, "peekAchievementAction").mockReturnValue({ kind: "recheck" });
        name.click();
        expect(clicked).toHaveBeenCalledOnce();
        expect(clicked).toHaveBeenCalledWith(message);
        dom.window.close();
    });
    it("allows only the GM final ruling to modify fixed 21", async () => {
        const { dom, message, patch } = fixture(21, { checkResult: { result: { fixedAt21: true, achievement: 21 } } });
        vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
        const manual = { mod: 1, label: "裁定" };
        await Flow._applyCheckModify(message, { manual });
        game.user.isGM = true;
        await Flow._applyCheckModify(message);
        expect(patch).not.toHaveBeenCalled();
        await Flow._applyCheckModify(message, { manual });
        expect(patch.mock.calls[0][1]["flags.tokyo-nova-axleration.checkResult.result.achievement"]).toBe(22);
        dom.window.close();
    });
    it("技能で修正するときは、技能が出した値を技能の名前で積む(〈声援〉・2026-12-13)", async () => {
        const { dom, message, patch } = fixture(8);
        await Flow._applyCheckModify(message, { actor: { id: "a" }, skill: { name: "声援" }, provided: { mod: 4, label: "声援" } });
        const updated = patch.mock.calls[0][1];
        expect(updated["flags.tokyo-nova-axleration.checkResult.result.achievement"]).toBe(12);
        expect(updated["flags.tokyo-nova-axleration.checkMods"].rows).toEqual([{ label: "声援", value: 4 }]);
        dom.window.close();
    });
    it("keeps an established zero editable", async () => {
        const { dom, message, patch } = fixture(0);
        expect(Flow.recheckBlockReason(message)).toBeNull();
        await Flow._applyCheckModify(message, { manual: { mod: 12, label: "manual" } });
        expect(patch.mock.calls[0][1]["flags.tokyo-nova-axleration.checkResult.result.success"]).toBe(true);
        dom.window.close();
    });
    it("目標値の無い判定を手で直しても、成否は「なし」のまま(失敗にしない)", async () => {
        const { dom, message, patch, emit } = fixture(8, {
            checkRecheck: { actorId: "a", type: "skillCheck", targetValue: null, requestMessageId: "request" },
            checkResult: { result: { achievement: 8, success: null, targetValue: null } } });
        message.content = '<div class="tnx-card"><div class="tnx-card__field"><span class="tnx-card__field-label">達成値</span><span class="tnx-card__field-value--total">8</span></div></div>';
        await Flow._applyCheckModify(message, { manual: { mod: 3, label: "manual" } });
        const data = patch.mock.calls[0][1];
        expect(data["flags.tokyo-nova-axleration.checkResult.result.success"]).toBeNull();
        expect(emit.mock.calls[0][2].success).toBeNull();
        const host = document.createElement("div"); host.innerHTML = data.content;
        expect(host.querySelector(".tnx-card__result--success, .tnx-card__result--failure")).toBeNull();
        dom.window.close();
    });
    it.each([[8, 4, true, 2], [12, -5, false, null]])("updates %s by %s in flags, content and request", async (old, mod, success, diff) => {
        const { dom, message, patch, emit } = fixture(old);
        await Flow._applyCheckModify(message, { manual: { mod, label: "manual" } });
        const data = patch.mock.calls[0][1];
        expect(data["flags.tokyo-nova-axleration.checkResult.result.success"]).toBe(success);
        expect(data["flags.tokyo-nova-axleration.checkResult.result.diff"]).toBe(diff);
        const host = document.createElement("div"); host.innerHTML = data.content;
        expect(host.querySelector(".tnx-card__field-value--total").textContent).toBe(String(old + mod));
        expect(host.querySelector(success ? ".tnx-card__result--success" : ".tnx-card__result--failure")).not.toBeNull();
        expect(host.querySelector(success ? ".tnx-card__result--failure" : ".tnx-card__result--success")).toBeNull();
        expect(emit.mock.calls[0][2].success).toBe(success);
        dom.window.close();
    });
    it("recomputes all resolved attack targets against their stored defense", async () => {
        const { dom, message, patch } = fixture(8, { attackCheck: { achievement: 8, suit: "spade", state: "active",
            targets: [
                { uuid: "one", state: "miss", resolution: "none", controlValue: 10 },
                { uuid: "two", state: "miss", resolution: "none", controlValue: 15 },
            ] } });
        await Flow._applyCheckModify(message, { manual: { mod: 4, label: "manual" } });
        expect(patch.mock.calls[0][1]["flags.tokyo-nova-axleration.attackCheck.targets"].map(t => t.state))
            .toEqual(["hit", "miss"]);
        dom.window.close();
    });
    it("permits everyone through the menu, with no card buttons", () => {
        const { dom, message } = fixture();
        document.body.innerHTML = message.content;
        render(message, document.body);
        expect(document.querySelector("button")).toBeNull();
        expect(Flow.canManageCheckResult(message)).toBe(true);
        // 判定者を持たない人も使える(2026-12-12 計画 タスク7)
        game.actors.get("a").isOwner = false;
        expect(Flow.canManageCheckResult(message)).toBe(true);
        expect(Flow.canManageCheckResult(null)).toBe(false);
        dom.window.close();
    });
    describe("スート不一致を解除（手動）", () => {
        const mismatch = (extra = {}, result = {}) => {
            const f = fixture(0, { checkResult: { result: { achievement: 0, success: false, suitMismatch: true, targetValue: 10, ...result } }, ...extra });
            f.message.content = '<div class="tnx-card"><div class="cr-card-row"><span class="cr-badges"><span class="cr-badge cr-badge--mismatch">スート不一致</span></span></div>'
                + '<div class="tnx-card__field"><span class="tnx-card__field-label">達成値</span><span class="tnx-card__field-value--total">0</span></div>'
                + '<div class="tnx-card__section"><div class="cr-mismatch-label">判定不成立</div></div><div class="tnx-card__body"></div></div>';
            vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
            return f;
        };
        it("RL だけが使え、新しい達成値で判定を成立させる", async () => {
            const { dom, message, patch } = mismatch();
            const prompt = vi.spyOn(AmountInputDialog, "prompt").mockResolvedValue(13);
            expect(Flow.canUnlockSuitMismatch(message)).toBe(false);
            await Flow.unlockSuitMismatch(message);
            expect(prompt).not.toHaveBeenCalled();
            game.user.isGM = true;
            expect(Flow.canUnlockSuitMismatch(message)).toBe(true);
            await Flow.unlockSuitMismatch(message);
            const data = patch.mock.calls[0][1];
            const p = "flags.tokyo-nova-axleration.";
            expect(data[p + "checkResult.result.suitMismatch"]).toBe(false);
            expect(data[p + "checkResult.result.achievement"]).toBe(13);
            expect(data[p + "checkResult.result.success"]).toBe(true);
            expect(data[p + "checkResult.result.diff"]).toBe(3);
            expect(data[p + "checkMods"].rows).toEqual([{ label: "スート不一致を解除", value: 13, overrideTo: 13 }]);
            const host = document.createElement("div"); host.innerHTML = data.content;
            expect(host.querySelector(".cr-badge--mismatch, .cr-mismatch-label, .tnx-card__section")).toBeNull();
            expect(host.querySelector(".tnx-card__result-text").textContent).toContain("成功 目標値 10 差分値 +3");
            expect(host.querySelector(".tnx-card__field-value--total").textContent).toBe("13");
            dom.window.close();
        });
        it("不一致でないカードには出さない", () => {
            const { dom, message } = fixture(8);
            game.user.isGM = true;
            expect(Flow.canUnlockSuitMismatch(message)).toBe(false);
            dom.window.close();
        });
        it("目標値の無い判定は成否を持たない", async () => {
            const { dom, message, patch } = mismatch({ checkRecheck: { actorId: "a", type: "skillCheck", targetValue: null } }, { targetValue: null });
            game.user.isGM = true;
            vi.spyOn(AmountInputDialog, "prompt").mockResolvedValue(9);
            await Flow.unlockSuitMismatch(message);
            expect(patch.mock.calls[0][1]["flags.tokyo-nova-axleration.checkResult.result.success"]).toBeNull();
            dom.window.close();
        });
        it.each([[[{ value: "dodge" }], "pending", null], [[], "hit", "none"]])(
            "攻撃は対象をリアクション待ちから解決し直す(対決 %j)", async (confrontation, state, resolution) => {
            const { dom, message, patch } = mismatch({ attackCheck: { achievement: 0, suit: "heart", state: "miss", confrontation, isAttack: true,
                targets: [{ uuid: "defender", state: "miss", resolution: "mismatch", controlValue: 4 }] } });
            vi.stubGlobal("fromUuid", vi.fn().mockResolvedValue({ system: { life: { totalControl: 7 } } }));
            game.user.isGM = true;
            game.messages = new Map([[message.id, message]]);
            vi.spyOn(AmountInputDialog, "prompt").mockResolvedValue(12);
            const attackFlow = await import("../../scripts/flow/attack-flow.mjs");
            const refresh = vi.spyOn(attackFlow, "refreshReactionCardsAfterRecheck").mockResolvedValue();
            await Flow.unlockSuitMismatch(message);
            const data = patch.mock.calls[0][1];
            expect(data["flags.tokyo-nova-axleration.attackCheck.state"]).toBe("active");
            expect(data["flags.tokyo-nova-axleration.attackCheck.targets"][0]).toMatchObject({ state, resolution });
            expect(refresh.mock.calls[0][1].wholeFail).toBe(false);
            dom.window.close();
        });
    });
    it("lets a non-owner open the manual edit", async () => {
        const { dom, message } = fixture();
        game.actors.get("a").isOwner = false;
        const prompt = vi.spyOn(AmountInputDialog, "prompt").mockResolvedValue(null);
        await Flow.manualEditAchievement(message);
        expect(prompt).toHaveBeenCalled();
        dom.window.close();
    });
});
