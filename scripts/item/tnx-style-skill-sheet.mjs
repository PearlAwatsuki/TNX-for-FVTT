import { TokyoNovaItemSheet } from "./tnx-item-sheet.mjs";
import { TnxSkillUtils } from "../core/tnx-skill-utils.mjs";
import { loadSkillChoices, loadCascadeData, buildSkillCascadeSteps, SKILL_PACKS, STYLE_PACK, ORGANIZATION_PACK, SOCIETY_CLASSES } from "../dictionary/skill-dictionary.mjs";
import { MIRACLE_PACK } from "../dictionary/dictionary-browser-data.mjs";
import { STAND_IN_KINDS } from "../rules/designation-response.mjs";
import { hiddenStyleSkillFields } from "../rules/skill-hidden-fields.mjs";

/** 適用される効果の行の追加・削除ボタン(data-target)と、その一覧の欄。 */
const GRANT_EFFECT_ROWS = Object.freeze({ grantEffect: "grantEffects", grantDamageEffect: "grantDamageEffects" });

export class TokyoNovaStyleSkillSheet extends TokyoNovaItemSheet {

    static DEFAULT_OPTIONS = {
        classes: ["tokyo-nova", "sheet", "item", "skill"],
        position: { width: 600, height: 650 },
        actions: { ...TokyoNovaItemSheet.DEFAULT_OPTIONS.actions,
            incrementMaxLevel:    TokyoNovaStyleSkillSheet._onIncrementMaxLevel,
            decrementMaxLevel:    TokyoNovaStyleSkillSheet._onDecrementMaxLevel,
            incrementTargetValue: TokyoNovaStyleSkillSheet._onIncrementTargetValue,
            decrementTargetValue: TokyoNovaStyleSkillSheet._onDecrementTargetValue,
            viewAcquireRef:       TokyoNovaStyleSkillSheet._onViewAcquireRef,
            viewRewriteRef:       TokyoNovaStyleSkillSheet._onViewRewriteRef,
            viewLevelRef:         TokyoNovaStyleSkillSheet._onViewLevelRef,
            viewNpcAcquireActor:  TokyoNovaStyleSkillSheet._onViewNpcAcquireActor,
        },
    };

    static PARTS = {
        main: { template: "systems/tokyo-nova-axleration/templates/item/style-skill-sheet.hbs", scrollable: [".sheet-body", ".tab[data-tab='description']", ".tab[data-tab='setting']", ".tab[data-tab='usage']", ".tab[data-tab='effects']"] },
    };

    static TABS = {
        primary: {
            tabs: [{ id: "description" }, { id: "setting" }, { id: "usage" }, { id: "effects" }],
            initial: "description",
        },
    };

    /** @override */
    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        context.options = TnxSkillUtils.getSkillOptions();
        const system = TokyoNovaStyleSkillSheet._normalizeSystem(this.item);
        context.system = system;
        context.TNX = {
            SUITS: {
                spade:   { label: "スペード", disabled: false },
                club:    { label: "クラブ",   disabled: false },
                heart:   { label: "ハート",   disabled: false },
                diamond: { label: "ダイヤ",   disabled: false },
            },
        };
        // 「技能」(comboSkill)の識別キー→技能名の逆引き用に全技能辞典を読み込み、view へ渡す
        const comboSkillNames = await loadSkillChoices([SKILL_PACKS.general, SKILL_PACKS.style, SKILL_PACKS.works]);
        context.view = TnxSkillUtils.prepareStyleSkillView(system, context.options, comboSkillNames);

        // 代用対象の選択肢: 一般技能辞典(compendium)を identificationKey→名前 で読み込む(辞典内/直下でも選択可)
        context.substituteSkillChoices = await loadSkillChoices([SKILL_PACKS.general]);
        // 適用される効果(2026-12-07): この技能のエフェクトから選ぶ
        context.ownEffectChoices = Object.fromEntries([...this.item.effects].map(e => [e.id, e.name]));
        context.grantEffectLists = Object.entries(GRANT_EFFECT_ROWS).map(([target, field]) => ({
            target, field, rows: system[field],
            title: field === "grantEffects" ? "適用される効果" : "適用される効果（ダメージ時）",
        }));
        // 指定充足宣言(2026-08-26): 条件=あらゆる社会+社会下位区分。行ビューはチェック状態を展開
        context.standInConditions = { society: "あらゆる社会", ...SOCIETY_CLASSES };
        // 判定種別の正本は STAND_IN_KINDS(拡張可能)。行ごとにチェック状態へ展開する
        context.standInRows = system.designationStandIn.map(row => ({
            condition: row.condition,
            kinds: Object.entries(STAND_IN_KINDS).map(([key, label]) => ({
                key, label, checked: row.kinds.includes(key),
            })),
        }));
        // スタイル欄・ワークス(組織名)欄の選択肢: スタイル辞典 / オーガニゼーション辞典(identificationKey 保存)
        context.styleChoices        = await loadSkillChoices([STYLE_PACK]);
        context.organizationChoices = await loadSkillChoices([ORGANIZATION_PACK]);

