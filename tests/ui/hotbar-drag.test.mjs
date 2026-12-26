import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { HotbarDrag } from "../../scripts/ui/hotbar-drag.mjs";
import { arrangeSlots, hotbarPage, placeSlot } from "../../scripts/rules/hotbar.mjs";

const { putSlot } = vi.hoisted(() => ({ putSlot: vi.fn() }));
vi.mock("../../scripts/ui/hotbar-slots.mjs", () => ({ putSlot }));
vi.mock("../../scripts/ui/hotbar-view.mjs", () => ({ favoriteError: item => item.error ?? null }));

const ACTOR = { id: "A", uuid: "Actor.A", name: "担当", items: new Map([["剣", {}], ["知覚", {}]]) };
let dom, hotbar, saved, warn;

/** ホットバー本体の代わり。4列3段で、タブとページごとにマスを描く。 */
class FakeHotbar {
    constructor(element) {
        Object.assign(this, { element, actor: ACTOR, tab: "general", page: 0, columns: 4, renders: 0, refresh: vi.fn(() => this.render()) });
    }
    render() {
        this.renders++;
        const { slots, start, page, pages } = hotbarPage(arrangeSlots(saved[this.tab], saved[this.tab].filter(Boolean)), 4, this.page,
            { spare: this.drag.needsSpare(this.tab) });
        [this.page, this._pages] = [page, pages];
        const kept = this.drag.held?.source.closest(".hotbar-panel");
        for (const child of [...this.element.children]) { if (child === kept) child.hidden = true; else child.remove(); }
        this.element.insertAdjacentHTML("beforeend", `<div class="hotbar-panel"><div class="hotbar-pager"><a data-step="-1"></a><a data-step="1"></a></div>
            <div class="hotbar-grid" data-start="${start}">${slots.map(id => (id ? `<div class="hotbar-slot" draggable="true" data-slot-id="${id}"><b>${id}</b></div>` : '<span class="hotbar-slot"></span>')).join("")}</div></div>
            <div class="hotbar-tabs"><a class="hotbar-tab" data-tab="favorites"></a><a class="hotbar-tab" data-tab="general"></a></div>`);
    }
    turnPage(step) { this.page = Math.min(this._pages - 1, Math.max(0, this.page + step)); this.render(); }
    openTab(tab) { this.tab = tab; this.page = 0; this.render(); }
    show(tab, index) { this.shown = [tab, index]; this.tab = tab; this.page = Math.floor(index / 12); }
}

const $ = selector => hotbar.element.querySelector(`.hotbar-panel:not([hidden]) ${selector}`) ?? hotbar.element.querySelector(selector);
const slot = i => hotbar.element.querySelectorAll(".hotbar-panel:not([hidden]) .hotbar-slot")[i];
const slotOf = id => $(`[data-slot-id="${id}"]`);
/** つかんだものに書かれた内容(種類 → 文字列)。つかみ直すたびに空になる。 */
let written;
const fire = (type, target, extra = {}) => {
    if (type === "dragstart") written = {};
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    const dataTransfer = { types: Object.keys(written), setData: (kind, text) => { written[kind] = text; }, getData: kind => written[kind] ?? "" };
    Object.assign(event, { dataTransfer, relatedTarget: null, clientX: -1, clientY: -1, ...extra });
    target.dispatchEvent(event);
    return event;
};
const grab = async target => { fire("dragstart", target); await vi.advanceTimersByTimeAsync(0); };
const drop = async target => { const event = fire("drop", target); fire("dragend", dom.window.document.body); await vi.advanceTimersByTimeAsync(0); return event; };
const sheetRow = id => dom.window.document.querySelector(`.sheet [data-item-id="${id}"]`);
const grabRow = (id, item = {}) => {
    fire("dragstart", sheetRow(id));
    written["text/plain"] = JSON.stringify({ type: "Item", uuid: id });
    vi.stubGlobal("fromUuid", async uuid => ({ documentName: "Item", id: uuid, name: uuid, actor: ACTOR, ...item }));
};

