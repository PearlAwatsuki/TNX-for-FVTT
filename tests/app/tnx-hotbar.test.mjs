import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { TnxHotbar } from "../../scripts/app/tnx-hotbar.mjs";

const fake = vi.hoisted(() => ({ actor: null, slots: {}, tooltips: [] }));
vi.mock("../../scripts/ui/hotbar-view.mjs", () => ({
    hotbarActor: () => fake.actor, buildMiracleSlots: () => [{ id: "神業" }], buildHotbarOperations: () => ({}), favoriteError: () => null,
}));
vi.mock("../../scripts/ui/hotbar-slots.mjs", () => ({ favoriteMenu: () => [], putSlot: vi.fn(), hotbarSlots: async (_actor, tab) => fake.slots[tab] ?? [] }));
// 神業のカードを組むのに時間がかかる場合を作れるようにする
vi.mock("../../scripts/chat/item-card-tooltips.mjs", () => ({ applyItemCardTooltips: async root => { if (root.className === "miracle-slots") await fake.tooltips.shift(); } }));
vi.mock("../../scripts/flow/item-activation.mjs", () => ({ activateItemCheck: vi.fn() }));
vi.mock("../../scripts/flow/action-recovery.mjs", () => ({ recoverByAction: vi.fn() }));
vi.mock("../../scripts/flow/tnx-check-flow.mjs", () => ({ TnxCheckFlow: {} }));
vi.mock("../../scripts/session/vehicle-state.mjs", () => ({ requestVehicleOperation: vi.fn() }));
vi.mock("../../scripts/core/outfit-flags.mjs", () => ({ applyOutfitFlagToggle: vi.fn() }));

let dom, hooks, settings, hotbar, hud;
const combo = id => ({ id, combo: true, name: id, breakdown: [{ name: "用途", suits: "♠" }] });
const skill = id => ({ id, itemId: id, name: id, breakdown: [] });
const panels = () => [...hotbar.element.querySelectorAll(".hotbar-panel")];
const shown = () => [...panels().find(p => !p.hidden).querySelectorAll(".hotbar-slot")];
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve)); };

/** テンプレートの代わり: 描画に渡された中身から、マスとタブだけを作る。 */
const renderTemplate = async (path, context) => (path.endsWith("miracles.hbs") ? "<div class='hotbar-slot'></div>"
    : `<div class="hotbar-panel"><div class="hotbar-pager">${context.pageNumber}/${context.pages}</div><div class="hotbar-grid" data-start="${context.start}">${(context.slots ?? [])
        .map(slot => (slot ? `<div class="hotbar-slot" draggable="true" data-slot-id="${slot.id}">${slot.name}</div>` : '<span class="hotbar-slot is-empty"></span>')).join("")}</div></div><div class="hotbar-tabs"></div>`);

beforeEach(async () => {
    dom = new JSDOM(`<div class="tnx-hud"><div class="hud-right-column"></div><div class="hud-bottom-bar">
        <div class="hud-bottom-panels"><div class="miracle-area is-empty"></div></div>
        <div class="hud-bottom-main"><div class="status-card-area"></div><div class="hud-bottom-content"></div><div class="trump-area"></div><div class="hotbar-area"></div><button class="hud-collapse-bottom"></button></div>
    </div></div>`);
    hooks = {}; settings = { hudHotbarTab: "favorites", defaultHandMaxSize: 4 };
    dom.window.innerWidth = 1920;
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("Hooks", { on: (name, run) => { (hooks[name] ??= []).push(run); } });
    vi.stubGlobal("game", { user: { flags: {} }, tooltip: { deactivate() {} }, settings: { get: (_id, key) => settings[key], set: async (_id, key, value) => { settings[key] = value; } } });
    foundry.utils.debounce = run => run;
    foundry.utils.escapeHTML = text => text;
    foundry.applications.ux = { ContextMenu: { implementation: class {} } };
    foundry.applications.handlebars = { renderTemplate };
    Object.assign(fake, { actor: { id: "A", uuid: "Actor.A", name: "担当" }, slots: {}, tooltips: [] });
    hud = dom.window.document.querySelector(".tnx-hud");
    hud.querySelector(".hud-bottom-bar").getBoundingClientRect = () => ({ left: 222 });
    hud.space = 596;
    Object.defineProperty(hud.querySelector(".hotbar-area"), "clientWidth", { get: () => hud.space });
    hotbar = new TnxHotbar();
    hotbar.mount(hud);
    hotbar.setSidebarOffset(358);
    await settle();
});
afterEach(() => { vi.unstubAllGlobals(); delete foundry.applications.ux; delete foundry.applications.handlebars; dom.window.close(); });

