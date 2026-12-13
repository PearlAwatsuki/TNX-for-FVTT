import { QUALIFICATION_LABELS, ACTION_QUALIFICATION_GROUPS, ACTION_QUALIFICATION_LABELS, reactionQualifications,
    vehicleSwitchableActions } from "../rules/action-qualifications.mjs";
import { isValueEntry, syncViewModeCheckboxes } from "../ui/sheet-input-state.mjs";
import { bindListDragDrop } from "../ui/list-drag-drop.mjs";
import { restoreEnchantmentEditValues } from "../rules/enchantment-attributes.mjs";
import { captureScrollTop, restoreScrollTop } from "../ui/scroll-preserve.mjs";
import { EffectsSheetMixin } from "../ui/effects-sheet-mixin.mjs";
import { TnxUsageSheet, USAGE_TYPES } from "../app/tnx-usage-sheet.mjs";
import { deriveUsageAutoFill, updateUsageActions, resolveUsageSiblingSkills } from "../core/usage-derivation.mjs";
import { usageTypeLabelsFor, defaultUsageTypeFor } from "../rules/usage-types.mjs";
import { withUsageHiddenResets, usageEnvOf } from "../rules/usage-hidden-fields.mjs";
import { withHiddenResets } from "../core/hidden-resets.mjs";
import { defaultConfrontationForType, executionFormOf, usageDisplayName, usesVehicle, npcAcquireUsageDefaults } from "../rules/usage-types.mjs";
import { resolveBunshinOwner } from "../flow/usage-consumption.mjs";
import { attachEditorSectionToggles } from "../ui/editor-sections.mjs";
import { activateItemCheck } from "../flow/item-activation.mjs";
import { styleSkillAttackType, SKILL_ATTACK_METHODS } from "../rules/style-skill-usage-defaults.mjs";
import { ATTACK_DAMAGE_TYPES } from "../data/item/helpers.mjs";
import { blankExtraLimit } from "../data/item/uses.mjs";
import { RESOURCE_CHANGE_RESOURCES, RESOURCE_CHANGE_RECIPIENTS, RESOURCE_CHANGE_MODES, RESOURCE_CHANGE_WHEN, newResourceChangeRow } from "../rules/resource-change-fields.mjs";
import { loadSkillChoices, STYLE_PACK, ORGANIZATION_PACK } from "../dictionary/skill-dictionary.mjs";

const { HandlebarsApplicationMixin } = foundry.applications.api;
const { ItemSheetV2 } = foundry.applications.sheets;

/**
 * Tokyo NOVA アイテムシートの基底クラス。
 * 用途(Actions)タブの処理や共通のエフェクト処理を提供する。
 * PARTS は各サブクラスで定義する。
 */
export class TokyoNovaItemSheet extends HandlebarsApplicationMixin(ItemSheetV2) {

    /** view/edit モード状態。isOwner でない場合は常に false。 */
    _isEditMode = false;

    /** アクティブタブの状態。 */
    tabGroups = { primary: "description" };

    static DEFAULT_OPTIONS = {
        classes: ["tokyo-nova", "sheet", "item"],
        position: { width: 600, height: 650 },
        form: { submitOnChange: true },
        actions: {
            ...EffectsSheetMixin.ACTIONS,
            toggleEditMode: TokyoNovaItemSheet._onToggleEditMode,
            incrementField: TokyoNovaItemSheet._onIncrementField,
            decrementField: TokyoNovaItemSheet._onDecrementField,
            // 用途一覧(usage-list.hbs)はコア標準の data-action ディスパッチで配線する(2026-07-17 是正)。
            // コアはフレームを作るたびにディスパッチャを配線するため、開き直し・再レンダーで死なない
            // (自前リスナーの寿命管理=毎レンダー個別バインド/委譲一回バインドはどちらも死に方があり全廃)
            usageCreate: TokyoNovaItemSheet._onActionCreate,
            usageUse:    TokyoNovaItemSheet._onUsageUse,
            usageEdit:   TokyoNovaItemSheet._onUsageEdit,
            usageDelete: TokyoNovaItemSheet._onActionDelete,
            resourceChangeAdd: TokyoNovaItemSheet._onResourceChangeAdd,
            resourceChangeDelete: TokyoNovaItemSheet._onResourceChangeDelete,
        },
    };

