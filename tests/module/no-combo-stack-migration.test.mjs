import { describe, it, expect, vi } from "vitest";
import { MockForcedDeletion } from "../setup.mjs";
import { removeNoComboStackFlags } from "../../scripts/core/no-combo-stack-migration.mjs";
import { MIGRATIONS } from "../../scripts/core/migrations.mjs";

// 「組み合わせても重複しない」(noComboStack)を「重複可」1つにまとめた(2026-12-13 ユーザー指示)。
// ワールドの AE から旧フラグを消す。ほかのフラグは残す
const ID = "tokyo-nova-axleration";
const effect = (flags) => ({ flags: { [ID]: flags }, update: vi.fn(async () => {}) });

describe("removeNoComboStackFlags", () => {
    it("アクター・アイテム・埋め込みアイテムの AE から noComboStack を消し、ほかのフラグは残す", async () => {
        const onActor = effect({ noComboStack: true, stackable: true, effectId: "e1" });
        const onEmbedded = effect({ noComboStack: false });
        const onItem = effect({ noComboStack: true });
        const untouched = effect({ stackable: true, effectId: "e2" });
        const game = {
            actors: { contents: [{ effects: { contents: [onActor, untouched] }, items: { contents: [{ effects: { contents: [onEmbedded] } }] } }] },
            items: { contents: [{ effects: { contents: [onItem] } }] },
        };
        const count = await removeNoComboStackFlags(game);
        expect(count).toBe(3);
        for (const e of [onActor, onEmbedded, onItem]) {
            expect(e.update).toHaveBeenCalledOnce();
            const update = e.update.mock.calls[0][0];
            expect(update.flags[ID].noComboStack).toBeInstanceOf(MockForcedDeletion);
            expect(Object.keys(update.flags[ID])).toEqual(["noComboStack"]);
        }
        expect(untouched.update).not.toHaveBeenCalled();
    });
    it("移行の表の末尾(版11)に載る", () => {
        expect(MIGRATIONS.at(-1)).toMatchObject({ version: 11 });
        expect(MIGRATIONS.at(-1).name).toContain("組み合わせても重複しない");
    });
});
