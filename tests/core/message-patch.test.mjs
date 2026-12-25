import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { TnxSocketHandler } from "../../scripts/core/tnx-socket-handler.mjs";
import { reactionEffectPatch } from "../../scripts/rules/reaction-effects.mjs";
import { resolveTargetDefense } from "../../scripts/rules/reaction.mjs";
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
    it("自分の投稿は通常の更新を許可し、他スコープは委譲しない", async () => {
        message.author = user;
        await denied({ "flags.other.key": true });
        await send({ content: "別の本文" });
        expect(message.update).toHaveBeenCalledWith({ content: "別の本文" });
    });
});
