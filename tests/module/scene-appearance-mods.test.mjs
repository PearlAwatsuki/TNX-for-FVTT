/** 今のシーンの登場目標値の増減(結界石・〈誘いの扉〉)を、セッションの状態に記録する(session/session-state.mjs) */
import { beforeAll, beforeEach, describe, it, expect, vi } from "vitest";

const S = "tokyo-nova-axleration";
let session, sceneFacts, state;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 ??= class {};
    foundry.applications.api.HandlebarsApplicationMixin ??= Base => Base;
    session = await import("../../scripts/session/session-state.mjs");
    ({ sceneFacts } = await import("../../scripts/rules/scene-facts.mjs"));
});
beforeEach(() => {
    state = { actId: "act", actStarted: true, sceneId: "s1", phase: "research", teams: [{ id: "t", name: "", memberActorIds: ["a", "b"] }] };
    const scenes = { research: [{ id: "s1", name: "シーン", area: "yellow" }] };
    globalThis.game = {
        user: { isGM: true }, actors: Object.assign([], { get: id => (id === "owner" ? { id } : undefined) }),
        journal: new Map([["act", { getFlag: (_s, key) => (key === "scenes" ? scenes : null) }]]),
        settings: { get: (_s, key) => (key === "sessionState" ? state : undefined), set: async (_s, _key, value) => { state = value; } },
    };
});
const stone = { key: "barrier_stone", name: "結界石", value: 3 };

describe("今のシーンの登場目標値の増減", () => {
    it("記録した分が、シーンの登場設定に乗る。消せば元に戻る", async () => {
        expect(session.getCurrentSceneAppearance()).toMatchObject({ area: "yellow", mod: 0 });
        expect(await session.addSceneAppearanceMod(stone)).toBe(true);
        expect(await session.addSceneAppearanceMod({ key: "inviting_door", name: "誘いの扉", value: -2 })).toBe(true);
        expect(session.getCurrentSceneAppearance().mod).toBe(1);
        await session.removeSceneAppearanceMod("barrier_stone");
        expect(session.getCurrentSceneAppearance().mod).toBe(-2);
    });
    it("シーンが始まっていないとき・RL でないときは記録しない", async () => {
        state.sceneId = "";
        expect(await session.addSceneAppearanceMod(stone)).toBe(false);
        state.sceneId = "s1";
        game.user.isGM = false;
        expect(await session.addSceneAppearanceMod(stone)).toBe(false);
        expect(state.appearanceTargetMods).toBeUndefined();
        expect(S).toBeTruthy();
    });
});

describe("書き込みが重なったとき(どれも1つの設定にまとめて書く)", () => {
    const slow = () => { game.settings.set = async (_s, _key, value) => { const next = structuredClone(value); await new Promise(r => setTimeout(r, 5)); state = next; }; };
    beforeEach(() => { const actors = ["a", "b"].map(id => ({ id, type: "cast" })); game.actors = Object.assign(actors, { get: id => actors.find(a => a.id === id) }); slow(); });
    it("ふたりの登場判定の結果が同時に出ても、どちらも「そのシーンの1回」に数える。ほかの書き込みも消えない", async () => {
        const done = await Promise.all([session.markAppearanceCheckUsed("a"), session.addSceneAppearanceMod(stone), session.markAppearanceCheckUsed("b"),
            session.addSceneAppearanceMod({ key: "inviting_door", name: "誘いの扉", value: -2 }), session.markAppearanceCheckUsed("a")]);
        expect(done).toEqual([true, true, true, true, false]);
        expect(state.appearanceCheckActorIds).toEqual(["a", "b"]);
        expect(state.appearanceTargetMods.map(m => m.key)).toEqual(["barrier_stone", "inviting_door"]);
    });
    it("登場判定に成功して登場したとき、登場シーン数の記帳が、判定を済ませた記録を消さない", async () => {
        const hooks = {};
        vi.stubGlobal("Hooks", { on: (name, fn) => { hooks[name] = fn; } });
        game.users = { activeGM: { isSelf: true } };
        session.registerAppearanceExpTracking();
        const used = session.markAppearanceCheckUsed("a");
        hooks.updateActor(game.actors.get("a"), { flags: { [S]: { appearing: true } } });
        await used;
        await vi.waitFor(() => expect(state.appearanceCounts).toEqual({ a: 1 }));
        expect(state.appearanceCheckActorIds).toEqual(["a"]);
        vi.unstubAllGlobals();
    });
});

describe("効果の条件が読む、今のシーンのこと", () => {
    it("チームを渡す(スタジアム＝チームを組んでいるキャラクターだけに働く効果)", () => {
        expect(sceneFacts().teams).toEqual(state.teams);
    });
    it("舞台に選んだ住宅施設と、その持ち主を渡す(持ち主が登場していなくても働く、ライブラリなど)", () => {
        expect(sceneFacts()).toMatchObject({ stage: "", stageOwner: null });
        state.sceneOverride = { stage: "owner:home" };
        expect(sceneFacts()).toMatchObject({ stage: "owner:home", stageOwner: { id: "owner" } });
    });
});
