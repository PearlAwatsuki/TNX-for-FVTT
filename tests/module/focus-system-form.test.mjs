// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { readFocusSystemForm } from "../../scripts/focus-system/editor.mjs";

// FS判定エディタ: 隠れた欄は読み取りで初期値へ戻す(2026-12-06 ユーザー方針「非表示になる項目はリセット」)
const form = ({ defeatType, cutLimit = "5", defeatText = "全滅", modSource = "none", modParam = "p" }) => {
    const root = document.createElement("div");
    root.innerHTML = `
        <select name="defeatType"><option value="${defeatType}" selected>x</option></select>
        <input name="cutLimit" value="${cutLimit}"><input name="defeatText" value="${defeatText}">
        <div class="fs-row" data-row-id="r1">
            <select name="modSource"><option value="${modSource}" selected>x</option></select>
            <select name="modParam"><option value="${modParam}" selected>x</option></select>
            <input name="modFormula" value="3">
        </div>`;
    return readFocusSystemForm(root);
};

describe("readFocusSystemForm()", () => {
    it("敗北条件がカットなら内容を、それ以外ならカット数を戻す", () => {
        expect(form({ defeatType: "cut" }).defeatCondition).toEqual({ type: "cut", text: "", cutLimit: 5 });
        expect(form({ defeatType: "other" }).defeatCondition).toEqual({ type: "other", text: "全滅", cutLimit: 0 });
    });
    it("進行修正の参照元が「なし」なら参照する値を戻す", () => {
        expect(form({ defeatType: "cut" }).rows[0].progressMod).toEqual({ source: "none", param: "", formula: "3" });
        expect(form({ defeatType: "cut", modSource: "ability" }).rows[0].progressMod.param).toBe("p");
    });
});
