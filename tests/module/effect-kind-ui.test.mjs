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

function sheet(type, transfer, flags = {}, parent = { documentName: "Item" }) {
    const root = document.createElement("form");
    root.innerHTML = `<div class="tab" data-tab="details"><div class="form-group"><label>自動適用</label>
        <input name="transfer" type="checkbox" ${transfer ? "checked" : ""}></div></div>`;
    document.body.appendChild(root);
    const effect = { type, transfer, statuses: [], parent, getFlag: (_scope, key) => flags[key] };
    render({ document: effect }, root);
    const input = key => root.querySelector(`[name="flags.${SYSTEM_ID}.${key}"]`);
    return { root, parent: input("applyToParent"), target: input("applyToTarget"), self: input("applyToSelf"), transfer: root.querySelector('[name="transfer"]') };
}

describe("キーの候補", () => {
    /** 候補の欄を開いたときに選べるキー(公開の綴り) */
    const offered = (type, parent) => {
        const s = sheet(type, true, {}, parent);
        s.root.dispatchEvent(new CustomEvent("tnx:combobox-open"));
        return new Set([...s.root.querySelectorAll("#tnx-ae-key-suggestions option")].filter(o => !o.disabled).map(o => o.value));
    };
    it("アウトフィット自身に書く通常AEでは、判定などのキーに加えて、そのアウトフィットの値のキーも出す", () => {
        const keys = offered("base", { documentName: "Item", type: "weapon" });
        for (const k of ["system.attack.value", "system.hack", "system.bracket.attack", "system.check.all", "system.category.weapon.attack"]) expect(keys.has(k), k).toBe(true);
    });
    it("キャラクターに直接書く通常AEでは、アウトフィットの値のキーを出さない", () => {
        const keys = offered("base", { documentName: "Actor" });
        expect([keys.has("system.check.all"), keys.has("system.attack.value"), keys.has("system.bracket.attack")]).toEqual([true, false, false]);
    });
    it("付与AEでは、アウトフィットの値のキーだけを出す", () => {
        const keys = offered("enchantment", { documentName: "Item", type: "weapon" });
        expect([keys.has("system.check.all"), keys.has("system.attack.value"), keys.has("system.bracket.attack")]).toEqual([false, true, true]);
    });
    it("括弧内の値にするキーは、項目の名前を添えて切り替えられる項目だけを出す。値はオン／オフから選ぶ", () => {
        const s = sheet("base", true);
        const options = [...s.root.querySelectorAll("#tnx-ae-key-suggestions option")].filter(o => o.value.startsWith("system.bracket."));
        expect(options.map(o => `${o.value} ${o.label}`)).toContain("system.bracket.guard 受け値を括弧内の値にする");
        expect(options.some(o => o.value === "system.bracket.hide")).toBe(false);
        const row = document.createElement("div");
        row.innerHTML = '<input name="system.changes.0.key" value="system.bracket.attack[self.wet==1]"><input name="system.changes.0.value" value="true"><select name="system.changes.0.type"><option value="add">加算</option><option value="override">上書き</option></select>';
        s.root.appendChild(row);
        row.querySelector("input").dispatchEvent(new Event("input", { bubbles: true }));
        const value = row.querySelector('[name$=".value"]');
        expect([value.tagName, value.value, [...value.options].map(o => o.textContent)]).toEqual(["SELECT", "true", ["オン", "オフ"]]);
        expect(row.querySelector('[name$=".type"]').value).toBe("override");
    });
});

