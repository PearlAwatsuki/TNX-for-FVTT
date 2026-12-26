/**
 * @fileoverview HUD のホットバー(切り札の右隣)。キャラクターシートを開かずに、技能・アウトフィット・
 * 技能の組み合わせを使い、よく使う操作を行う。神業は、切り札とホットバーの間の別のパネル(.miracle-area)に出す。
 *
 * HUD は手札が動くたびに丸ごと描き直されるため、ホットバーは自分の要素を持ち続け、HUD の描画のたびに
 * 置き場所(.hotbar-area)へ差し込み直す。中身を描き直すのは、出しているキャラクターが変わったときだけ。
 * 使う処理は持たず、シートと同じ入口(activateItemCheck など)を呼ぶ。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { wrapMenu } from "../ui/menu-wrapper.mjs";
import { HOTBAR_TABS, hotbarPage, hotbarPlacement, moveFavorite, toggleFavorite } from "../rules/hotbar.mjs";
import { buildHotbarOperations, buildHotbarSlots, buildMiracleSlots, hotbarActor } from "../ui/hotbar-view.mjs";
import { getHotbarFavorites, saveHotbarFavorites } from "../core/user-flag-schema.mjs";
import { OUTFIT_ITEM_TYPES } from "../data/helpers.mjs";
import { applyOutfitFlagToggle } from "../core/outfit-flags.mjs";
import { applyItemCardTooltips } from "../chat/item-card-tooltips.mjs";
import { activateItemCheck } from "../flow/item-activation.mjs";
import { recoverByAction } from "../flow/action-recovery.mjs";
import { TnxCheckFlow } from "../flow/tnx-check-flow.mjs";
import { buildCombatSpeedInit } from "../rules/session.mjs";
import { requestVehicleOperation } from "../session/vehicle-state.mjs";

const TEMPLATE = "systems/tokyo-nova-axleration/templates/hud/hotbar.hbs";
const MIRACLE_TEMPLATE = "systems/tokyo-nova-axleration/templates/hud/miracles.hbs";
const DRAG_TYPE = "TnxHotbarFavorite";

/** 使用回数や使用不可の表示が変わりうる、文書の更新。 */
const DOCUMENT_HOOKS = ["updateActor", "createItem", "updateItem", "deleteItem",
    "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"];
/** 出すキャラクターや、カット進行中かどうかが変わるとき。 */
const STATE_HOOKS = ["controlToken", "canvasReady", "createCombat", "updateCombat", "deleteCombat"];

export class TnxHotbar {
    constructor() {
        this.element = document.createElement("div");
        this.element.className = "tnx-hotbar";
        this.miracles = document.createElement("div");
        this.miracles.className = "tnx-hotbar-miracles";
        this.actor = null;
        this.columns = 4;
        this._page = 0;
        this._pages = 1;
        // サイドバーを開いたときの、画面の右端から右カラムまでの幅。測れるまでは css の初期値
        this._sidebarOffset = 370;
        this._renderId = 0;
        this.refresh = foundry.utils.debounce(() => this.render(), 50);
        this._activateListeners();
        this._registerHooks();
    }

    get tab() {
        const key = game.settings.get(SYSTEM_ID, "hudHotbarTab");
        return HOTBAR_TABS.some(tab => tab.key === key) ? key : HOTBAR_TABS[0].key;
    }

    // ─── HUD への差し込み ─────────────────────────────────────────────────────

    /** HUD の描画のたびに呼ばれ、置き場所へ自分の要素を差し込む。 */
    mount(hudElement) {
        const area = hudElement.querySelector(".hotbar-area");
        if (!area) return;
        area.replaceChildren(this.element);
        hudElement.querySelector(".miracle-area").replaceChildren(this.miracles);
        this._showMiracles();
        if (!this.element.childElementCount) this.render();
        this.layout();
    }

    /** 神業を持たないキャラクターでは、パネルごと出さない。 */
    _showMiracles() {
        this.miracles.parentElement?.classList.toggle("is-empty", !this.miracles.childElementCount);
    }