    /**
     * 一般・スタイル技能共通の行動資格(設定タブの「行動」にその場で並ぶチェック・2026-12-01)。
     * チェックを1つ変えたら、その時点の全チェックを配列として保存する。全部外したときは空配列を
     * 保存する(空配列も明示的な設定=未設定 undefined とは別の意味)。チェックは name を持たない
     * (フォーム送信では配列にできない)ため、フォームへの伝播を止めて明示 update する。
     */
    async _onActionQualificationChange(event) {
        event.stopPropagation();
        if (!this._isEditMode || !this.item.isOwner) return;
        const picked = [...this.element.querySelectorAll("[data-action-qualification]")]
            .filter(input => input.checked).map(input => input.dataset.actionQualification);
        await this._update({ "system.actionQualifications": picked });
    }

    /** 「ヴィークル準備時」の印(2026-12-12)。行動資格と同じく、変更時に全チェックを配列で保存する。 */
    async _onVehicleActionChange(event) {
        event.stopPropagation();
        if (!this._isEditMode || !this.item.isOwner) return;
        const picked = [...this.element.querySelectorAll("[data-vehicle-action]")]
            .filter(input => input.checked).map(input => input.dataset.vehicleAction);
        await this._update({ "system.vehicleActions": picked });
    }

    /** 【AR】・【CSカレント】の増減の行を足す(技能・2026-12-13)。 */
    static async _onResourceChangeAdd(_event, _target) {
        if (!this._isEditMode || !this.item.isOwner) return;
        await this._update({ "system.resourceChanges": [...foundry.utils.deepClone(this.item.system.resourceChanges ?? []), newResourceChangeRow()] });
    }

    /** 【AR】・【CSカレント】の増減の行を消す(技能・2026-12-13)。 */
    static async _onResourceChangeDelete(_event, target) {
        if (!this._isEditMode || !this.item.isOwner) return;
        const list = foundry.utils.deepClone(this.item.system.resourceChanges ?? []);
        list.splice(Number(target.dataset.idx), 1);
        await this._update({ "system.resourceChanges": list });
    }

    /** 辞典のキャッシュにない既存文書を、新規作成として扱わせない。 */
    async _processSubmitData(event, form, submitData, options = {}) {
        // 値やフラグの切り替えで非表示になる項目を初期値へ戻す(_withHiddenResets・技能シート)
        submitData = this._withHiddenResets(submitData);
        const document = this.document;
        if (!document.pack || !document.id) return super._processSubmitData(event, form, submitData, options);

        const pack = game.packs.get(document.pack);
        const current = await pack?.getDocument(document.id);
        if (!current) throw new Error("保存先の辞典アイテムが見つかりません。辞典から開き直してください。");
        const updated = await current.update(submitData, options);
        if (updated && updated !== document) {
            // 再取得でインスタンスが変わっても、開いているシートを古い値のままにしない。
            document.updateSource(updated.toObject());
            this.render({ force: true });
        }
        return updated ? { updated } : {};
    }

    /**
     * 値やフラグの切り替えで非表示になる項目(path と戻す値)。既定は無し。技能シートが表を返す
     * (rules/skill-hidden-fields.mjs)。
     * @param {object} _system 変更を反映した後の system(素の値)
     * @returns {Array<{path: string, value?: *}>}
     */
    _hiddenFields(_system) {
        return [];
    }

