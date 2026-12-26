/**
 * @fileoverview キャストの経験点の計算(アウトフィットの常備化経験点)のテスト。
 *
 * アウトフィットの常備化経験点は、表示と同じ**実効値**で数える。中古品のように
 * 「常備化に必要な経験点に-1する（最低1）」オプションを付けた武器は、下がった点数になる。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

foundry.applications.api.HandlebarsApplicationMixin = base => base;
foundry.applications.api.ApplicationV2 = class {};
foundry.applications.handlebars = { renderTemplate: async () => "" };
foundry.applications.sheets = { ActorSheetV2: class {}, ItemSheetV2: class {} };
const { TokyoNovaCastSheet } = await import("../../scripts/actor/tnx-cast-sheet.mjs");

const outfit = (system) => ({ type: "weapon", system: { preserveExp: { mode: "value", value: 3 }, ...system } });
const cost = (system) => TokyoNovaCastSheet._calcSingleItemCost(outfit(system));

describe("アウトフィットの常備化経験点", () => {
    it("効果で変わった点数(実効値)で数える", () => {
        expect(cost({ preserveExp: { mode: "value", value: 3, total: 2 } })).toBe(2);
        expect(cost({ preserveExp: { mode: "value", value: 3, total: 0 } })).toBe(0);
    });
    it("効果が無ければ書いてある点数、消費アイテムは常備化した個数の分", () => {
        expect(cost({})).toBe(3);
        expect(cost({ preserveExp: { mode: "value", value: 3, total: 2 }, isConsumption: true, quantity: { max: 4 } })).toBe(8);
    });
    it("購入判定で手に入れたもの・プレアクトで買ったもの・付属してきたものは数えない", () => {
        expect(cost({ isCheckAcquired: true })).toBe(0);
        expect(cost({ "isPre-play": true })).toBe(0);
        expect(cost({ isDerivedData: true })).toBe(0);
        expect(cost({ preserveExp: { mode: "none", value: 3 } })).toBe(0);
    });
});

describe("経験点の計算し直し", () => {
    afterEach(() => vi.restoreAllMocks());
    // アイテムが変わるたびに、すべての人の画面で呼ばれる。書き込めない人の画面が書き込もうとして拒否されていた
    it.each([["持ち主(RLを含む)の画面では計算する", true, 1], ["持ち主でない人の画面では何もしない", false, 0]])("%s", async (_name, isOwner, times) => {
        const recalc = vi.spyOn(TokyoNovaCastSheet, "_recalcCastExp").mockResolvedValue();
        await TokyoNovaCastSheet.updateCastExp({ type: "cast", uuid: "Actor.a", isOwner });
        expect(recalc).toHaveBeenCalledTimes(times);
    });
});