    /**
     * サイドバーを開いたときの幅を受け取る。閉じている間もこの幅を基準に列数を決めるので、
     * サイドバーの開閉ではホットバーの長さが変わらない。
     */
    setSidebarOffset(offset) {
        this._sidebarOffset = offset;
        this.layout();
    }

    /** 手札の枚数や画面の幅で変わる空きに、置き場所と列数を合わせる。 */
    layout() {
        const area = this.element.parentElement;
        const bar = this.element.closest(".hud-bottom-bar");
        const right = bar?.closest(".tnx-hud")?.querySelector(".hud-right-column");
        if (!right || bar.classList.contains("collapsed")) return;
        const main = bar.querySelector(".hud-bottom-main");
        const toggle = main.querySelector(".hud-collapse-bottom");
        // パネルの内側の余白(左右で22px)と、右カラムとの間(10px)を除いた、マスを並べられる幅
        // 右カラムがさらに左へ寄るとき(チャットの通知をカードで出す設定で、チャット以外のタブを開いた)は、重ねないようそちらに合わせる
        const rightEdge = Math.min(right.getBoundingClientRect().left, window.innerWidth - this._sidebarOffset - right.offsetWidth);
        const limit = rightEdge - 32;
        const rowStart = main.querySelector(this.miracles.childElementCount ? ".miracle-area" : ".trump-area").getBoundingClientRect().right + 8;
        const { above, columns } = hotbarPlacement(limit - rowStart - toggle.offsetWidth - 8,
            limit - bar.getBoundingClientRect().left);
        if (above !== (area.parentElement === bar)) {
            if (above) bar.insertBefore(area, main);
            else main.insertBefore(area, toggle);
        }
        if (columns === this.columns) return;
        this.columns = columns;
        this.render();
    }

    // ─── 描画 ─────────────────────────────────────────────────────────────────

    async render() {
        const id = ++this._renderId;
        const actor = hotbarActor();
        if (actor?.uuid !== this.actor?.uuid) this._page = 0;
        this.actor = actor;

        const tab = this.tab;
        const context = {
            actorName: actor?.name ?? "", columns: this.columns, narrow: this.columns < 4,
            tabs: HOTBAR_TABS.map(t => ({ ...t, active: t.key === tab })),
        };
        if (actor && tab === "operation") context.operations = buildHotbarOperations(actor);
        else if (actor) {
            const slots = await buildHotbarSlots(actor, tab, getHotbarFavorites(game.user, actor.id));
            const page = hotbarPage(slots, this.columns, this._page);
            Object.assign(context, { slots: page.slots, pageNumber: page.page + 1, pages: page.pages, hasPages: page.pages > 1,
                isFirst: page.page === 0, isLast: page.page === page.pages - 1 });
            if (id === this._renderId) [this._page, this._pages] = [page.page, page.pages];
        }
        const { renderTemplate } = foundry.applications.handlebars;
        const miracles = actor ? buildMiracleSlots(actor) : [];
        const [html, miracleHtml] = await Promise.all([renderTemplate(TEMPLATE, context),
            miracles.length ? renderTemplate(MIRACLE_TEMPLATE, { slots: miracles }) : ""]);
        // 描いている間に次の描画が始まっていたら、古い中身で上書きしない
        if (id !== this._renderId) return;
        this.element.innerHTML = html;
        this.miracles.innerHTML = miracleHtml;
        this._showMiracles();
        // 神業のパネルの有無で、ホットバーに使える幅が変わる
        this.layout();
        if (actor) await applyItemCardTooltips(this.miracles, actor);
        if (context.slots) await this._applyTooltips(actor, context.slots);
    }