    /**
     * 更新データに、変更後の状態で非表示になる項目の初期値を足して返す(ユーザー指示 2026-12-01・
     * 2026-12-06 システム全体の方針: 値やフラグの切り替えで非表示になるパラメータはリセットする)。
     * どの項目がいつ非表示かの正本は _hiddenFields の表(技能=rules/skill-hidden-fields.mjs)と、
     * 用途の表(rules/usage-hidden-fields.mjs)。初期値はスキーマから引く。すでに初期値なら足さない。
     * フラットなキー("system.x")でも入れ子でも受け、リセットが無ければ受け取った形のまま返す。
     * @param {object} update item.update に渡す更新データ
     * @returns {object}
     */
    _withHiddenResets(update) {
        return withHiddenResets(update, this.document, after => this._hiddenFields(after), (after, flat) => {
            // 用途: 親の切り替え(組み合わせ不可・小分類)で隠れる項目と、用途自身の切り替えで隠れる項目
            if (!Array.isArray(after.actions)) return false;
            const env = usageEnvOf({ documentName: "Item", type: this.document.type, system: after });
            const actions = after.actions.map(usage => withUsageHiddenResets(usage, env));
            if (!actions.some((usage, i) => usage !== after.actions[i])) return false;
            for (const key of Object.keys(flat)) if (key.startsWith("system.actions.")) delete flat[key];
            flat["system.actions"] = actions;
            return true;
        });
    }

    /** 非表示になる項目のリセットを足して更新する(シート内の各変更処理から使う)。 */
    _update(update) {
        return this.item.update(this._withHiddenResets(update));
    }

    /** @override */
    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const system = foundry.utils.deepClone(this.item.system);

        context.item = this.item;
        context.system = system;
        // 名前入力欄は素値(_source.name)を編集する(フェーズ12): 名前装飾 AE は item.name を
        // in-memory で書き換えるため、表示に item.name を使うと装飾後の名前を素値として保存してしまう。
        // 一覧・チャット等の表示は装飾後(item.name)を使い、編集欄だけ素値を読む。
        context.sourceName = this.item._source.name;
        context.owner = this.document.isOwner;
        // cssClass: edit/view-mode は root 要素で管理するため section には渡さない
        context.cssClass = "";
        context.options = {
            usageTypeLabels: USAGE_TYPES,
        };
        // 用途一覧の表示行: 表示名は usageDisplayName の一箇所で決める(placeholder・タイトル・
        // 戦闘タブ・カードと同一形式)。テンプレート側での表示名の再実装は表示ずれの温床のため禁止
        context.usageList = (this.item.system.actions ?? []).map((a) => ({
            id: a._id,
            // 用途名の技能名部分は〈〉で囲わない(2026-07-18 ユーザー確定): 親アイテム名は素の名前
            displayName: usageDisplayName(a, this.item.name),
        }));
        context.isEditMode = this._isEditMode && context.editable;
        if (context.isEditMode) restoreEnchantmentEditValues(this.item, system);
        // 【AR】・【CSカレント】の増減の行(2026-12-13・技能)
        if (Array.isArray(this.item.system.resourceChanges)) {
            context.resourceChangeRows = this.item.system.resourceChanges.map((row, idx) => ({ ...row, idx }));
            context.resourceChangeOptions = { resources: RESOURCE_CHANGE_RESOURCES, recipients: RESOURCE_CHANGE_RECIPIENTS,
                modes: RESOURCE_CHANGE_MODES, when: RESOURCE_CHANGE_WHEN };
        }

        context.enrichedDescription = await foundry.applications.ux.TextEditor.enrichHTML(system.description, {
            relativeTo: this.item,
            editable: context.editable,
        });

        // 分身の使用回数共有(11-6・Troops.md): 分身直下のアイテムはローカルの使用回数を使わず
        // 本体側カウンターを共有するため、使用回数ブロックを共有表示(入力無効化)にする
        const bunshinOwner = resolveBunshinOwner(this.item.actor);
        context.usesSharedWithOwner = !!bunshinOwner;
        context.usesOwnerName = bunshinOwner?.name ?? "";

