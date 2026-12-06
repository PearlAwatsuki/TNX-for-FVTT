import { describe, it, expect } from "vitest";
import { hiddenMiracleFields } from "../../scripts/rules/miracle-hidden-fields.mjs";

// 神業で、切り替えによって非表示になる項目を戻す(2026-12-06 ユーザー方針「例外はありません」)
describe("hiddenMiracleFields()", () => {
    it("効果の参照の選び方が「選ぶ」以外なら、この神業の効果と対応表を戻す", () => {
        expect(hiddenMiracleFields({ asOther: { mode: "" } }).map(f => f.path)).toEqual(["asOther.selected", "asOther.choices"]);
        expect(hiddenMiracleFields({ asOther: { mode: "choice" } })).toEqual([]);
    });
});
