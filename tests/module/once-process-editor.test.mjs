/**
 * シートの「1回だけ行う処理」の欄(ui/once-process-editor.mjs)と、用途シートの「適用される効果」の一覧。
 */
import { beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { prepareOnceProcessContext, bindOnceProcessEditor } from "../../scripts/ui/once-process-editor.mjs";
import { usageEffectRowOptions } from "../../scripts/app/usage-sheet-context.mjs";
import { updateUsageActions } from "../../scripts/core/usage-derivation.mjs";

const CATEGORIES = { physical: true, mental: true, social: true };
const row = extra => ({ _id: "p1", name: "", kind: "resource", target: "target", resource: "ar", formula: "-1", condition: "",
    status: "malfunction", outfits: "", category: "physical", categories: { ...CATEGORIES }, draws: 0, irreducible: false, ...extra });

beforeAll(() => {
    foundry.utils.deepClone ??= structuredClone;
    foundry.utils.randomID ??= () => "new";
});
afterEach(() => vi.restoreAllMocks());

function sheetOf(processes, html, actions = []) {
    const item = { id: "i", uuid: "Item.i", name: "急所攻撃", documentName: "Item", type: "styleSkill", isOwner: true, effects: [],
        system: { processes, actions }, _source: { system: { processes } } };
    item.update = vi.fn(async update => {
        for (const [path, value] of Object.entries(update)) if (path === "system.actions") item.system.actions = value;
    });
    const dom = new JSDOM(`<form>${html}</form>`);
    const form = dom.window.document.querySelector("form");
    return { item, dom, sheet: { item, element: form, _update: vi.fn(async () => {}) } };
}
const fire = (dom, el, type = "change") => el.dispatchEvent(new dom.window.Event(type, { bubbles: true, cancelable: true }));

describe("画面に出す行", () => {
    it("表示名と、種類ごとに要る項目だけを出す", () => {
        const context = {};
        prepareOnceProcessContext({ system: { processes: [row(), row({ _id: "p2", kind: "suit" })] } }, context);
        expect(context.onceProcesses.map(r => [r.index, r.label])).toEqual([
            [0, "対象の【AR】を−1する"], [1, "直前の判定のカードのスートを変える"]]);
        expect(context.onceProcesses[0].show).toMatchObject({ target: true, resource: true, formula: true, condition: true });
        expect(context.onceProcesses[0].show.status).toBeUndefined();
        expect(context.onceProcesses[1].show).toEqual({});
        expect(Object.keys(context.onceProcessOptions.kind)).toContain("damageModify");
    });

    it("処理を持たない種類のアイテム(スタイルなど)では出さない", () => {
        const context = {};
        prepareOnceProcessContext({ system: {} }, context);
        expect(context.onceProcesses).toBeUndefined();
    });
});

describe("欄の書き換え", () => {
    it("1つの欄を変えると、配列全体を送る(ほかの行と ID は変わらない)。フォーム全体の送信は起こさない", () => {
        const { dom, sheet } = sheetOf([row(), row({ _id: "p2", formula: "-2" })],
            `<input class="tnx-process-field" data-id="p2" data-field="formula" value="-3">`);
        const submit = vi.fn();
        sheet.element.addEventListener("change", submit);
        bindOnceProcessEditor(sheet);
        fire(dom, sheet.element.querySelector("input"));
        const list = sheet._update.mock.calls[0][0]["system.processes"];
        expect(list.map(p => [p._id, p.formula])).toEqual([["p1", "-1"], ["p2", "-3"]]);
        expect(submit).not.toHaveBeenCalled();
    });

    it("種類を変えると、その種類に無い項目は落とす", () => {
        const { dom, sheet } = sheetOf([row()],
            `<select class="tnx-process-field" data-id="p1" data-field="kind"><option value="suit" selected></option></select>`);
        bindOnceProcessEditor(sheet);
        fire(dom, sheet.element.querySelector("select"));
        expect(sheet._update.mock.calls[0][0]["system.processes"]).toEqual([{ _id: "p1", name: "", kind: "suit" }]);
    });

    it("チェックの欄(系統・軽減、減少できない)と数の欄", () => {
        const { dom, sheet } = sheetOf([row({ kind: "damageModify" }), row({ _id: "p2", kind: "damage" })],
            `<input type="checkbox" class="tnx-process-field" data-id="p1" data-field="categories.social">
             <input type="number" class="tnx-process-field" data-id="p2" data-field="draws" value="1">
             <input type="checkbox" class="tnx-process-field" data-id="p2" data-field="irreducible" checked>`);
        bindOnceProcessEditor(sheet);
        const [social, draws, irreducible] = sheet.element.querySelectorAll("input");
        fire(dom, social);
        expect(sheet._update.mock.calls[0][0]["system.processes"][0].categories).toEqual({ physical: true, mental: true, social: false });
        fire(dom, draws);
        expect(sheet._update.mock.calls[1][0]["system.processes"][1].draws).toBe(1);
        fire(dom, irreducible);
        expect(sheet._update.mock.calls[2][0]["system.processes"][1].irreducible).toBe(true);
    });

    it("追加すると、新しい ID の行が増える", () => {
        const { dom, sheet } = sheetOf([row()], `<a class="tnx-process-add"></a>`);
        bindOnceProcessEditor(sheet);
        fire(dom, sheet.element.querySelector("a"), "click");
        const list = sheet._update.mock.calls[0][0]["system.processes"];
        expect(list).toHaveLength(2);
        expect(list[1]._id).toBeTruthy();
        expect(list[1]._id).not.toBe("p1");
    });

    it("削除すると、その処理を参照していた用途の行も外れる", async () => {
        const { dom, item, sheet } = sheetOf([row(), row({ _id: "p2" })], `<a class="tnx-process-del" data-id="p1"></a>`,
            [{ _id: "u", type: "check", effects: [{ itemId: "", effectId: "p1" }, { itemId: "", effectId: "p2" }], damageEffects: [] }]);
        bindOnceProcessEditor(sheet);
        fire(dom, sheet.element.querySelector("a"), "click");
        await vi.waitFor(() => expect(item.update).toHaveBeenCalled());
        expect(sheet._update.mock.calls[0][0]["system.processes"].map(p => p._id)).toEqual(["p2"]);
        expect(item.system.actions[0].effects).toEqual([{ itemId: "", effectId: "p2" }]);
        expect(typeof updateUsageActions).toBe("function");
    });
});

describe("用途シートの「適用される効果」", () => {
    const effect = { id: "e1", name: "狼狽", flags: {} };
    const host = { id: "s", name: "急所攻撃", type: "styleSkill", system: { processes: [row()] },
        effects: Object.assign([effect], { get: id => (id === "e1" ? effect : undefined), size: 1 }) };

    it("追加できる一覧に、効果と処理の両方が並ぶ(入れたものは出さない)", () => {
        expect(usageEffectRowOptions(host, "", () => false)).toEqual([
            { value: "|e1", name: "狼狽" }, { value: "|p1", name: "対象の【AR】を−1する（1回だけ行う処理）" }]);
        expect(usageEffectRowOptions(host, "s", id => id === "e1")).toEqual([
            { value: "s|p1", name: "対象の【AR】を−1する（1回だけ行う処理）" }]);
    });
});
