// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareCheckContext } from "../../scripts/flow/check-preparation.mjs";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function setup(result, { multiTarget = true } = {}) {
    const wait = vi.fn(async options => typeof result === "function" ? result(options) : result);
    vi.stubGlobal("foundry", { utils: { ...foundry.utils, deepClone: structuredClone }, applications: { api: { DialogV2: { wait } } } });
    const skill = { id: "skill", type: "styleSkill", name: "八面六臂", system: { identificationKey: "k", reactionMultiTarget: multiTarget } };
    vi.stubGlobal("game", { system: { id: "tnx" },
        actors: new Map([["actor", { items: new Map([["skill", skill]]) }]]),
        messages: new Map([["attack", { getFlag: () => ({
            isAttack: true, targets: [{ uuid: "self", name: "自分" }, { uuid: "other", name: "他者" }],
        }) }]]) });
    return wait;
}
const context = () => ({ type: "skillCheck", actorId: "actor", sourceItemId: "skill",
    usageSettingsInput: { settingsVersion: 1, type: "reaction" },
    reaction: { attackMessageId: "attack", targetIndex: 0, open: false } });

describe("separate pre-check dialogs", () => {
    it("does not prompt for an ordinary check", async () => {
        const wait = setup(false);
        expect(await prepareCheckContext({ type: "skillCheck" })).toEqual({ type: "skillCheck" });
        expect(wait).not.toHaveBeenCalled();
    });
    it("複数対象の技能では、リアクション対象以外の対象を判定の前に選ぶ(元の文脈は変えない)", async () => {
        const wait = setup(options => {
            expect(options.window.title).toBe("複数対象");
            expect(options.content).not.toContain('value="self"');
            expect(options.content).toContain('value="other"');
            const element = document.createElement("div");
            element.innerHTML = options.content;
            element.querySelector('[name="protect"]').checked = true;
            return options.buttons[0].callback(null, null, { element });
        });
        const original = context();
        const result = await prepareCheckContext(original);
        expect(result.reaction).toMatchObject({ protectedTargetUuids: ["other"] });
        expect(original.reaction.protectedTargetUuids).toBeUndefined();
        await prepareCheckContext(result);
        expect(wait.mock.calls[1][0].content).toMatch(/value="other"\s+checked/);
    });
    it("複数対象を持たない技能では何も聞かず、対象を選ばない", async () => {
        const wait = setup(false, { multiTarget: false });
        const result = await prepareCheckContext(context());
        expect(wait).not.toHaveBeenCalled();
        expect(result.reaction.protectedTargetUuids).toEqual([]);
    });
    it.each([false, null, "cancel"])("stops before card selection on cancel: %s", async result => {
        setup(result);
        expect(await prepareCheckContext(context())).toBeNull();
    });
    it("sets a treatment target before the common check", async () => {
        setup(options => {
            const element = document.createElement("div");
            element.innerHTML = options.content;
            element.querySelector("input").value = "14";
            return options.buttons[0].callback(null, null, { element });
        });
        expect(await prepareCheckContext({ editableTargetValue: true, targetValue: 10 })).toMatchObject({ targetValue: 14 });
    });
    it("対象の無い対決(オープン)では何も聞かない", async () => {
        const wait = setup(false);
        const input = context();
        input.reaction.open = true;
        expect(await prepareCheckContext(input)).toEqual(input);
        expect(wait).not.toHaveBeenCalled();
    });
});