describe("シーンに登場している他のキャラクターにも適用する", () => {
    it("だれに適用するかを選ぶ。前のデータの印(true)は、登場している全員", () => {
        const field = sharedToScene => {
            const root = document.createElement("form");
            root.innerHTML = '<div class="tab" data-tab="details"><div class="form-group"><input name="transfer" type="checkbox" checked></div></div>';
            document.body.appendChild(root);
            const flags = { sharedToScene };
            render({ document: { type: "base", transfer: true, statuses: [], parent: { documentName: "Item" }, flags: { [SYSTEM_ID]: flags }, getFlag: (_s, key) => flags[key] } }, root);
            const select = root.querySelector(`select[name="flags.${SYSTEM_ID}.sharedToScene"]`);
            root.remove();
            return select;
        };
        expect([...field(undefined).options].map(o => `${o.value}:${o.textContent}`)).toEqual([":適用しない", "all:登場している全員", "team:チームを組んでいるキャラクター"]);
        expect([undefined, false, true, "all", "team"].map(v => field(v).value)).toEqual(["", "", "all", "all", "team"]);
    });
});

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
    it("1回で終わること(［故障］［破壊］にする・【AR】や残弾などの増減)の行には、効果では働かないと知らせる", () => {
        const s = sheet("base", false);
        const tab = document.createElement("div");
        tab.className = "tab";
        tab.dataset.tab = "changes";
        tab.innerHTML = '<input name="system.changes.0.key"><input name="system.changes.0.value" value="true"><select name="system.changes.0.type"><option value="add">加算</option><option value="override">上書き</option></select>';
        s.root.appendChild(tab);
        const note = () => tab.querySelector(".tnx-one-time-note")?.textContent ?? null;
        const set = (name, v) => { const el = tab.querySelector(`[name$=".${name}"]`); el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); };
        expect(note()).toBeNull();
        set("key", "system.category.weapon.isMalfunction");
        expect(note()).toContain("効果では働きません");
        expect(note()).toContain("「1回だけ行う処理」");
        set("value", "false"); // 「［故障］しない」は続いている間だけ働く行
        expect(note()).toBeNull();
        set("key", "system.actionRank.value");
        set("value", "-1");
        expect(note()).not.toBeNull();
        set("key", "system.category.weapon.attack");
        expect(note()).toBeNull();
        const keys = [...s.root.querySelectorAll("#tnx-ae-key-suggestions option")].map(o => o.value);
        expect(keys.filter(k => /AtEnd|actionRank|dealtBounty|suitChange\.previous/.test(k))).toEqual([]);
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

describe("バッドステータスの回復の欄", () => {
    function bsSheet(kind, value = {}) {
        const root = document.createElement("form");
        root.innerHTML = `<div class="tab" data-tab="details"><div class="form-group"><label>自動適用</label><input name="transfer" type="checkbox"></div></div>`;
        document.body.appendChild(root);
        const conditions = { [kind]: value };
        const setFlag = vi.fn(async () => {});
        const effect = { type: "base", transfer: false, statuses: new Set([kind]), flags: { [SYSTEM_ID]: { conditions } }, parent: { documentName: "Item" },
            getFlag: (_scope, key) => (key === "conditions" ? conditions : undefined), setFlag };
        render({ document: effect }, root);
        const group = [...root.querySelectorAll(".tnx-condition-fieldset .form-group")].find(g => g.querySelector("label")?.textContent === "回復");
        return { select: group?.querySelector("select"), setFlag };
    }
    it("回復のしかたを3つから選ぶ。保存済みの値が選ばれている", () => {
        expect([...bsSheet("panic").select.options].map(o => o.textContent)).toEqual(["ふつうに回復する", "与えたダメージを治療するまで回復しない", "この効果が終わるまで回復しない"]);
        expect(bsSheet("weakness", { durationNote: "治療まで" }).select.value).toBe("治療まで");
        expect(bsSheet("panic", { durationNote: "効果の終了まで" }).select.value).toBe("効果の終了まで");
    });
    it("選ぶと、その状態の設定に書く", () => {
        const { select, setFlag } = bsSheet("panic");
        select.value = "効果の終了まで";
        select.dispatchEvent(new Event("change", { bubbles: true }));
        expect(setFlag).toHaveBeenCalledWith(SYSTEM_ID, "conditions.panic.durationNote", "効果の終了まで");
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
