/**
 * @fileoverview 辞典ブラウザ。
 *
 * D&D の Compendium Browser 相当の**独立した汎用アプリケーション**(購入・改造の付属物では
 * ない)。起動は辞典(コンペンディウム)サイドバータブ上部のボタン。
 * タブは8種(BROWSER_TABS)・各タブ内でグループ化チェックボックス＋
 * 検索の絞り込み(D&D 踏襲)。
 *
 * 表示形式:
 * - スタイル技能: スタイル別(ワークス技能は組織別)見出し＋データカードの固定幅グリッド
 * - アウトフィット: 大分類/小分類見出し＋略号行カードの固定幅グリッド(ヴィークル/全身義体/
 *   式神装備は高さ 4/3)
 * - 一般技能: 横幅広めのカードを縦積みで直接表示(リスト+ツールチップではない)・正規ソート順
 * - スタイル/神業/オーガニゼーション: 均一高さのカードグリッド・登録順(style/miracle)
 * - ライフパス: 種別ごとの表形式 / NPC: リスト(キャストは載せない)
 * - カードは大きさ固定・スクロールはしない。パラメータの値は横に縮めて1行に、はみ出す効果文は
 *   文字を小さくして枠に収める(ui/dictionary-card-fit.mjs)
 *
 * データはすべて getIndex 由来・カードは dictionary-cards.mjs の共用ビルダー。
 */

