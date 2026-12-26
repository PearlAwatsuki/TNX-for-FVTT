import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { wrapMenu } from "../../scripts/ui/menu-wrapper.mjs";

describe("右クリックメニューの項目", () => {
    const row = {};
    it("押したときに、右クリックした要素を渡す。別ウィンドウに出したシートのイベントでも同じ", () => {
        const onClick = vi.fn();
        const [option] = wrapMenu([{ label: "編集", onClick }]);
        const other = new JSDOM("").window; // 別ウィンドウ: Event の型がこちらと違う
        option.onClick(new other.Event("click"), row);
        option.onClick(row);
        expect(onClick.mock.calls).toEqual([[row], [row]]);
        other.close();
    });

    it("表示するかどうかは、書いたとおりに渡す", () => {
        const visible = target => target === row;
        const [byTarget, fixed, always] = wrapMenu([{ visible, onClick() {} }, { visible: false, onClick() {} }, { onClick() {} }]);
        expect([byTarget.visible(row), byTarget.visible({}), fixed.visible, "visible" in always]).toEqual([true, false, false, false]);
    });
});