        EffectsSheetMixin.prepareEffectsContext(this.item, context);

        if (this.item.type === "generalSkill" || this.item.type === "styleSkill") {
            // 設定タブの再構成(2026-12-01): 旧「特性」(2026-07-09 の1セクション集約)は廃止し、
            // 各フラグはテンプレートの用途別のまとまりに直接置く。ここは行動資格のチェックだけを用意する。
            // 行動資格: 未設定(undefined)の間は古い用途から導いた資格を表示する(reactionQualifications)
            const selected = reactionQualifications(system);
            // グループは「行動」の行動ごとのまとまりに置く(テンプレートは key で引く: qualificationGroups.reaction)
            context.qualificationGroups = Object.fromEntries(ACTION_QUALIFICATION_GROUPS.map(group => [group.key, {
                label: group.label,
                items: group.keys.map(key => ({ key, label: QUALIFICATION_LABELS[key], checked: selected.includes(key) })),
            }]));

            // ヴィークル準備時の印(2026-12-12): 一般技能の、移動・離脱・ドッジ・移動妨害・離脱妨害の資格に付く
            const vehicleMarked = system.vehicleActions ?? [];
            context.vehicleActionChoices = this.item.type !== "generalSkill" ? []
                : vehicleSwitchableActions(system).map(key => ({ key, checked: vehicleMarked.includes(key),
                    label: { move: "移動", escape: "離脱" }[key] ?? ACTION_QUALIFICATION_LABELS[key] }));

            // 行動(templates/item/parts/skill-actions.hbs)の攻撃方法と、判定(skill-check-effects.hbs)のダメージ
            context.attackMethods = SKILL_ATTACK_METHODS;
            context.damageTypes = ATTACK_DAMAGE_TYPES;
            context.damageConditionKinds = { none: "条件なし", wet: "ウェット", style: "スタイル", works: "ワークス" };
            context.damageConditionModes = { exclude: "には無効", only: "のみ有効" };
            const conditionKind = system.damageBonusSelfCondition?.kind ?? "none";
            context.damageConditionNeedsKey = ["style", "works"].includes(conditionKind);
            context.damageConditionHasMode = conditionKind !== "none";
            context.damageConditionKeys = context.damageConditionNeedsKey
                ? await loadSkillChoices([conditionKind === "style" ? STYLE_PACK : ORGANIZATION_PACK]) : {};
        }