        // 技能名カスケード(10-3): value=技能名 の各 comboSkill 行に依存プルダウンの段(steps)を算出。
        // 2列グリッドに種別＋各段を流し込む。種別(1)＋段数 が奇数なら最後の段を全幅(最後が単独列にならないように)。
        const cascadeData = await loadCascadeData();
        for (const e of system.comboSkill) {
            if (e?.value === "skillName") {
                e.cascadeSteps = buildSkillCascadeSteps(cascadeData,
                    { dict: e.skillDict, group: e.skillGroup, sub: e.skillSub, skill: e.name });
                e.typeFull = false;
                if (e.cascadeSteps.length && (1 + e.cascadeSteps.length) % 2 === 1) {
                    e.cascadeSteps[e.cascadeSteps.length - 1].full = true;
                }
            } else {
                e.typeFull = e.value !== "other"; // その他=種別|内容、それ以外(なし/単独/任意)=種別のみ全幅
            }
        }

        // 対決も技能と同形: 「技能名」「技能名※」で辞典カスケードを表示する
        for (const e of system.confrontation) {
            if (e?.value === "skillName" || e?.value === "skillNameAsterisk") {
                e.cascadeSteps = buildSkillCascadeSteps(cascadeData,
                    { dict: e.skillDict, group: e.skillGroup, sub: e.skillSub, skill: e.name });
                e.typeFull = false;
                if (e.cascadeSteps.length && (1 + e.cascadeSteps.length) % 2 === 1) {
                    e.cascadeSteps[e.cascadeSteps.length - 1].full = true;
                }
            } else {
                e.typeFull = e.value !== "other";
            }
        }

        // 自動取得対象(10-2): 名前は fromUuid でライブ解決(削除済みは name キャッシュをフォールバック表示)。
        // 旧「取得アクター」(autoAcquireActors)は 2026-07-08 廃止——トループ級の取得対象は
        // NPC取得用途側(acquireActorRef)で設定する
        context.autoAcquireItems  = await TokyoNovaStyleSkillSheet._resolveAcquireRefs(system.autoAcquireItems);

        // 神業の書き換え(unique=miracleChange): 参照はライブ解決(削除済みは name をフォールバック表示)。
        // 効果の出どころが「この技能の用途」のときだけ、取得条件の文をここで持つ(参照型は参照先の条件)
        context.isMiracleChange = system.unique === "miracleChange";
        if (context.isMiracleChange) {
            const rw = system.miracleRewrite ?? {};
            context.rewriteEffectOptions = TokyoNovaStyleSkillSheet.REWRITE_EFFECTS;
            context.rewriteIsRef = rw.effect === "ref";
            // 効果文は必ず書き換わるので、独自効果型なら常に効果文の欄を出す(参照型は書き換え先の
            // 神業の効果文を使う)。取得条件は「書き換える」を選んだときだけ欄を出す
            context.rewriteShowDescription = rw.effect === "own";
            context.rewriteShowCondition   = rw.effect === "own" && rw.rewriteCondition === true;
            context.rewriteTargetOptions = await TokyoNovaStyleSkillSheet._miracleKeyOptions(rw.targetKey ?? "");
            context.rewriteRef    = context.rewriteIsRef
                ? await TokyoNovaStyleSkillSheet._resolveRewriteRef(rw.refUuid, "") : null;
            const TE = foundry.applications.ux.TextEditor;
            context.enrichedRewriteDescription = await TE.enrichHTML(
                rw.description ?? "", { relativeTo: this.item, editable: context.editable });
            context.enrichedRewriteCondition = await TE.enrichHTML(
                rw.condition ?? "", { relativeTo: this.item, editable: context.editable });
        }

        // NPC取得(unique=troopAcquire・2026-12-06): 取得するアクター(トループ/エニグマ)はライブ解決
        context.isTroopAcquire = system.unique === "troopAcquire";
        if (context.isTroopAcquire) {
            const na = system.npcAcquisition ?? {};
            context.npcAcquireModeOptions = TokyoNovaStyleSkillSheet.NPC_ACQUIRE_MODES;
            context.npcAcquireIsBunshin = na.mode === "bunshin";
            context.npcAcquireActor = context.npcAcquireIsBunshin ? null
                : await TokyoNovaStyleSkillSheet._resolveRewriteRef(na.actorRef?.uuid ?? "", na.actorRef?.name ?? "");
        }

