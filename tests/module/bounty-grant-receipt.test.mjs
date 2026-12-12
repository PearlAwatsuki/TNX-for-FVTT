/**
 * 報酬点の配布カードの二重受け取り(KI-076・2026-11-27)。
 * 受け取りの印は対象アクターの同じ更新に入れる。カードへの記帳が失敗・欠落しても、再押下で加算しない。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { resourceDoc } from "../helpers/resource-documents.mjs";
import { SYSTEM_ID } from "../../scripts/constants.mjs";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("報酬点の配布(KI-076)", () => {
    it("受け取った後にカードの記帳が失敗しても、もう一度押して二重に受け取らない", async () => {
        const { receiveBounty } = await import("../../scripts/flow/bounty-grant.mjs");
        const player = { id: "pl", isGM: false };
        const actor = resourceDoc({ id: "a", uuid: "Actor.a", documentName: "Actor", isOwner: true,
            system: { bountyBase: 3, bounty: 0 }, testUserPermission: u => u.id === player.id });
        const message = resourceDoc({ id: "grant", isAuthor: false,
            flags: { [SYSTEM_ID]: { bountyGrant: { amount: 3, received: {}, targets: [{ uuid: "Actor.a", name: "a" }] } } } });
        const warn = vi.fn();
        vi.stubGlobal("ui", { notifications: { warn, info: vi.fn(), error: vi.fn() } });
        // RL 不在＝作者でない所有者のカード記帳は依頼できない
        vi.stubGlobal("game", { user: player, users: { activeGM: null }, actors: new Map([["a", actor]]), messages: new Map([["grant", message]]) });
        vi.stubGlobal("fromUuid", async () => actor);
        await receiveBounty(message, actor.uuid);
        expect(actor.system.bounty).toBe(3);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("記帳"));
        await receiveBounty(message, actor.uuid);
        expect(actor.system.bounty).toBe(3);
        expect(actor.getFlag(SYSTEM_ID, "resourceReceipts").bountyGrant_grant).toMatchObject({ kind: "bountyGrant", amount: 3 });
    });
});
