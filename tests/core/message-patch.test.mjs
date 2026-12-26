import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { TnxSocketHandler } from "../../scripts/core/tnx-socket-handler.mjs";
import { reactionEffectPatch } from "../../scripts/rules/reaction-effects.mjs";
import { resolveTargetDefense } from "../../scripts/rules/reaction.mjs";
import { negatedCheckMods } from "../../scripts/rules/miracle.mjs";
import * as dialogs from "../../scripts/ui/tnx-dialog.mjs";

const prefix = "flags." + SYSTEM_ID + ".";
const data = fields => Object.fromEntries(Object.entries(fields).map(([k, v]) => [prefix + k, v]));
let user, message, flags, rl, actor, confirm;
const target = { uuid: "Actor.a", name: "A" };
const send = (patch, sender = user) => TnxSocketHandler.commitMessagePatch({ messageId: "m", patch }, sender);
const denied = async (patch, sender = user) => {
    await expect(send(patch, sender)).rejects.toThrow();
    expect(message.update).not.toHaveBeenCalled();
};
beforeEach(() => {
    user = { id: "pl", name: "P", active: true };
    rl = { id: "gm", isGM: true, active: true };
    actor = { ...target, id: "a", testUserPermission: (who, level) => who === user && level === "OWNER" };
    user.character = actor;
    flags = { usageEffects: { targets: [target], effects: [{ process: { hostUuid: "Actor.a.Item.i", _id: "run" } }] } };
    message = { id: "m", content: "before", author: rl, getFlag: (_, k) => flags[k],
        toObject: () => ({ flags }), update: vi.fn().mockResolvedValue(undefined) };
    const users = new Map([[user.id, user], [rl.id, rl]]);
    users.activeGM = rl;
    vi.stubGlobal("game", { user: rl, users, messages: new Map([["m", message]]), actors: new Map([[actor.id, actor]]) });
    confirm = vi.spyOn(dialogs, "confirmDialog").mockResolvedValue(false);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("カードへの記帳依頼", () => {
    const toggle = data({ "usageEffects.targets": [{ ...target, included: false }] });
    it("本人確認済みの接続中のユーザーだけが依頼できる", async () => {
        await denied(toggle, null);
        await denied(toggle, { ...user, isGM: true });
        user.active = false;
        await denied(toggle);
    });
    it("内緒話の宛先とブラインドを確認する", async () => {
        message.whisper = ["other"];
        await denied(toggle);
        message.whisper.push(user.id);
        message.blind = true;
        await denied(toggle);
        message.blind = false;
        await send(toggle);
        expect(message.update).toHaveBeenCalledWith(toggle);
    });
    it.each([{ content: "text" }, { whisper: [] }, { "flags.other.x": true }, data({ "usageEffects.effects": [] }),
        data({ "processRuns.i_other": true }), data({ "usageEffects.targets": [{ ...target, uuid: "Actor.b", included: false }] }),
        data({ "usageEffects.targets": [] }), data({ "checkResult.result.achievement": 0 })])("無関係な変更を混ぜたら全体を拒否 %#", async patch => {
        await denied({ ...toggle, ...patch });
        expect(confirm).not.toHaveBeenCalled();
    });
    it("元のカードに載っている処理の実行印だけを許可する", async () => {
        const p = data({ "processRuns.i_run": true });
        await send(p);
        expect(message.update).toHaveBeenCalledWith(p);
    });
    it("配布先だけでなく受領記録を照合する", async () => {
        flags.bountyGrant = { amount: 3, targets: [target], received: {} };
        const p = data({ "bountyGrant.received": { "Actor.a": true } });
        actor.getFlag = () => ({});
        await denied(p);
        actor.getFlag = () => ({ bountyGrant_m: { kind: "bountyGrant", amount: 3 } });
        await send(p);
        expect(message.update).toHaveBeenCalledWith(p);
    });
    it("コネの取得は対象ユーザーとそのキャストの組に限る", async () => {
        const p = data({ "handoutContact.granted": true, "handoutContact.actorId": "a", "handoutContact.actorName": "A" });
        flags.handoutContact = { userId: "other" };
        await denied(p);
        flags.handoutContact.userId = user.id;
        await send(p);
        expect(message.update).toHaveBeenCalledWith(p);
    });
    it("ダメージカードは既存分を保って1枚追加できる。適用後は不可", async () => {
        const row = { suit: "club", value: 2, name: "2" };
        flags.damageRoll = { cards: [row] };
        const p = data({ "damageRoll.cards": [row, row] });
        await denied(data({ "damageRoll.cards": [{ ...row, value: 4 }, row] }));
        flags.damageRoll.applied = true;
        await denied(p);
        flags.damageRoll.applied = false;
        await send(p);
        expect(message.update).toHaveBeenCalledWith(p);
    });
    it("本人のリアクションを受けても、結果は保存済みの攻撃から計算し直す", async () => {
        const t = { ...target, state: "pending", reactions: [], selfDecision: null, controlValue: 4 };
        const f = flags.attackCheck = { state: "active", achievement: 10, targets: [t] };
        const create = (id, result = {}) => {
            const row = { ...t, reactions: [{ reactorUuid: id, reactorName: "A", isSelf: true,
                mode: "dodge", established: true, achievement: 12 }], selfDecision: "reacted" };
            const p = reactionEffectPatch(f, { targets: [{ ...row, ...resolveTargetDefense(10, row), ...result }] });
            return data(Object.fromEntries(Object.entries(p).map(([k, v]) => ["attackCheck." + k, v])));
        };
        await denied(create("Actor.b"));
        await denied(create(actor.uuid, { state: "hit" }));
        const p = create(actor.uuid);
        await send(p);
        expect(message.update).toHaveBeenCalledWith(p);
    });
    it("確認中に変わったカードには古い変更を書き込まない", async () => {
        flags.damageRoll = { cards: [{ name: "1" }] };
        const p = data({ "damageRoll.cards": [{ name: "2" }] });
        await denied(p);
        confirm.mockImplementation(async () => { flags.damageRoll.applied = true; return true; });
        await denied(p);
        expect(confirm).toHaveBeenCalledTimes(2);
    });
    it("神業による破壊を適用した印は対象の所有者だけが依頼できる", async () => {
        flags.miracle = { destroy: { targetUuid: "Actor.b" } };
        const p = data({ "miracle.destroy.applied": true });
        await denied(p);
        flags.miracle.destroy.targetUuid = actor.uuid;
        await send(p);
        expect(message.update).toHaveBeenCalledWith(p);
    });
    it("非公開のリアクションを公開するには本人の権限とRLの確認が要る", async () => {
        message.whisper = [user.id, rl.id];
        flags.attackReaction = { reactorUuid: "Actor.b", resolved: false };
        const p = { ...data({ "attackReaction.resolved": true, "attackReaction.resolution": "dodge" }), whisper: [] };
        await denied(p);
        expect(confirm).not.toHaveBeenCalled();
        flags.attackReaction.reactorUuid = actor.uuid;
        await denied(p);
        expect(confirm).toHaveBeenCalledOnce();
        confirm.mockResolvedValue(true);
        await send(p);
        expect(message.update).toHaveBeenCalledWith(p);
    });
    it("状態の決定は元の対象を操作できる人だけが行う", async () => {
        const p = data({ "conditionDraw.resolved": true, "conditionDraw.suit": "spade",
            "conditionDraw.value": 5, "conditionDraw.wild": false, "conditionDraw.detail": "5" });
        flags.conditionDraw = { actorUuid: "Actor.b" };
        await denied(p);
        flags.conditionDraw.actorUuid = actor.uuid;
        await send(p);
        expect(message.update).toHaveBeenCalledOnce();
    });
    // ファンブル・スート不一致・移動失敗・打ち消しの判定と、神業で回避した対象は、決断とリアクションの記録だけを足す
    it.each([["fumble", {}, {}], ["miss", {}, {}], ["failed", { failedReason: "movement" }, {}], ["active", {}, { evadedBy: { name: "脱出" } }]])(
        "失敗した判定・回避した対象へのリアクションとスキップは記録だけする (%s)", async (state, attack, row) => {
            const t = { ...target, state: "miss", reactions: [], selfDecision: null, controlValue: 4, ...row };
            const f = flags.attackCheck = { state, achievement: 0, targets: [t], ...attack };
            const patchOf = next => data(Object.fromEntries(Object.entries(reactionEffectPatch(f, { targets: [next] }))
                .map(([k, v]) => ["attackCheck." + k, v])));
            const reaction = { reactorUuid: actor.uuid, reactorName: "A", isSelf: true, mode: "dodge", established: true, achievement: 12 };
            const skip = patchOf({ ...t, selfDecision: "skipped" });
            await send(skip);
            expect(message.update).toHaveBeenLastCalledWith(skip);
            const reacted = patchOf({ ...t, selfDecision: "reacted", reactions: [reaction] });
            await send(reacted);
            expect(message.update).toHaveBeenLastCalledWith(reacted);
            message.update.mockClear();
            await denied(patchOf({ ...t, selfDecision: "reacted", reactions: [reaction], state: "hit" }));
        });
    it("対象のない対決も、判定そのものの失敗はリアクションで変えずに記録する", async () => {
        const f = flags.attackCheck = { state: "fumble", achievement: 0, targets: [], openReactions: [] };
        const list = [{ reactorUuid: actor.uuid, reactorName: "A", isSelf: false, mode: "reaction", established: true, achievement: 12 }];
        const p = data(Object.fromEntries(Object.entries(reactionEffectPatch(f, { openReactions: list })).map(([k, v]) => ["attackCheck." + k, v])));
        await send(p);
        expect(message.update).toHaveBeenCalledWith(p);
    });
    it("ダメージの手動修正は、誰でも・適用した後でも、行を1つ足すことだけできる", async () => {
        const old = { label: "手動修正", value: 1 }, row = { label: "手動修正", value: -3 };
        const t = { uuid: "Actor.b", name: "B", mods: [old] };
        flags.damageRoll = { cards: [], mods: [old], targets: [t, { uuid: "Actor.c", name: "C" }], applied: true,
            applicationRows: { 0: { status: "done" } } };
        const shared = data({ "damageRoll.mods": [old, row] });
        await send(shared);
        expect(message.update).toHaveBeenLastCalledWith(shared);
        const one = data({ "damageRoll.targets": [{ ...t, mods: [old, { ...row, overrideTo: 4 }] }, flags.damageRoll.targets[1]] });
        await send(one);
        expect(message.update).toHaveBeenLastCalledWith(one);
        expect(confirm).not.toHaveBeenCalled();
        message.update.mockClear();
        await denied(data({ "damageRoll.mods": [row] }));
        await denied(data({ "damageRoll.mods": [old, { ...row, label: "<b>x</b>" }] }));
        await denied(data({ "damageRoll.targets": [{ ...t, name: "X", mods: [old, row] }, flags.damageRoll.targets[1]] }));
    });
    it("自分のキャラクターが使ったダメージを修正する技能・アイテムは、RLに尋ねずに積む", async () => {
        const t = { uuid: "Actor.b", name: "B", mods: [{ label: "〈盾〉", value: -2, checkMessageId: "x" }] };
        flags.damageRoll = { targets: [t], modChecks: { x: { actorId: "b" } } };
        const next = (id, actorId, extra = {}) => data({ "damageRoll.targets": [{ ...t, mods: [...t.mods, { label: "〈鉄壁〉", value: -5, checkMessageId: id }] }],
            "damageRoll.modChecks": { ...flags.damageRoll.modChecks, [id]: { skillName: "鉄壁", actorId, cc: { rows: [{ formula: "@level", condition: "target.x>=1" }] } } }, ...extra });
        const own = next("y", "a");
        await send(own);
        expect(message.update).toHaveBeenLastCalledWith(own);
        // 判定をしない使用(宣言)は、行だけを足す
        const declared = data({ "damageRoll.targets": [{ ...t, mods: [...t.mods, { label: "鎧皮", value: -4, checkMessageId: null }] }] });
        await send(declared);
        expect(message.update).toHaveBeenLastCalledWith(declared);
        // カード全体の扱いを変えるもの(〈戦女神Ⅱ〉)も、その判定の印があるものだけ
        const late = next("y", "a", { "damageRoll.noReductionSkill": { by: "戦女神Ⅱ", checkMessageId: "y" } });
        await send(late);
        expect(message.update).toHaveBeenLastCalledWith(late);
        expect(confirm).not.toHaveBeenCalled();
        message.update.mockClear();
        // ほかの人のキャラクターの名前で積むもの・ほかの判定の行を書き換えるもの・適用した後は通さない
        await denied(next("y", "b"));
        expect(confirm).toHaveBeenCalledOnce();
        await denied(data({ "damageRoll.targets": [{ ...t, mods: [{ label: "〈盾〉", value: 9, checkMessageId: "x" }] }] }));
        // ほかの人の判定の印を自分のキャラクターの判定に差し替えて、その行を書き換えるものは、RLが確かめる
        confirm.mockClear();
        await denied(data({ "damageRoll.targets": [{ ...t, mods: [{ label: "〈鉄壁〉", value: 9, checkMessageId: "x" }] }],
            "damageRoll.modChecks": { x: { skillName: "鉄壁", actorId: "a" } } }));
        expect(confirm).toHaveBeenCalledOnce();
        // 対象の一覧そのものを消すものは断る
        await denied(data({ "damageRoll.targets": null }));
        flags.damageRoll.applied = true;
        await denied(own);
    });
    it("自分のキャラクターの神業による打ち消し・回避は、RLに尋ねない", async () => {
        const by = { itemId: "i", name: "脱出", uuid: "Actor.a.Item.i", actorId: "a" };
        const t = { ...target, state: "hit", reactions: [], selfDecision: "skipped" };
        const f = flags.attackCheck = { state: "active", achievement: 10, targets: [t] };
        const patchOf = change => data(Object.fromEntries(Object.entries(reactionEffectPatch(f, change)).map(([k, v]) => ["attackCheck." + k, v])));
        const evade = who => patchOf({ targets: [{ ...t, state: "miss", resolution: "miracleEvade", reactionAchievement: null, diff: null,
            parryGuard: 0, evadedBy: { ...by, actorId: who } }] });
        const negate = who => patchOf({ state: "failed", failedReason: "negated", negatedBy: { ...by, actorId: who } });
        for (const p of [evade("a"), negate("a")]) {
            await send(p);
            expect(message.update).toHaveBeenLastCalledWith(p);
        }
        flags.miracle = { itemId: "z" };
        const effect = data({ "usageEffects.negatedBy": by }), miracle = data({ "miracle.negatedBy": by });
        for (const p of [effect, miracle]) {
            await send(p);
            expect(message.update).toHaveBeenLastCalledWith(p);
        }
        expect(confirm).not.toHaveBeenCalled();
        message.update.mockClear();
        await denied(evade("b"));
        await denied(negate("b"));
        // 打ち消しと一緒に別の変更を混ぜたものは、RLが確かめる
        await denied(patchOf({ state: "failed", failedReason: "negated", negatedBy: by, targets: [{ ...t, state: "miss" }] }));
        expect(confirm).toHaveBeenCalledTimes(3);
    });
    it("判定の打ち消しは、元の判定から作り直した内容と同じときだけ、RLに尋ねない", async () => {
        const by = { itemId: "i", name: "奇跡", uuid: "Actor.a.Item.i", actorId: "a" };
        flags.checkResult = { actorId: "b", result: { achievement: 12, success: true, diff: 2 } };
        flags.checkRecheck = { actorId: "b", targetValue: 10 };
        const p = data({ checkMods: negatedCheckMods(undefined, { achievement: 12, targetValue: 10, by }),
            "checkResult.result.success": false, "checkResult.result.diff": null, negatedBy: by });
        await send(p);
        expect(message.update).toHaveBeenCalledWith(p);
        expect(confirm).not.toHaveBeenCalled();
        message.update.mockClear();
        await denied({ ...p, ...data({ "checkResult.result.success": true }) });
        expect(confirm).toHaveBeenCalledOnce();
    });
    it("修理・治療の結果の文は、決まった飾りを残して安全にしてから書き込む", async () => {
        flags.checkResult = { actorId: "a", result: {} };
        vi.stubGlobal("foundry", { ...foundry, utils: { ...foundry.utils, cleanHTML: html => html.replace(/ onclick="[^"]*"/g, "") } });
        await send(data({ "cardOutcome.icon": "fa-wrench", "cardOutcome.text": '「銃」<span class="tnx-nobr" onclick="x()">の故障を修理した</span>' }));
        expect(message.update).toHaveBeenCalledWith(data({ "cardOutcome.icon": "fa-wrench",
            "cardOutcome.text": '「銃」<span class="tnx-nobr">の故障を修理した</span>' }));
    });
    it("自分の投稿は通常の更新を許可し、他スコープは委譲しない", async () => {
        message.author = user;
        await denied({ "flags.other.key": true });
        await send({ content: "別の本文" });
        expect(message.update).toHaveBeenCalledWith({ content: "別の本文" });
    });
});
