import { describe, expect, it } from "vitest";
import {
    hotbarPage, hotbarPlacement, moveFavorite, slotSuits, toggleFavorite,
} from "../../scripts/rules/hotbar.mjs";

describe("ホットバーの置き場所と列数", () => {
    it("切り札の右隣に、入るだけ並べる(8列まで)", () => {
        expect(hotbarPlacement(313, 900)).toEqual({ above: false, columns: 4 });
        expect(hotbarPlacement(312, 900)).toEqual({ above: false, columns: 3 });
        expect(hotbarPlacement(5000, 5000)).toEqual({ above: false, columns: 8 });
    });
    it("3列も入らなければ、手札の1段上に置く", () => {
        expect(hotbarPlacement(233, 471)).toEqual({ above: true, columns: 6 });
        expect(hotbarPlacement(-50, 100)).toEqual({ above: true, columns: 3 });
    });
});

describe("ページ", () => {
    const slots = Array.from({ length: 14 }, (_, i) => i);
    it("3段ずつ区切り、残りは空のマスで埋める", () => {
        expect(hotbarPage(slots, 4, 0)).toEqual({ slots: slots.slice(0, 12), page: 0, pages: 2 });
        expect(hotbarPage(slots, 4, 1).slots).toEqual([12, 13, ...Array(10).fill(null)]);
    });
    it("範囲外のページは端に丸める(列が増えてページが減ったとき)", () => {
        expect(hotbarPage(slots, 8, 1).page).toBe(0);
        expect(hotbarPage(slots, 4, -1).page).toBe(0);
        expect(hotbarPage([], 4, 3)).toMatchObject({ page: 0, pages: 1 });
    });
});

describe("お気に入り", () => {
    it("足す・外す", () => {
        expect(toggleFavorite(["a"], "b")).toEqual(["a", "b"]);
        expect(toggleFavorite(["a", "b"], "a")).toEqual(["b"]);
    });
    it("並べ替える。登録に無いもの(技能の組み合わせ・空のマス)の上に落としたら末尾", () => {
        expect(moveFavorite(["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"]);
        expect(moveFavorite(["a", "b", "c"], "a", "b", true)).toEqual(["b", "a", "c"]);
        expect(moveFavorite(["a", "b", "c"], "a", "combo", false)).toEqual(["b", "c", "a"]);
        expect(moveFavorite(["a", "b"], "a", "a", true)).toEqual(["a", "b"]);
        expect(moveFavorite(["a", "b"], "x", "a", true)).toEqual(["a", "b"]);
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
