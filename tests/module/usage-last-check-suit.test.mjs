import { beforeAll, describe, expect, it, vi } from "vitest";
import { submitUsageForm } from "../../scripts/app/usage-sheet-submit.mjs";

let Sheet;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.utils.deepClone = structuredClone;
    foundry.utils.setProperty = (object, path, value) => {
        const parts = path.split("."), key = parts.pop();
        for (const part of parts) object = object[part] ??= {};
        object[key] = value;
    };
    ({ TnxUsageSheet: Sheet } = await import("../../scripts/app/tnx-usage-sheet.mjs"));
});

function fixture(type) {
    const parent = { id: "fs", type: "general", name: "フォーリングスター", system: {} };
    const items = [parent];
    items.get = id => items.find(i => i.id === id);
    items.has = id => !!items.get(id);
    parent.actor = { items };
    parent.system.actions = [{ _id: "u", type, timing: {}, consumeTargets: [] }];
    parent.update = async patch => { parent.system.actions = patch["system.actions"]; };
    return Object.assign(Object.create(Sheet.prototype), { _item: parent, _usageId: "u", render: vi.fn() });
}

describe("宣言の効果「直前の判定のカードのスートを変える」(フォーリングスター)", () => {
    it("宣言の用途では、チェックボックスの値を保存する", async () => {
        const sheet = fixture("declaration");
        await submitUsageForm(sheet, {}, {}, { object: { changesLastCheckSuit: true } });
        expect(sheet.usage.changesLastCheckSuit).toBe(true);
        await submitUsageForm(sheet, {}, {}, { object: { changesLastCheckSuit: false } });
        expect(sheet.usage.changesLastCheckSuit).toBe(false);
    });
    it("宣言でない用途には保存しない", async () => {
        const sheet = fixture("check");
        await submitUsageForm(sheet, {}, {}, { object: { changesLastCheckSuit: true } });
        expect(sheet.usage.changesLastCheckSuit).not.toBe(true);
    });
});
