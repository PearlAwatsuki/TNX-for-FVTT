import { TokyoNovaItemSheet } from "./tnx-item-sheet.mjs";
import { TnxSkillUtils } from "../core/tnx-skill-utils.mjs";
import {
    ONOMASTIC_TYPES, SOCIETY_CLASSES, onomasticTypeOf, composeOnomasticName, stripSkillCategory,
} from "../dictionary/skill-dictionary.mjs";
import { buildCategoryKeyGroups } from "../data/item/outfit-categories.mjs";
import { hiddenGeneralSkillFields } from "../rules/skill-hidden-fields.mjs";

export class TokyoNovaGeneralSkillSheet extends TokyoNovaItemSheet {

    static DEFAULT_OPTIONS = {
        classes: ["tokyo-nova", "sheet", "item", "skill"],
        position: { width: 600, height: 650 },
        actions: {
            increment: TokyoNovaGeneralSkillSheet._onIncrementInitialLevels,
            decrement: TokyoNovaGeneralSkillSheet._onDecrementInitialLevels,
        },
    };

    static PARTS = {
        main: { template: "systems/tokyo-nova-axleration/templates/item/general-skill-sheet.hbs", scrollable: [".sheet-body", ".tab[data-tab='description']", ".tab[data-tab='setting']", ".tab[data-tab='usage']", ".tab[data-tab='effects']"] },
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
        foundry.utils.mergeObject(context.options, TnxSkillUtils.getSkillOptions());
        const system = foundry.utils.deepClone(this.item.system);
        context.system = system;
        // 固有名詞技能の区分・社会下位区分(2026-08-26 裁定)。区分はフィールド優先・プレフィックス導出
        context.options.onomasticType = { "": "-", ...ONOMASTIC_TYPES };
        context.options.societyClass  = { "": "-", ...SOCIETY_CLASSES };
        const onomType = onomasticTypeOf(system);
        const typeLabel = ONOMASTIC_TYPES[onomType] ?? "";
        const initialEligible = onomType === "society" || onomType === "contact";
        const ownInitialLevels = Math.max(0, Number(system.onomasticSkill?.initialLevels)
            || (system.onomasticSkill?.isInitial ? 1 : 0));
        context.onomastic = {
            active: system.generalSkillCategory !== "initialSkill" && !!typeLabel,
            type: onomType,
            isSociety: onomType === "society",
            isCraft: onomType === "craft",
            initialEligible,
            initialLevels: ownInitialLevels,
            prefix: typeLabel ? `${typeLabel}：` : "",
            // 名前欄には固有名詞部分だけを出す(保存形はフル名のまま)。現在のプレフィックスで
            // 始まらない旧い名前はそのまま出し、次にこの欄を編集したときだけ正規形へ合成される
            suffix: typeLabel ? stripSkillCategory(this.item.name ?? "", typeLabel) : (this.item.name ?? ""),
        };
        // 製作技能の対応分類(フェーズ16-1): 大分類 optgroup＋（大分類全体）＋小分類の単一セレクト。
        // サービスとその配下は選択肢に存在しない(buildCategoryKeyGroups の既定)。
        if (context.onomastic.isCraft) {
            const current = system.craftCategory ?? "";
            context.craftCategoryGroups = buildCategoryKeyGroups().map((g) => ({
                label: g.label,
                minors: g.minors.map((o) => ({ ...o, selected: o.value === current })),
            }));
        }
        const initialSuit = system.initialSkill?.initialSuit || "";
        context.TNX = {
            SUITS: {
                spade:   { label: "スペード", disabled: initialSuit === "spade" },
                club:    { label: "クラブ",   disabled: initialSuit === "club" },
                heart:   { label: "ハート",   disabled: initialSuit === "heart" },
                diamond: { label: "ダイヤ",   disabled: initialSuit === "diamond" },
            },
        };
        return context;
    }

    /** @override */
    _onRender(context, options) {
        super._onRender(context, options);
        if (!context.editable) return;

        // スートチェックボックス: auto-submit に任せつつ level も更新
        for (const input of this.element.querySelectorAll('.suit-selection input[type="checkbox"]')) {
            input.addEventListener("change", (event) => {
                TnxSkillUtils.onSuitChange(event, this);
            });
        }

        // 固有名詞のアイテム名: プレフィックス(区分ラベル)＋固有名詞で合成して保存する(2026-08-26)。
        // 入力欄は name 属性を持たない(フォーム自動送信で固有名詞部分が素の名前として保存される
        // のを防ぐ)ため、ここで合成して明示 update する。空にされたら表示を戻すだけ(名前は消さない)
        this.element.querySelector("[data-onomastic-name]")?.addEventListener("change", (event) => {
            event.stopPropagation();
            const suffix = String(event.currentTarget.value ?? "").trim();
            if (!suffix) return void this.render();
            const composed = composeOnomasticName(onomasticTypeOf(this.item.system), suffix);
            this._update({ name: composed || suffix });
        });

        // 初期取得レベル: 0以上の整数。旧 isInitial は互換印として同期する。
        const isInitialInput = this.element.querySelector('input[name="system.onomasticSkill.initialLevels"]');
        if (isInitialInput) {
            isInitialInput.addEventListener("change", (event) => {
                event.stopPropagation();
                this._onInitialSkillChange(event);
            });
        }

        // セレクト: combined update のため stop propagation
        for (const select of this.element.querySelectorAll("select")) {
            select.addEventListener("change", (event) => {
                event.stopPropagation();
                this._onSelectChange(event);
            });
        }
    }

