/**
 * 判定の結果ではリアクションの入口を閉じない。
 * 判定全体の失敗(ファンブル・スート不一致・移動失敗・打ち消し)と、神業で回避した対象は、
 * スキップやリアクションを記録しても対象の状態(回避/失敗)を書き換えない。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { resourceDoc } from "../helpers/resource-documents.mjs";

vi.mock("../../scripts/core/next-check-expiry.mjs", () => ({
    expireNextCheckEffects: vi.fn(async () => {}), expireResolvedAttackEffects: vi.fn(async () => {}),
    attackResolutionComplete: () => false, registerNextCheckExpiryHooks: () => {},
}));

let Attack, Socket;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
});
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const player = { id: "pl", isGM: false };
function actorDoc(id, data = {}) {
    return resourceDoc({ id, uuid: `Actor.${id}`, name: id, documentName: "Actor", type: "cast", isOwner: true,
        system: { actions: [] }, items: Object.assign([], { get: () => null, contents: [] }), effects: [], statuses: new Set(),
        testUserPermission: () => true, ...data });
}
/** 攻撃のカード(フラグは書き込みで更新される)と卓 */
function table(attackFlags, { identity }) {
    let flags = structuredClone(attackFlags);
    const attack = { id: "atk", getFlag: (_s, key) => (key === "attackCheck" ? flags : undefined) };
    vi.stubGlobal("game", { user: { ...player, character: identity, targets: new Set() }, users: { activeGM: null },
        actors: Object.assign(new Map([[identity.id, identity]]), { find: fn => [identity].find(fn) }),
        messages: new Map([[attack.id, attack]]), system: { id: SYSTEM_ID }, tnx: {} });
    vi.stubGlobal("ChatMessage", { getSpeaker: () => ({}), create: vi.fn(async () => ({ id: "r1" })) });
    foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "") };
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }, chat: {} });
    vi.stubGlobal("fromUuid", async uuid => (uuid === identity.uuid ? identity : null));
    vi.stubGlobal("fromUuidSync", uuid => (uuid === identity.uuid ? identity : null));
    vi.spyOn(Socket, "applyMessagePatch").mockImplementation(async (_m, data) => { flags = { ...flags, ...data }; return true; });
    return { attack, flags: () => flags };
}
const target = (over = {}) => ({ uuid: "Actor.b", name: "b", controlValue: 10, state: "pending", resolution: null,
    reactions: [], selfDecision: null, ...over });
const card = (over = {}) => ({ isAttack: true, state: "active", achievement: 12, damageRolled: false,
    confrontation: [{ value: "dodge" }], targets: [target()], ...over });

async function skip(attackFlags) {
    const me = actorDoc("b");
    const t = table(attackFlags, { identity: me });
    foundry.applications.api.DialogV2 = { wait: vi.fn(async () => "skip") };
    await Attack.handleCardReactionClick(t.attack);
    return t.flags().targets[0];
}

describe("本人のスキップ", () => {
    it("ファンブルの判定でスキップしても、対象は回避/失敗のまま", async () => {
        const t = await skip(card({ state: "fumble", targets: [target({ state: "miss" })] }));
        expect(t.selfDecision).toBe("skipped");
        expect(t.state).toBe("miss");
    });
    it("スート不一致の判定でスキップしても、対象は回避/失敗のまま", async () => {
        const t = await skip(card({ state: "miss", targets: [target({ state: "miss" })] }));
        expect(t.state).toBe("miss");
    });
    it("移動失敗の判定でスキップしても、対象を命中にしない", async () => {
        const t = await skip(card({ state: "failed", failedReason: "movement" }));
        expect(t.state).not.toBe("hit");
    });
    it("神業で回避した対象がスキップしても、回避のまま", async () => {
        const t = await skip(card({ targets: [target({ state: "miss", resolution: "miracleEvade", evadedBy: { name: "神業" } })] }));
        expect(t.state).toBe("miss");
        expect(t.resolution).toBe("miracleEvade");
    });
    it("判定が成功していれば、スキップは制御値で受ける(達成値12 ≥ 制御値10 で命中)", async () => {
        const t = await skip(card());
        expect(t.state).toBe("hit");
    });
});

describe("リアクションを始める", () => {
    const start = async attackFlags => {
        const me = actorDoc("b");
        const { attack } = table(attackFlags, { identity: me });
        foundry.applications.api.DialogV2 = { wait: vi.fn(async () => "act") };
        await Attack.handleCardReactionClick(attack);
    };
    it("失敗した判定へのリアクションも、技能の一覧を開こうとする", async () => {
        await start(card({ state: "fumble", targets: [target({ state: "miss" })] }));
        expect(ui.notifications.info).not.toHaveBeenCalled();
        expect(ui.notifications.warn).toHaveBeenCalledWith("リアクションが可能な技能が存在しません。");
    });
    it("回避した対象へのリアクションも、技能の一覧を開こうとする", async () => {
        await start(card({ targets: [target({ state: "miss", resolution: "dodge" })] }));
        expect(ui.notifications.info).not.toHaveBeenCalled();
        expect(ui.notifications.warn).toHaveBeenCalledWith("リアクションが可能な技能が存在しません。");
    });
});

describe("リアクションの結果", () => {
    const complete = async (attackFlags, achievement) => {
        const me = actorDoc("b");
        const t = table(attackFlags, { identity: me });
        await Attack.completeReactionFromCheck({ attackMessageId: "atk", targetUuid: "Actor.b", reactorUuid: me.uuid,
            reactorName: "b", isSelf: true, mode: "dodge" },
        { achievement, fumble: false, suitMismatch: false });
        return t.flags().targets[0];
    };
    it("ファンブルの判定へのリアクションは記録し、対象は回避/失敗のまま", async () => {
        const t = await complete(card({ state: "fumble", targets: [target({ state: "miss" })] }), 5);
        expect(t.reactions).toHaveLength(1);
        expect(t.state).toBe("miss");
    });
    it("神業で回避した対象へのリアクションは、負けても回避のまま", async () => {
        const t = await complete(card({ targets: [target({ state: "miss", resolution: "miracleEvade", evadedBy: { name: "神業" } })] }), 5);
        expect(t.reactions).toHaveLength(1);
        expect(t.state).toBe("miss");
    });
    it("他のリアクションで回避した対象へのリアクションも記録し、回避のまま", async () => {
        const dodged = { reactorUuid: "Actor.c", reactorName: "c", isSelf: false, mode: "dodge", achievement: 15,
            established: true, protectedTargetUuids: [], messageId: "r0" };
        const t = await complete(card({ targets: [target({ state: "miss", resolution: "dodge", reactions: [dodged] })] }), 5);
        expect(t.reactions).toHaveLength(2);
        expect(t.state).toBe("miss");
    });
});