beforeEach(() => {
    vi.useFakeTimers();
    dom = new JSDOM(`<div id="hotbar"></div><div class="tokyo-nova sheet actor"><div data-item-id="剣"><img></div><div data-item-id="知覚"></div></div><img id="card" data-drag-type="hand-card">`);
    vi.stubGlobal("document", dom.window.document);
    warn = vi.fn();
    vi.stubGlobal("ui", { notifications: { warn, error: vi.fn() } });
    vi.stubGlobal("game", { tooltip: { deactivate: vi.fn() } });
    foundry.applications.ux = { TextEditor: { implementation: { getDragEventData: event => { try { return JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return {}; } } } } };
    saved = { general: ["a", "b", null, "c"], favorites: ["組み合わせ", "知覚"] };
    putSlot.mockReset().mockImplementation(async (_actor, tab, id, indexOf) => {
        const index = indexOf(saved[tab]);
        saved[tab] = placeSlot(saved[tab], id, index);
        return index;
    });
    hotbar = new FakeHotbar(dom.window.document.querySelector("#hotbar"));
    hotbar.drag = new HotbarDrag(hotbar);
    hotbar.render();
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); delete foundry.applications.ux; dom.window.close(); });

describe("マスの並べ替え", () => {
    it("空のマスへ動かす・ほかのマスと入れ替える", async () => {
        await grab(slotOf("a"));
        expect(hotbar.element.classList.contains("is-dragging")).toBe(true);
        expect(fire("dragover", slot(6)).defaultPrevented).toBe(true);
        expect(slot(6).classList.contains("is-drop-target")).toBe(true);
        await drop(slot(6));
        expect(saved.general).toEqual([null, "b", null, "c", null, null, "a"]);
        expect(hotbar.element.classList.contains("is-dragging")).toBe(false);

        await grab(slotOf("c"));
        await drop(slotOf("b").querySelector("b"));
        expect(saved.general).toEqual([null, "c", null, "b", null, null, "a"]);
    });

    it("つかんだマスは、ドラッグが終わるまで消さずに隠しておき、終わったら片付ける", async () => {
        const source = slotOf("a");
        await grab(source);
        expect(source.isConnected).toBe(true);
        expect(source.closest(".hotbar-panel").hidden).toBe(true);
        fire("dragend", source);
        expect(source.isConnected).toBe(false);
        expect(hotbar.element.querySelectorAll(".hotbar-panel")).toHaveLength(1);
        expect(saved.general).toEqual(["a", "b", null, "c"]);
    });

    it("矢印の上で少し止まるとページが変わり、空の2ページ目へ動かせる", async () => {
        await grab(slotOf("a"));
        expect(hotbar._pages).toBe(2);
        fire("dragover", $("[data-step='1']"));
        await vi.advanceTimersByTimeAsync(400);
        expect(hotbar.page).toBe(0);
        await vi.advanceTimersByTimeAsync(200);
        expect(hotbar.page).toBe(1);
        // 止まり続けても、続けては送らない
        fire("dragover", $("[data-step='1']"));
        await vi.advanceTimersByTimeAsync(2000);
        expect(hotbar.page).toBe(1);
        await drop(slot(2));
        expect(saved.general.indexOf("a")).toBe(14);
        expect(hotbar.shown).toEqual(["general", 14]);
        expect(hotbar.page).toBe(1);
    });

    it("矢印にすぐ落としても、次のページの最初の空きに入る。ページが変わってから落としても同じ", async () => {
        await grab(slotOf("a"));
        await drop($("[data-step='1']"));
        expect(saved.general.indexOf("a")).toBe(12);
        hotbar.page = 0; hotbar.render();
        await grab(slotOf("b"));
        fire("dragover", $("[data-step='1']"));
        await vi.advanceTimersByTimeAsync(600);
        await drop($("[data-step='1']"));
        expect(saved.general.indexOf("b")).toBe(13);
    });

    it("ほかのドロップ先や入力欄が読む種類(文字)では、何も書かない", async () => {
        await grab(slotOf("a"));
        expect(Object.keys(written)).toHaveLength(1);
        expect(written["text/plain"]).toBeUndefined();
    });

    it("矢印にすぐ落としたら、覚えるのに時間がかかっても、ページは余計に送られない", async () => {
        let finish;
        putSlot.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await grab(slotOf("a"));
        fire("dragover", $("[data-step='1']"));
        await drop($("[data-step='1']"));
        await vi.advanceTimersByTimeAsync(1000);
        expect(hotbar.page).toBe(0);
        finish(12);
        await vi.advanceTimersByTimeAsync(0);
        expect(hotbar.shown).toEqual(["general", 12]);
    });

    it("元のページの、マス以外の所に落としたら動かさない", async () => {
        await grab(slotOf("a"));
        await drop($(".hotbar-pager"));
        expect(putSlot).not.toHaveBeenCalled();
    });

    it("ホットバーの外へ出て戻っても続けられ、外で放したら何も変えない", async () => {
        await grab(slotOf("a"));
        fire("dragover", slot(5));
        fire("dragleave", slot(5));
        expect(hotbar.element.querySelector(".is-drop-target")).toBeNull();
        expect(hotbar.element.classList.contains("is-dragging")).toBe(true);
        fire("dragend", dom.window.document.body);
        expect(hotbar.element.classList.contains("is-dragging")).toBe(false);
        expect(putSlot).not.toHaveBeenCalled();
    });

    it("終わりの知らせが来なくても、ポインターが動いたら片付ける", async () => {
        await grab(slotOf("a"));
        dom.window.document.dispatchEvent(new dom.window.Event("pointermove", { bubbles: true }));
        expect(hotbar.element.classList.contains("is-dragging")).toBe(false);
        expect(hotbar.drag.held).toBeNull();
    });

    it("つかんでいる間にほかのキャラクターへ変わっていたら、置かない", async () => {
        await grab(slotOf("a"));
        hotbar.actor = { ...ACTOR, id: "B", uuid: "Actor.B" };
        await drop(slot(5));
        expect(putSlot).not.toHaveBeenCalled();
    });

    it("コマのキャラクターが内部で作り直されても(中身は同じ)、置ける", async () => {
        await grab(slotOf("a"));
        hotbar.actor = { ...ACTOR };
        await drop(slot(5));
        expect(saved.general[5]).toBe("a");
    });

    it("前に落としたものを覚え終わるまでは、次をつかめない。終われば、またつかめる", async () => {
        let finish;
        putSlot.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await grab(slotOf("a"));
        await drop(slot(5));
        expect(fire("dragstart", slotOf("b")).defaultPrevented).toBe(true);
        expect(hotbar.element.classList.contains("is-dragging")).toBe(true);
        finish(5);
        await vi.advanceTimersByTimeAsync(0);
        expect(hotbar.element.classList.contains("is-dragging")).toBe(false);
        await grab(slotOf("b"));
        expect(hotbar.drag.held.id).toBe("b");
    });

    it("覚えるのに失敗したら、知らせて片付ける", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        putSlot.mockRejectedValueOnce(new Error("通信中断"));
        await grab(slotOf("a"));
        await drop(slot(5));
        expect(ui.notifications.error).toHaveBeenCalledWith("ホットバーへのドロップに失敗しました: 通信中断");
        expect(hotbar.element.classList.contains("is-dragging")).toBe(false);
        vi.restoreAllMocks();
    });

    it("お気に入りのタブの上で止まると切り替わり、選んだマスに登録できる", async () => {
        await grab(slotOf("a"));
        fire("dragover", $(".hotbar-tab[data-tab='favorites']"));
        await vi.advanceTimersByTimeAsync(600);
        expect(hotbar.tab).toBe("favorites");
        await drop(slot(5));
        expect(saved.favorites).toEqual(["組み合わせ", "知覚", null, null, null, "a"]);
        expect(saved.general).toEqual(["a", "b", null, "c"]);
    });
});