    /** @override 非表示になる項目の表(行動＋一般技能固有。rules/skill-hidden-fields.mjs) */
    _hiddenFields(system) {
        return hiddenGeneralSkillFields(system, { onomasticType: onomasticTypeOf(system) });
    }

    async _onSelectChange(event) {
        const select = event.currentTarget;
        const fieldName = select.name;
        const value = select.value;
        const updateData = { [fieldName]: value };

        // 攻撃の対象条件: 種類を変えたら、前の種類の指定(スタイル/組織)と有効・無効を戻す
        if (fieldName === "system.damageBonusSelfCondition.kind") {
            updateData["system.damageBonusSelfCondition.key"] = "";
            updateData["system.damageBonusSelfCondition.mode"] = "exclude";
        }

        if (fieldName === "system.initialSkill.initialSuit") {
            const validSuits = ["spade", "club", "heart", "diamond"];
            const oldSuit = this.item.system.initialSkill?.initialSuit;

            if (oldSuit && validSuits.includes(oldSuit) && oldSuit !== value) {
                updateData[`system.suits.${oldSuit}`] = false;
            }
            if (validSuits.includes(value)) {
                updateData[`system.suits.${value}`] = true;
            }

            let newLevel = 0;
            const currentSuits = this.item.system.suits;
            for (const suit of validSuits) {
                let isActive = currentSuits[suit];
                const updateKey = `system.suits.${suit}`;
                if (updateKey in updateData) isActive = updateData[updateKey];
                if (isActive) newLevel++;
            }
            updateData["system.level"] = newLevel;
        }

        if (fieldName === "system.onomasticType") {
            // 区分の切り替え(2026-08-26): ①識別キーが空ならプレフィックスをプレフィル
            // ②固有名詞だけで新規作成した場合も、区分とフル名を同時に保存する。
            if (value && !this.item.system.identificationKey) {
                updateData["system.identificationKey"] = `${value}_`;
            }
            if (value !== "society") updateData["system.societyClass"] = "";
            if (value !== "craft") updateData["system.craftCategory"] = "";
            const oldType = onomasticTypeOf(this.item.system);
            const oldLabel = ONOMASTIC_TYPES[oldType] ?? "";
            const name = this.item.name ?? "";
            const newLabel = ONOMASTIC_TYPES[value] ?? "";
            let suffix = oldLabel ? stripSkillCategory(name, oldLabel) : name;
            if (newLabel) suffix = stripSkillCategory(suffix, newLabel);
            const composed = composeOnomasticName(value, suffix);
            if (composed && composed !== name) updateData.name = composed;
        }

        if (fieldName === "system.generalSkillCategory") {
            if (value !== "initialSkill") {
                updateData["system.initialSkill.initialSuit"] = "";
                const oldInitialSuit = this.item.system.initialSkill?.initialSuit;
                const validSuits = ["spade", "club", "heart", "diamond"];
                if (oldInitialSuit && validSuits.includes(oldInitialSuit)) {
                    updateData[`system.suits.${oldInitialSuit}`] = false;
                    let newLevel = 0;
                    const currentSuits = this.item.system.suits;
                    for (const suit of validSuits) {
                        let isActive = currentSuits[suit];
                        if (suit === oldInitialSuit) isActive = false;
                        if (isActive) newLevel++;
                    }
                    updateData["system.level"] = newLevel;
                }
            } else {
                if (this.item.system.onomasticSkill?.isInitial) {
                    updateData["system.onomasticSkill.isInitial"] = false;
                    updateData["system.onomasticSkill.initialLevels"] = 0;
                    updateData["system.level"] = 0;
                }
            }
        }

        await this._update(updateData);
    }

    async _onInitialSkillChange(event) {
        await this._setInitialLevels(event.currentTarget.value);
    }

    /** 初期取得レベルを保存し、旧 isInitial と技能レベルを同期する。 */
    async _setInitialLevels(value) {
        const initialLevels = Math.max(0, Math.trunc(Number(value) || 0));
        const updateData = {
            "system.onomasticSkill.initialLevels": initialLevels,
            "system.onomasticSkill.isInitial": initialLevels > 0,
        };
        if (initialLevels > Number(this.item.system.level ?? 0)) updateData["system.level"] = initialLevels;
        await this._update(updateData);
    }

    static async _onIncrementInitialLevels(_event, _target) {
        const current = Number(this.item.system.onomasticSkill?.initialLevels)
            || (this.item.system.onomasticSkill?.isInitial ? 1 : 0);
        await this._setInitialLevels(current + 1);
    }

    static async _onDecrementInitialLevels(_event, _target) {
        const current = Number(this.item.system.onomasticSkill?.initialLevels)
            || (this.item.system.onomasticSkill?.isInitial ? 1 : 0);
        await this._setInitialLevels(current - 1);
    }
}
