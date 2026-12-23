/**
 * @fileoverview TnxCheckDialog - 判定コンテキスト表示ダイアログ
 *
 * 判定中にフローティングで表示される小さなダイアログ。
 * 手札の選択は HUD 側で行う（このダイアログにカード表示はない）。
 * 報酬点の選択はカード選択後に別プロンプトで行う（ルール順序に準拠）。
 *
 * 表示内容:
 *   - 判定種別ラベル、技能名
 *   - 使用可能スート記号
 *   - 目標値（設定されている場合）・目標値への修正の内訳
 *   - 判定の種類（正体を看破する判定など。登場・情報収集・購入・攻撃・制御判定では出さない）
 *   - 山札から判定ボタン、切り札ボタン、キャンセルボタン
 *
 * ×ボタンで閉じると判定をキャンセルする。
 */

import { TnxCheckFlow } from '../flow/tnx-check-flow.mjs';
import { getUserFlagData } from '../core/user-flag-schema.mjs';
import { formatSkillName } from '../core/identification.mjs';
import { SELECTABLE_CHECK_KINDS } from '../rules/check-kinds.mjs';

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

export class TnxCheckDialog extends HandlebarsApplicationMixin(ApplicationV2) {

    static DEFAULT_OPTIONS = {
        id:      "tnx-check-dialog",
        classes: ["tokyo-nova", "tnx-check-dialog"],
        window:  { title: "判定", icon: "fas fa-cards", minimizable: false },
        position: { width: 300 },
        actions: {
            drawFromDeck:    TnxCheckDialog._onDrawFromDeck,
            toggleTrumpMode: TnxCheckDialog._onToggleTrumpMode,
            cancel:          TnxCheckDialog._onCancel,
            modDecrement:    TnxCheckDialog._onModStep,
            modIncrement:    TnxCheckDialog._onModStep,
            removeDialogSkill: TnxCheckDialog._onRemoveDialogSkill,
        },
    };

    static PARTS = {
        main: { template: "systems/tokyo-nova-axleration/templates/dialog/check-dialog.hbs" },
    };

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const ctx     = TnxCheckFlow.context;
        if (!ctx) return { ...context, noPending: true };

        const TYPE_LABEL = {
            skillCheck:   "技能判定",
            controlCheck: "制御判定",
            abilityCheck: "能力値判定",
        };
        const SUIT_SYMBOL = { spade: "♠", club: "♣", heart: "♥", diamond: "♦" };
        const SUIT_NAME   = { spade: "スペード（理性）", club: "クラブ（感情）", heart: "ハート（生命）", diamond: "ダイヤ（外界）" };

        // 切り札の有無を確認
        const userFlag  = getUserFlagData(game.user);
        const trumpPile = userFlag.trumpCardPileId ? await fromUuid(userFlag.trumpCardPileId) : null;
        const hasTrump  = (trumpPile?.cards.size ?? 0) > 0;