        // レベル参照: 「辞典から参照」はインポートボックス(参照先をボタンで示す)、
        // それ以外は同一アクター内のスタイル技能のプルダウン(値は識別キー)
        const levelRef = system.levelRef ?? {};
        context.levelRefTarget = levelRef.enabled && levelRef.fromDictionary && levelRef.key
            ? await this._resolveLevelRefTarget(levelRef.key) : null;
        if (levelRef.enabled && !levelRef.fromDictionary) context.levelRefChoices = this._levelRefChoices(levelRef.key ?? "");
        return context;
    }

    /** 書き換え後の効果の出どころ(神業の書き換え)。 */
    static REWRITE_EFFECTS = Object.freeze({
        "":    "—",
        ref:   "別の神業と同じ",
        own:   "この技能の用途",
    });

    /**
     * 辞典の神業を並べた選択肢(値＝識別キー・表示＝名前)。先頭は未設定の枠「—」。
     * インデックスで読む(getDocuments 禁止・KI-026)。用途シートの「打ち消せる神業」と同じ作り。
     * @param {string} current 現在の識別キー
     * @returns {Promise<Array<{value: string, label: string, selected: boolean}>>}
     */
    static async _miracleKeyOptions(current) {
        const pack = game.packs?.get(MIRACLE_PACK);
        const index = pack ? await pack.getIndex({ fields: ["system.identificationKey"] }) : [];
        const rows = [...index]
            .map(e => ({ value: e.system?.identificationKey ?? "", label: e.name }))
            .filter(r => r.value)
            .sort((a, b) => a.label.localeCompare(b.label, "ja"));
        // 辞典に無い識別キーが入っていたら、その値の行を足して選択を保つ(黙って「すべての神業」へ
        // 落ちて、次の保存で消えるのを防ぐ。名前に解決できないのでキーをそのまま出す)
        const unknown = current && !rows.some(r => r.value === current)
            ? [{ value: current, label: current, selected: true }] : [];
        return [
            { value: "", label: "—", selected: !current },
            ...unknown,
            ...rows.map(r => ({ ...r, selected: r.value === current })),
        ];
    }

    /**
     * 書き換えの参照(神業)をライブ解決する。削除済み・未設定は name のフォールバックで示す。
     * @param {string} uuid
     * @param {string} fallbackName 削除時に見せる名前(対応する神業は照合用に名前も保存している)
     * @returns {Promise<?{name: string, img: ?string, missing: boolean}>} 未設定なら null
     */
    static async _resolveRewriteRef(uuid, fallbackName = "") {
        if (!uuid) return null;
        const doc = await fromUuid(uuid).catch(() => null);
        if (doc) return { name: doc.name, img: doc.img ?? null, missing: false };
        return { name: fallbackName || "(不明)", img: null, missing: true };
    }

    /**
     * レベル参照のプルダウンの選択肢: 同一アクター内のスタイル技能(自分以外・識別キーあり)。
     * 今の値がその中に無ければ「（見つかりません）」として残す(値を黙って消さない)。
     * @param {string} current 今の参照先の識別キー
     * @returns {Record<string, string>} 識別キー → 表示名
     */
    _levelRefChoices(current) {
        const choices = { "": "—" };
        const actor = this.item.parent?.documentName === "Actor" ? this.item.parent : null;
        for (const i of actor?.items ?? []) {
            if (i.type === "styleSkill" && i.id !== this.item.id && i.system?.identificationKey) {
                choices[i.system.identificationKey] = i.name;
            }
        }
        if (current && !(current in choices)) choices[current] = `識別キー「${current}」（見つかりません）`;
        return choices;
    }

    /**
     * レベル参照(辞典から参照)の参照先(識別キー)を表示用に解決する。アクター上ではそのアクターの
     * スタイル技能を先に探し、無ければワールドのアイテム→辞典(style-skills)の順に、識別キーが一致するものを探す。
     * 見つからなければ識別キーを名前にして missing で示す。
     * @param {string} key 参照先の識別キー
     * @returns {Promise<{uuid: string, name: string, img: ?string, missing: boolean}>}
     */
    async _resolveLevelRefTarget(key) {
        const isRef = i => i.type === "styleSkill" && i.system?.identificationKey === key && i.id !== this.item.id;
        const actor = this.item.parent?.documentName === "Actor" ? this.item.parent : null;
        let found = actor?.items.find(isRef) ?? game.items?.find(isRef);
        if (!found) {
            const pack = game.packs.get("tokyo-nova-axleration.style-skills");
            const index = await pack?.getIndex({ fields: ["system.identificationKey"] });
            found = index?.find(e => e.system?.identificationKey === key && e.uuid !== this.item.uuid) ?? null;
        }
        if (found) return { uuid: found.uuid, name: found.name, img: found.img ?? null, missing: false };
        return { uuid: "", name: `識別キー「${key}」`, img: null, missing: true };
    }

    /**
     * レベル参照のドロップ: スタイル技能(自分以外・識別キーあり)を受け付け、識別キーで関連付ける。
     * @param {DragEvent} event
     */
    async _onDropLevelRef(event) {
        event.preventDefault();
        event.stopPropagation();
        let data;
        try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
        if (data?.type !== "Item") return;
        const doc = await Item.fromDropData(data).catch(() => null);
        if (doc?.type !== "styleSkill" || doc.uuid === this.item.uuid) {
            ui.notifications?.warn("参照するスタイル技能をドロップしてください。");
            return;
        }
        const key = doc.system?.identificationKey ?? "";
        if (!key) {
            ui.notifications?.warn(`${doc.name} には識別キーが無いため、レベル参照に使えません。`);
            return;
        }
        await this._update({ "system.levelRef.key": key });
    }

    /** レベル参照の参照先のシートを開く。 */
    static async _onViewLevelRef() {
        const key = this.item.system.levelRef?.key ?? "";
        if (!key) return;
        const ref = await this._resolveLevelRefTarget(key);
        const doc = ref.uuid ? await fromUuid(ref.uuid).catch(() => null) : null;
        doc?.sheet?.render({ force: true });
    }

    /** 自動取得参照 {uuid,name} をライブ解決して表示用に整える(UUID 解決失敗は missing)。 */
    static async _resolveAcquireRefs(refs) {
        const out = [];
        for (const r of (Array.isArray(refs) ? refs : [])) {
            const doc = r?.uuid ? await fromUuid(r.uuid) : null;
            out.push({
                uuid: r?.uuid ?? "",
                name: doc?.name ?? r?.name ?? "(不明)",
                img:  doc?.img ?? null,
                missing: !doc,
            });
        }
        return out;
    }

    /** @override */
    _onRender(context, options) {
        super._onRender(context, options);

        // 自動取得ボタンの閲覧/編集/削除コンテキストメニュー(editable に関わらず閲覧可)
        if (this.element.querySelector('[data-context-menu="acquire-ref"]')) this._setupAcquireMenu();

        if (!context.editable) return;

        for (const input of this.element.querySelectorAll('.suit-selection input[type="checkbox"]')) {
            input.addEventListener("change", (event) => {
                TnxSkillUtils.onSuitChange(event, this);
            });
        }

        for (const select of this.element.querySelectorAll("select")) {
            select.addEventListener("change", (event) => {
                event.stopPropagation();
                this._onSelectChange(event);
            });
        }

        // 指定充足の判定種別チェックボックス(2026-08-26): 行の kinds 配列を組み直して保存
        for (const input of this.element.querySelectorAll("[data-standin-kind]")) {
            input.addEventListener("change", (event) => {
                event.stopPropagation();
                this._onStandInKindChange(event);
            });
        }

        for (const btn of this.element.querySelectorAll(".tnx-row-btn")) {
            btn.addEventListener("click", (event) => {
                event.preventDefault();
                this._onAddArrayItem(event);
            });
        }

        for (const btn of this.element.querySelectorAll(".tnx-row-btn--delete")) {
            btn.addEventListener("click", (event) => {
                event.preventDefault();
                this._onDeleteArrayItem(event);
            });
        }

        // 技能(comboSkill)の追加(legend の＋)・削除(カードの🗑): 部位流の控えめアイコン。専用リスナで配線
        for (const btn of this.element.querySelectorAll(".tnx-combo-add")) {
            btn.addEventListener("click", (event) => { event.preventDefault(); this._onAddArrayItem(event); });
        }
        for (const btn of this.element.querySelectorAll(".tnx-combo-del")) {
            btn.addEventListener("click", (event) => { event.preventDefault(); this._onDeleteArrayItem(event); });
        }

        // 閲覧モードでは技能(combo)のプルダウンも読み取り専用にする(部位エディタと同様。追加/削除は CSS で非表示)
        if (!context.isEditMode) {
            for (const el of this.element.querySelectorAll(".tnx-combo-card select, .tnx-combo-card input")) {
                el.disabled = true;
            }
        }

        // 自動取得(10-2): インポートボックスにドロップで追加(神業の書き換えと衝突しないよう acquire- に限定)
        for (const zone of this.element.querySelectorAll('.tnx-import-box--dropzone[data-drop-area^="acquire-"]')) {
            zone.addEventListener("dragover", (event) => event.preventDefault());
            zone.addEventListener("drop", (event) => this._onDropAcquireZone(event));
        }

        // 神業の書き換え: 書き換え先の神業はドロップで結線する(その神業の実体の用途と文を使うため。
        // 書き換える神業は「どの神業か」の照合なので識別キーのプルダウン)
        for (const zone of this.element.querySelectorAll('[data-drop-area="rewrite-ref"]')) {
            zone.addEventListener("dragover", (event) => event.preventDefault());
            zone.addEventListener("drop", (event) => this._onDropRewriteRef(event));
        }
        // NPC取得: 取得するアクターはドロップで結線し、右クリックで解除する
        for (const zone of this.element.querySelectorAll('[data-drop-area="npc-acquire-actor"]')) {
            zone.addEventListener("dragover", (event) => event.preventDefault());
            zone.addEventListener("drop", (event) => this._onDropNpcAcquireActor(event));
        }
        if (this.element.querySelector('[data-context-menu-type="npc-acquire-actor"]')) {
            const CM = foundry.applications.ux.ContextMenu.implementation;
            new CM(this.element, '[data-context-menu-type="npc-acquire-actor"]', [{
                label: "リンク解除",
                icon: '<i class="fas fa-unlink"></i>',
                onClick: () => this._update({ "system.npcAcquisition.actorRef": { uuid: "", name: "" } }),
            }], { jQuery: false, fixed: true });
        }
        // レベル参照(辞典から参照): 参照するスタイル技能はドロップで関連付け、右クリックで解除する
        for (const zone of this.element.querySelectorAll('[data-drop-area="level-ref"]')) {
            zone.addEventListener("dragover", (event) => event.preventDefault());
            zone.addEventListener("drop", (event) => this._onDropLevelRef(event));
        }
        if (this.element.querySelector('[data-context-menu-type="level-ref"]')) {
            const CM = foundry.applications.ux.ContextMenu.implementation;
            new CM(this.element, '[data-context-menu-type="level-ref"]', [{
                label: "リンク解除",
                icon: '<i class="fas fa-unlink"></i>',
                onClick: () => this._update({ "system.levelRef.key": "" }), // 解除するとインポートボックスに戻る
            }], { jQuery: false, fixed: true });
        }
        if (this.element.querySelector('[data-context-menu-type="rewrite-ref"]')) {
            const CM = foundry.applications.ux.ContextMenu.implementation;
            new CM(this.element, '[data-context-menu-type="rewrite-ref"]', [{
                label: "リンク解除",
                icon: '<i class="fas fa-unlink"></i>',
                onClick: () => this._update({ "system.miracleRewrite.refUuid": "" }),
            }], { jQuery: false, fixed: true });
        }
    }

    // ─── NPC取得(unique=troopAcquire) ────────────────────────────────────────────

    /** 取得類型(技能が持つもの。エキストラはアウトフィットの用途で取得する) */
    static NPC_ACQUIRE_MODES = Object.freeze({ troop: "トループ", enigma: "エニグマ", bunshin: "分身" });

    /**
     * 取得するアクターのドロップ: 取得類型と同じ種別のトループ級アクターだけを受け付ける
     * (用途シートの「取得するアクター」と同じ規則)。
     * @param {DragEvent} event
     */
    async _onDropNpcAcquireActor(event) {
        event.preventDefault();
        event.stopPropagation();
        let data;
        try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
        if (data?.type !== "Actor" || !data.uuid) return;
        const doc = await fromUuid(data.uuid).catch(() => null);
        const mode = this.item.system.npcAcquisition?.mode ?? "troop";
        const label = TokyoNovaStyleSkillSheet.NPC_ACQUIRE_MODES[mode] ?? "";
        if (doc?.documentName !== "Actor" || doc.type !== "troop" || doc.system.troopMode !== mode) {
            ui.notifications?.warn(`${label}のアクターをドロップしてください。`);
            return;
        }
        await this._update({ "system.npcAcquisition.actorRef": { uuid: doc.uuid, name: doc.name } });
    }

    /** 取得するアクターのシートを開く。 */
    static async _onViewNpcAcquireActor() {
        const uuid = this.item.system.npcAcquisition?.actorRef?.uuid ?? "";
        if (!uuid) return;
        const doc = await fromUuid(uuid).catch(() => null);
        doc?.sheet?.render({ force: true });
    }

    // ─── 神業の書き換え(unique=miracleChange) ──────────────────────────────────

    /**
     * 書き換え先の神業のドロップ(1対1の結線＝その神業の実体の用途と文を使う)。
     * @param {DragEvent} event
     */
    async _onDropRewriteRef(event) {
        event.preventDefault();
        event.stopPropagation();
        let data;
        try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
        if (data?.type !== "Item") return;
        const doc = await Item.fromDropData(data);
        if (doc?.type !== "miracle") {
            ui.notifications?.warn("神業アイテムをドロップしてください。");
            return;
        }
        await this._update({ "system.miracleRewrite.refUuid": doc.uuid });
    }

    /** 書き換え先の神業のシートを開く。 */
    static async _onViewRewriteRef() {
        const uuid = this.item.system.miracleRewrite?.refUuid ?? "";
        if (!uuid) return;
        const doc = await fromUuid(uuid).catch(() => null);
        doc?.sheet?.render({ force: true });
    }

    // ─── 自動取得(10-2) ────────────────────────────────────────────────────────

    /**
     * インポートボックス(data-drop-area=acquire-items)へのドロップを処理。配列に追加。
     * 旧「取得アクター」(acquire-actors)は 2026-07-08 廃止——トループ級の取得対象は
     * NPC取得用途側(acquireActorRef)で設定する。
     */
    async _onDropAcquireZone(event) {
        event.preventDefault();
        if (event.currentTarget?.dataset.dropArea !== "acquire-items") return;
        let data;
        try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
        if (!data?.uuid) return;
        const doc = await fromUuid(data.uuid).catch(() => null);
        if (!doc) return;
        if (doc.documentName !== "Item") {
            ui.notifications?.warn("ここにはアイテムをドロップしてください。");
            return;
        }
        const cur = [...(this.item.system.autoAcquireItems ?? [])];
        if (cur.some((r) => r.uuid === doc.uuid)) return; // 同じものは重複追加しない
        cur.push({ uuid: doc.uuid, name: doc.name });
        await this._update({ "system.autoAcquireItems": cur });
    }

    /** data-acquire(items)+data-index から取得対象の配列・参照を解決する。 */
    _resolveAcquireTarget(el) {
        const kind = el?.dataset.acquire; // "items"
        const index = Number(el?.dataset.index);
        const list = kind === "items" ? (this.item.system.autoAcquireItems ?? []) : null;
        const ref = (list && index >= 0 && index < list.length) ? list[index] : null;
        return { kind, index, list, ref };
    }

    /** 取得対象を開く(閲覧=editable:false / 編集)。 */
    async _openAcquireRef(el, { edit = false } = {}) {
        const { ref } = this._resolveAcquireTarget(el);
        const doc = ref?.uuid ? await fromUuid(ref.uuid).catch(() => null) : null;
        if (doc) doc.sheet.render(true, edit ? {} : { editable: false });
    }

    /** 取得対象を配列から削除する。 */
    async _removeAcquireRef(el) {
        const { kind, index, list } = this._resolveAcquireTarget(el);
        if (!list || kind !== "items" || index < 0 || index >= list.length) return;
        const cur = [...list];
        cur.splice(index, 1);
        await this._update({ "system.autoAcquireItems": cur });
    }

    /** 取得対象ボタンの左クリック: 閲覧。 */
    static async _onViewAcquireRef(_event, target) {
        await this._openAcquireRef(target);
    }

    /** 取得対象ボタンの右クリックコンテキストメニュー(閲覧/編集/削除)を設置する。 */
    _setupAcquireMenu() {
        const CM = foundry.applications.ux.ContextMenu.implementation;
        new CM(this.element, '[data-context-menu="acquire-ref"]', [
            { label: "閲覧", icon: '<i class="fas fa-eye"></i>',
              onClick: (el) => this._openAcquireRef(el) },
            { label: "編集", icon: '<i class="fas fa-edit"></i>',
              onClick: (el) => this._openAcquireRef(el, { edit: true }) },
            { label: "削除", icon: '<i class="fas fa-trash"></i>',
              visible: () => this.isEditable,
              onClick: (el) => this._removeAcquireRef(el) },
        ], { jQuery: false, fixed: true });
    }

    // ─── スピナーハンドラ ──────────────────────────────────────────────────────

    static async _onIncrementMaxLevel(_event, _target) {
        await this._update({ "system.maxLevelNumber": (this.item.system.maxLevelNumber || 0) + 1 });
    }

    static async _onDecrementMaxLevel(_event, _target) {
        await this._update({ "system.maxLevelNumber": (this.item.system.maxLevelNumber || 0) - 1 });
    }

    static async _onIncrementTargetValue(_event, _target) {
        await this._update({ "system.targetValueNumber": (this.item.system.targetValueNumber || 0) + 1 });
    }

    static async _onDecrementTargetValue(_event, _target) {
        await this._update({ "system.targetValueNumber": (this.item.system.targetValueNumber || 0) - 1 });
    }

    // ─── 配列操作ハンドラ ──────────────────────────────────────────────────────

    /**
     * 指定充足宣言の判定種別チェック(2026-08-26)。行の kinds 配列を組み直して配列ごと保存する
     * (チェックボックスはフォーム経路で配列にならないため明示 update)。
     */
    async _onStandInKindChange(event) {
        const input = event.currentTarget;
        const index = Number(input.dataset.standinIndex);
        const kind = input.dataset.standinKind;
        const rows = TokyoNovaStyleSkillSheet._normalizeSystem(this.item).designationStandIn;
        if (!(index >= 0 && index < rows.length) || !kind) return;
        const kinds = new Set(rows[index].kinds);
        if (input.checked) kinds.add(kind); else kinds.delete(kind);
        rows[index] = { ...rows[index], kinds: [...kinds] };
        await this._update({ "system.designationStandIn": rows });
    }

    async _onAddArrayItem(event) {
        const target = event.currentTarget.dataset.target;
        const normalizedSs = TokyoNovaStyleSkillSheet._normalizeSystem(this.item);
        const updateData = {};

        if (target === "combo") {
            const list = [...normalizedSs.comboSkill];
            list.push({ value: "blank", name: "", isMandatory: false });
            updateData["system.comboSkill"] = list;
        } else if (target === "confrontation") {
            const list = [...normalizedSs.confrontation];
            list.push({ value: "blank", name: "" });
            updateData["system.confrontation"] = list;
        } else if (target === "timing") {
            const list = [...normalizedSs.timing];
            list.push({ value: "blank", actionName: "blank", processName: "blank", timingOther: "" });
            updateData["system.timing"] = list;
        } else if (target === "substitute") {
            const list = [...normalizedSs.substituteTarget];
            list.push("");
            updateData["system.substituteTarget"] = list;
        } else if (target === "ignoreCombo") {
            const list = [...normalizedSs.ignoreComboSkills];
            list.push("");
            updateData["system.ignoreComboSkills"] = list;
        } else if (GRANT_EFFECT_ROWS[target]) {
            const key = GRANT_EFFECT_ROWS[target];
            updateData[`system.${key}`] = [...normalizedSs[key], ""];
        } else if (target === "standIn") {
            const list = [...normalizedSs.designationStandIn];
            list.push({ kinds: [], condition: "society" });
            updateData["system.designationStandIn"] = list;
        }

        if (Object.keys(updateData).length) await this._update(updateData);
    }

    async _onDeleteArrayItem(event) {
        const target = event.currentTarget.dataset.target;
        const index = Number(event.currentTarget.dataset.index);
        const normalizedSs = TokyoNovaStyleSkillSheet._normalizeSystem(this.item);
        const updateData = {};

        const spliceList = (list, key) => {
            if (index >= 0 && index < list.length) {
                list.splice(index, 1);
                updateData[key] = list;
            }
        };

        if (target === "combo")          spliceList([...normalizedSs.comboSkill],       "system.comboSkill");
        else if (target === "confrontation") spliceList([...normalizedSs.confrontation], "system.confrontation");
        else if (target === "timing")    spliceList([...normalizedSs.timing],            "system.timing");
        else if (target === "substitute") spliceList([...normalizedSs.substituteTarget], "system.substituteTarget");
        else if (target === "standIn")    spliceList([...normalizedSs.designationStandIn], "system.designationStandIn");
        else if (target === "ignoreCombo") spliceList([...normalizedSs.ignoreComboSkills], "system.ignoreComboSkills");
        else if (GRANT_EFFECT_ROWS[target]) spliceList([...normalizedSs[GRANT_EFFECT_ROWS[target]]], `system.${GRANT_EFFECT_ROWS[target]}`);

        if (Object.keys(updateData).length) await this._update(updateData);
    }

    // ─── 非表示になる項目のリセット(2026-12-01) ──────────────────────────────────

    /** @override 非表示になる項目の表(行動＋スタイル技能固有。rules/skill-hidden-fields.mjs) */
    _hiddenFields(system) {
        return hiddenStyleSkillFields(system);
    }

    async _onSelectChange(event) {
        const select = event.currentTarget;
        const fieldName = select.name;
        const value = select.value;

        // NPC取得の取得類型を変えたら、取得するアクター(種別が類型と一致するもの)と召喚数を戻す
        if (fieldName === "system.npcAcquisition.mode") {
            await this._update({ [fieldName]: value,
                "system.npcAcquisition.actorRef": { uuid: "", name: "" }, "system.npcAcquisition.count": 1 });
            return;
        }

        if (fieldName === "system.damageBonusSelfCondition.kind") {
            await this._update({ [fieldName]: value,
                "system.damageBonusSelfCondition.key": "", "system.damageBonusSelfCondition.mode": "exclude" });
            return;
        }

        // 上限・対象・射程・目標値の「数字」「その他」の入力は、選択を変えて非表示になれば
        // _withHiddenResets が戻す(非表示になる項目の正本は rules/skill-hidden-fields.mjs)

        // ── 配列フィールド（配列全体を送って index 消失を防ぐ） ──────────
        const ns = TokyoNovaStyleSkillSheet._normalizeSystem(this.item);

        const comboMatch    = fieldName.match(/^system\.comboSkill\.(\d+)\.value$/);
        const cascadeMatch  = fieldName.match(/^system\.comboSkill\.(\d+)\.(skillDict|skillGroup|skillSub|name)$/);
        const confrontMatch = fieldName.match(/^system\.confrontation\.(\d+)\.value$/);
        const confrontCascadeMatch = fieldName.match(/^system\.confrontation\.(\d+)\.(skillDict|skillGroup|skillSub|name)$/);
        const timingMatch   = fieldName.match(/^system\.timing\.(\d+)\.value$/);
        const timingSubMatch = fieldName.match(/^system\.timing\.(\d+)\.(actionName|processName)$/);
        // 識別キー・エフェクトの行(代用対象・無視する指定技能・適用される効果): 1行だけ送ると他の行が空になるため、配列全体を送る
        const keyListMatch  = fieldName.match(/^system\.(substituteTarget|ignoreComboSkills|grantEffects|grantDamageEffects)\.(\d+)$/);
        if (keyListMatch) {
            const list = [...ns[keyListMatch[1]]];
            list[Number(keyListMatch[2])] = value;
            await this._update({ [`system.${keyListMatch[1]}`]: list });
            return;
        }

        if (comboMatch) {
            const idx = Number(comboMatch[1]);
            const list = foundry.utils.deepClone(ns.comboSkill);
            if (list[idx]) {
                list[idx].value = value;
                // 「必須」は技能名・その他の行だけに出る
                if (value !== "skillName" && value !== "other") { list[idx].name = ""; list[idx].isMandatory = false; }
                // 技能名以外はカスケードのパスもクリア
                if (value !== "skillName") { list[idx].skillDict = ""; list[idx].skillGroup = ""; list[idx].skillSub = ""; }
            }
            await this._update({ "system.comboSkill": list });
            return;
        }
        if (cascadeMatch) {
            // 技能名カスケード: 上流を変えたら下流をリセット(部位の hostMajor→hostMinor と同方式)
            const idx = Number(cascadeMatch[1]);
            const field = cascadeMatch[2];
            const list = foundry.utils.deepClone(ns.comboSkill);
            if (list[idx]) {
                list[idx][field] = value;
                if (field === "skillDict")  { list[idx].skillGroup = ""; list[idx].skillSub = ""; list[idx].name = ""; }
                if (field === "skillGroup") { list[idx].skillSub = ""; list[idx].name = ""; }
                if (field === "skillSub")   { list[idx].name = ""; }
            }
            await this._update({ "system.comboSkill": list });
            return;
        }
        if (confrontMatch) {
            const idx = Number(confrontMatch[1]);
            const list = foundry.utils.deepClone(ns.confrontation);
            if (list[idx]) {
                list[idx].value = value;
                // 値を変えたら技能名・カスケードのパスを全てリセットする(技能名↔技能名※ の切替も含む)
                list[idx].name = "";
                list[idx].skillDict = "";
                list[idx].skillGroup = "";
                list[idx].skillSub = "";
            }
            await this._update({ "system.confrontation": list });
            return;
        }
        if (confrontCascadeMatch) {
            // 対決の技能名カスケード: 上流を変えたら下流をリセット(comboSkill と同方式)
            const idx = Number(confrontCascadeMatch[1]);
            const field = confrontCascadeMatch[2];
            const list = foundry.utils.deepClone(ns.confrontation);
            if (list[idx]) {
                list[idx][field] = value;
                if (field === "skillDict")  { list[idx].skillGroup = ""; list[idx].skillSub = ""; list[idx].name = ""; }
                if (field === "skillGroup") { list[idx].skillSub = ""; list[idx].name = ""; }
                if (field === "skillSub")   { list[idx].name = ""; }
            }
            await this._update({ "system.confrontation": list });
            return;
        }
        if (timingMatch) {
            const idx = Number(timingMatch[1]);
            const list = foundry.utils.deepClone(ns.timing);
            if (list[idx]) {
                list[idx].value = value;
                if (value === "action")        { list[idx].processName = "blank"; list[idx].timingOther = ""; }
                else if (value === "process")  { list[idx].actionName  = "blank"; list[idx].timingOther = ""; }
                else if (value === "other")    { list[idx].actionName  = "blank"; list[idx].processName = "blank"; }
                else                           { list[idx].actionName  = "blank"; list[idx].processName = "blank"; list[idx].timingOther = ""; }
            }
            await this._update({ "system.timing": list });
            return;
        }
        if (timingSubMatch) {
            const idx = Number(timingSubMatch[1]);
            const list = foundry.utils.deepClone(ns.timing);
            if (list[idx]) list[idx][timingSubMatch[2]] = value;
            await this._update({ "system.timing": list });
            return;
        }

        // ── その他（styleSkillCategory / unique 等） ─────────────────────
        await this._update({ [fieldName]: value });
    }

    // ─── 静的ヘルパー ──────────────────────────────────────────────────────────

    /** system データの配列フィールドを正規化して返す */
    static _normalizeSystem(item) {
        const system = foundry.utils.deepClone(item.system);

        const ensureArray = (val) => {
            if (Array.isArray(val)) return val;
            if (typeof val === "object" && val !== null && Object.keys(val).length > 0) return Object.values(val);
            if (typeof val === "string" && val !== "" && val !== "-") return [{ value: val }];
            return [];
        };

        system.comboSkill = ensureArray(system.comboSkill);
        if (!system.comboSkill.length) system.comboSkill = [{ value: "blank", name: "", isMandatory: false }];

        system.confrontation = ensureArray(system.confrontation);
        if (!system.confrontation.length) system.confrontation = [{ value: "blank", name: "" }];

        system.timing = ensureArray(system.timing);
        if (!system.timing.length) system.timing = [{ value: "blank", actionName: "blank", processName: "blank", timingOther: "" }];

        if (!Array.isArray(system.substituteTarget)) {
            if (typeof system.substituteTarget === "object" && system.substituteTarget !== null) {
                system.substituteTarget = Object.values(system.substituteTarget);
            } else if (typeof system.substituteTarget === "string" && system.substituteTarget !== "") {
                system.substituteTarget = [system.substituteTarget];
            } else {
                system.substituteTarget = [];
            }
        }
        if (!system.substituteTarget.length) system.substituteTarget = [""];

        // 無視する指定技能(2026-12-06): 代用対象と同じく、空でも1行(空の行)を出す
        system.ignoreComboSkills = Array.isArray(system.ignoreComboSkills) ? system.ignoreComboSkills
            : Object.values(system.ignoreComboSkills ?? {});
        if (!system.ignoreComboSkills.length) system.ignoreComboSkills = [""];
        // 適用される効果(2026-12-07): 同じく空でも1行(空の行)を出す
        for (const key of Object.values(GRANT_EFFECT_ROWS)) {
            system[key] = Array.isArray(system[key]) ? system[key] : Object.values(system[key] ?? {});
            if (!system[key].length) system[key] = [""];
        }

        // 指定充足宣言(2026-08-26): 行の配列 {kinds, condition}。空配列のまま(フィラー行なし)
        system.designationStandIn = ensureArray(system.designationStandIn)
            .map(row => ({
                kinds: Array.isArray(row?.kinds) ? row.kinds.filter(Boolean) : [],
                condition: row?.condition || "society",
            }));
        if (!system.designationStandIn.length) {
            system.designationStandIn = [{ kinds: [], condition: "society" }];
        }

        return system;
    }
}
