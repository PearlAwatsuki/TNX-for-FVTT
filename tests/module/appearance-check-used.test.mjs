/**
 * 登場判定は1シーンに1回。判定の結果が出たときに1回と数え、始めただけ・途中でやめたときは数えない(flow/appearance-check.mjs)。
 */
import { beforeAll, beforeEach, describe, it, expect, vi } from "vitest";

const mock = vi.hoisted(() => ({ used: vi.fn(), activate: vi.fn(), setAppearing: vi.fn(), choice: null }));
vi.mock("../../scripts/session/session-state.mjs", () => ({
    getSessionState: () => ({ actStarted: true, phase: "research", sceneId: "scene1", appearanceCheckActorIds: [] }),
    getCurrentSceneAppearance: () => ({ area: "yellow", mode: "area", fixedValue: null, skills: [] }),
    requestAppearanceCheckUsed: mock.used,
}));
vi.mock("../../scripts/session/appearance-state.mjs", () => ({ isAppearing: () => false, setAppearing: mock.setAppearing }));
vi.mock("../../scripts/flow/item-activation.mjs", () => ({ activateItemCheck: mock.activate }));
vi.mock("../../scripts/dictionary/skill-dictionary.mjs", async (original) => ({ ...(await original()), loadSkillClassByKey: async () => new Map() }));

let startAppearanceCheck, CONTINUATIONS;
const skill = { id: "s1", type: "generalSkill", name: "社会：N◎VA", system: { identificationKey: "society_n-nova" } };
const items = Object.assign([skill], { get: id => (id === "s1" ? skill : undefined) });
const actor = { id: "a1", name: "キャスト", items, effects: { contents: [] } };

beforeAll(async () => {
    foundry.applications.api.DialogV2.wait = async () => mock.choice;
    ({ startAppearanceCheck } = await import("../../scripts/flow/appearance-check.mjs"));
    ({ CONTINUATIONS } = await import("../../scripts/flow/check-continuations.mjs"));
});
beforeEach(() => {
    vi.clearAllMocks();
    mock.choice = { skillId: "s1", ghost: false };
    globalThis.game = { user: { character: actor }, actors: new Map([["a1", actor]]) };
});

describe("登場判定を1回と数えるとき", () => {
    it("始めただけでは数えない(判定の画面を閉じても、もう一度始められる)", async () => {
        await startAppearanceCheck();
        expect(mock.activate).toHaveBeenCalledTimes(1);
        expect(mock.used).not.toHaveBeenCalled();
    });
    it("結果が出たら、失敗でも成功でも、判定を始めたシーンの1回に数える", async () => {
        await startAppearanceCheck();
        const cc = mock.activate.mock.calls[0][2].appearance;
        await CONTINUATIONS.appearance.apply(cc, { success: false });
        expect(mock.used.mock.calls).toEqual([["a1", "scene1"]]);
        expect(mock.setAppearing).not.toHaveBeenCalled();
        await CONTINUATIONS.appearance.apply(cc, { success: true });
        expect(mock.used).toHaveBeenCalledTimes(2);
        expect(mock.setAppearing).toHaveBeenCalledWith(actor, true, { ghost: false });
    });
    it("再判定で成功に変わったときは、登場させるだけで数え直さない", async () => {
        await CONTINUATIONS.appearance.rerun({ actorId: "a1", sceneId: "scene1", ghost: false }, { success: true });
        expect(mock.used).not.toHaveBeenCalled();
        expect(mock.setAppearing).toHaveBeenCalledTimes(1);
    });
    it("この直しの前に出したカードには、判定を始めたシーンの記録が無いので数えない", async () => {
        await CONTINUATIONS.appearance.apply({ actorId: "a1", ghost: false }, { success: false });
        expect(mock.used).not.toHaveBeenCalled();
    });
});
