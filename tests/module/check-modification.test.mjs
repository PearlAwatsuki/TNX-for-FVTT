import { beforeAll, afterEach, describe, it, expect, vi } from "vitest";
import { JSDOM } from "jsdom";
import { TnxSocketHandler } from "../../scripts/core/tnx-socket-handler.mjs";
import * as dialogs from "../../scripts/ui/tnx-dialog.mjs";
import { AmountInputDialog } from "../../scripts/ui/tnx-dialog.mjs";
let Flow, render;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.utils.deepClone = structuredClone;
    ({ TnxCheckFlow: Flow, renderRecheckButton: render } = await import("../../scripts/flow/tnx-check-flow.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
/** 未解決のリアクションのカードを探す filter を持つ、カードの一覧。 */
const messagesOf = (...list) => Object.assign(new Map(list.map(m => [m.id, m])), { filter: () => [] });
function fixture(achievement = 8, extra = {}) {
    const dom = new JSDOM();
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("game", { user: { isGM: false }, messages: messagesOf(), actors: new Map([["a", { isOwner: true, items: new Map() }]]) });
    const flags = { checkRecheck: { actorId: "a", type: "skillCheck", skillIds: [], validSuits: ["spade"],
        targetValue: 10, requestMessageId: "request" },
        checkResult: { result: { achievement, success: achievement >= 10, targetValue: 10 } }, ...extra };
    const message = { id: "m", isAuthor: true, getFlag: (_scope, key) => flags[key],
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
        game.messages = messagesOf(message);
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
        game.messages = messagesOf(message);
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
        const player = { id: "p", active: true, name: "PL" };
        game.users = new Map([["p", player]]);
        game.users.activeGM = game.user = { id: "gm", isGM: true };
        game.actors.get("a").testUserPermission = user => user === player;
        game.messages.set("m", { ...message, update, toObject: () => ({}) });
        const confirm = vi.spyOn(dialogs, "confirmDialog").mockResolvedValue(true);
        vi.stubGlobal("foundry", { ...foundry, utils: { ...foundry.utils, cleanHTML: html => html } });
        // モックの削除演算子を、実機で JSON 化された形に直して RL へ渡す。
        const data = { ...patch.mock.lastCall[1] };
        expect(data["flags.tokyo-nova-axleration.checkMods"]).toBeInstanceOf(foundry.data.operators.ForcedDeletion);
        data["flags.tokyo-nova-axleration.checkMods"] = { "__$OPERATOR$__": "ForcedDeletion" };
        await TnxSocketHandler.commitMessagePatch({ messageId: "m", patch: data }, player);
        expect(confirm).toHaveBeenCalledOnce();
        expect(update.mock.lastCall[0]).toHaveProperty(["flags.tokyo-nova-axleration.checkMods"]);
        dom.window.close();
    });
    /** 依頼した人の画面で組んだ内容を、RL の画面で受け取る。 */
    function toRl(message, { owner = false } = {}) {
        const player = { id: "p", active: true, name: "PL" };
        game.users = new Map([["p", player]]);
        game.users.activeGM = game.user = { id: "gm", isGM: true };
        game.actors.get("a").testUserPermission = user => owner && user === player;
        const update = vi.fn();
        const card = { ...message, isAuthor: false, update, toObject: () => ({}) };
        game.messages = new Map([["m", card]]);
        vi.stubGlobal("foundry", { ...foundry, utils: { ...foundry.utils, cleanHTML: html => html } });
        TnxSocketHandler.applyMessagePatch.mockImplementation(async (m, data) => { await m.update(data); return true; });
        return { card, update, send: patch => TnxSocketHandler.commitMessagePatch({ messageId: "m", patch }, player) };
    }
    it("作者でも RL でもない人の手動修正は、RL の側で元の判定から計算し直し、続きの処理もそこで1回だけ行う", async () => {
        const { dom, message, patch, emit } = fixture(8);
        message.isAuthor = false;
        await Flow._applyCheckModify(message, { manual: { mod: 4, label: "手動修正" } });
        const sent = patch.mock.lastCall[1];
        // 依頼した側では、要求カードへの反映も続きの処理も行わない
        expect(emit).not.toHaveBeenCalled();
        expect(Flow._rerunContinuation).not.toHaveBeenCalled();
        const confirm = vi.spyOn(dialogs, "confirmDialog");
        const rl = toRl(message);
        await rl.send({ ...sent, content: "<p>書き換えた本文</p>", "flags.tokyo-nova-axleration.checkResult.result.diff": 99 });
        const written = rl.update.mock.lastCall[0];
        expect(written["flags.tokyo-nova-axleration.checkResult.result.achievement"]).toBe(12);
        expect(written["flags.tokyo-nova-axleration.checkResult.result.diff"]).toBe(2);
        expect(written["flags.tokyo-nova-axleration.checkMods"].rows).toEqual([{ label: "手動修正", value: 4 }]);
        expect(written.content).not.toContain("書き換えた本文");
        expect(confirm).not.toHaveBeenCalled();
        expect(emit).toHaveBeenCalledOnce();
        expect(Flow._rerunContinuation).toHaveBeenCalledOnce();
        dom.window.close();
    });
    it("手動修正の依頼に、行を2つ足すもの・前の行を書き換えるもの・21固定の判定は通さない", async () => {
        const row = { label: "手動修正", value: 4 };
        const { dom, message } = fixture(21, { checkResult: { result: { achievement: 21, fixedAt21: true } } });
        const rl = toRl(message);
        const patchOf = rows => ({ "flags.tokyo-nova-axleration.checkMods": { rows, achievement: 25 },
            "flags.tokyo-nova-axleration.checkResult.result.achievement": 25, content: "" });
        await expect(rl.send(patchOf([row]))).rejects.toThrow();
        message.getFlag("", "checkResult").result.fixedAt21 = false;
        await expect(rl.send(patchOf([row, row]))).rejects.toThrow();
        await expect(rl.send(patchOf([{ ...row, label: "ほか" }]))).rejects.toThrow();
        expect(rl.update).not.toHaveBeenCalled();
        dom.window.close();
    });
    it("判定した人でなくても再判定でき、RL が許可したら RL の側で続きの処理を行う", async () => {
        const { dom, message, patch } = fixture(8);
        message.isAuthor = false;
        game.messages = new Map([["m", message]]);
        vi.spyOn(Flow, "_renderResultContent").mockResolvedValue("new result");
        const recheck = () => Flow._applyRecheckReplacement({ ctx: { recheckMessageId: "m", actorId: "a", targetValue: 10 },
            card: { id: "new" }, suit: "spade", result: { achievement: 12, success: true } });
        expect(await recheck()).toBe(true);
        expect(Flow._rerunContinuation).not.toHaveBeenCalled();
        const sent = { ...patch.mock.lastCall[1], "flags.tokyo-nova-axleration.checkMods": { "__$OPERATOR$__": "ForcedDeletion" } };
        const confirm = vi.spyOn(dialogs, "confirmDialog").mockResolvedValue(true);
        const rl = toRl(message);
        await rl.send(sent);
        expect(confirm).toHaveBeenCalledOnce();
        expect(rl.update).toHaveBeenCalledOnce();
        expect(Flow._rerunContinuation).toHaveBeenCalledOnce();
        expect(Flow._rerunContinuation.mock.lastCall[2]).toMatchObject({ oldSuccess: false, messageId: "m" });
        dom.window.close();
    });
    it("カードに書き込めなかったら、続きの処理をしない", async () => {
        const { dom, message, patch, emit } = fixture(8);
        game.messages = new Map([["m", message]]);
        patch.mockResolvedValue(false);
        vi.spyOn(Flow, "_renderResultContent").mockResolvedValue("new result");
        await Flow._applyCheckModify(message, { manual: { mod: 4, label: "手動修正" } });
        expect(await Flow._applyRecheckReplacement({ ctx: { recheckMessageId: "m", actorId: "a", targetValue: 10 },
            card: { id: "new" }, suit: "spade", result: { achievement: 12, success: true } })).toBe(false);
        expect(emit).not.toHaveBeenCalled();
        expect(Flow._rerunContinuation).not.toHaveBeenCalled();
        dom.window.close();
    });
    it("再判定は能力が無くても誰でも始められる(再判定を付ける用途・再判定可能の欄はやめた)", async () => {
        const { dom, message } = fixture(0);
        vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
        const open = vi.spyOn(Flow, "open").mockResolvedValue();
        await Flow.startRecheck(message);
        expect(open).toHaveBeenCalledOnce();
        dom.window.close();
    });
    it("ファンブルのカード名を押しても何もしない(再判定を付ける用途はやめた)", async () => {
        const { dom, message } = fixture(0, { checkResult: { result: { fumble: true } } });
        document.body.innerHTML = '<div class="tnx-card"><span class="cr-card-name">♠K</span></div>';
        render(message, document.body);
        const clicked = vi.spyOn(Flow, "_onGrantAchievementClick").mockResolvedValue();
        document.querySelector(".cr-card-name").click();
        expect(clicked).not.toHaveBeenCalled();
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
    it("技能による事後修正(用途「判定を修正」)は無い: 手動修正・リアクション以外では何もしない", async () => {
        const { dom, message, patch } = fixture(8);
        const prompt = vi.spyOn(AmountInputDialog, "prompt");
        await Flow._applyCheckModify(message, { actor: { id: "a" }, skill: { name: "声援", system: { actions: [] } }, usageId: "u" });
        expect(prompt).not.toHaveBeenCalled();
        expect(patch).not.toHaveBeenCalled();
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
        // 判定者を持たない人も使える
        game.actors.get("a").isOwner = false;
        expect(Flow.canManageCheckResult(message)).toBe(true);
        expect(Flow.canManageCheckResult(null)).toBe(false);
        dom.window.close();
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
