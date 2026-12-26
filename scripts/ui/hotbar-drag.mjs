/**
 * @fileoverview HUD のホットバーのドラッグ＆ドロップ。マスの並べ替えと、キャラクターシートからのお気に入りの登録。
 *
 * - ホットバーのマスをつかんだとき: 同じタブのマスへ動かす。「お気に入り」のタブへ持っていけば、そこに登録する。
 * - シートの技能・アウトフィットをつかんだとき: お気に入りに登録する。ほかのタブが開いていれば、お気に入りに切り替わる。
 * - ページ送りの矢印の上で少し止まると、つかんだままページが変わる。つかんでいる間は、最後に空のページが1枚ある
 *   (描画が needsSpare を見て足す)ので、まだ使っていないページへも動かせる。
 * - マス以外の所に落としたら、見えているページの最初の空のマスに入る。つかんだときのページのままなら、動かさない。
 */

import { firstEmptySlot, hotbarPageSize } from "../rules/hotbar.mjs";
import { favoriteError } from "./hotbar-view.mjs";
import { putSlot } from "./hotbar-slots.mjs";

/** 矢印やタブの上で止まってから、切り替わるまでの時間(ms)。 */
const HOVER_DELAY = 500;

export class HotbarDrag {
    /** @param {import("../app/tnx-hotbar.mjs").TnxHotbar} hotbar */
    constructor(hotbar) {
        this.hotbar = hotbar;
        /** つかんでいるホットバーのマス。シートの行をつかんでいるときは null */
        this.held = null;
        /** シートの行をつかんで、ホットバーの上にいるか */
        this._visiting = false;
        /** このページでつかまれているもの。別ウィンドウに出したシートからのドラッグでは、知らせが来ないので null のまま */
        this._source = null;
        this._hover = { key: "", timer: null, turned: false, marked: null };
        this._saving = false;
        this._onPointerMove = () => this._end();

        const el = hotbar.element;
        el.addEventListener("dragstart", event => this._onDragStart(event));
        for (const type of ["dragenter", "dragover"]) el.addEventListener(type, event => this._onDragOver(event));
        el.addEventListener("dragleave", event => this._onDragLeave(event));
        el.addEventListener("drop", event => this._onDrop(event));
        document.addEventListener("dragstart", event => {
            this._source = event.target.closest?.(".tokyo-nova.sheet.actor [data-item-id]") ? "sheet" : "other";
        }, true);
        document.addEventListener("dragend", () => {
            this._source = null;
            this._end();
        }, true);
    }

    /** そのタブに、空のページを1枚足すか。 */
    needsSpare(tab) {
        return !!this.held || (this._visiting && tab === "favorites");
    }

    // ─── つかむ・放す ─────────────────────────────────────────────────────────

    _onDragStart(event) {
        const source = event.target.closest?.(".hotbar-slot[draggable='true']");
        if (!source) return;
        // 前に落としたものを覚え終わるまでは、次をつかませない(終わったときの片付けが、次の分まで消してしまう)
        if (this._saving) return event.preventDefault();
        const { actor, tab, page } = this.hotbar;
        // 中身は held で持つ。何か書かないとドラッグが始まらないブラウザがあるので、ほかのドロップ先や入力欄が読まない種類で書く
        event.dataTransfer.setData("application/x-tnx-hotbar-slot", source.dataset.slotId);
        event.dataTransfer.effectAllowed = "move";
        game.tooltip.deactivate();
        this.held = { id: source.dataset.slotId, actorUuid: actor.uuid, tab, page, source };
        // つかむ処理の途中で画面を変えると、ブラウザがドラッグを取り消す。始まってから描き直す
        setTimeout(() => { if (this.held) this._begin(); });
    }

    _begin() {
        this.hotbar.element.classList.add("is-dragging");
        // ドラッグ中は、ポインターの移動が届かない。届いたら、終わりの知らせ(dragend)が来ないまま終わったということ
        document.addEventListener("pointermove", this._onPointerMove, true);
        this.hotbar.render();
    }

    _end() {
        // 落としたものを覚え終わるまで待つ(空のページに落としたとき、いったん前のページに戻って見えないように)
        if (this._saving || !(this.held || this._visiting)) return;
        document.removeEventListener("pointermove", this._onPointerMove, true);
        this._hoverOn({ key: "" });
        this.held = null;
        this._visiting = false;
        this.hotbar.element.classList.remove("is-dragging");
        this.hotbar.refresh();
    }

    // ─── 通る ─────────────────────────────────────────────────────────────────

    _accepts(event) {
        if (!this.hotbar.actor) return false;
        return !!this.held || this._source === "sheet"
            || (this._source === null && event.dataTransfer.types.includes("text/plain"));
    }

    _onDragOver(event) {
        if (!this._accepts(event)) return;
        event.preventDefault();
        if (!this.held && !this._visiting) {
            this._visiting = true;
            this._begin();
        }
        this._hoverOn(this._destination(event.target));
    }

