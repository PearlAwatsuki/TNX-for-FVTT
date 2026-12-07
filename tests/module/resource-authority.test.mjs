/**
 * 資源整合性の是正(2026-11-27 計画・KI-072〜075)の受入条件。KI-076 は bounty-grant-receipt.test.mjs。
 *
 * 方針: 自分が書ける文書は自分で書き、同じ文書の領収記録で冪等にする。書けない文書(作者でない
 * チャットカード)だけ RL に依頼する。RL 不在でも報酬点・用途コストは使える(2026-11-27 ユーザー裁定)。
 * 2クライアントによる同一アクターの完全同時操作は防がない(KI-072 の残存事項)ため、ここでは検証しない。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPaths, resourceDoc } from "../helpers/resource-documents.mjs";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { spendBounty, postMitigation, postMitigationLedger } from "../../scripts/flow/bounty-spending.mjs";
import { applyConsumptionPlan } from "../../scripts/flow/usage-consumption.mjs";
import { applyDamageRow, applyHeads, damageRevision, settleDamageRow } from "../../scripts/flow/damage-application.mjs";
import { saveDrawRecord, openDrawRecord } from "../../scripts/flow/damage-draw.mjs";
import { TnxActionHandler } from "../../scripts/cards/tnx-action-handler.mjs";

const player = { id: "pl", isGM: false };
const other = { id: "other", isGM: false };
const gm = { id: "gm", isGM: true };
const receipts = doc => doc.getFlag(SYSTEM_ID, "resourceReceipts") ?? {};

function actorDoc(id, data = {}) {
    return resourceDoc({ id, uuid: `Actor.${id}`, documentName: "Actor", type: "cast", isOwner: true,
        system: { bountyBase: 3, bounty: 0, actionRank: { inCombat: true, value: 2 }, heads: { value: 5 } },
        items: new Map(), effects: [], testUserPermission: u => u.isGM || u.id === player.id, ...data });
}
function chat(roll, { author = false } = {}) {
    return resourceDoc({ id: "chat", isAuthor: author, flags: { [SYSTEM_ID]: { damageRoll: roll } } });
}
let warn;
function table({ user = player, rl = null, actors = [], messages = [] } = {}) {
    warn = vi.fn();
    vi.stubGlobal("ui", { notifications: { warn, info: vi.fn(), error: vi.fn() } });
    vi.stubGlobal("game", { user, users: { activeGM: rl }, actors: new Map(actors.map(a => [a.id, a])),
        messages: new Map(messages.map(m => [m.id, m])) });
    vi.stubGlobal("fromUuid", async uuid => actors.find(a => a.uuid === uuid) ?? null);
    vi.stubGlobal("fromUuidSync", uuid => actors.find(a => a.uuid === uuid) ?? null);
}
beforeEach(() => { foundry.utils.deepClone = structuredClone; });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("報酬点(KI-072)", () => {
    it("RL 不在でも所有者が支払え、同じ決済IDの再送は二重に減らさない", async () => {
        const actor = actorDoc("a");
        table({ actors: [actor] });
        expect(await spendBounty(actor, 2, { id: "p1" })).toBe(2);
        expect(await spendBounty(actor, 2, { id: "p1" })).toBe(2);
        expect(actor.system.bounty).toBe(-2);
        expect(actor.update.mock.calls.filter(([p]) => Object.hasOwn(p, "system.bounty"))).toHaveLength(1);
    });

    it("確定時の残高で減った分だけ支払い、その額を返す", async () => {
        const actor = actorDoc("a", { system: { bountyBase: 3, bounty: -2 } });
        table({ actors: [actor] });
        expect(await spendBounty(actor, 3)).toBe(1);
        expect(actor.system.bounty).toBe(-3);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("1点"));
    });

    it("Actor の更新が保存されなければ成功扱いにしない", async () => {
        const actor = actorDoc("a");
        actor.update.mockImplementation(async () => actor);
        table({ actors: [actor] });
        await expect(spendBounty(actor, 1)).rejects.toThrow("確認できません");
    });

    it("所有していない Actor の報酬点は使えない", async () => {
        const actor = actorDoc("a");
        table({ user: other, actors: [actor] });
        await expect(spendBounty(actor, 1)).rejects.toThrow("権限");
        expect(actor.system.bounty).toBe(0);
    });
});

describe("社会ダメージの報酬点軽減(KI-072)", () => {
    const socialRoll = actor => ({ category: "social", cards: [{ value: 8 }],
        targets: [{ uuid: actor.uuid, name: "A", reactionEstablished: true }] });

    it("RL 不在で作者でない所有者が払うと、支払いは残り未記帳になる。記帳の再開で重ねずに1行だけ載る", async () => {
        const actor = actorDoc("a");
        const message = chat(socialRoll(actor));
        table({ actors: [actor], messages: [message] });
        const mitigation = { messageId: "chat", index: 0, targetUuid: actor.uuid };
        expect(await spendBounty(actor, 3, { id: "m1", mitigation })).toBe(3);
        expect(actor.system.bounty).toBe(-3);
        expect(receipts(actor).m1).toMatchObject({ kind: "mitigation", amount: 3, posted: false });
        expect(message.getFlag(SYSTEM_ID, "damageRoll").targets[0].mods).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("支払い済み"));

        // RL が接続した(依頼が手元の RL 処理で実行される)後の再押下は、記帳だけを行う
        game.users.activeGM = player;
        expect(await postMitigation(actor, "m1", mitigation)).toBe(true);
        expect(await postMitigation(actor, "m1", mitigation)).toBe(true);
        expect(message.getFlag(SYSTEM_ID, "damageRoll").targets[0].mods).toEqual([
            expect.objectContaining({ value: -3, bounty: true, paymentId: "m1" })]);
        expect(receipts(actor).m1.posted).toBe(true);
        expect(actor.system.bounty).toBe(-3);
    });

    it("記帳の金額は依頼の申告でなく対象の領収記録から読み、所有者でない依頼は拒否する", async () => {
        const actor = actorDoc("a");
        const message = chat(socialRoll(actor));
        table({ user: gm, rl: gm, actors: [actor], messages: [message] });
        await expect(postMitigationLedger({ messageId: "chat", index: 0, targetUuid: actor.uuid, paymentId: "none" }, player))
            .rejects.toThrow("支払い記録");
        applyPaths(actor, { [`flags.${SYSTEM_ID}.resourceReceipts.m2`]: { kind: "mitigation", messageId: "chat", index: 0, amount: 2, posted: false } });
        await expect(postMitigationLedger({ messageId: "chat", index: 0, targetUuid: actor.uuid, paymentId: "m2", amount: 99 }, other))
            .rejects.toThrow("権限");
        expect(await postMitigationLedger({ messageId: "chat", index: 0, targetUuid: actor.uuid, paymentId: "m2", amount: 99 }, player)).toBe(2);
        expect(message.getFlag(SYSTEM_ID, "damageRoll").targets[0].mods.map(m => m.value)).toEqual([-2]);
    });
});

describe("用途コスト(KI-074)", () => {
    it("用途のコストの AR は行動時にその場で減らし、同じ決済の再試行では重ねない(2026-11-27)", async () => {
        const actor = actorDoc("a");
        table({ actors: [actor] });
        game.combat = { actorArState: () => ({ asMain: false, pending: 0 }) };
        await applyConsumptionPlan([{ actorId: "a", kind: "ar", amount: 1, paymentId: "c1" }]);
        expect(actor.system.actionRank.value).toBe(1);
        await applyConsumptionPlan([{ actorId: "a", kind: "ar", amount: 1, paymentId: "c1" }]);
        expect(actor.system.actionRank.value).toBe(1);
    });

    it("AR を0未満にはできない・メインプロセスの行動者は払えない・カット進行外は払えない(何も書かずに止める)", async () => {
        const actor = actorDoc("a");
        table({ actors: [actor] });
        let state = { asMain: false, pending: 1 };
        game.combat = { actorArState: () => state };
        await expect(applyConsumptionPlan([{ actorId: "a", kind: "ar", amount: 2, paymentId: "c2" }])).rejects.toThrow("AR が足りません");
        state = { asMain: true, pending: 1 };
        await expect(applyConsumptionPlan([{ actorId: "a", kind: "ar", amount: 1, paymentId: "c3" }])).rejects.toThrow("メインプロセス中");
        state = { asMain: false, pending: 0 };
        actor.system.actionRank.inCombat = false;
        await expect(applyConsumptionPlan([{ actorId: "a", kind: "ar", amount: 1, paymentId: "c4" }])).rejects.toThrow("カット進行");
        expect(actor.update).not.toHaveBeenCalled();
    });

    it("負の量の AR は獲得: メインプロセスの行動者でも足し、カット進行外は何もしない", async () => {
        const actor = actorDoc("a");
        table({ actors: [actor] });
        game.combat = { actorArState: () => ({ asMain: true, pending: 1 }) };
        await applyConsumptionPlan([{ actorId: "a", kind: "ar", amount: -1, paymentId: "g1" }]);
        expect(actor.system.actionRank.value).toBe(3);
        await applyConsumptionPlan([{ actorId: "a", kind: "ar", amount: -1, paymentId: "g1" }]);
        expect(actor.system.actionRank.value).toBe(3);
        actor.system.actionRank.inCombat = false;
        await applyConsumptionPlan([{ actorId: "a", kind: "ar", amount: -1, paymentId: "g2" }]);
        expect(actor.system.actionRank.value).toBe(3);
    });

    it("アイテムの書込みが拒否されたら一部支払いとして止め、同じ計画の再試行で二重に徴収しない", async () => {
        const actor = actorDoc("a");
        const item = resourceDoc({ id: "w", name: "銃", system: { ammo: { isLimit: true, max: 3, spent: 0 } } });
        actor.items.set(item.id, item);
        actor.updateEmbeddedDocuments = vi.fn().mockRejectedValueOnce(new Error("item unavailable"))
            .mockImplementation(async (_type, patches) => { for (const p of patches) applyPaths(item, p); });
        table({ actors: [actor] });
        const confirm = vi.spyOn(foundry.applications.api.DialogV2, "confirm").mockResolvedValueOnce(true);
        const plan = [{ actorId: "a", kind: "bounty", amount: 1, paymentId: "c" },
            { actorId: "a", itemId: "w", kind: "ammo", amount: 1, paymentId: "c" }];
        await applyConsumptionPlan(plan);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(actor.system.bounty).toBe(-1);
        expect(item.system.ammo.spent).toBe(1);
        await applyConsumptionPlan(plan);
        expect(actor.system.bounty).toBe(-1);
        expect(item.system.ammo.spent).toBe(1);
    });

    it("一部支払いの再試行を断ったら効果を成立させない(支払い済みの分は戻さない)", async () => {
        const actor = actorDoc("a");
        const item = resourceDoc({ id: "w", name: "銃", system: { ammo: { isLimit: true, max: 3, spent: 0 } } });
        actor.items.set(item.id, item);
        actor.updateEmbeddedDocuments = vi.fn().mockRejectedValue(new Error("item unavailable"));
        table({ actors: [actor] });
        vi.spyOn(foundry.applications.api.DialogV2, "confirm").mockResolvedValue(false);
        await expect(applyConsumptionPlan([{ actorId: "a", kind: "bounty", amount: 1, paymentId: "c" },
            { actorId: "a", itemId: "w", kind: "ammo", amount: 1, paymentId: "c" }])).rejects.toThrow("item unavailable");
        expect(actor.system.bounty).toBe(-1);
    });
});

describe("ダメージの対象行(KI-073)", () => {
    const troopRoll = troops => ({ category: "physical", cards: [{ value: 5 }],
        targets: troops.map(t => ({ uuid: t.uuid, name: t.id })) });
    const headsApply = (actor, application, fail = false) => async input => {
        const { cur, next } = await applyHeads(actor, input.final, application);
        if (fail) throw new Error("通信中断");
        return { name: actor.id, applyText: `${cur} → ${next}` };
    };

    it("適用の途中で失敗しても行は未適用のまま残り、もう一度押すと頭数を重ねずに完了する", async () => {
        const troop = actorDoc("t", { type: "troop" });
        const message = chat(troopRoll([troop]), { author: true });
        table({ actors: [troop], messages: [message] });
        const roll = message.getFlag(SYSTEM_ID, "damageRoll");
        expect(await applyDamageRow(message, 0, damageRevision(roll, 0), { final: 2 }, headsApply(troop, "chat:0", true))).toBe(false);
        expect(roll.applicationRows).toBeUndefined();
        expect(troop.system.heads.value).toBe(3);
        expect(await applyDamageRow(message, 0, damageRevision(roll, 0), { final: 2 }, headsApply(troop, "chat:0"))).toBe(true);
        expect(troop.system.heads.value).toBe(3);
        expect(roll.applied).toBe(true);
        expect(roll.appliedResult.targets.map(r => r.applyText)).toEqual(["5 → 3"]);
    });

    it("RL 不在で作者でない所有者が適用すると効果は残り、RL 接続後の再押下で記帳だけを行う", async () => {
        const troop = actorDoc("t", { type: "troop" });
        const message = chat(troopRoll([troop]));
        table({ actors: [troop], messages: [message] });
        const roll = message.getFlag(SYSTEM_ID, "damageRoll");
        expect(await applyDamageRow(message, 0, damageRevision(roll, 0), { final: 2 }, headsApply(troop, "chat:0"))).toBe(false);
        expect(troop.system.heads.value).toBe(3);
        expect(roll.applicationRows).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("効果は適用済み"));
        game.users.activeGM = player;
        expect(await applyDamageRow(message, 0, damageRevision(roll, 0), { final: 2 }, headsApply(troop, "chat:0"))).toBe(true);
        expect(troop.system.heads.value).toBe(3);
        expect(roll.applicationRows[0]).toMatchObject({ status: "done", user: player.id });
    });

    it("所有者が混在する2対象は、それぞれが自分の対象だけを記帳でき、両方そろうと適用済みになる", async () => {
        const a = actorDoc("a", { testUserPermission: u => u.isGM || u.id === player.id });
        const b = actorDoc("b", { testUserPermission: u => u.isGM || u.id === other.id });
        const message = chat(troopRoll([a, b]), { author: true });
        table({ user: gm, rl: gm, actors: [a, b], messages: [message] });
        const result = name => ({ name, applyText: name });
        await expect(settleDamageRow({ messageId: "chat", index: 1, targetUuid: b.uuid, result: result("b") }, player)).rejects.toThrow("権限");
        expect(await settleDamageRow({ messageId: "chat", index: 0, targetUuid: a.uuid, result: result("a") }, player)).toBe(true);
        const roll = message.getFlag(SYSTEM_ID, "damageRoll");
        expect(roll.applied).toBeFalsy();
        expect(await settleDamageRow({ messageId: "chat", index: 1, targetUuid: b.uuid, result: result("b") }, other)).toBe(true);
        expect(roll.applied).toBe(true);
        expect(roll.appliedResult.targets.map(r => r.name)).toEqual(["a", "b"]);
        expect(await settleDamageRow({ messageId: "chat", index: 0, targetUuid: a.uuid, result: result("a") }, player)).toBe(false);
    });

    it("適用ダイアログを開いた後に台帳が変わった対象・報酬点軽減が未記帳の対象は適用しない", async () => {
        const troop = actorDoc("t", { type: "troop" });
        const message = chat(troopRoll([troop]), { author: true });
        table({ actors: [troop], messages: [message] });
        const roll = message.getFlag(SYSTEM_ID, "damageRoll");
        const before = damageRevision(roll, 0);
        roll.targets[0].mods = [{ value: -1 }];
        const apply = vi.fn(headsApply(troop, "chat:0"));
        expect(await applyDamageRow(message, 0, before, { final: 2 }, apply)).toBe(false);
        applyPaths(troop, { [`flags.${SYSTEM_ID}.resourceReceipts.m`]: { kind: "mitigation", messageId: "chat", index: 0, amount: 1, posted: false } });
        expect(await applyDamageRow(message, 0, damageRevision(roll, 0), { final: 2 }, apply)).toBe(false);
        expect(apply).not.toHaveBeenCalled();
        expect(troop.system.heads.value).toBe(5);
    });

    it("算出後に削除された対象の行は RL だけが「適用なし」で閉じられ、残りが済めば適用済みになる", async () => {
        const { closeMissingTarget } = await import("../../scripts/flow/damage-application.mjs");
        const troop = actorDoc("t", { type: "troop" });
        const roll = troopRoll([troop]);
        roll.targets.push({ uuid: "Actor.deleted", name: "消えた対象" });
        const message = chat(roll, { author: true });
        table({ actors: [troop], messages: [message] });
        const stored = message.getFlag(SYSTEM_ID, "damageRoll");
        expect(await closeMissingTarget(message, 1)).toBe(false);
        expect(stored.applicationRows).toBeUndefined();
        game.user = gm;
        expect(await closeMissingTarget(message, 1)).toBe(true);
        expect(stored.applied).toBeFalsy();
        expect(await applyDamageRow(message, 0, damageRevision(stored, 0), { final: 2 }, headsApply(troop, "chat:0"))).toBe(true);
        expect(stored.applied).toBe(true);
        expect(stored.appliedResult.targets[1]).toMatchObject({ applyText: "対象が見つかりません（適用なし）", final: 0 });
    });

    it("同じ処理IDの頭数は一度だけ減り、別の量での再利用は拒否する", async () => {
        const troop = actorDoc("t", { type: "troop" });
        table({ actors: [troop] });
        await applyHeads(troop, 2, "chat:0");
        expect(await applyHeads(troop, 2, "chat:0")).toMatchObject({ cur: 5, next: 3 });
        await expect(applyHeads(troop, 4, "chat:0")).rejects.toThrow("別の適用");
        expect(troop.system.heads.value).toBe(3);
    });
});

describe("派生ドロー(KI-075)", () => {
    const woundTarget = () => {
        const target = actorDoc("a");
        target.createEmbeddedDocuments = vi.fn(async (_type, [data]) => {
            const effect = { id: `e${target.effects.length}`, ...data };
            target.effects.push(effect);
            return [effect];
        });
        table({ actors: [target] });
        return target;
    };
    const parent = { extraFlags: { damageApplication: "chat:0" } };

    it("めくれずに止まったら適用を未完了にし、もう一度適用すると続きをめくる。親の負傷は一件", async () => {
        const { applyDamageToTarget } = await import("../../scripts/flow/damage-flow.mjs");
        const target = woundTarget();
        const flip = vi.spyOn(TnxActionHandler, "flipFromDeck").mockResolvedValueOnce(null);
        await expect(applyDamageToTarget(target, "social", 9, 9, parent)).rejects.toThrow("未確定");
        expect(receipts(target).draw_chat_0).toMatchObject({ kind: "draw", status: "unresolved", cards: [] });
        flip.mockResolvedValueOnce({ uuid: "Card.c5", name: "♠5", suit: "spade", value: 5 });
        // 派生ダメージのカードの投稿(テスト用モックに無いもの)
        vi.stubGlobal("ChatMessage", { create: vi.fn(async () => ({})), getSpeaker: () => ({}) });
        foundry.applications.handlebars ??= { renderTemplate: async () => "" };
        const again = await applyDamageToTarget(target, "social", 9, 9, parent);
        expect(again).toContain("派生: 精神ダメージ 5");
        expect(flip).toHaveBeenCalledTimes(2);
        expect(receipts(target).draw_chat_0).toMatchObject({ status: "done", cards: [expect.objectContaining({ name: "♠5", resolved: 5 })] });
        // 親の負傷(強迫)は再適用で重ならない
        expect(target.effects.filter(e => e.flags?.[SYSTEM_ID]?.damageApplication === "chat:0")).toHaveLength(1);
    });

    it("ジョーカーの数字の宣言を閉じて止まったら、もう一度適用すると同じカードのまま数字を聞き直す", async () => {
        const { applyDamageToTarget } = await import("../../scripts/flow/damage-flow.mjs");
        const target = woundTarget();
        const flip = vi.spyOn(TnxActionHandler, "flipFromDeck")
            .mockResolvedValueOnce({ uuid: "Card.j", name: "ジョーカー", suit: "joker", value: 99 });
        const wait = vi.spyOn(foundry.applications.api.DialogV2, "wait").mockResolvedValueOnce(null);
        await expect(applyDamageToTarget(target, "social", 9, 9, parent)).rejects.toThrow("公開済み：ジョーカー");
        wait.mockResolvedValueOnce(7);
        await applyDamageToTarget(target, "social", 9, 9, parent).catch(() => null);
        expect(flip).toHaveBeenCalledTimes(1);
        expect(receipts(target).draw_chat_0.cards).toEqual([expect.objectContaining({ name: "ジョーカー", resolved: 7 })]);
    });

    it("公開済みカードの差し替えと、確定済みの数字の書き換えを拒否する", async () => {
        const target = actorDoc("a");
        table({ actors: [target] });
        await openDrawRecord(target, "d", { cards: 2, category: "physical" });
        await saveDrawRecord(target, "d", "open", [{ name: "♠5", suit: "spade", value: 5, resolved: 5 }]);
        await expect(saveDrawRecord(target, "d", "open", [{ name: "♥9", suit: "heart", value: 9 }])).rejects.toThrow("公開済み");
        await expect(saveDrawRecord(target, "d", "open", [{ name: "♠5", suit: "spade", value: 5, resolved: 7 }])).rejects.toThrow("確定済み");
        await expect(saveDrawRecord(target, "d", "done", [{ name: "♠5", suit: "spade", value: 5, resolved: 5 }])).rejects.toThrow("確定していません");
    });
});