describe("下段の幅と列数", () => {
    const width = () => hud.querySelector(".hud-bottom-bar").style.getPropertyValue("--tnx-bottom-width");
    it("サイドバーを開いたときの右カラムの右端まで使い、残りの幅で列数を決める。変わるのは画面の幅が変わったときだけ", () => {
        expect([width(), hotbar.columns]).toEqual(["1340px", 7]);
        dom.window.innerWidth = 2560; hud.space = 1236;
        dom.window.dispatchEvent(new dom.window.Event("resize"));
        expect([width(), hotbar.columns]).toEqual(["1980px", 15]);
    });
});

describe("描き直し", () => {
    it("自分のマスの並びが変わったら描き直す(シートのメニューからの登録)。ほかの人の分では描き直さない", async () => {
        fake.slots.favorites = [skill("知覚")];
        const changes = { flags: { [SYSTEM_ID]: { hotbarSlots: { A: {} } } } };
        for (const run of hooks.updateUser) run({ isSelf: false }, changes);
        await settle();
        expect(shown()[0].textContent).toBe("");
        for (const run of hooks.updateUser) run({ isSelf: true }, changes);
        await settle();
        expect(shown()[0].textContent).toBe("知覚");
    });

    it("先の描画のカードが遅れてできても、あとの描画の画面には付けない", async () => {
        let finish;
        fake.tooltips = [new Promise(resolve => { finish = resolve; }), null];
        fake.slots.favorites = [combo("組み合わせ"), null];
        const first = hotbar.render();
        await settle();
        fake.slots.favorites = [null, combo("組み合わせ")];
        await hotbar.render();
        finish();
        await first;
        const [empty, slot] = shown();
        expect(empty.dataset.tooltipHtml).toBeUndefined();
        expect(slot.dataset.tooltipHtml.match(/class="hotbar-tip"/g)).toHaveLength(1);
    });

    it("神業を持つキャラクターだけ、神業のパネルを出す", () => {
        expect(hud.querySelector(".miracle-area").classList.contains("is-empty")).toBe(false);
        expect(hud.querySelector(".miracle-area > .miracle-slots .hotbar-slot")).not.toBeNull();
    });
});

describe("ページ", () => {
    beforeEach(async () => { fake.slots.favorites = Array.from({ length: 22 }, (_, i) => skill(`技能${i}`)); await hotbar.render(); });

    it("送れるのは、最初から最後のページまで", async () => {
        const page = () => shown()[0].closest(".hotbar-panel").querySelector(".hotbar-pager").textContent;
        expect(page()).toBe("1/2");
        hotbar.turnPage(-1); await settle(); expect(page()).toBe("1/2");
        hotbar.turnPage(1); await settle(); expect(page()).toBe("2/2");
        hotbar.turnPage(1); await settle(); expect(page()).toBe("2/2");
        expect(shown()[0].textContent).toBe("技能21");
    });

    it("そのマスが見えるように、タブとページを開く", async () => {
        settings.hudHotbarTab = "general";
        await hotbar.show("favorites", 21);
        await settle();
        expect([hotbar.tab, hotbar.page, shown()[0].textContent]).toEqual(["favorites", 1, "技能21"]);
    });

    it("つかんでいる間は空のページが1枚増え、つかんだマスは描き直しても消さずに隠しておく。終わると片付ける", async () => {
        const source = shown()[2];
        const start = new dom.window.Event("dragstart", { bubbles: true });
        start.dataTransfer = { setData() {} };
        source.dispatchEvent(start);
        await settle();
        expect(shown()[0].closest(".hotbar-panel").querySelector(".hotbar-pager").textContent).toBe("1/3");
        await hotbar.render();
        hotbar.turnPage(1); await settle();
        expect(panels().map(p => [p.hidden, p.contains(source)])).toEqual([[true, true], [false, false]]);
        source.dispatchEvent(new dom.window.Event("dragend", { bubbles: true }));
        await settle();
        expect(panels().map(p => [p.hidden, p.querySelector(".hotbar-pager").textContent])).toEqual([[false, "2/2"]]);
    });
});
