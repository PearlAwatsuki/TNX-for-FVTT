import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { STAND_IN_CONDITIONS, STAND_IN_KINDS } from "../../scripts/rules/designation-response.mjs";

vi.mock("../../scripts/app/tnx-usage-sheet.mjs", () => ({ TnxUsageSheet: class {}, USAGE_TYPES: {} }));
vi.mock("../../scripts/flow/item-activation.mjs", () => ({ activateItemCheck: vi.fn() }));

// 「指定技能として扱う」の行(情報収集判定・登場判定のチェックと、どの指定技能の代わりに使えるか)。
// 番号つきの欄をフォームで送ると、配列ごと置き換わって送られなかった項目が消える
let Sheet;
beforeAll(async () => {
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.applications.sheets = { ItemSheetV2: class {} };
    foundry.utils.deepClone = structuredClone;
    ({ TokyoNovaStyleSkillSheet: Sheet } = await import("../../scripts/item/tnx-style-skill-sheet.mjs"));
});
beforeEach(() => vi.stubGlobal("game", {}));
afterEach(() => vi.unstubAllGlobals());

const template = readFileSync(new URL("../../templates/item/style-skill-sheet.hbs", import.meta.url), "utf8");
const section = template.slice(template.indexOf("{{!-- 指定技能の充足宣言"), template.indexOf("{{!-- 無視する指定技能"));
const rows = [{ condition: "industry", kinds: Object.entries(STAND_IN_KINDS).map(([key, label]) => ({ key, label, checked: key === "infoGathering" })) }];

describe.skipIf(!process.env.FOUNDRY_APP_PATH)("「指定技能として扱う」の欄", () => {
    const root = process.env.FOUNDRY_APP_PATH;
    const render = () => {
        const H = createRequire(import.meta.url)(join(root, "node_modules/handlebars")).create();
        H.registerHelper("eq", (a, b) => a === b);
        H.registerHelper("gte", (a, b) => a >= b);
        H.registerHelper("checked", value => (value ? "checked" : ""));
        H.registerHelper("selectOptions", (choices, { hash }) => new H.SafeString(Object.entries(choices)
            .map(([value, label]) => `<option value="${value}" ${value === hash.selected ? "selected" : ""}>${label}</option>`).join("")));
        return new JSDOM(`<form><input type="text" name="system.furigana" value="せんりがん">${
            H.compile(section)({ standInRows: rows, standInConditions: STAND_IN_CONDITIONS })}</form>`);
    };

    it("チェックと条件が並び、別の欄を直した送信には、この行が入らない(入れたチェックが消えない)", () => {
        const { window } = render();
        vi.stubGlobal("window", window);
        const form = window.document.querySelector("form");
        expect([...form.querySelectorAll("[data-standin-kind]")].map(i => [i.dataset.standinKind, i.checked]))
            .toEqual([["infoGathering", true], ["appearance", false]]);
        expect(form.querySelector("select[data-standin-index]").value).toBe("industry");
        const source = readFileSync(join(root, "client/applications/ux/form-data-extended.mjs"), "utf8");
        const FormDataExtended = new Function("FormData", "FormDataEvent", "RadioNodeList", "foundry",
            source.replace("export default class", "return class"))(window.FormData, window.Event, window.RadioNodeList,
            { utils: { isElementInstanceOf: (obj, cls) => obj instanceof cls } });
        expect(new FormDataExtended(form).object).toEqual({ "system.furigana": "せんりがん" });
        window.close();
    });
});

describe("「指定技能として扱う」の行の保存", () => {
    const sheetOf = (designationStandIn) => {
        const sheet = Object.assign(Object.create(Sheet.prototype), { _update: vi.fn() });
        return Object.defineProperty(sheet, "item", { value: { system: { designationStandIn } } });
    };
    const input = (dataset, extra = {}) => ({ currentTarget: { dataset, ...extra } });

    it("条件を変えても、入れたチェックとほかの行が残る", async () => {
        const sheet = sheetOf([{ kinds: ["infoGathering"], condition: "society" }, { kinds: ["appearance"], condition: "any" }]);
        await sheet._onSelectChange(input({ standinIndex: "0" }, { name: "", value: "industry" }));
        expect(sheet._update).toHaveBeenCalledWith({ "system.designationStandIn":
            [{ kinds: ["infoGathering"], condition: "industry" }, { kinds: ["appearance"], condition: "any" }] });
    });
    it("チェックを変えても、条件とほかの行が残る", async () => {
        const sheet = sheetOf([{ kinds: ["infoGathering"], condition: "industry" }, { kinds: ["appearance"], condition: "any" }]);
        await sheet._onStandInChange(input({ standinIndex: "0", standinKind: "appearance" }, { checked: true }));
        expect(sheet._update).toHaveBeenLastCalledWith({ "system.designationStandIn":
            [{ kinds: ["infoGathering", "appearance"], condition: "industry" }, { kinds: ["appearance"], condition: "any" }] });
        await sheet._onStandInChange(input({ standinIndex: "0", standinKind: "infoGathering" }, { checked: false }));
        expect(sheet._update).toHaveBeenLastCalledWith({ "system.designationStandIn":
            [{ kinds: [], condition: "industry" }, { kinds: ["appearance"], condition: "any" }] });
    });
});