    /** シートと同じカードを出す。用途ごとの使用可能スートなど、カードに無いものは上に足す。 */
    async _applyTooltips(actor, slots) {
        const buttons = [...this.element.querySelectorAll(".hotbar-slot")];
        await applyItemCardTooltips(this.element, actor);
        const esc = foundry.utils.escapeHTML;
        slots.forEach((slot, i) => {
            if (!slot?.breakdown?.length) return;
            const rows = slot.breakdown.map(row => `<div><span class="hotbar-tip__name"><span>${esc(row.name)}</span></span><b>${esc(row.suits)}</b></div>`).join("");
            const title = slot.combo ? `<strong>${esc(slot.name)}</strong>` : "";
            const button = buttons[i];
            button.dataset.tooltipHtml = `<div class="hotbar-tip">${title}${rows}</div>${button.dataset.tooltipHtml ?? ""}`;
            button.dataset.tooltipClass ??= "tnx-dict-tooltip";
        });
    }

    // ─── 操作 ─────────────────────────────────────────────────────────────────

    _activateListeners() {
        const el = this.element;
        for (const root of [el, this.miracles]) {
            root.addEventListener("click", event => {
                const target = event.target.closest("[data-hotbar-action]");
                if (target) this._run(target);
            });
            // 絵が読めないとき(絵のモジュールを入れていないなど)は、壊れた絵の印を出さない
            root.addEventListener("error", event => event.target.remove?.(), true);
        }
        el.addEventListener("change", event => {
            const field = event.target.dataset.weaponRef;
            if (field) this.actor?.update({ [`system.weaponRefs.${field}`]: event.target.value });
        });
        el.addEventListener("wheel", event => {
            if (!event.target.closest(".hotbar-grid")) return;
            event.preventDefault();
            this._turnPage(Math.sign(event.deltaY));
        }, { passive: false });
        el.addEventListener("dragstart", event => {
            const slot = event.target.closest?.(".hotbar-slot[draggable='true']");
            if (slot) event.dataTransfer.setData("text/plain", JSON.stringify({ type: DRAG_TYPE, itemId: slot.dataset.itemId }));
        });
        el.addEventListener("dragover", event => event.preventDefault());
        el.addEventListener("drop", event => this._onDrop(event));

        const itemOf = target => this.actor?.items.get(target.closest("[data-item-id]")?.dataset.itemId);
        const isFavorite = item => getHotbarFavorites(game.user, this.actor.id).includes(item.id);
        const isOutfit = item => !!item && OUTFIT_ITEM_TYPES.has(item.type) && item.system.minorCategory !== "background";
        const canCarry = item => isOutfit(item) && item.system.majorCategory !== "housing";
        const canPrepare = item => isOutfit(item) && !item.system.isPartless && item.system.isCarrying;
        const favorite = target => this._saveFavorites(ids => toggleFavorite(ids, itemOf(target).id));
        const toggle = flag => target => applyOutfitFlagToggle(itemOf(target), flag, this.actor);
        const CM = foundry.applications.ux.ContextMenu.implementation;
        // 技能の組み合わせのマスには data-item-id が無いので、このメニューは出ない(お気に入りから外せない)
        new CM(el, ".hotbar-slot[data-item-id]", wrapMenu([
            { label: "お気に入りに登録", icon: '<i class="fas fa-star"></i>', visible: t => !isFavorite(itemOf(t)), onClick: favorite },
            { label: "お気に入りから外す", icon: '<i class="far fa-star"></i>', visible: t => isFavorite(itemOf(t)), onClick: favorite },
            { label: "携帯する", icon: '<i class="fas fa-suitcase"></i>', onClick: toggle("isCarrying"),
                visible: t => canCarry(itemOf(t)) && !itemOf(t).system.isCarrying },
            { label: "携帯をやめる", icon: '<i class="fas fa-suitcase"></i>', onClick: toggle("isCarrying"),
                visible: t => canCarry(itemOf(t)) && itemOf(t).system.isCarrying },
            { label: "準備する", icon: '<i class="fas fa-shield-halved"></i>', onClick: toggle("isPrepared"),
                visible: t => canPrepare(itemOf(t)) && !itemOf(t).system.isPrepared },
            { label: "準備をやめる", icon: '<i class="fas fa-shield-halved"></i>', onClick: toggle("isPrepared"),
                visible: t => canPrepare(itemOf(t)) && itemOf(t).system.isPrepared },
        ]), { jQuery: false, fixed: true });
    }