        return context;
    }

    /** @override */
    async _preRender(context, options) {
        await super._preRender?.(context, options);
        this._scrollTop = captureScrollTop(this.element, ".sheet-body");
    }

    /** @override */
    _preSyncPartState(partId, newElement, priorElement, state) {
        super._preSyncPartState?.(partId, newElement, priorElement, state);
        const input = priorElement.ownerDocument.activeElement;
        if (!priorElement.contains(input) || !isValueEntry(input)) return;
        
        let selector = "";
        if (input.id) selector = `#${CSS.escape(input.id)}`;
        else if (input.name) selector = `${input.tagName.toLowerCase()}[name="${CSS.escape(input.name)}"]`;
        else if (input.dataset.id && input.dataset.field) selector = `${input.tagName.toLowerCase()}[data-id="${CSS.escape(input.dataset.id)}"][data-field="${CSS.escape(input.dataset.field)}"]`;
        else selector = input.tagName.toLowerCase();

        state.focus = selector;
        state.tnxInputState = {
            value: input.value,
            start: input.selectionStart,
            end: input.selectionEnd,
            direction: input.selectionDirection,
        };
    }

    /** @override */
    _syncPartState(partId, newElement, priorElement, state) {
        const input = state.tnxInputState ? newElement.querySelector(state.focus) : null;
        if (input) input.value = state.tnxInputState.value;
        
        super._syncPartState?.(partId, newElement, priorElement, 
            state.tnxInputState ? { ...state, focus: undefined } : state);
            
        if (input) {
            input.focus({ preventScroll: true });
            if (state.tnxInputState.start !== null) {
                input.setSelectionRange(state.tnxInputState.start, state.tnxInputState.end, state.tnxInputState.direction);
            }
        }
    }

    /** 使用回数の追加の制限の行(保存値の写し。派生の maxTotal は含めない)。 */
    _extraLimitRows() {
        const rows = this.item._source?.system?.uses?.extraLimits;
        return (Array.isArray(rows) ? rows : []).map(row => ({
            type: row?.type ?? "", max: String(row?.max ?? ""), spent: Number(row?.spent) || 0,
        }));
    }

    /** @override */
    _onRender(context, _options) {
        super._onRender?.(context, _options);
        restoreScrollTop(this.element, ".sheet-body", this._scrollTop);
        bindListDragDrop(this);
        const el = this.element;

        // edit/view モード CSS クラスを同期
        el.classList.toggle("edit-mode", !!context.isEditMode);
        el.classList.toggle("view-mode", !context.isEditMode);
        syncViewModeCheckboxes(el, context.isEditMode);

        // @UUID コンテンツリンクのカード・ツールチップ(16-x): 解説内の辞典リンクに適用
        import("../chat/item-card-tooltips.mjs").then(m => m.applyContentLinkCardTooltips(el));

        // V2 はレンダー時に active クラスを DOM に付与しないため、changeTab で補完する。
        // テンプレートは context.tabs を使っていないため毎レンダー後に呼ぶ必要がある。
        for (const [group, tab] of Object.entries(this.tabGroups)) {
            if (tab) {
                try { this.changeTab(tab, group, { force: true, updatePosition: false }); }
                catch { /* PARTS にそのタブがない場合は無視 */ }
            }
        }

        if (!context.editable) return;

        // 編集モード切替ボタン。window-header は PART 外で永続するが
        // _onRender は毎レンダー呼ばれるので remove → append でリフレッシュする。
        const header = el.querySelector(".window-header");
        if (header) {
            header.querySelector(".edit-mode-toggle")?.remove();
            const btn = document.createElement("a");
            btn.className = "edit-mode-toggle";
            btn.title = "編集モード切替";
            btn.dataset.action = "toggleEditMode";
            btn.innerHTML = '<i class="fa-solid fa-eye tnx-view-icon"></i><i class="fa-solid fa-pen tnx-edit-icon"></i>';
            header.prepend(btn);
        }

        // 使用回数の追加の制限(2026-12-12): 行の欄は配列全体を送る(1行だけの更新は他の行を消すため)。
        // 技能シートのプルダウン一括リスナより先に登録されるので、ここで止める
        for (const input of el.querySelectorAll('[name^="system.uses.extraLimits."]')) {
            input.addEventListener("change", (event) => {
                event.stopImmediatePropagation();
                const match = event.currentTarget.name.match(/^system\.uses\.extraLimits\.(\d+)\.(type|max|spent)$/);
                if (!match) return;
                const list = this._extraLimitRows();
                const row = list[Number(match[1])];
                if (!row) return;
                row[match[2]] = match[2] === "spent" ? Math.max(0, Math.trunc(Number(event.currentTarget.value) || 0)) : event.currentTarget.value;
                this._update({ "system.uses.extraLimits": list });
            });
        }
        el.querySelector(".tnx-uses-extra-add")?.addEventListener("click", (event) => {
            event.preventDefault();
            this._update({ "system.uses.extraLimits": [...this._extraLimitRows(), blankExtraLimit()] });
        });
        for (const btn of el.querySelectorAll(".tnx-uses-extra-del")) {
            btn.addEventListener("click", (event) => {
                event.preventDefault();
                const list = this._extraLimitRows();
                list.splice(Number(event.currentTarget.dataset.index), 1);
                this._update({ "system.uses.extraLimits": list });
            });
        }

        // 【AR】・【CSカレント】の増減の行(2026-12-13): 行の欄は配列全体を送る(使用回数の追加の制限と同じ)
        for (const input of el.querySelectorAll("[data-resource-change-index]")) {
            input.addEventListener("change", (event) => {
                event.stopImmediatePropagation();
                if (!this._isEditMode || !this.item.isOwner) return;
                const list = foundry.utils.deepClone(this.item.system.resourceChanges ?? []);
                const row = list[Number(event.currentTarget.dataset.resourceChangeIndex)];
                if (!row) return;
                row[event.currentTarget.dataset.resourceChangeField] = event.currentTarget.value;
                this._update({ "system.resourceChanges": list });
            });
        }
        for (const input of el.querySelectorAll("[data-action-qualification]")) {
            input.addEventListener("change", (event) => this._onActionQualificationChange(event));
        }
        for (const input of el.querySelectorAll("[data-vehicle-action]")) {
            input.addEventListener("change", (event) => this._onVehicleActionChange(event));
        }

        // エディタ差し替えは失敗しても他のリスナー・表示処理を巻き添えにしない(2026-07-17 隔離)
        try {
            const ProseMirrorEl = customElements.get("prose-mirror");
            if (ProseMirrorEl) {
                for (const contentDiv of el.querySelectorAll(".editor-content[data-edit]")) {
                    const editorDiv = contentDiv.closest("div.editor");
                    if (!editorDiv) continue;
                    const fieldName = contentDiv.dataset.edit;
                    const pm = ProseMirrorEl.create({
                        name: fieldName,
                        value: foundry.utils.getProperty(this.document, fieldName) ?? "",
                        enriched: contentDiv.innerHTML,
                        toggled: true,
                    });
                    pm.dataset.documentUuid = this.document.uuid;
                    editorDiv.replaceWith(pm);
                }
                // トグルボタンのヘッダー移設(共有配線・editor-sections.mjs)
                attachEditorSectionToggles(el);
            }
        } catch (err) {
            console.error("TNX | 説明エディタの差し替えに失敗しました", err);
        }
    }

    // ─── アクションハンドラ ────────────────────────────────────────────────────

    static async _onToggleEditMode(_event, _target) {
        this._isEditMode = !this._isEditMode;
        this.render();
    }

    /**
     * number-input-spinner の +ボタン。data-field のパスを 1 増やす。
     */
    static async _onIncrementField(_event, target) {
        const field = target.dataset.field;
        if (!field) return;
        const current = foundry.utils.getProperty(this.item, field) ?? 0;
        await this._update({ [field]: current + 1 });
    }

    /**
     * number-input-spinner の -ボタン。data-field のパスを 1 減らす。
     */
    static async _onDecrementField(_event, target) {
        const field = target.dataset.field;
        if (!field) return;
        const current = foundry.utils.getProperty(this.item, field) ?? 0;
        let next = current - 1;
        if (target.dataset.min !== undefined) next = Math.max(next, Number(target.dataset.min));
        await this._update({ [field]: next });
    }

    /** 用途追加: 種別選択ダイアログ → エントリ作成 → TnxUsageSheet を開く */
    static async _onActionCreate(_event, _target) {
        if (!this.document.isOwner) return;
        // 「判定（固定値）」を作成できるのは**エキストラ直下の一般技能のみ**(2026-07-04 確定)。
        // エキストラの技能は固定値判定しか行えないため選択ダイアログを出さず直接作成する。
        // それ以外のアイテムでは固定値プリセットは提供しない(通常の用途タイプ選択)
        const isFixedCheck = this.item.type === "generalSkill" && this.item.parent?.type === "extra";
        // 独自効果型の神業書き換え技能の用途は、技能自身の使い方ではなく**書き換えた神業の効果**に
        // なるため、神業と同じ器(神業専用の5種)で作る
        const miracleOwnEffect = this.item.type === "styleSkill" && this.item.system?.miracleRewrite?.effect === "own";
        let type = defaultUsageTypeFor(this.item.type, { miracleOwnEffect });
        if ((this.item.type === "styleSkill" || this.item.type === "generalSkill") && !miracleOwnEffect) type = styleSkillAttackType(this.item.system) ?? type;
        if (!isFixedCheck) {
            // 選択肢は親の型で決まる(17-2): 神業なら神業専用の5種(宣言/即死/防御/社会戦/破壊)だけ、
            // それ以外は神業専用を除いた行動種別タイプ
            const choice = await TokyoNovaItemSheet._promptUsageType(usageTypeLabelsFor(this.item.type, { miracleOwnEffect }), type);
            if (!choice) return;
            type = choice;
        }

        const newId = foundry.utils.randomID();
        const entry = {
            _id:         newId,
            settingsVersion: 1,
            type,
            // 用途名の既定は空(2026-07-17 ユーザー確定): 空のときの実効名=「タイプ名（親アイテム名）」
            name:        "",
            description: "",
            timing:      { value: "blank", actionName: "blank", processName: "blank", timingOther: "" },
            target:      "blank",
            effects:     [],
            skillRefs:   [],
            weaponRefs:  [],
            damageType:  "",
            checkBonuses: [],
            damageBonuses: [],
            // 対決欄の系統既定(2026-07-17): 攻撃=物理はドッジ+パリー等・移動/離脱は各妨害リアクション行
            confrontation: defaultConfrontationForType(type),
            // ヴィークル準備時(2026-07-18 一般化): 移動/リアクション（移動妨害）は既定オン。技能の用途は、技能の
            // 行動ごとの「ヴィークル準備時」の印から導く(2026-12-12)ので、用途には持たせない
            requiresVehicle: ["generalSkill", "styleSkill"].includes(this.item.type) ? false : usesVehicle(type),
            // 消費先設定: 既定は空(2026-07-17 ユーザー指示=無条件の「親×1」既定行は全廃。
            // 使用回数制限つきの参加技能の行は自動入力 deriveConsumeTargets が敷く)
            consumeTargets: [],
            ...(isFixedCheck ? { fixedResult: 10 } : {}),
            // NPC取得: アウトフィットはエキストラ(宣言)から・技能は判定(取得先はトループ取得技能から)
            ...(type === "npcAcquire" ? npcAcquireUsageDefaults(this.item.type) : {}),
        };



        // Seed the initial parry weapon during explicit creation, never while rendering.
        if (type === "reaction" && this.item.actor?.system?.weaponRefs?.parryItemId)
            entry.weaponRefs = [{ itemId: this.item.actor.system.weaponRefs.parryItemId }];

        // 作成時の導出: 判定系・宣言用途は参加技能から発動パラメータと消費行を導出して初期値にする
        // (以降は供給元が変化したときに導き直す=用途シートの更新・技能の更新・使用武器の変更)。
        // 固定値判定は発動項目を持たないため対象外
        if (!isFixedCheck && (executionFormOf(entry) === "check" || entry.type === "declaration")) {
            const patch = await deriveUsageAutoFill(this.item, entry);
            foundry.utils.mergeObject(entry, foundry.utils.expandObject(patch));
        }

        // 直列キュー経由(2026-07-17): 開いている用途シートの submit/enforcement と競合しても
        // 最新の actions に対して追記する(stale 全配列上書きの最後勝ちで消えない)
        try {
            await updateUsageActions(this.item, (actions) => {
                actions.push(entry);
                return actions;
            });
        } catch (err) {
            console.error("TNX | 用途の追加に失敗しました", err);
            ui.notifications.error("用途の追加に失敗しました。コンソールを確認してください。");
            return;
        }

        // 作成直後に編集シートを開く
        const sheet = new TnxUsageSheet(this.item, newId);
        if (sheet._enforceComboRequirements) {
            sheet._siblingSkills = await resolveUsageSiblingSkills(this.item);
            await sheet._enforceComboRequirements();
        }
        sheet.render({ force: true });
    }

    /** 用途編集: TnxUsageSheet を開く */
    static async _onUsageEdit(_event, target) {
        if (!this.document.isOwner) return;
        const usageId = target.dataset.usageId;
        if (!usageId) return;

        // 既に同じ用途のシートが開いていれば前面に出す(instances は Map・Object.values では列挙されない)
        const existing = [...foundry.applications.instances.values()]
            .find(a => a instanceof TnxUsageSheet && a._usageId === usageId);
        if (existing) {
            existing.bringToTop();
            return;
        }

        const sheet = new TnxUsageSheet(this.item, usageId);
        sheet.render({ force: true });
    }

    /**
     * 用途使用（起動）: 唯一の起動関数 `activateItemCheck` へ用途 ID を直接指定して委譲する
     * (2026-07-16 統合。従来ここに在ったNPC取得/クリック待ち/回復/攻撃/宣言使用の分岐は、
     * アクターシートの技能クリックと同じディスパッチャの複製であり、後から足した分岐=カバー・
     * 固定値がこちらに反映されないドリフトが起きていた)。入口は薄く=actor/item を解決して呼ぶだけ。
     */
    static async _onUsageUse(_event, target) {
        if (!this.document.isOwner) return;
        const usageId = target.dataset.usageId;
        if (!usageId) return;
        const usage = (this.item.system.actions ?? []).find(a => a._id === usageId);
        if (!usage) return;
        const actor = this.item.actor;
        if (!actor) {
            // スタンドアロン(未所持)アイテム: 判定・消費・付与はアクター前提のため実行できない
            ui.notifications.warn("アクターが所持しているアイテムから使用してください。");
            return;
        }
        await activateItemCheck(actor, this.item, { usageId });
    }

    static async _onActionDelete(_event, target) {
        if (!this.document.isOwner) return;
        const usageId = target.dataset.usageId;
        if (!usageId) return;

        // 開いている用途シートは先に閉じる(2026-07-17): 消えた用途を指したままのシートが
        // 以後の更新のたびに空描画で残らないように(テンプレート側の usage ガードと二重の防御)。
        // instances は Map のため values() で列挙する(Object.values は常に空)
        for (const app of foundry.applications.instances.values()) {
            if (app instanceof TnxUsageSheet && app._usageId === usageId) app.close();
        }

        // 直列キュー経由(2026-07-17): 用途シートの submit/enforcement の in-flight 書き込みと
        // 競合しても、削除は必ず最新の actions へ適用される(復活レースの根絶)
        try {
            await updateUsageActions(this.item, (actions) => {
                const idx = actions.findIndex(a => a._id === usageId);
                if (idx === -1) return null;
                actions.splice(idx, 1);
                return actions;
            });
        } catch (err) {
            console.error("TNX | 用途の削除に失敗しました", err);
            ui.notifications.error("用途の削除に失敗しました。コンソールを確認してください。");
        }
    }

    // ─── 種別選択ダイアログ ────────────────────────────────────────────────────

    /** 用途タイプを選択させる DialogV2。選択されたキーを返す。 */
    static async _promptUsageType(choices = USAGE_TYPES, selected = "") {
        const options = Object.entries(choices)
            .map(([value, label]) => `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`)
            .join("");

        const content = `
            <div class="usage-type-select-dialog">
                <div class="form-group">
                    <label>用途の種別</label>
                    <select name="usageType">${options}</select>
                </div>
            </div>`;

        return foundry.applications.api.DialogV2.wait({
            window:   { title: "用途の種別を選択" },
            classes:  ["tokyo-nova", "tnx-dialog"],
            position: { width: 340 },
            content,
            buttons: [
                {
                    action: "ok", icon: "fas fa-check", label: "作成", default: true,
                    callback: (_event, _button, dialog) =>
                        dialog.element.querySelector("select[name='usageType']")?.value ?? null,
                },
                { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
            ],
            close: () => null,
        });
    }
}