    _onDragLeave(event) {
        const el = this.hotbar.element;
        const { relatedTarget: to, clientX: x, clientY: y } = event;
        const box = el.getBoundingClientRect();
        // 行き先を知らせないブラウザでは、ポインターの位置で見分ける
        const inside = to ? el.contains(to) : x > box.left && x < box.right && y > box.top && y < box.bottom;
        if (inside) return;
        if (this.held) this._hoverOn({ key: "" });
        else this._end();
    }

    /**
     * 落としたらどこへ入るか。
     * @returns {{key: string, element?: HTMLElement, index?: number, step?: number}}
     *   key="favorites": お気に入りのタブへ切り替える / step: ページを送る / index: そのマス / どれでもなければパネルの上
     */
    _destination(target) {
        const { element, tab } = this.hotbar;
        const over = target.closest ? target : target.parentElement; // 文字の上では、文字そのものが届くブラウザがある
        const favorites = element.querySelector(".hotbar-tab[data-tab='favorites']");
        // シートのものはお気に入りにしか入らないので、ほかのタブではどこの上でも、お気に入りへ
        if (tab !== "favorites" && (!this.held || over.closest(".hotbar-tab") === favorites)) return { key: "favorites", element: favorites };
        const arrow = over.closest(".hotbar-pager a[data-step]");
        if (arrow) return { key: `page${arrow.dataset.step}`, element: arrow, step: Number(arrow.dataset.step) };
        const slot = over.closest(".hotbar-slot");
        if (!slot) return { key: "panel" };
        const grid = slot.parentElement;
        return { key: "slot", element: slot, index: Number(grid.dataset.start) + [...grid.children].indexOf(slot) };
    }

    /** 落とせる所に印を付け、矢印とタブの上では、少し止まったら切り替える。 */
    _hoverOn(to) {
        const hover = this._hover;
        if (to.element !== hover.marked) {
            hover.marked?.classList.remove("is-drop-target");
            to.element?.classList.add("is-drop-target");
            hover.marked = to.element;
        }
        if (to.key === hover.key) return;
        clearTimeout(hover.timer);
        Object.assign(hover, { key: to.key, turned: false });
        if (!to.step && to.key !== "favorites") return;
        hover.timer = setTimeout(() => {
            hover.turned = true;
            if (to.step) this.hotbar.turnPage(to.step);
            else this.hotbar.openTab("favorites");
        }, HOVER_DELAY);
    }

    // ─── 落とす ───────────────────────────────────────────────────────────────

    async _onDrop(event) {
        if (!this._accepts(event)) return;
        event.preventDefault();
        event.stopPropagation();
        clearTimeout(this._hover.timer);
        const to = this._destination(event.target);
        // 中身を読めるのは、この知らせの間だけ
        const data = this.held ? null : foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
        this._saving = true;
        try {
            await this._put(to, data);
        } catch (error) {
            console.error("TNX | ホットバーへのドロップに失敗しました", error);
            ui.notifications.error(`ホットバーへのドロップに失敗しました: ${error.message}`);
        }
        this._saving = false;
        this._end();
    }

    async _put(to, data) {
        const { hotbar, held } = this;
        const { actor } = hotbar;
        const id = held ? held.id : await this._sheetItemId(data);
        // つかんでいる間に、選択中のコマが変わった
        if (!id || (held && held.actorUuid !== actor?.uuid)) return;

        const tab = !held || to.key === "favorites" ? "favorites" : hotbar.tab;
        const moving = held?.tab === tab;
        // 矢印の上では、ページが変わる前に落としても、その向きのページに入れる
        const page = hotbar.page + (this._hover.turned ? 0 : to.step ?? 0);
        // 元のページの、マス以外の所に落とした: 動かさない
        if (moving && to.index === undefined && page === held.page) return;

        const index = await putSlot(actor, tab, id, ids => {
            if (to.index !== undefined) return to.index;
            // もう登録してあるものは動かさず、ある所を見せる
            if (!moving && ids.includes(id)) return ids.indexOf(id);
            return firstEmptySlot(ids, to.key === "favorites" ? 0 : page * hotbarPageSize(hotbar.columns));
        });
        await hotbar.show(tab, index);
    }

    /** シートから落としたアイテムの id。登録できないものなら、理由を知らせて null。 */
    async _sheetItemId(data) {
        const item = data?.uuid ? await fromUuid(data.uuid) : null;
        if (item?.documentName !== "Item") return null;
        const { actor } = this.hotbar;
        const own = item.actor?.id === actor.id && actor.items.has(item.id);
        const error = own ? favoriteError(item) : `「${item.name}」は「${actor.name}」のものではないため、登録できません。`;
        if (error) ui.notifications.warn(error);
        return error ? null : item.id;
    }
}
