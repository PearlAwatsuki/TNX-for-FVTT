/**
 * @fileoverview HUD のホットバー(ステータスの右隣)。キャラクターシートを開かずに、技能・アウトフィット・
 * 技能の組み合わせを使い、よく使う操作を行う。神業は、上の段の別のパネル(.miracle-area)に出す。
 *
 * HUD は手札が動くたびに丸ごと描き直されるため、ホットバーは自分の要素を持ち続け、HUD の描画のたびに
 * 置き場所(.hotbar-area)へ差し込み直す。中身を描き直すのは、出しているキャラクターが変わったときだけ。
 * 使う処理は持たず、シートと同じ入口(activateItemCheck など)を呼ぶ。マスの並びの読み書きは ui/hotbar-slots.mjs、
 * ドラッグは ui/hotbar-drag.mjs。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { wrapMenu } from "../ui/menu-wrapper.mjs";
import { HOTBAR_TABS, hotbarColumns, hotbarPage, hotbarPageSize } from "../rules/hotbar.mjs";
import { buildHotbarOperations, buildMiracleSlots, hotbarActor } from "../ui/hotbar-view.mjs";
import { favoriteMenu, hotbarSlots } from "../ui/hotbar-slots.mjs";
import { HotbarDrag } from "../ui/hotbar-drag.mjs";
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
        this.miracles.className = "miracle-slots";
        this.actor = null;
        this.columns = 4;
        this.page = 0;
        this._pages = 1;
        // サイドバーを開いたときの、画面の右端から右カラムまでの幅。測れるまでは css の初期値
        this._sidebarOffset = 370;
        this._renderId = 0;
        this.refresh = foundry.utils.debounce(() => this.render(), 50);
        this.drag = new HotbarDrag(this);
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
        hudElement.querySelector(".miracle-area").append(this.miracles);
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

    /**
     * 下段の幅と列数を合わせる。下段は、サイドバーを開いたときの右カラムの右端まで使う。変わるのは画面の幅が変わったときだけで、
     * ほかのパネルは幅が決まっているので、残りがホットバーの長さになる。
     */
    layout() {
        const area = this.element.parentElement;
        const bar = this.element.closest(".hud-bottom-bar");
        if (!bar) return;
        const width = window.innerWidth - this._sidebarOffset - bar.getBoundingClientRect().left;
        bar.style.setProperty("--tnx-bottom-width", `${width}px`);
        if (bar.classList.contains("collapsed")) return;
        const columns = hotbarColumns(area.clientWidth);
        if (columns === this.columns) return;
        this.columns = columns;
        this.render();
    }

    // ─── 描画 ─────────────────────────────────────────────────────────────────

    async render() {
        const id = ++this._renderId;
        const actor = hotbarActor();
        if (actor?.uuid !== this.actor?.uuid) this.page = 0;
        this.actor = actor;

        const tab = this.tab;
        const context = {
            actorName: actor?.name ?? "", columns: this.columns, narrow: this.columns < 4,
            tabs: HOTBAR_TABS.map(t => ({ ...t, active: t.key === tab })),
        };
        if (actor && tab === "operation") context.operations = buildHotbarOperations(actor);
        else if (actor) {
            const slots = await hotbarSlots(actor, tab);
            const { page, pages, ...shown } = hotbarPage(slots, this.columns, this.page, { spare: this.drag.needsSpare(tab) });
            Object.assign(context, shown, { pageNumber: page + 1, pages, hasPages: pages > 1, isFirst: page === 0, isLast: page === pages - 1 });
            if (id === this._renderId) [this.page, this._pages] = [page, pages];
        }
        const { renderTemplate } = foundry.applications.handlebars;
        const miracles = actor ? buildMiracleSlots(actor) : [];
        const [html, miracleHtml] = await Promise.all([renderTemplate(TEMPLATE, context),
            miracles.length ? renderTemplate(MIRACLE_TEMPLATE, { slots: miracles }) : ""]);
        // 描いている間に次の描画が始まっていたら、古い中身で上書きしない
        if (id !== this._renderId) return;
        const panel = this._replaceContent(html);
        this.miracles.innerHTML = miracleHtml;
        this._showMiracles();
        if (actor) await applyItemCardTooltips(this.miracles, actor);
        if (context.slots) await this._applyTooltips(panel, actor, context.slots);
    }

    /**
     * 中身を差し替える。ドラッグでつかんでいるマスは、消すとドラッグの終わりが知らされないブラウザがあるので、
     * 終わるまで見えない所に残す。
     * @returns {HTMLElement} 新しいパネル
     */
    _replaceContent(html) {
        const kept = this.drag.held?.source.closest(".hotbar-panel");
        for (const child of [...this.element.children]) {
            if (child === kept) child.hidden = true;
            else child.remove();
        }
        this.element.insertAdjacentHTML("beforeend", html);
        return this.element.querySelector(".hotbar-panel:not([hidden])");
    }

    /**
     * シートと同じカードを出す。用途ごとの使用可能スートなど、カードに無いものは上に足す。
     * カードを組んでいる間に次の描画が済んでいることがあるので、付ける先は、その描画で作ったパネルに限る。
     */
    async _applyTooltips(panel, actor, slots) {
        const buttons = [...panel.querySelectorAll(".hotbar-slot")];
        await applyItemCardTooltips(panel, actor);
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
            this.turnPage(Math.sign(event.deltaY));
        }, { passive: false });

        const itemOf = target => this.actor?.items.get(target.closest("[data-item-id]")?.dataset.itemId);
        const isOutfit = item => !!item && OUTFIT_ITEM_TYPES.has(item.type) && item.system.minorCategory !== "background";
        const canCarry = item => isOutfit(item) && item.system.majorCategory !== "housing";
        const canPrepare = item => isOutfit(item) && !item.system.isPartless && item.system.isCarrying;
        const toggle = flag => target => applyOutfitFlagToggle(itemOf(target), flag, this.actor);
        const CM = foundry.applications.ux.ContextMenu.implementation;
        // 技能の組み合わせのマスには data-item-id が無いので、このメニューは出ない(お気に入りから外せない)
        new CM(el, ".hotbar-slot[data-item-id]", wrapMenu([
            ...favoriteMenu(itemOf),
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
        if (action === "tab") return this.openTab(tab);
        if (action === "page") return this.turnPage(Number(target.dataset.step));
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

    turnPage(step) {
        const page = Math.min(this._pages - 1, Math.max(0, this.page + step));
        if (page === this.page) return;
        this.page = page;
        this.render();
    }

    async openTab(tab) {
        this.page = 0;
        await game.settings.set(SYSTEM_ID, "hudHotbarTab", tab);
        return this.render();
    }

    /** そのマスが見えるように、タブとページを開く。 */
    async show(tab, index) {
        await game.settings.set(SYSTEM_ID, "hudHotbarTab", tab);
        this.page = Math.floor(index / hotbarPageSize(this.columns));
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
            if (user.isSelf && ("character" in changes || changes.flags?.[SYSTEM_ID]?.hotbarSlots)) this.refresh();
        });
        window.addEventListener("resize", () => this.layout());
    }
}