        const actor = game.actors.get(ctx.actorId);
        const addedIds = ctx.dialogAddedSkillIds ?? [];
        const addedSkillChips = addedIds
            .map(id => actor?.items.get(id))
            .filter(Boolean)
            .map(item => ({ id: item.id, label: formatSkillName(item.name ?? "") }));
        const activeIds = new Set([...(ctx.baseSkillIds ?? ctx.skillIds ?? []), ...addedIds]);
        const skillGroups = ctx.type === "skillCheck" && actor
            ? [
                { label: "一般技能", skills: [...actor.items]
                    .filter(item => item.type === "generalSkill" && !activeIds.has(item.id))
                    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name, "ja"))
                    .map(item => ({ id: item.id, label: formatSkillName(item.name ?? "") })) },
                { label: "スタイル技能", skills: [...actor.items]
                    .filter(item => item.type === "styleSkill" && !activeIds.has(item.id))
                    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name, "ja"))
                    .map(item => ({ id: item.id, label: formatSkillName(item.name ?? "") })) },
            ].filter(group => group.skills.length)
            : [];

        return {
            ...context,
            typeLabel:      TYPE_LABEL[ctx.type] ?? ctx.type,
            skillLabel:     ctx.skillLabel,
            canAddComboSkills: ctx.type === "skillCheck",
            addedSkillChips,
            skillGroups,
            validSuits:     ctx.validSuits.map(s => ({
                key:    s,
                symbol: SUIT_SYMBOL[s] ?? s,
                name:   SUIT_NAME[s]   ?? s,
            })),
            hasTargetValue: (ctx.targetValue !== null && ctx.targetValue !== undefined) || !!ctx.controlAgainstKind,
            // 正体を看破する判定: 目標値は相手の制御値で、カードを出したときに決まる
            targetValue:    ctx.controlAgainstKind && ctx.controlTargetRef
                ? `${ctx.controlTargetRef.name}の制御値（カードを出したときに決まる）` : ctx.targetValue,
            targetValueNote: (ctx.targetValueSources ?? []).filter(r => r.value)
                .map(r => `${r.name} ${r.value > 0 ? "+" : ""}${r.value}`).join("、"),
            // 判定の種類: 入口(登場・情報収集・購入)で決まる判定・攻撃・制御判定では選ばない
            checkKindOptions: ctx.type === "controlCheck" || ctx.attack?.isAttack || ctx.appearance || ctx.infoGathering
                || ctx.purchase || ctx.usageType === "purchase"
                ? null
                : SELECTABLE_CHECK_KINDS.map(k => ({ ...k, selected: ctx.checkKind === k.key })),
            // 看破の判定なのに目標値になる相手がいない: ターゲットの仕方を出す(黙って目標値なしにしない)
            checkKindNote: ctx.checkKind === "identityDetect" && !ctx.controlAgainstKind
                ? "看破する相手を1体ターゲットしてから種類を選ぶと、その相手の制御値が目標値になります" : "",
            hasTrump,
            trumpMode:      TnxCheckFlow.trumpMode,
            // 状況ボーナス/ペナルティの手動入力(全ての判定で入力可能に)。
            // 通常判定=達成値へ加算・制御判定=制御値(成功条件)へ加算。代用判定・再判定の
            // 引き継ぎ値(ctx.manualMod)が初期値に入る
            manualMod:      ctx.manualMod ?? 0,
            declarationLabel: !ctx.isRecheck && ctx.attack?.isAttack
                ? (ctx.attack.category === "mental" ? "説得" : ctx.attack.stunCapable ? "スタン攻撃" : null) : null,
            stunDeclared: ctx.attack?.stunDeclared === true,
            // 武器を使う物理攻撃では「武器を投射して攻撃する」を選べる(条件 attack.thrown。貫威)
            canThrow: !ctx.isRecheck && ctx.attack?.isAttack === true && ctx.attack.category === "physical"
                && (ctx.attack.attackWeaponIds ?? []).length > 0,
            attackThrown: ctx.attack?.attackThrown === true,
            canSelectSuit: ctx.type !== "controlCheck",
            // 射程(用途の射程に、射程を延ばす効果を足したもの。〈念動手〉など)
            rangeInfo: TnxCheckFlow.rangeInfoOf(ctx),
            suitChangePermitted: ctx.suitChangePermitted === true,
            allowSuitChange: ctx.allowSuitChange === true,
            allowNumberChange: ctx.allowNumberChange === true,
            manualModLabel: ctx.type === "controlCheck" ? "制御値への修正（手動）" : "修正値（手動）",
            hint:           TnxCheckFlow.trumpMode
                ? "手札から1枚を選択してください（Jokerとして使います）"
                : "手札からカードを選択してください",
        };
    }

    /** @override 修正値入力の変更を判定コンテキストへ同期する(カードプレイ時に読まれる)。 */
    _onRender(context, options) {
        super._onRender?.(context, options);
        const input = this.element.querySelector('input[name="checkManualMod"]');
        input?.addEventListener("change", () => {
            TnxCheckFlow.setManualMod(Number(input.value) || 0);
        });
        const skillAdd = this.element.querySelector('[data-dialog-skill-add]');
        const declaration = this.element.querySelector('[name="stunDeclared"]');
        declaration?.addEventListener("change", () => {
            if (TnxCheckFlow.context?.attack) TnxCheckFlow.context.attack.stunDeclared = declaration.checked;
        });
        const thrown = this.element.querySelector('[name="attackThrown"]');
        thrown?.addEventListener("change", () => {
            if (TnxCheckFlow.context?.attack) TnxCheckFlow.context.attack.attackThrown = thrown.checked;
        });
        const suitToggle = this.element.querySelector('[name="allowSuitChange"]');
        suitToggle?.addEventListener("change", () => TnxCheckFlow.setAllowSuitChange(suitToggle.checked));
        const numberToggle = this.element.querySelector('[name="allowNumberChange"]');
        numberToggle?.addEventListener("change", () => TnxCheckFlow.setAllowNumberChange(numberToggle.checked));
        const kindSelect = this.element.querySelector('[name="checkKind"]');
        kindSelect?.addEventListener("change", () => {
            // 正体を看破する判定は、ターゲットした相手の制御値を目標値にする
            const targets = [...(game.user?.targets ?? [])].map(t => ({ uuid: t.actor?.uuid, name: t.actor?.name ?? t.name }))
                .filter(t => t.uuid);
            TnxCheckFlow.setCheckKind(kindSelect.value, targets);
            this.render();
        });
        skillAdd?.addEventListener("change", async () => {
            const skillId = skillAdd.value;
            skillAdd.value = "";
            if (skillId) await TnxCheckFlow.addDialogSkill(skillId);
        });

    }

    // ×ボタンで閉じたら判定をキャンセルする
    async _onClose(options) {
        await super._onClose(options);
        TnxCheckFlow.cancel();
    }

    // ─── アクションハンドラ ────────────────────────────────────────────────────

    static async _onDrawFromDeck(event) {
        event.preventDefault();
        await TnxCheckFlow.executeFromDeck();
    }

    static async _onToggleTrumpMode(event) {
        event.preventDefault();
        TnxCheckFlow.toggleTrumpMode();
    }

    static async _onCancel(event) {
        event.preventDefault();
        TnxCheckFlow.cancel();
    }

    /** 修正値スピナーの ± ボタン。step 後にコンテキストへ同期する。 */
    static _onModStep(event, target) {
        event.preventDefault();
        const input = target.closest(".number-input-spinner")?.querySelector('input[name="checkManualMod"]');
        if (!input) return;
        if (target.dataset.action === "modIncrement") input.stepUp();
        else input.stepDown();
        TnxCheckFlow.setManualMod(Number(input.value) || 0);
    }

    static async _onRemoveDialogSkill(event, target) {
        event.preventDefault();
        await TnxCheckFlow.removeDialogSkill(target.dataset.skillId);
    }
}