    async _run(target) {
        const { hotbarAction: action, itemId, baseId, comboId, field, kind, tab } = target.dataset;
        const actor = this.actor;
        if (action === "tab") {
            this._page = 0;
            await game.settings.set(SYSTEM_ID, "hudHotbarTab", tab);
            return this.render();
        }
        if (action === "page") return this._turnPage(Number(target.dataset.step));
        if (!actor) return;
        try {
            switch (action) {
            case "item": {
                const item = actor.items.get(itemId);
                if (!item) return;
                if (target.dataset.spent) return await TnxCheckFlow.noticeBlocked(`神業「${item.name}」はこれ以上使用できません。`);
                return await activateItemCheck(actor, item);
            }
            case "combo": {
                const base = actor.items.get(baseId);
                if (!base) return await TnxCheckFlow.noticeBlocked("ベース技能が設定されていません。キャラクターシートの技能タブで、この組み合わせの「編集」からベース技能を選んでください。");
                return await activateItemCheck(actor, base, { usageId: comboId });
            }
            case "count": {
                // 保存値から増減する(効果で変わった値から計算すると、効果の分が保存値に入る)
                const current = Number(foundry.utils.getProperty(actor._source, field)) || 0;
                return await actor.update({ [field]: current + Number(target.dataset.step) });
            }
            case "bounty": {
                const step = Number(target.dataset.step), { bountyBase, bounty } = actor.system;
                if ((bountyBase ?? 0) + (bounty ?? 0) + step < 0) return;
                return await actor.update({ "system.bounty": (bounty ?? 0) + step });
            }
            case "initCombatSpeed": return await actor.update(buildCombatSpeedInit(actor.system));
            case "recover": return await recoverByAction(actor, kind, target.textContent.trim());
            case "leaveVehicle": return await requestVehicleOperation("leave", { actorUuid: actor.uuid });
            }
        } catch (error) {
            console.error("TNX | ホットバーの操作に失敗しました", error);
            ui.notifications.error(`操作に失敗しました: ${error.message}`);
        }
    }

    _turnPage(step) {
        const page = Math.min(this._pages - 1, Math.max(0, this._page + step));
        if (page === this._page) return;
        this._page = page;
        this.render();
    }

    _onDrop(event) {
        let data;
        try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
        if (data?.type !== DRAG_TYPE || this.tab !== "favorites") return;
        event.preventDefault();
        event.stopPropagation();
        const slot = event.target.closest(".hotbar-slot");
        const bounds = slot?.getBoundingClientRect();
        const after = !!bounds && event.clientX > bounds.left + bounds.width / 2;
        // 技能の組み合わせの上に落としたら、手で登録したものの先頭へ
        const ids = getHotbarFavorites(game.user, this.actor?.id);
        const [targetId, side] = slot?.dataset.comboId ? [ids.find(id => id !== data.itemId), false] : [slot?.dataset.itemId, after];
        this._saveFavorites(list => moveFavorite(list, data.itemId, targetId, side));
    }

    async _saveFavorites(change) {
        if (!this.actor) return;
        // 持っていないアイテムの登録は、書き換えのついでに消す
        const ids = getHotbarFavorites(game.user, this.actor.id).filter(id => this.actor.items.has(id));
        await saveHotbarFavorites(game.user, this.actor.id, change(ids));
        this.refresh();
    }

    // ─── 追随 ─────────────────────────────────────────────────────────────────

    _registerHooks() {
        for (const hook of DOCUMENT_HOOKS) {
            Hooks.on(hook, doc => {
                let owner = doc;
                while (owner && owner.documentName !== "Actor") owner = owner.parent;
                // ヴィークルは、乗り降りで降車のボタンが変わる
                if (owner && (owner.uuid === this.actor?.uuid || owner.type === "vehicle")) this.refresh();
            });
        }
        for (const hook of STATE_HOOKS) Hooks.on(hook, () => this.refresh());
        Hooks.on("updateUser", (user, changes) => {
            if (user.isSelf && "character" in changes) this.refresh();
        });
        window.addEventListener("resize", () => this.layout());
    }
}
