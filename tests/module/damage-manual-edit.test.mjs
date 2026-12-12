import { afterEach, describe, expect, it, vi } from "vitest";
import { canManageDamageResult, manualEditDamage } from "../../scripts/flow/damage-flow.mjs";
import { TnxSocketHandler } from "../../scripts/core/tnx-socket-handler.mjs";
import { AmountInputDialog } from "../../scripts/ui/tnx-dialog.mjs";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function fixture(owner, isGM = false) {
    const actors = new Map(["a", "b", "c"].map(id => [id, { id, isOwner: id === owner, system: {}, items: [], effects: [] }]));
    vi.stubGlobal("game", { user: { isGM } });
    vi.stubGlobal("fromUuidSync", uuid => actors.get(uuid));
    foundry.utils.deepClone = structuredClone;
    const f = { category: "mental", attackerUuid: "a", cards: [{ value: 10 }], mods: [],
        targets: [{ uuid: "b", name: "B", mods: [] }, { uuid: "c", name: "C", mods: [] }] };
    const message = { getFlag: () => f };
    const patch = vi.spyOn(TnxSocketHandler, "applyMessagePatch").mockResolvedValue();
    const prompt = vi.spyOn(AmountInputDialog, "prompt").mockResolvedValue({ value: -2 });
    return { f, message, patch, prompt, actors };
}
describe("damage correction permissions and scope", () => {
    // 誰でも全行を選べる(2026-12-12 計画 タスク7)
    const choose = index => {
        foundry.utils.escapeHTML = s => s;
        const wait = vi.fn().mockResolvedValue({ index });
        foundry.applications.api.DialogV2 = { wait };
        return wait;
    };
    it("lets a player who owns nothing edit the shared amount", async () => {
        const { message, patch } = fixture("none");
        expect(canManageDamageResult(message)).toBe(true);
        choose(-1);
        await manualEditDamage(message);
        expect(patch.mock.calls[0][1]).toEqual({ mods: [{ label: "手動修正", value: -2 }] });
    });
    it("offers every row to a player who owns only one target", async () => {
        const { message, patch, prompt } = fixture("b");
        const wait = choose(1);
        await manualEditDamage(message);
        expect(wait.mock.calls[0][0].content).toContain("攻撃側合計（全対象）");
        expect(wait.mock.calls[0][0].content).toContain("Bへのダメージ");
        expect(wait.mock.calls[0][0].content).toContain("Cへのダメージ");
        expect(prompt.mock.calls[0][0].title).toContain("Cへのダメージ");
        expect(patch.mock.calls[0][1].targets.map(t => t.mods)).toEqual([[], [{ label: "手動修正", value: -2 }]]);
    });
    it("lets RL choose a specific target and override its displayed value", async () => {
        const { message, patch, prompt } = fixture("none", true);
        foundry.utils.escapeHTML = s => s;
        foundry.applications.api.DialogV2 = { wait: vi.fn().mockResolvedValue({ index: 1 }) };
        prompt.mockResolvedValue({ value: 3, override: true });
        await manualEditDamage(message);
        expect(patch.mock.calls[0][1].targets[1].mods[0]).toMatchObject({ value: -7, overrideTo: 3 });
        expect(patch.mock.calls[0][1].targets[0].mods).toEqual([]);
    });
});
