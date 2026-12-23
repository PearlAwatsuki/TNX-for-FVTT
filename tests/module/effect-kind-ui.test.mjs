// @vitest-environment jsdom
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { registerEffectConfigInjection } from "../../scripts/core/effect-config-inject.mjs";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
vi.mock("../../scripts/app/part-slot-preset-app.mjs", () => ({ getPartSlotPreset: () => [] }));

let render;
beforeEach(() => {
    vi.stubGlobal("Hooks", { on: vi.fn((name, fn) => { if (name === "renderActiveEffectConfig") render = fn; }) });
    vi.stubGlobal("game", { settings: { get: () => [] } });
    if (!globalThis.CSS?.escape) vi.stubGlobal("CSS", { escape: s => s.replace(/[.]/g, "\\.") });
    registerEffectConfigInjection();
});
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

function sheet(type, transfer, flags = {}) {
    const root = document.createElement("form");
    root.innerHTML = `<div class="tab" data-tab="details"><div class="form-group"><label>自動適用</label>
        <input name="transfer" type="checkbox" ${transfer ? "checked" : ""}></div></div>`;
    document.body.appendChild(root);
    const effect = { type, transfer, statuses: [], parent: { documentName: "Item" }, getFlag: (_scope, key) => flags[key] };
    render({ document: effect }, root);
    const input = key => root.querySelector(`[name="flags.${SYSTEM_ID}.${key}"]`);
    return { root, parent: input("applyToParent"), target: input("applyToTarget"), self: input("applyToSelf"), transfer: root.querySelector('[name="transfer"]') };
}