import { BROWSER_TABS, loadTabEntries, buildFilterGroups, filterEntries, groupOutfitEntries, groupStyleSkillEntries, groupLifePathEntries, loadOrderedNames, NPC_TYPE_LABELS } from "../dictionary/dictionary-browser-data.mjs";
import { buildDictionaryCard } from "../dictionary/dictionary-cards.mjs";
import { loadSkillChoices, SKILL_PACKS, STYLE_PACK, ORGANIZATION_PACK } from "../dictionary/skill-dictionary.mjs";
import { loadOutfitDictNames } from "../dictionary/outfit-dictionary.mjs";
import { getPartSlotPreset } from "./part-slot-preset-app.mjs";
import { resolveItemNameByKey } from "../core/identification.mjs";
import { readFlag, outfitMatchesFilterText } from "../data/item/helpers.mjs";
import { applyTriggerDisable } from "../ui/ui-trigger-disable.mjs";
import { observeDictionaryCards } from "../ui/dictionary-card-fit.mjs";
import { purchaseUnavailableReason, preActUnavailableReason, acquisitionUnavailableReason } from "../rules/purchase.mjs";
import { getSessionState } from "../session/session-state.mjs";
import { startPurchaseWithUsage, startPurchaseFromBrowser } from "../flow/purchase-flow.mjs";
import { getActingActor } from "../session/vehicle-state.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class TnxDictionaryBrowser extends HandlebarsApplicationMixin(ApplicationV2) {

    static DEFAULT_OPTIONS = {
        id: "tnx-dictionary-browser",
        classes: ["tokyo-nova", "tnx-dictionary-browser"],
        window: { title: "辞典ブラウザ", resizable: true },
        position: { width: 980, height: 700 },
        actions: {
            dictTab:      TnxDictionaryBrowser._onTab,
            dictOpen:     TnxDictionaryBrowser._onOpen,
            dictPurchase: TnxDictionaryBrowser._onPurchase,
        },
    };

    static PARTS = {
        main: { template: "systems/tokyo-nova-axleration/templates/app/dictionary-browser.hbs", scrollable: [".tnx-dict__results", ".tnx-dict__sidebar"] },
    };

    /** 現在のタブキー */
    _activeTab = BROWSER_TABS[0].key;
    /** タブごとの絞り込み状態: {search, checks: {group: string[]}(含む), excludes: {group: string[]}(除く), buyMin, buyMax} */
    _filterState = {};
    /** タブごとのエントリキャッシュ(開いている間のみ。再表示で取り直す) */
    _entryCache = {};
    /** カードのキャッシュ(uuid → カード。解説の整形を含むので、開いている間は作り直さない) */
    _cardCache = new Map();
    /** 名前解決マップのキャッシュ */
    _maps = null;
    /**
     * 選択モード(技能起点の購入): 起動元 {actorId, itemId, usageId}。null=通常起動。
     * 判定で得る・作り出す技能(〈サバイバルサーチ〉)では、選べるアウトフィットの絞り込み filter と技能の名前 itemName も持つ
     */
    _purchaseOrigin = null;
    /** カードの文字を枠に収める監視をやめる関数 */
    _stopCardFit = null;

    constructor(options = {}) {
        super(options);
        this._purchaseOrigin = options.purchaseOrigin ?? null;
        if (this._purchaseOrigin) this._activeTab = "outfit";
    }

    /** シングルトンで開く。 */
    static open() {
        const existing = foundry.applications.instances.get("tnx-dictionary-browser");
        if (existing) return existing.render({ force: true });
        return new TnxDictionaryBrowser().render({ force: true });
    }

    /**
     * 選択モードで開く: 購入用途をアイテムロールから起動した場合の
     * 「アウトフィットのみの辞典ブラウザ」(D&D のドロップエリア起動の絞り込みブラウザと同型)。
     * 購入ボタンで起動元の用途の判定へ直接合流する(方式選択なし)。通常のブラウザとは別 id で
     * 共存する(シングルトンを汚さない)。
     */
    static openOutfitPicker(purchaseOrigin) {
        const existing = foundry.applications.instances.get("tnx-dictionary-purchase-picker");
        if (existing) existing.close();
        return new TnxDictionaryBrowser({
            id: "tnx-dictionary-purchase-picker",
            window: { title: `${purchaseOrigin?.miracle ? "神業" : purchaseOrigin?.filter ? `〈${purchaseOrigin.itemName}〉` : "購入判定"}: アウトフィットの選択`, resizable: true },
            purchaseOrigin,
        }).render({ force: true });
    }

    /** タブの絞り込み状態(未初期化なら生成)。 */
    _stateFor(tabKey) {
        if (!this._filterState[tabKey]) {
            this._filterState[tabKey] = { search: "", checks: {}, excludes: {}, buyMin: null, buyMax: null };
        }
        return this._filterState[tabKey];
    }

    /** 名前解決マップ(技能名・スタイル名・組織名・アウトフィット辞典名)をまとめて読む。
     *  スタイル・組織は**登録順**(グループ見出しと絞り込み選択肢の並びに使うため)。 */
    async _loadMaps() {
        if (this._maps) return this._maps;
        const [skillNames, styleNames, orgNames, outfitNames] = await Promise.all([
            loadSkillChoices([SKILL_PACKS.general, SKILL_PACKS.style, SKILL_PACKS.works]),
            loadOrderedNames(STYLE_PACK),
            loadOrderedNames(ORGANIZATION_PACK),
            loadOutfitDictNames(),
        ]);
        this._maps = { skillNames, styleNames, orgNames, outfitNames };
        return this._maps;
    }

    async _entriesFor(tab) {
        if (!this._entryCache[tab.key]) {
            const entries = await loadTabEntries(tab);
            const filter = this._purchaseOrigin?.filter;
            this._entryCache[tab.key] = filter ? entries.filter(e => outfitMatchesFilterText(e, filter)) : entries;
        }
        return this._entryCache[tab.key];
    }

    /** @override */
    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const tab = BROWSER_TABS.find((t) => t.key === this._activeTab) ?? BROWSER_TABS[0];
        const state = this._stateFor(tab.key);
        const maps = await this._loadMaps();
        // 描画はタブの全件で行い、絞り込みは描画後に表示・非表示を切り替える(_applyFilter)。
        // 絞り込みのたびに全カードを描き直すと、アウトフィット約2300枚で毎回秒単位かかるため
        const entries = await this._entriesFor(tab);

        context.tabs = BROWSER_TABS.map((t) => ({ ...t, active: t.key === tab.key }));
        context.pickerMode = !!this._purchaseOrigin;
        // 購入でない入手(神業・〈サバイバルサーチ〉)では、ボタンを「購入」としない
        context.choosesOutfit = !!(this._purchaseOrigin?.miracle || this._purchaseOrigin?.filter);
        context.kind = tab.key;
        context.isOutfit = tab.key === "outfit";
        context.state = { search: state.search, buyMin: state.buyMin ?? "", buyMax: state.buyMax ?? "" };
        context.filterGroups = buildFilterGroups(tab.key, { styleNames: maps.styleNames, orgNames: maps.orgNames }).map((g) => ({
            ...g,
            options: g.options.map((o) => ({
                ...o,
                checked:  (state.checks[g.key] ?? []).includes(o.value),
                excluded: (state.excludes[g.key] ?? []).includes(o.value),
            })),
        }));
        context.resultCount = filterEntries(tab.key, entries, state).length;

        const cardOpts = {
            skillNames: maps.skillNames,
            styleNames: maps.styleNames,
            resolveHostName: (key) => resolveItemNameByKey(null, key, maps.outfitNames),
            partSlotsCtx: getPartSlotPreset(),
        };
        const card = (entry) => {
            if (!this._cardCache.has(entry.uuid)) this._cardCache.set(entry.uuid, buildDictionaryCard(entry, cardOpts));
            return this._cardCache.get(entry.uuid);
        };

        switch (tab.key) {
            case "styleSkill": {
                const groups = groupStyleSkillEntries(entries, maps.styleNames, maps.orgNames);
                context.cardGroups = await Promise.all(groups.map(async (g) => ({
                    label: g.styleLabel,
                    cards: await Promise.all(g.entries.map(async (e) => ({ uuid: e.uuid, docName: e.docName, card: await card(e) }))),
                })));
                break;
            }
            case "outfit": {
                // ヴィークル・全身義体・式神装備はパラメータが多く解説も長いため、カード高さを
                // 他の 4/3 とする(tall フラグ)
                const isTall = (e) => e.type === "vehicle" || e.type === "cyborg" || readFlag(e.system ?? {}, "isShiki");
                const majors = groupOutfitEntries(entries);
                context.outfitGroups = await Promise.all(majors.map(async (major) => ({
                    label: major.majorLabel,
                    minors: await Promise.all(major.minors.map(async (minor) => ({
                        label: minor.minorLabel,
                        cards: await Promise.all(minor.entries.map(async (e) => ({
                            uuid: e.uuid, docName: e.docName, tall: isTall(e), card: await card(e),
                            // 購入ボタンの不能化判定用。「ー」「解説参照」は購入手続き自体が無い。
                            // preserveMode/buyValue はプレアクト購入の条件判定(常備化経験点「ー」不可・
                            // 購入値≤外界)に使う
                            buyMode: e.system?.buy?.mode ?? "none",
                            preserveMode: e.system?.preserveExp?.mode ?? "none",
                            buyValue: Number(e.system?.buy?.total ?? e.system?.buy?.value) || 0,
                        }))),
                    }))),
                })));
                break;
            }
            case "style":
            case "miracle":
            case "organization": {
                // オーガニゼーションもスタイルと同様のカード形式
                context.cardGroups = [{
                    label: "",
                    cards: await Promise.all(entries.map(async (e) => ({ uuid: e.uuid, docName: e.docName, card: await card(e) }))),
                }];
                break;
            }
            case "generalSkill": {
                // 一般技能は「リスト形式に寄せた横幅広めのカード」を縦積みで**直接**並べる
                // (リスト+ツールチップではなくカード表示。
                //  シート側ツールチップはこのカードと同一部品=ブラウザの表示を踏襲したツールチップ)
                context.cardStack = await Promise.all(entries.map(async (e) => ({
                    uuid: e.uuid, docName: e.docName, card: await card(e),
                })));
                break;
            }
            case "lifePath": {
                // 内容(description)はエンリッチして表示(16-x: @UUID コンテンツリンク等の解決)
                const enrichText = (t) => foundry.applications.ux.TextEditor.enrichHTML(t ?? "", { async: true });
                context.lifePathGroups = await Promise.all(groupLifePathEntries(entries).map(async (g) => ({
                    label: g.typeLabel,
                    rows: await Promise.all(g.entries.map(async (e) => ({
                        uuid: e.uuid, docName: e.docName, img: e.img, name: e.name,
                        skillName: e.system?.skillName ?? "",
                        description: await enrichText(e.system?.description),
                    }))),
                })));
                break;
            }
            case "npc": {
                context.listRows = entries.map((e) => ({
                    uuid: e.uuid, docName: e.docName, img: e.img, name: e.name,
                    meta: NPC_TYPE_LABELS[e.type] ?? e.type,
                    sourceLabel: e.sourceLabel,
                }));
                break;
            }
        }
        return context;
    }

    /** @override */
    _onRender(_context, _options) {
        // 検索(入力のたび・デバウンス)
        const search = this.element.querySelector("[data-dict-search]");
        search?.addEventListener("input", (event) => {
            const value = event.currentTarget.value;
            clearTimeout(this._searchTimer);
            this._searchTimer = setTimeout(() => {
                this._stateFor(this._activeTab).search = value;
                this._applyFilter();
            }, 250);
        });

        this._applyFilter();

        // 描き直すとカードも一覧も新しい要素になるので、監視を付け直す
        this._stopCardFit?.();
        this._stopCardFit = observeDictionaryCards(this.element.querySelector(".tnx-dict__results"));

        // 絞り込みチェックボックス: クリックのたびに 未選択 → 含む(✓) → 除く(✕) → 未選択。
        // 除くはチェック済みの見た目に data-filter-state="exclude" を付けて ✕ で示す(CSS)
        for (const box of this.element.querySelectorAll("[data-dict-filter]")) {
            box.addEventListener("change", (event) => {
                const el = event.currentTarget;
                const group = el.dataset.dictFilter;
                const value = el.value;
                const state = this._stateFor(this._activeTab);
                const include = new Set(state.checks[group] ?? []);
                const exclude = new Set(state.excludes[group] ?? []);
                if (include.has(value)) { include.delete(value); exclude.add(value); }
                else if (exclude.has(value)) exclude.delete(value);
                else include.add(value);
                state.checks[group] = [...include];
                state.excludes[group] = [...exclude];
                el.checked = include.has(value) || exclude.has(value);
                if (exclude.has(value)) el.dataset.filterState = "exclude"; else delete el.dataset.filterState;
                el.closest(".tnx-dict__filter-option")?.classList.toggle("is-excluded", exclude.has(value));
                this._applyFilter();
            });
        }

        // 購入値レンジ(アウトフィット)
        for (const input of this.element.querySelectorAll("[data-dict-buy]")) {
            input.addEventListener("change", (event) => {
                const which = event.currentTarget.dataset.dictBuy;
                const raw = event.currentTarget.value.trim();
                const state = this._stateFor(this._activeTab);
                state[which === "min" ? "buyMin" : "buyMax"] = raw === "" ? null : (Number(raw) || 0);
                this._applyFilter();
            });
        }

        // ドラッグ取得(カード/行のグリップ=要素全体。ドロップは Foundry 標準経路)
        for (const el of this.element.querySelectorAll("[data-dict-drag]")) {
            el.addEventListener("dragstart", (event) => {
                const { uuid, docName } = event.currentTarget.dataset;
                event.dataTransfer.setData("text/plain", JSON.stringify({ type: docName, uuid }));
            });
        }

        // カードはヘッダクリックで参照シートを開く(本文の文字選択で開かないように限定)
        for (const header of this.element.querySelectorAll(".tnx-dict__card-slot .tnx-dict-card__header")) {
            header.addEventListener("click", async (event) => {
                const uuid = event.currentTarget.closest("[data-uuid]")?.dataset.uuid;
                if (!uuid) return;
                const doc = await fromUuid(uuid).catch(() => null);
                doc?.sheet?.render(true);
            });
        }

        // 購入ボタンの不能化: 共通のグレーアウト機構でレンダー後に一括適用。
        // 通常/選択モード=購入値基準(「ー」「解説参照」は購入手続き自体が存在しない)。
        // アクト未開始の通常起動=プレアクト購入基準を全て提示:
        // 常備化経験点「ー」不可・外界不足も押せない状態にする。外界は描画時点の実行アクター
        // (選択トークン→担当キャラ)で解決——以後の選択変更に再レンダーは追従しないため、
        // クリック時のフロー側ゲートが最終防衛のまま残る。技能起点の選択モードは常に通常の購入判定
        const preActMode = !this._purchaseOrigin && !getSessionState().actStarted;
        const sel = getActingActor(canvas.tokens?.controlled?.[0]?.actor) ?? game.user.character;
        const preActMundane = sel?.system?.mundane?.total ?? 0;
        applyTriggerDisable(this.element, '[data-action="dictPurchase"]', (el) => {
            // 神業の入手: 購入値・常備化経験点・外界の条件を問わない(効果文「ルールブックに載っている
            // アウトフィットでもよいし…」)
            if (this._purchaseOrigin?.miracle) return null;
            const mode = el.dataset.buyMode;
            if (mode !== "value") {
                return { reason: this._purchaseOrigin?.filter ? acquisitionUnavailableReason(mode)
                    : purchaseUnavailableReason(mode === "reference" ? "reference" : "none") };
            }
            if (preActMode && el.dataset.preserveMode !== "value") {
                return { reason: preActUnavailableReason("preserveNone") };
            }
            if (preActMode && (Number(el.dataset.buyValue) || 0) > preActMundane) {
                return { reason: preActUnavailableReason("overMundane") };
            }
            return null;
        });

        // @UUID コンテンツリンクのカード・ツールチップ: カード解説内のリンクに適用
        import("../chat/item-card-tooltips.mjs").then((m) => m.applyContentLinkCardTooltips(this.element));

    }

    /** @override */
    _onClose(options) {
        super._onClose(options);
        this._stopCardFit?.();
        this._stopCardFit = null;
    }

    /**
     * 絞り込みを当てる: 描画済みの項目(data-dict-drag)を、絞り込みに残るものだけ表示し、
     * 中身が全部隠れた見出しも隠す。件数と「該当なし」も合わせる。描き直しはしない。
     */
    _applyFilter() {
        const root = this.element?.querySelector(".tnx-dict__results");
        const entries = this._entryCache[this._activeTab];
        if (!root || !entries) return;
        const visible = new Set(filterEntries(this._activeTab, entries, this._stateFor(this._activeTab)).map((e) => e.uuid));
        // 項目だけを対象にする(カードの文中のリンクも data-uuid を持つので、それは隠さない)
        for (const el of root.querySelectorAll("[data-dict-drag]")) el.hidden = !visible.has(el.dataset.uuid);
        for (const sel of [".tnx-dict__subgroup", ".tnx-dict__group"]) {
            for (const group of root.querySelectorAll(sel)) group.hidden = !group.querySelector("[data-dict-drag]:not([hidden])");
        }
        const count = root.querySelector("[data-dict-count]");
        if (count) count.textContent = String(visible.size);
        const empty = root.querySelector(".tnx-dict__empty");
        if (empty) empty.hidden = visible.size > 0;
    }

    /** タブ切替 */
    static _onTab(_event, target) {
        this._activeTab = target.dataset.tab;
        this.render();
    }

    /** 参照表示(シートを開く)。ブラウザは開いたまま。 */
    static async _onOpen(_event, target) {
        const uuid = target.closest("[data-uuid]")?.dataset.uuid;
        if (!uuid) return;
        const doc = await fromUuid(uuid).catch(() => null);
        doc?.sheet?.render(true);
    }

    /** 購入: アウトフィットカードの購入ボタン→購入フローへ。通常起動はブラウザを開いた
     *  まま(方式選択あり)。選択モード(技能起点)は起動元の用途の判定へ直接合流し、開始できたら
     *  選択ブラウザを閉じる(不能・解決失敗の警告時は開いたまま)。 */
    static async _onPurchase(_event, target) {
        const uuid = target.closest("[data-uuid]")?.dataset.uuid;
        if (!uuid) return;
        try {
            if (this._purchaseOrigin) {
                const started = await startPurchaseWithUsage(uuid, this._purchaseOrigin);
                if (started) await this.close();
                return;
            }
            await startPurchaseFromBrowser(uuid);
        } catch (err) {
            console.error("TNX | 購入の実行に失敗しました", err);
            ui.notifications.error(`購入の実行に失敗しました: ${err.message}`);
        }
    }
}

/**
 * 辞典タブの「ヘッダーのボタンエリア」(コンペンディウム作成等が並ぶ action-buttons 行)に
 * 「辞典ブラウザ」ボタンを追加する(前例=資料タブの
 * renderJournalDirectory で「アクトシートを作成」等を同じ行へ追加している実装・見た目も
 * 標準ボタンに合わせる)。renderCompendiumDirectory ごとに1つだけ挿す。
 * @param {HTMLElement} html サイドバータブのルート要素
 */
export function injectDictionaryBrowserButton(html) {
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root || root.querySelector(".tnx-dict-launcher")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tnx-dict-launcher";
    button.innerHTML = '<i class="fa-solid fa-book-open"></i><span>辞典ブラウザ</span>';
    button.addEventListener("click", () => TnxDictionaryBrowser.open());
    // ヘッダーのボタンエリアへ(資料タブと同じ折返し方式で幅が自動で揃う)
    const actionsRow = root.querySelector(".directory-header .action-buttons")
        ?? root.querySelector(".action-buttons");
    if (actionsRow) {
        actionsRow.style.flexWrap = "wrap";
        actionsRow.appendChild(button);
    } else {
        root.querySelector(".directory-header")?.appendChild(button);
    }
}