describe("シートからの登録", () => {
    it("お気に入りの、選んだマスに入る。先にあったものは次の空きへ移る", async () => {
        hotbar.openTab("favorites");
        grabRow("剣");
        fire("dragover", slot(0));
        expect(hotbar._pages).toBe(2);
        await drop(slot(0));
        expect(saved.favorites).toEqual(["剣", "知覚", "組み合わせ"]);
        expect(hotbar.shown).toEqual(["favorites", 0]);
    });

    it("ほかのタブが開いていれば、すぐ落とすと最初の空きに入り、止まるとお気に入りに切り替わる", async () => {
        grabRow("剣");
        fire("dragover", slot(3));
        expect($(".hotbar-tab[data-tab='favorites']").classList.contains("is-drop-target")).toBe(true);
        await drop(slot(3));
        expect(saved.favorites).toEqual(["組み合わせ", "知覚", "剣"]);
        expect(hotbar.tab).toBe("favorites");

        hotbar.openTab("general");
        grabRow("剣");
        fire("dragover", slot(3));
        await vi.advanceTimersByTimeAsync(600);
        expect(hotbar.tab).toBe("favorites");
    });

    it("もう登録してあるものは、マスを選ばずに落としても動かず、ある所を見せる。マスを選べば動く", async () => {
        grabRow("知覚");
        await drop(slot(3));
        expect(saved.favorites).toEqual(["組み合わせ", "知覚"]);
        expect(hotbar.shown).toEqual(["favorites", 1]);
        grabRow("知覚");
        await drop(slot(4));
        expect(saved.favorites).toEqual(["組み合わせ", null, null, null, "知覚"]);
    });

    it("登録できないものは、理由を知らせて何もしない", async () => {
        grabRow("剣", { error: "選べる用途がありません" });
        await drop(slot(0));
        grabRow("剣", { name: "他人の剣", actor: { id: "B" } });
        await drop(slot(0));
        expect(warn.mock.calls.map(([text]) => text)).toEqual(["選べる用途がありません", "「他人の剣」は「担当」のものではないため、登録できません。"]);
        expect(putSlot).not.toHaveBeenCalled();
    });

    it("ホットバーの上から出たら、ドラッグ中の表示をやめる", () => {
        hotbar.openTab("favorites");
        grabRow("剣");
        fire("dragover", slot(0));
        fire("dragleave", slot(0), { relatedTarget: slot(1) });
        expect(hotbar.element.classList.contains("is-dragging")).toBe(true);
        fire("dragleave", slot(0), { relatedTarget: dom.window.document.body });
        expect(hotbar.element.classList.contains("is-dragging")).toBe(false);
        expect(hotbar._pages).toBe(1);
    });

    it("別ウィンドウに出したシートから(つかんだ知らせが来ない)でも登録できる", async () => {
        grabRow("剣");
        fire("dragend", dom.window.document.body);
        await drop(slot(0));
        expect(saved.favorites).toContain("剣");
    });
});

describe("関係のないドラッグ", () => {
    it("手札のカードなどが上を通っても、反応しない", async () => {
        fire("dragstart", dom.window.document.querySelector("#card"));
        const renders = hotbar.renders;
        expect(fire("dragover", slot(0)).defaultPrevented).toBe(false);
        expect((await drop(slot(0))).defaultPrevented).toBe(false);
        expect(hotbar.renders).toBe(renders);
    });
    it("キャラクターがいなければ受け取らない", () => {
        hotbar.actor = null;
        grabRow("剣");
        expect(fire("dragover", slot(0)).defaultPrevented).toBe(false);
    });
});
