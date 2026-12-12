/**
 * 「対象ごとの勝敗を修正（手動）」の廃止(2026-12-12 計画 タスク12)。RL メニューの項目は無く、
 * 保存済みのカードの対象の manualState は読まずに捨てる。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SYSTEM_ID } from "../../scripts/constants.mjs";

vi.mock("../../scripts/journal/tnx-scenario-sheet.mjs", () => ({ TnxScenarioSheet: class {} }));
vi.mock("../../scripts/journal/tnx-focus-system-sheet.mjs", () => ({ TnxFocusSystemSheet: class {} }));
vi.mock("../../scripts/app/tnx-record-sheet.mjs", () => ({ TnxRecordSheet: class {} }));
vi.mock("../../scripts/app/part-slot-preset-app.mjs", () => ({ getPartSlotPreset: () => null }));

let Attack, Register, Reaction, Socket;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    Register = await import("../../scripts/core/register-ui-injections.mjs");
    Reaction = await import("../../scripts/rules/reaction.mjs");
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("対象ごとの勝敗の手動修正の廃止", () => {
    it("RL メニューに「対象ごとの勝敗を修正（手動）」が無い", () => {
        const hooks = {};
        vi.stubGlobal("Hooks", { on: (name, fn) => { hooks[name] = fn; }, once: () => {} });
        Register.registerUiInjections();
        const options = [];
        hooks.getChatMessageContextOptions(null, options);
        expect(options.map(o => o.label)).not.toContain("対象ごとの勝敗を修正（手動）");
    });

    it("手動修正の関数が無い", () => {
        expect(Attack.editTargetOutcomes).toBeUndefined();
        expect(Attack.manualOutcomeTargetIndexes).toBeUndefined();
        expect(Reaction.applyManualTargetState).toBeUndefined();
    });

    it("保存済みの manualState は読まずに捨てる", async () => {
        vi.stubGlobal("game", { user: { isGM: true }, system: { id: SYSTEM_ID } });
        const patch = vi.spyOn(Socket, "applyMessagePatch").mockResolvedValue(true);
        const message = { id: "m", getFlag: () => ({ state: "active", achievement: 12, targets: [] }) };
        await Attack.applyAttackPatch(message, { targets: [{ uuid: "a", state: "hit", manualState: "miss", reactions: [] }] });
        const [target] = patch.mock.calls[0][1].targets;
        expect(target.state).toBe("hit");
        expect("manualState" in target).toBe(false);
    });
});