describe("付与先チェックのフォーム制御", () => {
    it("手入力した小分類キーもプルダウンと上書きになり、副分類では加算を選べる", () => {
        const s = sheet("enchantment", true, { applyToSelf: true });
        const row = document.createElement("div");
        row.innerHTML = '<input name="system.changes.0.key"><input name="system.changes.0.value" value="melee"><select name="system.changes.0.type"><option value="add">加算</option><option value="override">上書き</option></select>';
        s.root.appendChild(row);
        const key = row.querySelector("input");
        key.value = "system.minorCategory";
        key.dispatchEvent(new Event("input", { bubbles: true }));
        const value = row.querySelector('[name$=".value"]');
        const mode = row.querySelector('[name$=".type"]');
        expect(value.tagName).toBe("SELECT");
        expect(value.value).toBe("melee");
        expect(mode.value).toBe("override");
        expect(mode.options[0].disabled).toBe(true);
        key.value = "system.additionalCategories";
        key.dispatchEvent(new Event("input", { bubbles: true }));
        expect(mode.options[0].disabled).toBe(false);
        expect([...value.options].some(o => o.value === "weapon")).toBe(false);
    });
    it("効果が終わるときに［故障］［破壊］にするキーを候補に出し、値はオン・オフから選ぶ", () => {
        const s = sheet("base", false);
        const row = document.createElement("div");
        row.innerHTML = '<input name="system.changes.0.key"><input name="system.changes.0.value" value=""><select name="system.changes.0.type"><option value="add">加算</option><option value="override">上書き</option></select>';
        s.root.appendChild(row);
        const key = row.querySelector("input");
        key.value = "system.category.weapon.malfunctionAtEnd[used==1]";
        key.dispatchEvent(new Event("input", { bubbles: true }));
        const value = row.querySelector('[name$=".value"]');
        expect([...value.options].map(o => o.value).filter(Boolean)).toEqual(["true", "false"]);
        const keys = [...s.root.querySelectorAll("#tnx-ae-key-suggestions option")].map(o => o.value);
        expect(keys).toContain("system.category.weapon.malfunctionAtEnd");
        expect(keys).toContain("system.category.vehicle.destroyedAtEnd");
    });
    it("［故障］［破壊］にする行があるときだけ、いつ働く行かの説明を出す", () => {
        const s = sheet("base", false);
        const tab = document.createElement("div");
        tab.className = "tab";
        tab.dataset.tab = "changes";
        tab.innerHTML = '<input name="system.changes.0.key"><input name="system.changes.0.value" value="true"><select name="system.changes.0.type"><option value="add">加算</option><option value="override">上書き</option></select>';
        s.root.appendChild(tab);
        const note = () => tab.querySelector(".tnx-outfit-status-note")?.textContent.replace(/\s+/g, "") ?? null;
        const set = (name, v) => { const el = tab.querySelector(`[name$=".${name}"]`); el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); };
        expect(note()).toBeNull();
        set("key", "system.category.weapon.isMalfunction");
        expect(note()).toBe("［故障］［破壊］にする行は、効果を付けたときに働きます。オンはアウトフィットのフラグを入れるだけで、効果には残りません。「効果を対象に自動適用」の効果に書いても働きません。");
        set("value", "false"); // 「［故障］しない」はふつうに効く行
        expect(note()).toBeNull();
        set("key", "system.category.weapon.malfunctionAtEnd");
        set("value", "true");
        expect(note()).not.toBeNull();
        set("key", "system.category.weapon.attack");
        expect(note()).toBeNull();
    });
    it("自動適用オフでも二つのチェックを表示し、両方オフを許可", () => {
        const s = sheet("enchantment", false, { applyToParent: false, applyToSelf: false });
        expect(s.parent.closest(".form-group").hidden).toBe(false);
        expect(s.self.closest(".form-group").hidden).toBe(false);
        expect(s.parent.validity.valid).toBe(true);
        s.parent.click();
        s.self.click();
        expect(s.parent.checked).toBe(false);
        expect(s.self.checked).toBe(true);
        s.self.click();
        expect(s.self.checked).toBe(false);
    });
    it("自動適用中は準備先か対象を指定し、宛先なしでは保存できない", () => {
        const s = sheet("enchantment", true, { applyToParent: true, applyToSelf: false });
        s.parent.click();
        expect(s.parent.validity.valid).toBe(false);
        s.target.click();
        expect(s.parent.checked).toBe(false);
        expect(s.target.checked).toBe(true);
        expect(s.parent.validity.valid).toBe(true);
        expect(s.self.disabled).toBe(true);
    });
    it("両方オフから自動適用をオンにすると保存前に選択を要求", () => {
        const s = sheet("enchantment", false, { applyToParent: false, applyToSelf: false });
        s.transfer.click();
        expect(s.parent.validity.valid).toBe(false);
        s.parent.click();
        expect(s.parent.validity.valid).toBe(true);
    });
    it("通常AEでは付与先を非表示・送信対象外にする", () => {
        const s = sheet("base", true);
        expect(s.parent.closest(".form-group").hidden).toBe(true);
        expect(s.self.disabled).toBe(true);
        expect(new FormData(s.root).has(`flags.${SYSTEM_ID}.applyToSelf`)).toBe(false);
    });
});

describe("置き換え（付与する時点で値の式を誰の値で数値にするか）", () => {
    it("通常AEでは なし／使用者／対象 を選べ、保存済みの値を選択状態にする", () => {
        const s = sheet("base", false, { grantReplacement: "source" });
        const select = s.root.querySelector(`[name="flags.${SYSTEM_ID}.grantReplacement"]`);
        expect(select.closest(".form-group").hidden).toBe(false);
        expect([...select.options].map(o => o.textContent)).toEqual(["なし", "使用者", "対象"]);
        expect(select.value).toBe("source");
        expect(new FormData(s.root).get(`flags.${SYSTEM_ID}.grantReplacement`)).toBe("source");
    });
    it("付与AE（アウトフィット）では出さず、送信もしない", () => {
        const s = sheet("enchantment", false);
        const select = s.root.querySelector(`[name="flags.${SYSTEM_ID}.grantReplacement"]`);
        expect(select.closest(".form-group").hidden).toBe(true);
        expect(new FormData(s.root).has(`flags.${SYSTEM_ID}.grantReplacement`)).toBe(false);
    });
});
