import { describe, expect, it } from "vitest";
import {
    arrangeSlots, clearSlot, firstEmptySlot, hotbarColumns, hotbarPage, keepHidden, placeSlot, slotSuits,
} from "../../scripts/rules/hotbar.mjs";

describe("ホットバーの列数", () => {
    it("パネルの幅に入るだけ並べる。どんなに狭くても3列", () => {
        expect([571, 572, 650, 651, 100].map(hotbarColumns)).toEqual([6, 7, 7, 8, 3]);
    });
});

describe("ページ", () => {
    const slots = Array.from({ length: 14 }, (_, i) => i);
    it("3段ずつ区切り、残りは空のマスで埋める", () => {
        expect(hotbarPage(slots, 4, 0)).toEqual({ slots: slots.slice(0, 12), start: 0, page: 0, pages: 2 });
        expect(hotbarPage(slots, 4, 1)).toMatchObject({ slots: [12, 13, ...Array(10).fill(null)], start: 12 });
    });
    it("範囲外のページは端に丸める(列が増えてページが減ったとき)", () => {
        expect(hotbarPage(slots, 8, 1).page).toBe(0);
        expect(hotbarPage(slots, 4, -1).page).toBe(0);
        expect(hotbarPage([], 4, 3)).toMatchObject({ page: 0, pages: 1 });
    });
    it("ドラッグ中は、最後に空のページが1枚足される", () => {
        expect(hotbarPage(slots, 4, 2, { spare: true })).toEqual({ slots: Array(12).fill(null), start: 24, page: 2, pages: 3 });
        expect(hotbarPage([], 4, 0, { spare: true }).pages).toBe(2);
    });
});

describe("マスの並び", () => {
    it("覚えている位置に置き、無くなったものの所は空ける。新しいものは前の空きから入る", () => {
        expect(arrangeSlots(["a", null, "消えた", "b"], ["a", "b", "新1", "新2", "新3"])).toEqual(["a", "新1", "新2", "b", "新3"]);
    });
    it("並べ替えていなければ、渡した順に並ぶ", () => {
        expect(arrangeSlots([], ["a", "b"])).toEqual(["a", "b"]);
    });
    it("同じものが2つ入っていても、1つしか並べない", () => {
        expect(arrangeSlots(["a", "a", "b"], ["a", "b"])).toEqual(["a", null, "b"]);
    });

    it("空のマスへ動かすと、元の所が空く。離れたマス(次のページ)へも動かせる", () => {
        expect(placeSlot(["a", "b"], "a", 3)).toEqual([null, "b", null, "a"]);
        expect(placeSlot(["a", "b"], "b", 12)).toEqual(["a", ...Array(11).fill(null), "b"]);
    });
    it("ほかのものがあるマスへ動かすと、入れ替わる", () => {
        expect(placeSlot(["a", null, "b", "c"], "c", 0)).toEqual(["c", null, "b", "a"]);
    });
    it("新しく置いた所にほかのものがあれば、それは次の空きへ移る(消えない)", () => {
        expect(placeSlot([null, "a", "b", null, "c"], "新", 1)).toEqual([null, "新", "b", "a", "c"]);
        expect(placeSlot(["a", "b"], "新", 0)).toEqual(["新", "b", "a"]);
    });
    it("同じマスへ落としたら何も変えない", () => {
        const slots = ["a", "b"];
        expect(placeSlot(slots, "b", 1)).toBe(slots);
    });

    it("外したマスは空き、ほかの位置は変わらない。末尾の空きは残さない", () => {
        expect(clearSlot(["a", "b", "c"], "b")).toEqual(["a", null, "c"]);
        expect(clearSlot(["a", null, "c"], "c")).toEqual(["a"]);
    });
    it("見えていないものの位置は、空いたままなら残す。ほかのものを置いた所には残さない", () => {
        expect(keepHidden(["a", null, "b"], [null, "見えない1", null, null, "見えない2"])).toEqual(["a", "見えない1", "b", null, "見えない2"]);
        expect(keepHidden(["a", "b"], [null, "見えない1"])).toEqual(["a", "b"]);
    });
    it("空きは、指定した位置から探す", () => {
        expect(firstEmptySlot(["a", null, "b"])).toBe(1);
        expect(firstEmptySlot(["a", null, "b"], 2)).toBe(3);
        expect(firstEmptySlot(["a"], 12)).toBe(12);
    });
});

describe("マスに出すスート", () => {
    it("判定をしない用途だけなら「判定なし」", () => {
        expect(slotSuits([null])).toEqual({ suits: [], note: "判定なし" });
    });
    it("判定をする用途のスートを出し、用途ごとに違えば内訳に任せる", () => {
        expect(slotSuits([["spade"], null])).toEqual({ suits: ["spade"], note: "" });
        expect(slotSuits([["spade"], ["heart"]])).toEqual({ suits: [], note: "" });
    });
});
