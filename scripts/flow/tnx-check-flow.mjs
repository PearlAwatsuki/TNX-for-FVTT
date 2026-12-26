/**
 * @fileoverview TnxCheckFlow - 判定フローの状態管理と実行ロジック
 *
 * HUD 中心フロー:
 *   1. open(context) → ダイアログを開き、HUD を pending 状態に
 *   2. プレイヤーが HUD の有効スートカードをクリック
 *   3. executeFromHand(cardId) → 判定計算 → チャット投稿
 *
 * 特殊ケース:
 *   - A(numericValue=1): 11 か 21固定かをダイアログで選択
 *   - Joker(suit="joker"): スートと値を宣言
 *   - 切り札モード: 任意の手札1枚をJokerとして使い、切り札を消費
 *   - 山札から判定: デッキから1枚引いて制御判定 or 通常判定
 *
 * ルール正本: llm-wiki/01_Wiki/Game_Rules/Check_Rules.md
 */

import { resolveReactionQualification, effectsAllowUnopposable, reactionRowsFor, confrontationWithEffects } from "../rules/reaction-qualification.mjs";
import { vehicleActionBlockReason, operateSkillKeysOf, operateStandIns } from "../rules/action-qualifications.mjs";
import { weaponUnavailableReason, usageWeaponSettingsInput, usageWeaponItems, usesVehicleAsWeapon, attackWeaponRecord, NO_VEHICLE_REASON } from "../rules/attack-weapons.mjs";
import { isFleshParry } from "../rules/parry-weapons.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { prepareCheckContext } from "./check-preparation.mjs";
import { syncUsageSkills, resolveUsageSettings, deriveUsageSettings, planComboRows } from "../rules/usage-skill-sync.mjs";
import { usageResolutionOptions, findUsageById } from "../core/usage-derivation.mjs";
import { timingConflict, timingConflictMessage, comboRefusal } from "../rules/usage-parameters.mjs";
import { isReactionType } from "../rules/usage-types.mjs";
import { effectiveUsageTiming } from "../data/item/modification-params.mjs";
import { resolveUsageTargetValue } from "../rules/usage-target-value.mjs";
import { forcedDeletion } from "../core/forced-deletion.mjs";
import { ghostCanInteract, preparedVehicle, targetsIncludeVehicleCrew } from "../session/vehicle-state.mjs";
import { getCardCheckValue, calcSkillCheck, calcControlCheck, normalizeSuit, ALL_SUITS, SUIT_TO_ABILITY, getComboSuits } from '../rules/tnx-check-engine.mjs';
import { recheckBlockReason, damageRolledForCheck } from "./recheck-eligibility.mjs";
import { availableBounty, checkAllowsBounty, spendBounty } from "./bounty-spending.mjs";
import { gatherUsesFreeKeys, gatherCheckBonusSources, gatherBountyCheckBonusSources, gatherOpposingControlSources, attackRecordContext, againstContext, collectActorEffectBuffs, gatherExtraValidSuits, actorCardValueOverride, skillStyleKeys, weaponUseBlockNames, conditionTextMet, gatherCheckTargetValueSources, gatherControlAgainstSources, targetStateFacts, gatherReactionAgainstSources, gatherIgnoredCheckMods, ignoredCheckModNote, effectFromStyleSkill, checkEffectBuffs } from '../data/item/helpers.mjs';
import { overrideBuffs, overrideRowsOf } from '../rules/formula-overrides.mjs';
import { CHECK_KINDS, checkKindOf, controlTargetForKind, adjustedControlValue } from '../rules/check-kinds.mjs';
import { actorCanChangeSuit } from '../rules/suit-change.mjs';
import { evaluateBonusRows, evaluateSelfBonus, createEffectBonusEvaluator } from '../rules/tnx-formula.mjs';
import { canonicalFormulaReference, selectFormulaContributions } from '../rules/formula-duplicates.mjs';
import { getEffectiveConditions, gatherConditionCheckSources, getCheckBlock, gatherSkillUseWarnings, computeJammingPenalty, preparedOutfitDescriptors, moveActionBlockedBy, conditionDisplayName, CONDITION_KINDS } from '../rules/conditions.mjs';
import { skillUseBlocks } from '../rules/skill-use-blocks.mjs';
import { controlAutoSuccessSources, controlAutoFailSources } from '../rules/control-auto-success.mjs';
import { usageRangeBonusesOf, shiftUsageRange, usageRangeText, weaponUsageRange } from '../rules/usage-range.mjs';
import { TnxActionHandler } from '../cards/tnx-action-handler.mjs';
import { TnxSocketHandler } from '../core/tnx-socket-handler.mjs';
import { getUserFlagData } from '../core/user-flag-schema.mjs';
import { applyConsumptionPlan, deriveConsumeTargets, resolveConsumeRowsForActor, promptConsumption, consumedAmountsOf,
    afterConsumptionApplies, consumeAfterResolution } from './usage-consumption.mjs';
import { formatSkillName } from '../core/identification.mjs';
import { buildCheckCardContext } from '../chat/check-card-context.mjs';
import { updateCheckResultContent } from "../chat/update-check-result.mjs";
import { appearanceCardInfo } from '../rules/appearance.mjs';
import { purchaseCardInfo } from '../rules/purchase.mjs';
import { isMajorActionTiming } from '../rules/combat-turn-order.mjs';
import { TnxCombat } from '../combat/tnx-combat.mjs';
import { loadSkillClassByKey } from "../dictionary/skill-dictionary.mjs";
import { postMovementCard, buildMovementCardContent } from "./vehicle-move.mjs";
import { resolveOpenReactions, checkReactionOutcome, CHECK_REACTION_FAILURE } from "../rules/reaction.mjs";
import { resolveOpposed, resolveNoReaction } from "../rules/attack-flow.mjs";
import { evaluateOpposingMods, opposingDodgeSources, reactionOriginUuid } from "../rules/opposing-mods.mjs";
import { controlTargetValue } from "../rules/control-target.mjs";
import { movementStagesFromAchievement } from "../rules/vehicle-move.mjs";
import { isOpposedConfrontation } from "../rules/confrontation.mjs";
import { AmountInputDialog, noticeDialog } from "../ui/tnx-dialog.mjs";
import { CONTINUATIONS } from "./check-continuations.mjs";
import { captureNextCheckEffects, matchNextCheckEffects, checkCriteria, resolveNextCheckEntry } from "../rules/next-check-expiry.mjs";
import { suitReplayBlockReason, replayCardCheckValue, restoreExpiredEffects } from "./suit-replay.mjs";
import { expireNextCheckEffects, expireResolvedAttackEffects } from "../core/next-check-expiry.mjs";
import { ensureUseChoices, consumeChosenItemsOnUse } from "./item-choices-flow.mjs";
import { attackContextOf } from "./once-process.mjs";
import { damageModifyBlockReason, damageModifyOf } from "../rules/damage-skill-use-logic.mjs";

/**
 * @typedef {object} CheckContext
 * @property {"skillCheck"|"controlCheck"|"abilityCheck"} type - 判定種別
 * @property {string}        actorId          - 判定を行うキャスト Actor ID
 * @property {string[]}      skillIds         - 使用技能 Item ID（能力値判定は空）
 * @property {string}        skillLabel       - 表示用技能名 "〈電脳〉+〈ハッキング〉" 等
 * @property {string[]}      validSuits       - 使用可能スート ["spade","heart"] 等
 * @property {number|null}   targetValue      - 目標値（未決定は null）
 * @property {{uuid:string,name:string}|null} [controlTargetRef] - 目標値になる制御値を持つ対象
 * @property {string|null}   requestMessageId - RL 要求 ChatMessage ID（自発判定は null）
 */

const SUIT_LABELS = Object.freeze({
    spade:   "♠ スペード（理性）",
    club:    "♣ クラブ（感情）",
    heart:   "♥ ハート（生命）",
    diamond: "♦ ダイヤ（外界）",
});

export class TnxCheckFlow {

    /** 完了継続の表(実体は check-continuations.mjs)。外部は TnxCheckFlow 経由でも参照する。 */
    static CONTINUATIONS = CONTINUATIONS;

    /** @type {CheckContext|null} */
    static _context = null;

    /** 切り札モード: 任意の手札を Joker として扱う */
    static _trumpMode = false;

    /** ダイアログクラスの参照（tnx.mjs で注入） */
    static dialogClass = null;

    static get isPending()  { return TnxCheckFlow._context !== null; }
    static get context()    { return TnxCheckFlow._context; }
    static get trumpMode()  { return TnxCheckFlow._trumpMode; }

    // ─── 公開 API ──────────────────────────────────────────────────────────────

    /**
     * 判定コンテキストを設定してダイアログを開く。
     * @param {CheckContext} context
     */
    static async open(context) {
        // 判定起動時点のブロック(警告のダイアログを出して開かない): 負傷の技能使用不可・重圧の能力値判定。
        const blockReason = TnxCheckFlow._activationBlockReason(context);
        if (blockReason) { await TnxCheckFlow.noticeBlocked(blockReason); return; }

        TnxCheckFlow.cancel();
        context = await prepareCheckContext(context);
        if (!context) return;
        const actor = game.actors.get(context.actorId);
        context.usageAllowsSuitChange ??= context.allowSuitChange === true;
        context.suitChangePermitted = TnxCheckFlow._suitChangePermittedFor(context, actor, context.usageAllowsSuitChange);
        context.allowSuitChange = context.suitChangePermitted && (!context.isRecheck || context.allowSuitChange === true);
        TnxCheckFlow._refreshUsageModifiers(context, actor);
        TnxCheckFlow._context   = foundry.utils.deepClone(context);
        TnxCheckFlow._context.baseSkillIds = [...(TnxCheckFlow._context.skillIds ?? [])];
        TnxCheckFlow._context.dialogAddedSkillIds = [];
        TnxCheckFlow._context.baseConsumeUses = [...(context.consumeUses ?? [])];
        TnxCheckFlow._context.dialogSkillConsumption = {};
        TnxCheckFlow._context.nextCheckCandidates = captureNextCheckEffects(game.actors.get(context.actorId));
        // 攻撃・リアクションでない判定の対象: 判定を開いたときにターゲットしていたキャラクター
        // (条件 target.*。法具眼「アヤカシを対象にした〈知覚〉判定」)
        if (!TnxCheckFlow._context.attack?.isAttack && !TnxCheckFlow._context.reaction) {
            TnxCheckFlow._context.checkTargetUuids ??= [...(game.user?.targets ?? [])].map(t => t.actor?.uuid).filter(Boolean);
        }
        TnxCheckFlow._trumpMode = false;
        // 判定の種類(判定ダイアログで選ぶ)を変えたときに戻す元: 目標値と、目標値になる制御値を持つ対象
        TnxCheckFlow._context.baseTargetValue = TnxCheckFlow._context.targetValue ?? null;
        TnxCheckFlow._context.baseControlTargetRef = TnxCheckFlow._context.controlTargetRef ?? null;
        // 判定の目標値への修正(system.check.targetValue。大盛り・特盛り)。再判定は元の判定で足し済み
        // 判定の種類を最初から持つ判定(判定要求で RL が選んだもの)は、目標値が無ければ種類から決める
        // (正体・変装を看破する判定＝ターゲットした相手の制御値)
        if (!TnxCheckFlow._context.isRecheck) {
            if (CHECK_KINDS[TnxCheckFlow._context.checkKind] && TnxCheckFlow._context.baseTargetValue === null) {
                TnxCheckFlow.setCheckKind(TnxCheckFlow._context.checkKind,
                    [...(game.user?.targets ?? [])].map(t => ({ uuid: t.actor?.uuid, name: t.name })));
            } else TnxCheckFlow._applyTargetValueMods(TnxCheckFlow._context, actor);
        }

        // 社会下位区分の解決: check.society.<区分> の照合用。キャストのコピーが古く
        // societyClass を持たない場合に備え、辞典(+ワールド直下)の生きた値を起動時に ctx へ載せる
        // (_computeCheckBonus は同期のためここで先に解決する。コピー自身の値が優先=criteria 側)
        if (TnxCheckFlow._context.skillIds?.length) {
            const classByKey = await loadSkillClassByKey();
            const skillActor = game.actors.get(TnxCheckFlow._context.actorId);
            TnxCheckFlow._context.societyClassByKey = Object.fromEntries(
                TnxCheckFlow._context.skillIds
                    .map(id => skillActor?.items.get(id)?.system?.identificationKey)
                    .filter(Boolean)
                    .map(k => [k, classByKey.get(k)?.societyClass ?? ""]));
        }

        // 制御判定に自動成功する効果(ブラックシープ・スタミナシード・ハードパッション・ギガントバトル)と、自動的に失敗する
        // 効果(クロックアッパー・〈乱気〉): 知らせてから、カードを使わずに結果を出す(判定のダイアログは開かない)
        if (TnxCheckFlow._context.type === "controlCheck" && !TnxCheckFlow._context.isRecheck) {
            const auto = TnxCheckFlow._controlAutoResult(actor, TnxCheckFlow._context);
            if (auto) return TnxCheckFlow._executeAutoResult(TnxCheckFlow._context, actor, auto);
        }
        // 固定の達成値の攻撃(銃座「攻撃の達成値は12」): カードを出さず、判定のダイアログも開かずに攻撃のカードを出す
        if (Number.isFinite(TnxCheckFlow._context.fixedAchievement) && !TnxCheckFlow._context.isRecheck) {
            return TnxCheckFlow._executeFixedAchievement(TnxCheckFlow._context, actor);
        }
        // 直前の判定のカードのスートを変える(フォーリングスター): カードを出さず、判定のダイアログも開かずに出し直す
        if (TnxCheckFlow._context.suitReplay) return TnxCheckFlow._executeSuitReplay(TnxCheckFlow._context);

        if (TnxCheckFlow.dialogClass) {
            await new TnxCheckFlow.dialogClass().render(true);
        }
        game.tnx.hud?.render(false);
    }

    /**
     * 判定の起動をブロックすべき理由(警告文)を返す。無ければ null。
     * - 技能使用不可(負傷 skillBlock): 参加技能(組み合わせ含む)に該当があれば起動不可。技能の識別は
     *   名前でなく識別キーで行い、選択型(社会/コネ)は付与時に確定した targetSkill を用いる。
     * - 能力値判定 × 重圧: 対象能力値の能力値判定は起動不可(制御判定は可)。技能判定の重圧は
     *   使うスート=能力値がカードで決まるためカードプレイ時(_execute)で判定する。
     * @param {CheckContext} context
     * @returns {?string}
     */
    static _activationBlockReason(context) {
        const actor = game.actors.get(context?.actorId);
        if (!actor) return null;
        if (!context.appearance && !context.infoGathering && !ghostCanInteract(actor)) {
            return "ゴーストが判定するにはドローンで登場してください。";
        }
        // 組み合わせられない技能と、組み合わせの条件「全技能のタイミングが同じ」。判定ダイアログで技能を足すときもここを通る
        const skills = (context.skillIds ?? []).map(id => actor.items.get(id)).filter(Boolean);
        const refused = comboRefusal(skills);
        if (refused) return refused;
        const conflict = timingConflict(skills, { reaction: !!context.reaction || isReactionType(context.usageType) });
        if (conflict) return timingConflictMessage(conflict);
        if (context.usageSettingsInput?.settingsVersion === 1) {
            const parent = actor.items.get(context.sourceItemId);
            if (parent) {
                const input = { ...context.usageSettingsInput, skillRefs: (context.skillIds ?? []).map(itemId => ({ itemId })) };
                const resolution = resolveUsageSettings(input, parent, id => actor.items.get(id),
                    usageWeaponSettingsInput(actor, input, parent));
                const error = resolution.diagnostics.find(d => d.error);
                if (error) return error.message;
                if ((resolution.effective.requiresVehicle || usesVehicleAsWeapon(actor, input, parent))
                    && !preparedVehicle(actor, resolution.effective.vehicleRef?.itemId || "")) return NO_VEHICLE_REASON;
            }
        }
        // ダメージのカードから使う判定: ［ダメージ軽減技能］を使えないダメージ
        const damage = TnxCheckFlow._damageRecordOf(context);
        const reductionReason = damage && damageModifyBlockReason(damage, actor, skills, context.damageModify.rows, attackContextOf(damage));
        if (reductionReason) return reductionReason;
        return TnxCheckFlow._conditionBlockReason(context, actor, { skillsCanChange: true });
    }

    /**
     * 移動・離脱を、参加した技能と今のヴィークルで行えない理由。行えれば null。一般技能の「ヴィークル準備時」の印で行える技能が
     * 切り替わる。判定の画面で技能をまだ足せるとき(skillsCanChange)は、足せば行えるようになる技能を持っていれば止めない
     * (〈マルチドライバー〉。足さずにカードを出したら、そこで止める)
     */
    static _vehicleBlockReason(context, actor, skillsCanChange) {
        if (!["move", "escape"].includes(context?.usageType)) return null;
        const vehicle = preparedVehicle(actor);
        const state = { prepared: !!vehicle, operateSkillKeys: operateSkillKeysOf(vehicle) };
        const skills = (context.skillIds ?? []).map(id => actor.items.get(id)).filter(Boolean);
        const reason = vehicleActionBlockReason(context.usageType, skills, state);
        const standIns = reason ? operateStandIns([...actor.items], state).filter(s => !vehicleActionBlockReason(context.usageType, [...skills, s], state)) : [];
        if (!standIns.length) return reason;
        return skillsCanChange ? null : `${reason}${standIns.map(s => formatSkillName(s.name)).join("か")}を組み合わせると行えます。`;
    }

    /**
     * 使えない理由を警告のダイアログで知らせる(閉じるだけ)。灰色にするだけ・通知だけで黙って止めない。
     * @param {string} reason _activationBlockReason・_conditionBlockReason の文
     */
    static async noticeBlocked(reason) {
        await noticeDialog({ title: "使用できません", content: `<p>${foundry.utils.escapeHTML(reason)}</p>` });
    }

    /** ダメージのカードから使う判定なら、そのカードの記録。それ以外は null */
    static _damageRecordOf(ctx) {
        return ctx?.damageModify ? game.messages?.get?.(ctx.damageModify.messageId)?.getFlag?.(SYSTEM_ID, "damageRoll") ?? null : null;
    }

    /**
     * 使えない状態・条件による理由(警告文)。無ければ null。
     * @param {CheckContext} context
     * @param {Actor} actor
     * @param {{skillsCanChange?:boolean}} [options] skillsCanChange=判定の画面で技能をまだ足せるとき。組み合わせた技能を条件にした
     *   武器(天魔刀)・技能(〈帝王の庭〉と組み合わせる〈天災〉)と、足せば動かせるヴィークル(〈マルチドライバー〉)は、カードを出すときに見る
     * @returns {?string}
     */
    static _conditionBlockReason(context, actor, { skillsCanChange = false } = {}) {
        if (!actor) return null;
        const vehicleReason = TnxCheckFlow._vehicleBlockReason(context, actor, skillsCanChange);
        if (vehicleReason) return vehicleReason;
        const conds = TnxCheckFlow._gatherConditions(actor, context);
        // ムーブアクションを止めるBS(狼狽)
        const moveBy = moveActionBlockedBy(conds, context?.usageTiming);
        if (moveBy) return `「${moveBy}」により、ムーブアクションは行えません。`;
        if (context?.skillIds?.length) {
            const skillKeys = context.skillIds
                .map(id => actor.items.get(id)?.system?.identificationKey)
                .filter(Boolean);
            // 効果に持たせた使用不可と、技能の効果の「この条件のとき使えない」(〈八卦〉〈信念の剣〉)
            const warns = gatherSkillUseWarnings(conds, skillKeys, skillUseBlocks(actor, { skillKeys, skillsCanChange }));
            if (warns.length) return `「${warns.join("」「")}」により、使おうとした技能は使用できません。`;
        }
        // 武器の効果の「この条件のとき使えない」(タイガーハウル・天魔刀)。攻撃の武器と受けの武器
        const weaponIds = context?.attack?.attackWeaponIds
            ?? (context?.reaction?.parryWeapons ?? []).filter(w => !w.unarmed).map(w => w.itemId);
        const weaponWarns = weaponIds.length ? weaponUseBlockNames(actor, weaponIds, { ...TnxCheckFlow._checkContext(actor, context), weaponIds }, { skillsCanChange }) : [];
        if (weaponWarns.length) return `「${weaponWarns.join("」「")}」により、使おうとした武器は使用できません。`;
        if (context?.type === "abilityCheck") {
            const block = getCheckBlock(conds, { upward: true, ability: SUIT_TO_ABILITY[context.validSuits?.[0]] });
            if (block.blocked) return `「${block.by}」により、その能力値を使う判定はできません。`;
        }
        return null;
    }

    /** 判定ダイアログで一時的に組み合わせる技能を追加する。用途データは更新しない。 */
    static async addDialogSkill(skillId) {
        const ctx = TnxCheckFlow._context;
        if (!ctx || ctx.type !== "skillCheck" || !skillId) return false;
        const actor = game.actors.get(ctx.actorId);
        const skill = actor?.items.get(skillId);
        if (!skill || !["generalSkill", "styleSkill"].includes(skill.type)) return false;

        const baseIds = [...(ctx.baseSkillIds ?? ctx.skillIds ?? [])];
        const addedIds = [...(ctx.dialogAddedSkillIds ?? [])];
        if (baseIds.includes(skillId) || addedIds.includes(skillId)) return false;

        const candidateIds = [...baseIds, ...addedIds, skillId];
        const candidateSystems = candidateIds.map(id => actor.items.get(id)?.system).filter(Boolean);
        const validSuits = getComboSuits(candidateSystems);
        if (!validSuits.length) {
            ui.notifications.warn("この技能を組み合わせると、使用可能なスートがなくなります。");
            return false;
        }

        const candidate = { ...ctx, skillIds: candidateIds, validSuits,
            ...Object.fromEntries(["attack", "reaction", "covering", "damageModify"].filter(key => ctx[key]).map(key => [key, { ...ctx[key] }])) };
        TnxCheckFlow._refreshUsageModifiers(candidate, actor); // 足す技能の修正の式(上書きを含む)も入れてから確かめる
        const blockReason = TnxCheckFlow._activationBlockReason(candidate);
        if (blockReason) {
            await TnxCheckFlow.noticeBlocked(blockReason);
            return false;
        }

        // 組み合わせた技能の「使うときに選ぶ」欄(全弾集中「判定を行なう時に…搭載兵器をひとつ選択」)。やめたら組み合わせない
        if (!(await ensureUseChoices(skill)) || TnxCheckFlow._context !== ctx) return false;

        const rows = resolveConsumeRowsForActor(actor, skill, deriveConsumeTargets(skill.id, [skill]),
            { checkContext: TnxCheckFlow._checkContext(actor, candidate) }) // 足した技能も含めて「消費しない」を見る(〈霞斬りⅡ〉)
            .filter(row => !(ctx.baseConsumeUses ?? []).some(p => p.actorId === (row.targetActorId ?? actor.id)
                && p.itemId === row.itemId && p.kind === row.kind && p.amount >= row.amount));
        const plan = rows.length ? await promptConsumption(actor, rows, { name: skill.name }) : [];
        if (plan === null || TnxCheckFlow._context !== ctx) return false;
        // 判定で、選んだアウトフィットを得る技能(〈サバイバルサーチ〉)。ここで足しても、得るものを選ぶ画面は出ない
        if (String(skill.system.acquisitionFilter ?? "").trim() && !ctx.purchase) {
            ui.notifications.info(`アウトフィットを選んで得るときは、${formatSkillName(skill.name)}の用途から始めてください。`);
        }
        (ctx.dialogSkillConsumption ??= {})[skillId] = plan;
        ctx.dialogAddedSkillIds = [...addedIds, skillId];
        await TnxCheckFlow._rebuildDialogSkillContext();
        TnxCheckFlow._refreshDialog();
        game.tnx.hud?.render(false);
        return true;
    }

    /** 判定ダイアログで追加した技能だけを削除する。開始時点の参加技能は変更しない。 */
    static async removeDialogSkill(skillId) {
        const ctx = TnxCheckFlow._context;
        if (!ctx || !(ctx.dialogAddedSkillIds ?? []).includes(skillId)) return false;
        ctx.dialogAddedSkillIds = ctx.dialogAddedSkillIds.filter(id => id !== skillId);
        if (ctx.dialogSkillConsumption) delete ctx.dialogSkillConsumption[skillId];
        await TnxCheckFlow._rebuildDialogSkillContext();
        TnxCheckFlow._refreshDialog();
        game.tnx.hud?.render(false);
        return true;
    }

    /**
     * この判定の使用武器。攻撃の武器は、攻撃を始めたときに決まる(再判定でも元の攻撃の武器のまま)。判定の画面で足した技能で
     * ヴィークルを武器にする攻撃(〈ライドファイト〉)になったら、ヴィークルの攻撃力などに入れ替え、外したら始めたときの武器に戻す。
     */
    static _usageWeaponsOf(ctx, actor, input, parent) {
        const attack = ctx.attack;
        if (!attack?.isAttack || attack.category !== "physical" || !attack.attackWeaponIds) return usageWeaponItems(actor, input, parent);
        const owned = ids => ids.map(id => actor.items.get(id)).filter(Boolean);
        const asVehicle = usesVehicleAsWeapon(actor, input, parent);
        if (ctx.isRecheck || asVehicle === (attack.attackVehicle === true)) {
            // 操縦しているほかの人のヴィークルは、持ち物から引けない(attackWeaponIds にも入らない)
            return asVehicle && !attack.attackWeaponIds.length ? usageWeaponItems(actor, input, parent) : owned(attack.attackWeaponIds);
        }
        if (asVehicle) {
            ctx.weaponIdsAtStart = attack.attackWeaponIds;
            const vehicle = usageWeaponItems(actor, input, parent);
            Object.assign(attack, attackWeaponRecord(actor, vehicle, true));
            return vehicle;
        }
        // 無くなった武器の id も残す(カードを出すときに「参照先が見つかりません」で止まる。生身の攻撃にしない)
        const ids = ctx.weaponIdsAtStart ?? [];
        Object.assign(attack, attackWeaponRecord(actor, owned(ids)), { attackWeaponIds: ids });
        return owned(ids);
    }

    /** 用途の固有入力から参加技能の数値だけを再解決する。消費や保存用途は変更しない。 */
    static _refreshUsageModifiers(ctx, actor) {
        if (ctx.usageSettingsInput?.settingsVersion !== 1 || !actor) return null;
        const parent = actor.items.get(ctx.sourceItemId);
        if (!parent) return null;
        // 実効行には必ずoriginがある。入口が後から加えた行は別枠として保持する。
        ctx.usageExtraCheckBonuses ??= structuredClone((ctx.checkBonuses ?? []).filter(row => !row.origin));
        const input = { ...ctx.usageSettingsInput, skillRefs: (ctx.skillIds ?? []).map(itemId => ({ itemId })) };
        // 使用武器の修正欄も解決し直す
        const resolution = resolveUsageSettings(input, parent, id => actor.items.get(id),
            usageWeaponSettingsInput(actor, input, parent, TnxCheckFlow._usageWeaponsOf(ctx, actor, input, parent)));
        const supplied = resolution.effective;
        ctx.usageAllowsSuitChange = supplied.allowSuitChange === true;
        TnxCheckFlow._refreshSuitChangePermission(ctx, actor);
        ctx.checkBonuses = [...supplied.checkBonuses, ...ctx.usageExtraCheckBonuses];
        ctx.checkBonusSelf = supplied.checkBonusSelf;
        ctx.checkBonusSelfStackable = supplied.checkBonusSelfStackable === true;
        if (ctx.attack) Object.assign(ctx.attack, {
            damageBonuses: supplied.damageBonuses,
            damageBonusSelf: supplied.damageBonusSelf,
            damageBonusSelfStackable: supplied.damageBonusSelfStackable === true,
            damageBonusSelfCondition: supplied.damageBonusSelfCondition,
            damageType: supplied.damageType || ctx.attack.weaponDamageType || ctx.attack.damageType,
            damageTypeOptions: supplied.damageTypeOptions,
            // 攻撃の相手への修正: 参加した技能・使用武器の欄の行
            opposingParryGuardBonuses: supplied.opposingParryGuardBonuses ?? [],
            opposingDodgeBonuses: supplied.opposingDodgeBonuses ?? [],
            targetDefenceBonuses: supplied.targetDefenceBonuses ?? [],
            ...(ctx.attack.category === "physical" && ctx.attack.weaponCanStun !== undefined
                ? { stunCapable: ctx.attack.weaponCanStun || supplied.canStun === true } : {}),
        });
        if (ctx.attack?.category === "physical" && !ctx.attack.stunCapable && !ctx.isRecheck) ctx.attack.stunDeclared = false;
        // リアクションの効果(技能の設定): 勝利で判定を失敗させる・受けるダメージの軽減
        if (ctx.reaction && !ctx.reaction.open) Object.assign(ctx.reaction, {
            failsAttack: supplied.reactionFailsCheck === true,
            damageReductions: supplied.damageReductions ?? [],
            damageReductionSourceItemId: parent.id,
        });
        // カバー: 代わりに受けるダメージの軽減(〈女神の慈愛〉〈最後の砦〉)
        if (ctx.covering) Object.assign(ctx.covering, { damageReductions: supplied.damageReductions ?? [], damageReductionSourceItemId: parent.id });
        // ダメージのカードから使う判定: カードへ積む行と、変えるダメージ種別(〈戦女神Ⅱ〉〈腐敗の指先〉)。1回だけ行う処理の行(origin が無い)は残す
        const damage = TnxCheckFlow._damageRecordOf(ctx);
        if (damage) {
            const { rows, damageType } = damageModifyOf(supplied, damage.category || "physical");
            const others = (ctx.damageModify.skillIds ?? []).filter(id => !["generalSkill", "styleSkill"].includes(actor.items.get(id)?.type));
            Object.assign(ctx.damageModify, { rows: [...rows, ...(ctx.damageModify.rows ?? []).filter(row => !row.origin)], damageType,
                skillIds: [...new Set([...others, ...(ctx.skillIds ?? [])])] });
        }
        if (ctx.reaction?.mode === "parry") Object.assign(ctx.reaction, {
            guardBonusSelf: supplied.guardBonusSelf ?? "",
            guardBonusSelfStackable: supplied.guardBonusSelfStackable === true,
            guardBonuses: supplied.guardBonuses,
            guardBonusSourceItemId: parent.id,
        });
        return resolution.diagnostics.find(d => d.error)?.message ?? null;
    }

    /**
     * 判定ダイアログで組み合わせ技能を足したとき、組み合わせ結果(タイミング・対象・射程・目標値・対決)を
     * 導き直し、**その判定でだけ**使う。用途の保存値・設定は変えない。足した技能を
     * すべて外したら、開始時の値へ戻す。上書きのフラグが立っている項目は導き直さない(用途と同じ規則)。
     * 判定の文脈が持つのはタイミング・目標値・対決で、対象と射程は判定ダイアログより前の対象の決定で
     * 使い終わっているため、導き直しても反映する先が無い。
     * 適用される効果: 足した技能の「適用される効果」も、その判定の付与効果へ加える。
     */
    static async _refreshUsageParameters(ctx, actor) {
        if (ctx.usageSettingsInput?.settingsVersion !== 1 || !actor) return;
        const parent = actor.items.get(ctx.sourceItemId);
        if (!parent) return;
        ctx.usageParametersAtStart ??= {
            usageTiming: structuredClone(ctx.usageTiming ?? null),
            usageTarget: ctx.usageTarget ?? "",
            targetValue: ctx.targetValue ?? null,
            confrontation: ctx.attack ? structuredClone(ctx.attack.confrontation ?? []) : null,
            usageEffects: structuredClone((ctx.attack ?? ctx).usageEffects ?? null),
        };
        const start = ctx.usageParametersAtStart;
        const effectHolder = ctx.attack ?? ctx;
        if (!(ctx.dialogAddedSkillIds ?? []).length) {
            ctx.usageTiming = structuredClone(start.usageTiming);
            ctx.usageTarget = start.usageTarget;
            if (ctx.targetValueFromUsage) ctx.targetValue = start.targetValue;
            if (ctx.attack && start.confrontation) ctx.attack.confrontation = structuredClone(start.confrontation);
            effectHolder.usageEffects = structuredClone(start.usageEffects);
            return;
        }
        const combined = { ...ctx.usageSettingsInput, skillRefs: (ctx.skillIds ?? []).map(itemId => ({ itemId })) };
        const getItem = id => actor.items.get(id) ?? null;
        const { usage } = deriveUsageSettings(combined, parent, getItem, usageResolutionOptions(actor, parent));
        Object.assign(usage, planComboRows(usage, parent, getItem).patch);
        ctx.usageTiming = effectiveUsageTiming(usage, parent.system);
        ctx.usageTarget = usage.target ?? "";
        if (ctx.attack) ctx.attack.confrontation = structuredClone(usage.confrontation ?? []);
        // 付与効果: 起動時と同じ対象で、足した技能の効果を加えた一覧から組み直す(usage-effects は判定の流れを
        // 読み込むため、ここでは遅延して読み込む)
        const { prepareUsageEffectPayload } = await import("./usage-effects.mjs");
        effectHolder.usageEffects = await prepareUsageEffectPayload(actor, parent, usage,
            { targetOverride: ctx.usageEffectTargets ?? [] });
        if (ctx.targetValueFromUsage) {
            ctx.targetValue = await resolveUsageTargetValue(usage, actor, parent, ctx.usageTargetValueExtra ?? {});
        }
    }

    /** 開始時技能とダイアログ追加技能から、判定に使う導出値を再構築する。 */
    static async _rebuildDialogSkillContext() {
        const ctx = TnxCheckFlow._context;
        if (!ctx || ctx.type !== "skillCheck") return;
        const actor = game.actors.get(ctx.actorId);
        if (!actor) return;

        const skillIds = [...new Set([
            ...(ctx.baseSkillIds ?? []),
            ...(ctx.dialogAddedSkillIds ?? []),
        ])];
        const skills = skillIds.map(id => actor.items.get(id)).filter(Boolean);
        const systems = skills.map(item => item.system);
        ctx.skillIds = skillIds;
        ctx.validSuits = getComboSuits(systems);
        ctx.skillLabel = skills.map(item => formatSkillName(item.name ?? "")).filter(Boolean).join("+");
        ctx.consumeUses = [...(ctx.baseConsumeUses ?? []), ...Object.values(ctx.dialogSkillConsumption ?? {}).flat()];
        await TnxCheckFlow._refreshUsageParameters(ctx, actor);
        TnxCheckFlow._refreshUsageModifiers(ctx, actor);
        TnxCheckFlow._refreshSuitChangePermission(ctx, actor);

        const classByKey = await loadSkillClassByKey();
        ctx.societyClassByKey = Object.fromEntries(skills
            .map(item => item.system?.identificationKey)
            .filter(Boolean)
            .map(key => [key, classByKey.get(key)?.societyClass ?? ""]));
    }

    /**
     * 判定を中止してダイアログを閉じる。
     */
    static cancel({ _noRefresh = false } = {}) {
        if (!TnxCheckFlow._context) return;
        TnxCheckFlow._context   = null;
        TnxCheckFlow._trumpMode = false;
        TnxCheckFlow._closeDialog();
        if (!_noRefresh) game.tnx.hud?.render(false);
    }

    /**
     * 切り札モードを切り替える。
     */
    static toggleTrumpMode() {
        TnxCheckFlow._trumpMode = !TnxCheckFlow._trumpMode;
        TnxCheckFlow._refreshDialog();
        game.tnx.hud?.render(false);
    }

    /**
     * 状況修正(手動)を設定する(判定ダイアログのスピナーから)。
     * 通常判定=達成値へ加算・制御判定=制御値(成功条件)へ加算。カードプレイ時に読まれる。
     */
    static async _resolveReactionEffects(message, patch) {
        const current = message.getFlag(SYSTEM_ID, "attackCheck");
        if (!current) return;
        const { reactionEffectPatch } = await import("../rules/reaction-effects.mjs");
        const prefix = `flags.${SYSTEM_ID}.attackCheck.`;
        const changes = Object.fromEntries(Object.entries(patch).filter(([k]) => k.startsWith(prefix)).map(([k,v]) => [k.slice(prefix.length),v]));
        for (const [key, value] of Object.entries(reactionEffectPatch(current, changes))) patch[prefix + key] = value;
    }

    static setReactionOptions({ protectedTargetUuids, failsAttack }) {
        const reaction = this._context?.reaction;
        if (!reaction || reaction.open) return;
        this._context.reaction = { ...reaction,
            ...(protectedTargetUuids !== undefined ? { protectedTargetUuids: [...new Set(protectedTargetUuids)] } : {}),
            ...(failsAttack !== undefined ? { failsAttack: failsAttack === true } : {}),
        };
    }

    static setManualMod(value) {
        if (TnxCheckFlow._context) TnxCheckFlow._context.manualMod = Number(value) || 0;
    }

    /**
     * 判定の種類を選ぶ(判定ダイアログ。rules/check-kinds.mjs)。修正の行の条件 kind.<種類> が読む。
     * 正体を看破する判定で、ターゲットした相手が1体なら、目標値をその相手の制御値にする(カードを出したときに決まる)。
     * @param {string} kind 種類のキー。空=選ばない
     * @param {Array<{uuid:string, name:string}>} [targetRefs] ターゲットしたキャラクター
     */
    static setCheckKind(kind, targetRefs = []) {
        const ctx = TnxCheckFlow._context;
        if (!ctx) return;
        ctx.checkKind = CHECK_KINDS[kind] ? kind : "";
        const actor = game.actors.get(ctx.actorId);
        const ref = controlTargetForKind(ctx.checkKind, [...(targetRefs ?? []), ...(ctx.usageEffectTargets ?? [])]
            .filter((t, i, all) => t?.uuid && all.findIndex(o => o?.uuid === t.uuid) === i), actor?.uuid);
        ctx.controlTargetRef = ref ?? ctx.baseControlTargetRef ?? null;
        ctx.controlAgainstKind = ref ? ctx.checkKind : null;
        TnxCheckFlow._applyTargetValueMods(ctx, actor);
    }

    /**
     * 判定の目標値への修正(system.check.targetValue)を、元の目標値に足す。目標値の無い判定・目標値を相手の
     * 制御値で決める判定には足さない。内訳は ctx.targetValueSources(判定ダイアログに出す)。
     * @param {CheckContext} ctx
     * @param {?Actor} actor
     */
    static _applyTargetValueMods(ctx, actor) {
        const base = ctx.baseTargetValue;
        if (!actor || ctx.controlAgainstKind || !Number.isFinite(base)) {
            ctx.targetValueSources = [];
            if (Number.isFinite(base) && !ctx.controlAgainstKind) ctx.targetValue = base;
            if (ctx.controlAgainstKind) ctx.targetValue = null;
            return;
        }
        const context = TnxCheckFlow._checkContext(actor, ctx);
        const sources = gatherCheckTargetValueSources(collectActorEffectBuffs(actor), createEffectBonusEvaluator(actor, { context }), context);
        ctx.targetValueSources = sources;
        ctx.targetValue = Math.max(0, base + sources.reduce((sum, r) => sum + (Number(r.value) || 0), 0));
    }

    /** 旧カードの再判定でも、能動側の判定情報を使ってAEの分類を解決する。 */
    static _checkCriteria(actor, ctx, ability) {
        if (!ctx.reaction) return checkCriteria(actor, ctx, ability);
        const active = game.messages?.get(ctx.reaction.attackMessageId)?.getFlag(SYSTEM_ID, "attackCheck");
        return checkCriteria(actor, { ...ctx, reaction: { ...ctx.reaction,
            activeUsageType: ctx.reaction.activeUsageType || active?.usageType || "",
            activeAttackCategory: ctx.reaction.activeAttackCategory || active?.category || "",
        } }, ability);
    }

    /** カード・切り札の消費前に現在の組み合わせを検証する。ダイアログ編集中は不足を許容する。 */
    static _reactionBlockReason(ctx) {
        if (ctx.recheckMessageId) {
            const original = game.messages.get(ctx.recheckMessageId);
            if (!original) return "再判定する元のカードが見つかりません。";
            const blocked = ctx.suitReplay ? suitReplayBlockReason(original) : TnxCheckFlow.recheckBlockReason(original);
            if (blocked) return blocked;
        }
        const attackIds = ctx.attack?.attackWeaponIds;
        const parryIds = ctx.reaction?.parryWeapons?.filter(w => !w.unarmed).map(w => w.itemId);
        if (attackIds || parryIds) {
            const actor = game.actors.get(ctx.actorId);
            for (const id of (attackIds ?? parryIds)) {
                const item = actor?.items.get(id);
                const reason = weaponUnavailableReason(item);
                if (reason) return `使用武器「${item?.name ?? id}」: ${reason}。`;
            }
            if (attackIds && ctx.attack.category === "physical") {
                const captured = TnxCheckFlow._gatherConditions(actor, ctx).find(c => c.active && !c.pendingScene && c.kind === "capture"
                    && (c.targetWeapon ? attackIds.includes(c.targetWeapon) : !attackIds.length));
                if (captured) return "捕縛されている武器で攻撃することはできません。";
            }
        }
        if (ctx.reaction) {
            const actor = game.actors.get(ctx.actorId);
            if (!actor) return "判定するキャストが見つかりません。";
            const attackMessage = game.messages?.get(ctx.reaction.attackMessageId);
            const active = attackMessage?.getFlag(SYSTEM_ID, "attackCheck");
            const parent = actor.items.get(ctx.sourceItemId);
            // 技能の組み合わせ(アクター内用途)はアクターの側にある。リアクションの一覧で選んだ構成の
            // 保存しない用途はリアクションの文脈が持つ
            const usage = ctx.reaction.usage ?? findUsageById(parent, ctx.sourceUsageId);
            const vehicle = preparedVehicle(actor);
            const skills = (ctx.skillIds ?? []).map(id => actor.items.get(id)).filter(Boolean);
            const result = resolveReactionQualification({ base: actor.items.get(ctx.skillIds?.[0]), participants: skills, usage,
                mode: ctx.reaction.selectionMode ?? (ctx.reaction.open ? "open" : ctx.reaction.mode),
                rows: reactionRowsFor(ctx.reaction.confrontation ?? active?.confrontation ?? [], actor.effects),
                hasVehicle: !!vehicle, operateSkillKeys: operateSkillKeysOf(vehicle), allowsUnopposable: effectsAllowUnopposable(actor.effects) });
            if (!result.ok) return result.reason;
        }

        return null;
    }

    /**
     * 手札カードをクリックして判定を実行する（HUD _onPlayCard から呼ぶ）。
     * @param {string} cardId
     * @returns {Promise<boolean>}  true = 判定実行, false = キャンセル / 無効
     */
    static async executeFromHand(cardId) {
        const ctx = TnxCheckFlow._context;
        if (!ctx) return false;
        const reason = TnxCheckFlow._reactionBlockReason(ctx);
        if (reason) { ui.notifications.warn(reason); return false; }

        const userFlag = getUserFlagData(game.user);
        const hand     = userFlag.handPileId ? await fromUuid(userFlag.handPileId) : null;
        if (!hand) return false;

        const card = hand.cards.get(cardId);
        if (!card) return false;
        delete ctx.declaredRank; // ジョーカーを宣言した数字(出したカードの記録)。宣言したときだけ下で入れる

        // 切り札モード: 選択したカードを Joker として使い、切り札を消費
        if (TnxCheckFlow._trumpMode) {
            return TnxCheckFlow._executeAsTrumpJoker(card, userFlag, ctx);
        }

        const isJoker = TnxCheckFlow._isJoker(card);

        // Joker カード: スートとランクを宣言し、通常カードと同じルールで計算する
        if (isJoker) {
            const declared = await TnxCheckFlow._promptJokerDeclaration();
            if (!declared) return false;
            const changed = await TnxCheckFlow._resolveCardChange(declared.suit, declared.numericValue, ctx);
            const { suit: declaredSuit, numericValue } = changed;
            ctx.declaredRank = numericValue;
            const cardOverride = numericValue !== declared.numericValue || changed.modifier !== 0
                ? { from: declared.numericValue, to: numericValue, modifier: changed.modifier } : null;
            const suitChangedFrom = declared.suit !== declaredSuit ? declared.suit : null;

            // スート不一致 → 判定不成立による失敗（プレイヤーは失敗する権利を持つ）
            if (!TnxCheckFlow.isValidSuit(ctx, declaredSuit)) {
                return TnxCheckFlow._execute({
                    card, cardCheckValue: null, suit: declaredSuit, ctx, cardOverride, suitChangedFrom, suitMismatch: true,
                });
            }

            // A → Ace 選択ダイアログ（制御判定を除く）
            if (numericValue === 1 && ctx.type !== "controlCheck") {
                return TnxCheckFlow._handleAceChoice(card, declaredSuit, ctx, { cardOverride, suitChangedFrom });
            }

            const cardCheckValue = getCardCheckValue({ numericValue });
            return TnxCheckFlow._execute({ card, cardCheckValue, suit: declaredSuit, ctx, cardOverride, suitChangedFrom });
        }

        const suit = TnxCheckFlow._normalizeSuit(card.suit);

        // カード数字の上書き(AE check.cardValue): 出したカードの数字を A〜K として
        // 扱い直す(以降の規約=A の21固定選択などは上書き後の数字に従う)。ジョーカー/切り札の
        // 宣言には適用しない。無印「判定」の機構のため制御判定は対象外
        const changed = await TnxCheckFlow._resolveCardChange(suit, TnxCheckFlow._cardValueOverride(ctx) ?? card.value, ctx);
        const cardNumeric = changed.numericValue;
        const cardOverride = cardNumeric !== card.value || changed.modifier !== 0
            ? { from: card.value, to: cardNumeric, modifier: changed.modifier } : null;

        // スート変更は成立可否の判定より前に行う。変更先は全スートから自由に選び、
        // 変更後に通常のスート一致判定を行う（変更によって不成立になっても補正しない）。
        const effectiveSuit = changed.suit;
        const suitChangedFrom = suit && effectiveSuit !== suit ? suit : null;

        // スート不一致 → 判定不成立による失敗（起動は拒否しない。カードをプレイしてチャットに投稿）
        if (!effectiveSuit || !TnxCheckFlow.isValidSuit(ctx, effectiveSuit)) {
            return TnxCheckFlow._execute({
                card, cardCheckValue: null, suit: effectiveSuit ?? suit ?? "spade", ctx,
                suitMismatch: true, suitChangedFrom, cardOverride,
            });
        }

        // A: 11 か 21固定を選択（制御判定は選択不要）
        if (cardNumeric === 1 && ctx.type !== "controlCheck") {
            return TnxCheckFlow._handleAceChoice(card, effectiveSuit, ctx, { suitChangedFrom, cardOverride });
        }

        // 通常カード
        const cardCheckValue = getCardCheckValue({ numericValue: cardNumeric });
        return TnxCheckFlow._execute({ card, cardCheckValue, suit: effectiveSuit, ctx, suitChangedFrom, cardOverride });
    }

    /**
     * 山札から1枚引いて判定する（ダイアログの「山札から判定」ボタンから呼ぶ）。
     */
    static async executeFromDeck() {
        const ctx = TnxCheckFlow._context;
        if (!ctx) return;
        const actor = ctx.actorId && game.actors.get(ctx.actorId);
        const reason = TnxCheckFlow._reactionBlockReason(ctx) || TnxCheckFlow._conditionBlockReason(ctx, actor);
        if (reason) { await TnxCheckFlow.noticeBlocked(reason); return false; }

        const deck    = await TnxActionHandler.getActiveDeck();
        const discard = await TnxActionHandler.getActiveDiscardPile();

        if (!deck || deck.availableCards.length === 0) {
            return ui.notifications.warn("山札にカードがありません。");
        }
        if (!discard) {
            return ui.notifications.warn("捨て札が設定されていません。");
        }

        // 山札から捨て札へ1枚引く（表向き）
        const drawnCards = await discard.draw(deck, 1, { render: false, chatNotification: false });
        if (!drawnCards.length) return;
        const drawnCard = drawnCards[0];
        await discard.updateEmbeddedDocuments("Card", [{ _id: drawnCard.id, face: 0 }]);

        // draw() 直後のカードは裏向き(face:-1)のため card.suit が null になる。
        // updateEmbeddedDocuments await 後に捨て札山から再取得して表向き状態のスートを読む。
        const card  = discard.cards.get(drawnCard.id) ?? drawnCard;

        const isJoker = TnxCheckFlow._isJoker(card);
        const suit    = isJoker ? null : TnxCheckFlow._normalizeSuit(card.suit);
        delete ctx.declaredRank; // ジョーカーを宣言した数字(出したカードの記録)。宣言したときだけ下で入れる

        // Joker: スートとランクを宣言し、通常カードと同じルールで計算する
        if (isJoker) {
            const declared = await TnxCheckFlow._promptJokerDeclaration({ title: "Joker の宣言（山札から）" });
            if (!declared) { TnxCheckFlow.cancel(); return; }
            const changed = await TnxCheckFlow._resolveCardChange(declared.suit, declared.numericValue, ctx);
            const { suit: declaredSuit, numericValue } = changed;
            ctx.declaredRank = numericValue;
            const cardOverride = numericValue !== declared.numericValue || changed.modifier !== 0
                ? { from: declared.numericValue, to: numericValue, modifier: changed.modifier } : null;
            const suitChangedFrom = declared.suit !== declaredSuit ? declared.suit : null;

            const cardCheckValue = getCardCheckValue({ numericValue: card.value, isJoker, declaredValue: numericValue, isFromDeck: true });

            // スート不一致 → 判定不成立による失敗
            if (!TnxCheckFlow.isValidSuit(ctx, declaredSuit)) {
                return TnxCheckFlow._execute({
                    card, cardCheckValue: null, suit: declaredSuit, ctx, cardOverride, suitChangedFrom, fromDeck: true, suitMismatch: true,
                });
            }

            if (numericValue === 1 && ctx.type !== "controlCheck") {
                return TnxCheckFlow._handleAceChoice(card, declaredSuit, ctx, { fromDeck: true, cardOverride, suitChangedFrom });
            }
            return TnxCheckFlow._execute({ card, cardCheckValue, suit: declaredSuit, ctx, cardOverride, suitChangedFrom, fromDeck: true });
        }

        // カード数字の上書き(AE check.cardValue): 山札でも上書き後の数字に規約が従う
        // (K 等へ上書きすれば山札の絵札=FUMBLE)。制御判定は対象外
        const changed = await TnxCheckFlow._resolveCardChange(suit, TnxCheckFlow._cardValueOverride(ctx) ?? card.value, ctx);
        const cardNumeric = changed.numericValue;
        const cardOverride = cardNumeric !== card.value || changed.modifier !== 0
            ? { from: card.value, to: cardNumeric, modifier: changed.modifier } : null;

        // 山札判定: 絵札 → FUMBLE（スート不一致チェックより先）
        const cardCheckValue = getCardCheckValue({ numericValue: cardNumeric, isFromDeck: true });
        const effectiveSuit = changed.suit;
        const suitChangedFrom = suit && effectiveSuit !== suit ? suit : null;
        if (cardCheckValue === "FUMBLE") {
            return TnxCheckFlow._execute({ card, cardCheckValue, suit: effectiveSuit ?? ctx.validSuits[0] ?? "spade",
                ctx, fromDeck: true, cardOverride, suitChangedFrom });
        }

        // 手札判定と同様、スート変更後に通常の成立可否を判定する。
        if (!effectiveSuit || !TnxCheckFlow.isValidSuit(ctx, effectiveSuit)) {
            return TnxCheckFlow._execute({
                card, cardCheckValue: null, suit: effectiveSuit ?? suit ?? "spade", ctx, fromDeck: true,
                suitMismatch: true, suitChangedFrom, cardOverride,
            });
        }

        if (cardNumeric === 1 && ctx.type !== "controlCheck") {
            return TnxCheckFlow._handleAceChoice(card, effectiveSuit, ctx, { fromDeck: true, suitChangedFrom, cardOverride });
        }
        return TnxCheckFlow._execute({ card, cardCheckValue, suit: effectiveSuit, ctx, fromDeck: true, suitChangedFrom, cardOverride });
    }

    // ─── プライベートヘルパー ──────────────────────────────────────────────────

    static _normalizeSuit(rawSuit) {
        return normalizeSuit(rawSuit); // 純関数へ委譲(tnx-check-engine・衰弱/重圧ドローと共用)
    }

    /** カード数字の上書き(AE check.cardValue)。無印判定のみ(制御判定は対象外)。 */
    static _cardValueOverride(ctx) {
        if (ctx.type === "controlCheck") return null;
        const actor = game.actors.get(ctx.actorId);
        return actor ? actorCardValueOverride(actor, TnxCheckFlow._checkContext(actor, ctx)) : null;
    }

    /**
     * この制御判定の結果を決める効果。能力値がひとつに決まっている制御判定だけ(スートがひとつ)。自動成功と自動失敗の
     * どちらの効果もあれば成功(〈乱気〉「この効果を適用した後、スタイル技能によって成功に変更は可能である」)。
     * @returns {?{ability:string, suit:string, success:boolean, sources:Array<{name:string, status?:string}>}}
     */
    static _controlAutoResult(actor, ctx) {
        if (!actor || ctx?.type !== "controlCheck" || (ctx.validSuits ?? []).length !== 1) return null;
        const suit = ctx.validSuits[0];
        const ability = SUIT_TO_ABILITY[suit];
        if (!ability) return null;
        const buffs = collectActorEffectBuffs(actor);
        const context = TnxCheckFlow._checkContext(actor, ctx);
        const success = controlAutoSuccessSources(buffs, ability, context);
        if (success.length) return { ability, suit, success: true, sources: success };
        const wound = TnxCheckFlow._controlWoundFlags(actor, ctx);
        const fail = [...controlAutoFailSources(buffs, ability, context), ...(wound.controlFail ? [{ name: wound.controlFail.by }] : [])];
        return fail.length ? { ability, suit, success: false, sources: fail } : null;
    }

    /**
     * 制御判定に自動成功する・自動的に失敗する。カードは使わない。結果カード・判定の要求への返答・ダメージで受けた状態を消す
     * 処理・次の判定まで効く効果の消去は、カードを出した判定と同じ。自動成功のたびに受ける BS(ブラックシープ＝［BS：衰弱］)を付ける。
     */
    static async _executeAutoResult(ctx, actor, { ability, suit, sources, success }) {
        const names = sources.map(s => s.name);
        const statuses = [...new Set(sources.map(s => s.status).filter(k => CONDITION_KINDS[k]))];
        const esc = foundry.utils.escapeHTML;
        const ABILITY_LABELS = { reason: "理性", passion: "感情", life: "生命", mundane: "外界" };
        await noticeDialog({ title: success ? "制御判定に自動成功" : "制御判定に自動的に失敗",
            content: `<p>${esc(names.join("、"))}の効果で、この【${ABILITY_LABELS[ability] ?? ability}】の制御判定に${success ? "自動成功します" : "自動的に失敗します"}（カードは使いません）。</p>`
                + (statuses.length ? `<p>この効果を受けたので、${esc(statuses.map(k => conditionDisplayName(k)).join("・"))}を受けます。</p>` : "") });
        TnxCheckFlow._context = null;
        TnxCheckFlow._trumpMode = false;
        TnxCheckFlow._closeDialog();
        const result = { fumble: false, success, ...(success ? { autoSuccess: names } : { autoFail: names }), abilityKey: ability, cardValue: null, controlVal: null,
            checkBonus: 0, manualMod: 0, effectiveControl: null, achievement: null, suit, suitMismatch: false };
        const nextCheckExpiry = { actorUuid: actor.uuid,
            entries: matchNextCheckEffects(actor, ctx.nextCheckCandidates, TnxCheckFlow._checkCriteria(actor, ctx, ability),
                TnxCheckFlow._checkContext(actor, ctx)) };
        result.nextCheckExpiry = nextCheckExpiry;
        const resultMessage = await TnxCheckFlow._postResultChat({ ctx, card: null, suit, result, fromDeck: false, trumpUsed: false });
        const contEnv = { messageId: resultMessage?.id ?? null, actorId: ctx.actorId, suitMismatch: false, recheckCtx: null,
            render: { skillLabel: ctx.skillLabel, card: null, suit, fromDeck: false, trumpUsed: false, checkSources: [] } };
        const runContinuations = async (phase) => {
            for (const [key, cont] of Object.entries(CONTINUATIONS)) {
                if ((cont.phase ?? "afterSync") !== phase || !cont.apply || !ctx[key]) continue;
                await cont.apply(ctx[key], result, contEnv);
            }
        };
        await runContinuations("beforeSync");
        if (ctx.requestMessageId) TnxSocketHandler.emitCheckResult(ctx.requestMessageId, ctx.actorId, result);
        await runContinuations("afterSync");
        if (actor.isOwner) {
            // 自動成功のたびに受ける BS。強度の無い［BS：衰弱］は、付けたあとカードを引いて決める(いつもの流れ)
            if (statuses.length) await actor.createEmbeddedDocuments("ActiveEffect", statuses.map(kind => ({
                name: conditionDisplayName(kind), img: CONDITION_KINDS[kind]?.img ?? "icons/svg/aura.svg", statuses: [kind],
                flags: { [SYSTEM_ID]: { conditionKind: kind } } })));
            await expireNextCheckEffects(actor, nextCheckExpiry);
        }
        game.tnx?.hud?.render(false);
        return true;
    }

    /**
     * 固定の達成値で判定する(カードを出さない。能力値・判定の修正も使わない)。攻撃は攻撃のカード、それ以外は結果カード。
     * 用途の消費・メジャーアクションの扱い・次の判定まで効く効果の消去は、カードを出した判定と同じ。
     * カードのスートが無いので、リアクションしない相手には命中する(制御値の能力値が決まらない)。
     */
    static async _executeFixedAchievement(ctx, actor) {
        ctx.consumeUses = TnxCheckFlow._consumeUsesOf(ctx, actor);
        TnxCheckFlow._settleConfrontation(ctx, actor);
        const beforeUses = (ctx.consumeUses ?? []).filter(r => !r.after);
        if (beforeUses.length) {
            try { await applyConsumptionPlan(beforeUses); }
            catch { return false; }
        }
        ctx.consumedAmounts = consumedAmountsOf((ctx.baseConsumeUses ?? []).filter(r => !r.after), ctx.consumeTargetCount ?? 0);
        TnxCheckFlow._context = null;
        TnxCheckFlow._trumpMode = false;
        TnxCheckFlow._closeDialog();
        if (isMajorActionTiming(ctx.usageTiming)) await TnxCombat.markMajorAction(actor);
        const result = { achievement: Math.max(0, Math.trunc(ctx.fixedAchievement)), cardValue: 0, abilityVal: 0, bountyUsed: 0,
            checkBonus: 0, manualMod: 0, targetValue: null, diff: null, success: null, fixed: true, fumble: false,
            suit: "", suitMismatch: false, consumed: ctx.consumedAmounts };
        TnxCheckFlow._recordOverrides(ctx, result);
        const nextCheckExpiry = { actorUuid: actor.uuid,
            entries: matchNextCheckEffects(actor, ctx.nextCheckCandidates, TnxCheckFlow._checkCriteria(actor, ctx, null),
                TnxCheckFlow._checkContext(actor, ctx)) };
        result.nextCheckExpiry = nextCheckExpiry;
        await TnxCheckFlow._applyLinkedGrants(actor, ctx);
        let resultMessage = null;
        if (ctx.attack) {
            ctx.attack.nextCheckExpiry = nextCheckExpiry;
            ctx.attack.consumed = ctx.consumedAmounts;
            TnxCheckFlow._recordSkillKeys(actor, ctx);
            if (ctx.attack.isAttack) {
                const context = TnxCheckFlow._checkContext(actor, ctx);
                ctx.attack.opposingMods = await evaluateOpposingMods(ctx.attack, actor, result, actor.items?.get?.(ctx.sourceItemId) ?? null, context);
                ctx.attack.opposingMods.control = gatherOpposingControlSources(collectActorEffectBuffs(actor),
                    createEffectBonusEvaluator(actor, { result, context }), context).map(({ name, value }) => ({ name, value }));
            }
            const { postAttackCard } = await import("./attack-flow.mjs");
            resultMessage = await postAttackCard({ payload: ctx.attack, result, suit: "", cardCheckValue: null, card: null,
                fromDeck: false, trumpUsed: false, suitMismatch: false });
        } else {
            resultMessage = await TnxCheckFlow._postResultChat({ ctx, card: null, suit: "", result, fromDeck: false, trumpUsed: false });
        }
        if (ctx.requestMessageId) TnxSocketHandler.emitCheckResult(ctx.requestMessageId, ctx.actorId, result);
        if (!ctx.attack?.isAttack) { if (actor.isOwner) await expireNextCheckEffects(actor, nextCheckExpiry); }
        else await expireResolvedAttackEffects(resultMessage);
        game.tnx?.hud?.render(false);
        return true;
    }

    /**
     * この判定の射程: 用途の射程(射程「武器」は使用武器の実射程)に、射程を延ばす効果(〈念動手〉〈狙撃体勢〉
     * プロジェクトボール＝system.usageRange.stepUpTo.*)を足したもの。用途の無い判定・射程の無い用途は null。
     * @returns {?{text:string, extendedBy:string}} extendedBy＝延ばした効果の名前(延ばさなければ "")
     */
    static rangeInfoOf(ctx) {
        const actor = globalThis.game?.actors?.get?.(ctx?.actorId);
        if (!actor) return null;
        const parent = actor.items.get(ctx.sourceItemId) ?? (ctx.sourceItemId === actor.id ? actor : null);
        const usage = ctx.reaction?.usage ?? (parent ? findUsageById(parent, ctx.sourceUsageId) : null);
        if (!usage) return null;
        // 物理攻撃の射程「武器」は攻撃に使う武器の射程(精神・社会攻撃は武器を使わないので、そのまま)
        const own = { range: usage.range, rangeMax: usage.rangeMax ?? "none", rangeOther: usage.rangeOther ?? "" };
        const base = ctx.attack?.category === "physical"
            ? weaponUsageRange(own, (ctx.attack.attackWeaponIds ?? []).map(id => actor.items.get(id)).filter(Boolean)) : own;
        const baseText = usageRangeText(base);
        if (!baseText) return null;
        const bonuses = usageRangeBonusesOf(collectActorEffectBuffs(actor), TnxCheckFlow._checkContext(actor, ctx));
        const shifted = { ...base, ...shiftUsageRange(base, bonuses) };
        const text = usageRangeText(shifted);
        const changed = text !== baseText;
        return { text, extendedBy: changed ? bonuses.map(b => b.name).filter(Boolean).join("・") : "" };
    }

    /** この制御判定で消そうとしている負傷(負傷が付けた状態なら、付けた負傷)の印。ダメージによるものでなければ空。 */
    static _controlWoundFlags(actor, ctx) {
        const id = ctx?.controlNegate?.effectId;
        if (!id) return {};
        const flags = actor?.effects?.get?.(id)?.flags?.[SYSTEM_ID] ?? {};
        return flags.woundCategory ? flags : (actor?.effects?.get?.(flags.woundSource ?? "")?.flags?.[SYSTEM_ID] ?? {});
    }

    /** 肉体・精神ダメージで受けた状態(負傷そのもの、または負傷が付けた状態)を消すための制御判定か。 */
    static _controlFromDamage(actor, ctx) {
        const wound = TnxCheckFlow._controlWoundFlags(actor, ctx);
        return wound.woundCategory === "physical" || wound.woundCategory === "mental";
    }

    static _isJoker(card) {
        return card.suit === "joker" || card.value === 99;
    }

    static async _promptJokerDeclaration({ title = "Joker の宣言" } = {}) {
        const suitOptions = ALL_SUITS.map(s => `<option value="${s}">${SUIT_LABELS[s] ?? s}</option>`).join("");
        const rankOptions = [
            ["A", 1], ["2", 2], ["3", 3], ["4", 4], ["5", 5], ["6", 6], ["7", 7],
            ["8", 8], ["9", 9], ["10", 10], ["J", 11], ["Q", 12], ["K", 13],
        ].map(([label, v]) => `<option value="${v}">${label}</option>`).join("");
        return foundry.applications.api.DialogV2.wait({
            window:   { title },
            classes:  ["tokyo-nova"],
            position: { width: 360 },
            content:  `<form autocomplete="off">
<div class="form-group"><label>スート</label><select name="suit">${suitOptions}</select></div>
<div class="form-group"><label>ランク</label><select name="numericValue">${rankOptions}</select></div>
</form>`,
            buttons: [
                {
                    action:   "ok",
                    icon:     "fas fa-check",
                    label:    "確定",
                    default:  true,
                    callback: (_event, _button, dialog) => ({
                        suit:         dialog.element.querySelector("[name=suit]").value,
                        numericValue: parseInt(dialog.element.querySelector("[name=numericValue]").value),
                    }),
                },
                {
                    action:   "cancel",
                    icon:     "fas fa-times",
                    label:    "キャンセル",
                    // null を返すと DialogV2 が action 文字列 "cancel" で解決してしまう。
                    // 呼び出し側は 3 箇所とも `if (!declared)` で見るので false を返す——
                    // 文字列だと分割代入で suit=undefined になり、スート不一致=判定不成立の
                    // 失敗としてカードが投稿されていた(宣言を中止したのに判定が確定する)
                    callback: () => false,
                },
            ],
            close: () => null,
        });
    }

    /**
     * スート変更可の場合、出したカードを確認してから変更先を選ぶ。
     * 変更後の組み合わせ成立判定は呼び出し側で行う。制御判定は変更しない。
     * @param {string|null} originalSuit カードの元スート
     * @param {object} ctx 判定コンテキスト
     * @returns {Promise<string|null>} 判定に流す実効スート
     */
    static async _resolveSuitChange(originalSuit, ctx) {
        // 制御判定でも、制御判定用の効果(check.suitChange.control)があれば変えられる(許可は _suitChangePermittedFor)
        if (ctx.allowSuitChange !== true) return originalSuit;
        const initialSuit = ALL_SUITS.includes(originalSuit) ? originalSuit : ALL_SUITS[0];
        const options = ALL_SUITS.map(s =>
            `<option value="${s}"${s === initialSuit ? " selected" : ""}>${SUIT_LABELS[s] ?? s}</option>`
        ).join("");
        const selected = await foundry.applications.api.DialogV2.wait({
            window: { title: "スート変更" },
            classes: ["tokyo-nova", "tnx-dialog"],
            position: { width: 360 },
            content: `<form autocomplete="off"><div class="form-group"><label>変更後のスート</label><select name="suit">${options}</select></div></form>`,
            buttons: [
                { action: "ok", icon: "fas fa-check", label: "変更", default: true,
                    callback: (_event, _button, dialog) => dialog.element.querySelector("[name=suit]")?.value ?? initialSuit },
                { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
            ],
            close: () => null,
        });
        return ALL_SUITS.includes(selected) ? selected : originalSuit;
    }

    /**
     * この判定でスートを変える効果があるか。行の条件はこの判定の文脈で読み(オペトランク＝〈スーパードクター〉判定)、
     * 制御判定では制御判定用の効果(check.suitChange.control。奇跡の生還)だけを見る。
     * @returns {boolean}
     */
    static _suitChangeByEffect(actor, ctx) {
        if (!actor) return false;
        return actorCanChangeSuit(actor, {
            context: TnxCheckFlow._checkContext(actor, ctx), control: ctx?.type === "controlCheck" });
    }

    /** スートを変えられるか。用途の「スート変更可能」は無印の判定だけ(制御判定は効果だけで決まる)。 */
    static _suitChangePermittedFor(ctx, actor, usageAllows) {
        if (ctx?.type !== "controlCheck" && usageAllows === true) return true;
        return TnxCheckFlow._suitChangeByEffect(actor, ctx);
    }

    /** 組み合わせる技能などが変わったとき、スートを変えられるかを決め直す(変えられなくなったらチェックも外す)。 */
    static _refreshSuitChangePermission(ctx, actor) {
        const permitted = TnxCheckFlow._suitChangePermittedFor(ctx, actor, ctx.usageAllowsSuitChange);
        if (!permitted || !ctx.suitChangePermitted) ctx.allowSuitChange = permitted;
        ctx.suitChangePermitted = permitted;
    }

    static setAllowSuitChange(value) {
        if (TnxCheckFlow._context) TnxCheckFlow._context.allowSuitChange = value === true && TnxCheckFlow._context.suitChangePermitted === true;
    }

    static setAllowNumberChange(value) {
        if (TnxCheckFlow._context) TnxCheckFlow._context.allowNumberChange = value === true;
    }

    /** カードを出した後に、その判定で使うスート・ランク・換算後の数字を変更する。 */
    static async _resolveCardChange(suit, numericValue, ctx) {
        if (ctx.type === "controlCheck" || ctx.allowNumberChange !== true) {
            return { suit: await TnxCheckFlow._resolveSuitChange(suit, ctx), numericValue, modifier: 0 };
        }
        const initial = { suit, numericValue, modifier: 0 };
        const suits = ALL_SUITS.map(s => `<option value="${s}"${s === suit ? " selected" : ""}>${SUIT_LABELS[s]}</option>`).join("");
        const ranks = Array.from({ length: 13 }, (_, i) => i + 1).map(n =>
            `<option value="${n}"${n === numericValue ? " selected" : ""}>${({ 1: "A", 11: "J", 12: "Q", 13: "K" })[n] ?? n}</option>`).join("");
        const selected = await foundry.applications.api.DialogV2.wait({
            window: { title: ctx.allowSuitChange ? "スート・数字変更" : "数字変更" },
            classes: ["tokyo-nova", "tnx-dialog"],
            position: { width: 360 },
            content: `<form autocomplete="off">
${ctx.allowSuitChange ? `<div class="form-group"><label>変更後のスート</label><select name="suit">${suits}</select></div>` : ""}
<div class="form-group"><label>カードの値</label><select name="numericValue">${ranks}</select></div>
<div class="form-group"><label>数字への修正</label><div class="number-input-spinner">
<button type="button" data-number-step="-1" aria-label="減らす">−</button>
<input type="number" name="cardNumberModifier" value="0" step="1">
<button type="button" data-number-step="1" aria-label="増やす">+</button>
</div></div></form>`,
            render: (_event, dialog) => {
                const root = dialog.element;
                root.querySelectorAll("[data-number-step]").forEach(button => {
                    button.addEventListener("click", () => {
                        const input = root.querySelector('[name="cardNumberModifier"]');
                        input.value = String((Number(input.value) || 0) + Number(button.dataset.numberStep));
                    });
                });
            },
            buttons: [
                { action: "ok", icon: "fas fa-check", label: "変更", default: true,
                    callback: (_event, _button, dialog) => ({
                        suit: dialog.element.querySelector('[name="suit"]')?.value ?? suit,
                        numericValue: Number(dialog.element.querySelector('[name="numericValue"]').value),
                        modifier: Number(dialog.element.querySelector('[name="cardNumberModifier"]').value),
                    }) },
                { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
            ],
            close: () => null,
        });
        if (!selected || !Number.isInteger(selected.numericValue) || selected.numericValue < 1 || selected.numericValue > 13
            || !Number.isSafeInteger(selected.modifier) || (ctx.allowSuitChange && !ALL_SUITS.includes(selected.suit))) return initial;
        return { ...selected, suit: ctx.allowSuitChange ? selected.suit : suit };
    }

    static async _chooseSuit(validSuits, { title = "スートを選択", content = "<p>判定に使用するスートを選んでください。</p>" } = {}) {
        const buttons = validSuits.map((s, i) => ({
            action:  s,
            label:   SUIT_LABELS[s] ?? s,
            default: i === 0,
        }));
        buttons.push({ action: "cancel", label: "キャンセル", icon: "fas fa-times" });
        return foundry.applications.api.DialogV2.wait({
            window:       { title },
            content,
            buttons,
            rejectClose:  false,
        });
    }

    static async _handleAceChoice(card, suit, ctx, extraParams = {}) {
        const choice = await foundry.applications.api.DialogV2.wait({
            window:  { title: "A の使い方" },
            content: "<p>A をどちらとして使いますか？</p>",
            buttons: [
                { action: "eleven",  label: "11 として使う",     default: true },
                { action: "fixed21", label: "21 固定（完全固定）"              },
                { action: "cancel",  label: "キャンセル",         icon: "fas fa-times" },
            ],
            rejectClose: false,
        });
        if (!choice || choice === "cancel") return false;

        const fixedAt21         = choice === "fixed21";
        const cardCheckValue = getCardCheckValue({ numericValue: 1, fixedAt21 });
        return TnxCheckFlow._execute({ card, cardCheckValue, suit, ctx, ...extraParams });
    }

    static async _executeAsTrumpJoker(card, userFlag, ctx) {
        const trumpPile = userFlag.trumpCardPileId ? await fromUuid(userFlag.trumpCardPileId) : null;
        const trumpCard = trumpPile?.cards.contents[0];

        if (!trumpCard) {
            ui.notifications.warn("切り札がありません。");
            return false;
        }

        const declared = await TnxCheckFlow._promptJokerDeclaration({ title: "切り札: Joker として宣言" });
        if (!declared) return false;

        const changed = await TnxCheckFlow._resolveCardChange(declared.suit, declared.numericValue, ctx);
        const { suit: declaredSuit, numericValue } = changed;
        ctx.declaredRank = numericValue;
        const cardOverride = numericValue !== declared.numericValue || changed.modifier !== 0
            ? { from: declared.numericValue, to: numericValue, modifier: changed.modifier } : null;
        const suitChangedFrom = declared.suit !== declaredSuit ? declared.suit : null;

        // スート不一致 → 判定不成立による失敗
        if (!TnxCheckFlow.isValidSuit(ctx, declaredSuit)) {
            return TnxCheckFlow._execute({
                card, cardCheckValue: null, suit: declaredSuit, ctx, cardOverride, suitChangedFrom, suitMismatch: true, trumpUsed: true, trumpCardId: trumpCard.id,
            });
        }

        // A → Ace 選択ダイアログ（制御判定を除く）
        if (numericValue === 1 && ctx.type !== "controlCheck") {
            return TnxCheckFlow._handleAceChoice(card, declaredSuit, ctx, { trumpUsed: true, trumpCardId: trumpCard.id, cardOverride, suitChangedFrom });
        }

        const cardCheckValue = getCardCheckValue({ numericValue });
        return TnxCheckFlow._execute({ card, cardCheckValue, suit: declaredSuit, ctx, cardOverride, suitChangedFrom, trumpUsed: true, trumpCardId: trumpCard.id });
    }

    /**
     * キャスト Actor の能力値実効値コンテキストを構築する。
     * DataModel.prepareDerivedData が算出した実効値(system.<key>.total / .totalControl)を読む。
     * シート表示と同一の値になる(実在しない
     * system.equipped でスタイルをフィルタしない)。
     */
    /** 判定に参加する技能(組み合わせ含む)の識別キー。 */
    static _skillKeysOf(actor, ctx) {
        return (ctx?.skillIds ?? []).map(id => actor?.items?.get(id)?.system?.identificationKey).filter(Boolean);
    }

    /**
     * 組み合わせた技能の識別キーを、攻撃・リアクション・カバーの記録に残す(条件 combined.*・reaction.combined.*)。
     * 判定中に足した技能も含む。攻撃と対決の判定には、スタイル技能のスタイル(damage.fromStyleSkill)と判定のタイミングも
     * 残す(リアクションする側が条件 against.* で読む)。
     */
    static _recordSkillKeys(actor, ctx) {
        const keys = TnxCheckFlow._skillKeysOf(actor, ctx);
        if (ctx.attack) Object.assign(ctx.attack, { attackSkillKeys: keys, attackTiming: ctx.usageTiming ?? null,
            attackSkillStyles: skillStyleKeys((ctx.skillIds ?? []).map(id => actor?.items?.get(id))) });
        if (ctx.reaction) ctx.reaction.skillKeys = keys;
        if (ctx.covering) ctx.covering.skillKeys = keys;
    }

    /**
     * この判定で成立するスート: 組み合わせた技能のスートに、効果で足したスート(check.extraSuit。エクシードジーン)を加えたもの。
     * @param {object} ctx
     * @returns {string[]}
     */
    static validSuitsOf(ctx) {
        const base = ctx?.validSuits ?? [];
        if (!ctx || ctx.type === "controlCheck") return base;
        // Foundry の外(テスト)では game が無い
        const actor = globalThis.game?.actors?.get?.(ctx.actorId);
        if (!actor) return base;
        const extra = gatherExtraValidSuits(collectActorEffectBuffs(actor), TnxCheckFlow._checkContext(actor, ctx));
        return [...new Set([...base, ...extra])];
    }

    /** そのスートでこの判定が成立するか({@link validSuitsOf}) */
    static isValidSuit(ctx, suit) {
        return (ctx?.validSuits ?? []).includes(suit) || TnxCheckFlow.validSuitsOf(ctx).includes(suit);
    }

    /**
     * 修正の行の条件に使う、この判定の文脈。組み合わせた技能・この行動に使った武器(攻撃の武器/パリーの武器)・
     * 攻撃に使った武器の性質(攻撃なら自分の、リアクションなら相手の攻撃の)・タイミング。
     */
    static _checkContext(actor, ctx, { bountyUsed = false } = {}) {
        const attackRec = ctx?.attack?.isAttack ? ctx.attack
            : (ctx?.reaction?.attackMessageId ? globalThis.game?.messages?.get?.(ctx.reaction.attackMessageId)?.getFlag?.(SYSTEM_ID, "attackCheck") : null);
        const rec = attackRecordContext(attackRec);
        return {
            ...rec,
            skillKeys: TnxCheckFlow._skillKeysOf(actor, ctx),
            // 自分の判定に組み合わせたスタイル技能のスタイル(リアクションでも相手の攻撃のものではなく自分の)
            skillStyles: skillStyleKeys((ctx?.skillIds ?? []).map(id => actor?.items?.get(id))),
            // 肉体・精神ダメージで受けた状態を消すための制御判定(条件 control.fromDamage。ギガントバトル)
            controlFromDamage: TnxCheckFlow._controlFromDamage(actor, ctx),
            // 組み合わせたスタイル技能の「スタイル.分類」(条件 style.<スタイル>.<分類>。メイクバディ「マネキンの特技」)
            skillStyleCategories: [...new Set((ctx?.skillIds ?? []).map(id => actor?.items?.get(id))
                .filter(i => i?.type === "styleSkill" && i.system?.style)
                .map(i => `${i.system.style}.${i.system.styleSkillCategory || "special"}`))],
            weaponIds: ctx?.attack?.isAttack ? rec.weaponIds : (ctx?.reaction?.parryWeapons ?? []).map(w => w.itemId).filter(Boolean),
            // “生身”でパリーした(条件 parry.flesh。〈拳法〉)。リアクションの weaponFlesh は相手の攻撃
            ...(ctx?.reaction ? { parryFlesh: isFleshParry(actor, ctx.reaction.parryWeapons) } : {}),
            timing: ctx?.usageTiming ?? null,
            checkTarget: ctx?.usageTarget ?? "", // この判定の用途の「対象」(条件 check.single。19MIX)
            bountyUsed,
            // 攻撃の対象にヴィークルの乗員がいる(ガーンデーヴァ)。自分の攻撃の判定でだけ見る
            vehicleCrew: ctx?.attack?.isAttack ? targetsIncludeVehicleCrew(ctx.attack.targets) : false,
            // 判定の種類(条件 kind.<種類>)と、購入判定で買うアイテムの分類(条件 purchase.cat.<分類>)
            checkKind: checkKindOf(ctx),
            purchaseItem: ctx?.purchase?.item ?? null,
            // リアクションで、相手の判定に組み合わせた技能・スタイル・タイミング(条件 against.*。ヘクセンハウス・霊視鏡)
            ...againstContext(ctx?.reaction ? rec : null),
            // 判定の対象(条件 target.*。攻撃は攻撃の対象、それ以外は開いたときにターゲットしていたキャラクター)
            targets: TnxCheckFlow._targetFacts(actor, ctx),
            fromDeck: ctx?.fromDeck === true, // 山札から行なった判定(条件 card.fromDeck。スーパークール)
            // この判定で回復しようとしている、自分の状態(キー ignore.recovering。〈獅子心〉)
            recoveringIds: (ctx?.recovery?.patients ?? []).filter(p => p?.patientUuid === actor?.uuid).flatMap(p => p.removeIds ?? []),
            // 修正の式に書いた、この1回だけ働く上書き(@override.…。〈ブルズアイ〉〈クローズウーンズ〉)
            overrides: overrideBuffs(TnxCheckFlow._overrideRows(ctx), actor),
        };
    }

    /**
     * 目標値になる、対象の制御値。対象の効果の system.controlAgainst.all(〈継承式〉)と、正体を看破する判定では
     * system.controlAgainst.identityDetect(スタイル偽装技能・ミメティック)を足す。
     * @returns {number}
     */
    static _controlTargetValue(target, ability, actor, ctx) {
        return adjustedControlValue(controlTargetValue(target, ability), gatherControlAgainstSources(collectActorEffectBuffs(target),
            ctx.controlAgainstKind ?? null, createEffectBonusEvaluator(target), againstContext(TnxCheckFlow._checkContext(actor, ctx)), { settle: false }));
    }

    /** この判定・攻撃・リアクションの修正の行のうち、式に上書き(@override.…)を書いたもの */
    static _overrideRows(ctx) {
        const { attack, reaction, covering } = ctx ?? {};
        const own = (formula, more = {}) => ({ formula, origin: { itemId: ctx?.sourceItemId ?? "" }, ...more });
        return overrideRowsOf([
            own(ctx?.checkBonusSelf), ...(ctx?.checkBonuses ?? []),
            ...(attack ? [own(attack.damageBonusSelf, { targetCondition: attack.damageBonusSelfCondition }), ...(attack.damageBonuses ?? []),
                ...(attack.opposingParryGuardBonuses ?? []), ...(attack.opposingDodgeBonuses ?? []), ...(attack.targetDefenceBonuses ?? [])] : []),
            ...(reaction ? [own(reaction.guardBonusSelf), ...(reaction.guardBonuses ?? []), ...(reaction.damageReductions ?? [])] : []),
            ...(covering?.damageReductions ?? []),
            ...(ctx?.damageModify?.rows ?? []),
        ]);
    }

    /** 上書きを書いた行を判定の結果に残す。判定のあとのダメージ・軽減・付ける効果の強度は、結果から読む */
    static _recordOverrides(ctx, result) {
        const rows = TnxCheckFlow._overrideRows(ctx);
        if (rows.length) result.overrideRows = rows;
    }

    /**
     * この判定で払う消費の計画。使用回数を消費しない効果(uses.free.<識別キー>)が働いていれば、その技能の行を
     * 外す(判定の画面で足した技能で決まることもあるので、判定を行うときに決める)。
     * @returns {Array<object>}
     */
    static _consumeUsesOf(ctx, actor) {
        const plan = ctx?.consumeUses ?? [];
        if (!plan.length) return plan;
        const free = gatherUsesFreeKeys(collectActorEffectBuffs(actor), TnxCheckFlow._checkContext(actor, ctx));
        return free.size ? plan.filter(r => Number(r?.amount) < 0
            || !(r?.kind === "uses" && free.has(actor.items?.get?.(r.itemId)?.system?.identificationKey))) : plan;
    }

    /** 判定した人の効果で、攻撃・対決の対決欄を変える(対決不可・リアクションの組み合わせの禁止)。カードを出す前に決める */
    static _settleConfrontation(ctx, actor) {
        if (!ctx?.attack) return;
        ctx.attack.confrontation = confrontationWithEffects(ctx.attack.confrontation ?? [], collectActorEffectBuffs(actor), TnxCheckFlow._checkContext(actor, ctx));
    }

    /**
     * ほかの技能の効果に連動して付ける効果(system.grant.with・system.grant.withItem。rules/linked-grants.mjs)を、
     * この判定のカードの効果の欄(攻撃・対決は ctx.attack.usageEffects、それ以外は ctx.usageEffects)に足す。
     * 前に足した行は入れ替える(再判定で二重にしない)。足すものが無ければ前に足した行を外すだけ。
     */
    static async _applyLinkedGrants(actor, ctx) {
        if (!actor || !ctx) return;
        const holder = ctx.attack ?? ctx;
        const effects = collectActorEffectBuffs(actor);
        const hasKeys = effects.some(e => (e.changes ?? []).some(c => /^system\.grant\.with/.test(String(c?.key ?? ""))));
        if (!hasKeys && !(holder.usageEffects?.effects ?? []).some(e => e?.linked)) return;
        const refs = await TnxCheckFlow._linkedGrantTargets(ctx);
        const targets = [];
        for (const r of refs) {
            let doc = null;
            try { doc = globalThis.fromUuidSync?.(r.uuid, { strict: false }) ?? null; } catch { doc = null; }
            const target = doc?.actor ?? doc;
            targets.push({ uuid: r.uuid, name: r.name, facts: target ? targetStateFacts(target, actor) : {} });
        }
        const { gatherLinkedGrantRows } = await import("../data/item/helpers.mjs");
        const { linkedConditionEntry, linkedItemSpec, linkedSourceUsage, mergeLinkedEntries } = await import("../rules/linked-grants.mjs");
        const rows = hasKeys ? gatherLinkedGrantRows(effects, TnxCheckFlow._checkContext(actor, ctx), targets) : [];
        const entries = [];
        for (const row of rows) {
            if (row.scope === "grantWith") { entries.push(linkedConditionEntry(row)); continue; }
            const spec = linkedItemSpec(row);
            const item = spec ? actor.items.get(spec.itemId) : null;
            if (!item) continue;
            // そのアイテムを使ったのと同じ効果: 効果を持つ最初の用途の「適用される効果」(用途が無ければ、置いた付ける元の効果)
            const usage = linkedSourceUsage(item);
            if (!usage) continue;
            const { resolveUsageEffectData } = await import("./usage-effects.mjs");
            for (const e of resolveUsageEffectData(actor, item, { ...usage, damageEffects: [] })) {
                entries.push({ ...e, name: `${e.name}（${spec.by}）`, grantTarget: spec.grantTarget, timing: spec.timing,
                    linked: true, onlyTargets: spec.onlyTargets });
            }
        }
        holder.usageEffects = mergeLinkedEntries(holder.usageEffects ?? null, entries, refs, actor.uuid);
    }

    /** 連動して付ける効果の付け先の候補: 攻撃・対決は対象、それ以外は効果の欄の対象・リアクションの相手・ターゲット */
    static async _linkedGrantTargets(ctx) {
        const ref = (uuid, name) => ({ uuid, name: name ?? "" });
        if (ctx.attack) return (ctx.attack.targets ?? []).filter(t => t?.uuid).map(t => ref(t.uuid, t.name));
        if (ctx.usageEffects?.targets?.length) return ctx.usageEffects.targets.map(t => ref(t.uuid, t.name));
        if (Array.isArray(ctx.usageEffectTargets) && ctx.usageEffectTargets.length) return ctx.usageEffectTargets.map(t => ref(t.uuid, t.name));
        // リアクション: 攻撃・判定した人(リアクションの効果は相手へ返す)
        const msg = ctx.reaction?.attackMessageId ? game.messages.get(ctx.reaction.attackMessageId) : null;
        const attackerUuid = msg?.getFlag(SYSTEM_ID, "attackCheck")?.attackerUuid
            ?? game.actors.get(msg?.getFlag(SYSTEM_ID, "checkRecheck")?.actorId ?? "")?.uuid ?? null;
        if (attackerUuid) {
            const doc = await fromUuid(attackerUuid).catch(() => null);
            const a = doc?.actor ?? doc;
            return a ? [ref(a.uuid, a.name)] : [];
        }
        return (ctx.checkTargetUuids ?? []).map(uuid => {
            let doc = null;
            try { doc = globalThis.fromUuidSync?.(uuid, { strict: false }) ?? null; } catch { doc = null; }
            return ref(uuid, (doc?.actor ?? doc)?.name);
        });
    }

    /** 判定の対象の状態(条件 target.* が読む)。攻撃は攻撃の対象、それ以外は開いたときのターゲット */
    static _targetFacts(actor, ctx) {
        const uuids = ctx?.attack?.isAttack ? (ctx.attack.targets ?? []).map(t => t?.uuid) : (ctx?.checkTargetUuids ?? []);
        const out = [];
        for (const uuid of uuids) {
            if (!uuid) continue;
            let doc = null;
            try { doc = globalThis.fromUuidSync?.(uuid, { strict: false }) ?? null; } catch { doc = null; }
            const target = doc?.actor ?? doc;
            if (target) out.push(targetStateFacts(target, actor));
        }
        return out;
    }

    static _isReactionCheck(ctx) {
        return !!ctx && (!!ctx.reaction || isReactionType(ctx.usageType));
    }

    static _buildAbilitiesCtx(actor, ctx = null) {
        const sys       = actor.system;
        const reaction  = TnxCheckFlow._isReactionCheck(ctx);
        const abilities = {};
        for (const key of ["reason", "passion", "life", "mundane"]) {
            const ab = sys[key] ?? {};
            abilities[key] = {
                totalValue:   ab.total        ?? 0,
                // リアクションの判定ではリアクションでだけ無視するBSの制御値への修正を除いた値
                totalControl: (reaction ? ab.totalControlReaction : undefined) ?? ab.totalControl ?? 0,
            };
        }
        return abilities;
    }

    /**
     * 判定バフ(check./controlCheck.)を収集し、達成値に加える合計を返す。
     * アクター自身＋全所有アイテムの effects を集め、判定種別に応じた criteria で照合する。
     * 同一効果の重複適用は不可(effect identity 単位・最大採用)。stackable はスタック。
     * @param {Actor} actor
     * @param {object} ctx  判定コンテキスト(type / skillIds 等)
     * @param {string} abilityKey  スートから決まる能力値キー
     * @returns {{total:number, sources:Array<{name:string, value:number}>, ignored:?object}} ignored=この判定で受けない修正
     */
    static _computeCheckBonus(actor, ctx, abilityKey, formulaOptions = {}) {
        if (!actor) return { total: 0, sources: [] };
        const criteria = TnxCheckFlow._checkCriteria(actor, ctx, abilityKey);
        const context = TnxCheckFlow._checkContext(actor, ctx);
        const effects = checkEffectBuffs(actor, context);
        const evaluate = createEffectBonusEvaluator(actor, { ...formulaOptions, context });
        // この判定で受けない修正(〈不屈の盾〉〈ウルトラリラックス〉)は 0 にして、理由を内訳に残す
        const ignored = gatherIgnoredCheckMods(effects, context);
        const withoutIgnored = (rows, from = {}) => rows.map(r => {
            const note = ignoredCheckModNote(ignored, { value: r.value, ...from });
            return note ? { name: r.name, value: 0, note } : r;
        });
        const gather = (list, styleSkill = false) => withoutIgnored(gatherCheckBonusSources(list, criteria, evaluate, context), { styleSkill });
        const sources = ignored.styleSkill || ignored.styleSkillMinus
            ? [...gather(effects.filter(e => !effectFromStyleSkill(e))), ...gather(effects.filter(effectFromStyleSkill), true)]
            : gather(effects);

        // コンディション(BS)由来の達成値修正を合流する(酩酊=上方判定 -n、萎縮/憎悪=攻撃判定。
        // 萎縮/憎悪の発火に必要な isAttack/targetMatched は攻撃判定モデル(攻撃フロー)が供給する)。
        const conditions  = TnxCheckFlow._gatherConditions(actor, ctx);
        const upward      = ctx.type !== "controlCheck";
        // 特定技能への達成値ペナルティ(眼部損傷)照合用: 参加技能(組み合わせ含む)の識別キー。
        const skillKeys = (ctx.skillIds ?? [])
            .map(id => actor.items.get(id)?.system?.identificationKey)
            .filter(Boolean);
        const isBs = c => c.def?.group === "bs"; // バッドステータスによる修正だけを受けない判定がある(〈悪辣〉)
        const conditionRows = list => gatherConditionCheckSources(list, {
            upward,
            majorAction:   isMajorActionTiming(ctx.usageTiming), // 狼狽(メジャーアクションの判定の達成値)
            isAttack:      ctx.attack?.isAttack === true || ctx.isAttack === true,
            targetUuids:   ctx.attack?.targets?.map(t => t.uuid),
            targetMatched: ctx.targetMatched === true,
            skillKeys,
        });
        const jamSource = TnxCheckFlow._computeJammingSource(actor, conditions, upward);
        const condSources = [...withoutIgnored([...conditionRows(conditions.filter(isBs)), ...(jamSource ? [jamSource] : [])], { bs: true }),
            ...conditionRows(conditions.filter(c => !isBs(c)))];
        // 攻撃する側からのドッジの達成値の修正: 攻撃の記録で数値になったものを修正行として加える
        const attackFlags = ctx.reaction?.attackMessageId
            ? globalThis.game?.messages?.get?.(ctx.reaction.attackMessageId)?.getFlag?.(SYSTEM_ID, "attackCheck") : null;
        const all = [...sources, ...condSources,
            ...withoutIgnored([...opposingDodgeSources(attackFlags, ctx.reaction), ...TnxCheckFlow._reactionAgainstSources(actor, ctx)])];
        return { total: all.reduce((s, e) => s + e.value, 0), sources: all, ignored };
    }

    /**
     * リアクションの判定に、リアクションした判定をしたキャラクターの効果 system.check.reactionAgainst を加える
     * (メンタリスト「あなたが行なう判定に対して行なうリアクションで〈隠密〉を組み合わせた場合、－3」)。
     * 条件はリアクションの文脈で読み、値は判定した人の式で読む。
     * @returns {Array<{name:string, value:number}>}
     */
    static _reactionAgainstSources(actor, ctx) {
        if (!ctx?.reaction?.attackMessageId) return [];
        const message = globalThis.game?.messages?.get?.(ctx.reaction.attackMessageId);
        const uuid = reactionOriginUuid(message);
        let origin = null;
        try { origin = uuid ? globalThis.fromUuidSync?.(uuid, { strict: false }) ?? null : null; } catch { origin = null; }
        if (!origin || origin === actor) return [];
        return gatherReactionAgainstSources(collectActorEffectBuffs(origin), createEffectBonusEvaluator(origin),
            TnxCheckFlow._checkContext(actor, ctx));
    }

    /**
     * 電子妨害(computed)による達成値修正を {name, value} で返す。
     * 準備中アウトフィットを記述子化し computeJammingPenalty で算出。強度違いは最大 n。
     * @returns {{name:string, value:number}|null}
     */
    static _computeJammingSource(actor, conditions, upward) {
        if (!upward || !actor) return null;
        const jammers = (conditions ?? []).filter(c => c.active && c.kind === "interference");
        if (!jammers.length) return null;
        const n = Math.max(...jammers.map(c => c.magnitude || 0));
        // 準備中(または準備不要=部位「-」)のアウトフィット。コンバインした2つは1つとして数える
        const prepared = preparedOutfitDescriptors(actor.items ?? []);
        const penalty = computeJammingPenalty(n, prepared, { isGhost: actor.system?.isGhost === true });
        if (!penalty) return null;
        return { name: jammers.find(c => c.name)?.name || "電子妨害", value: -penalty };
    }

    /**
     * アクター自身＋全所有アイテムの effects から condition(BS・戦闘不能)を読み取る。
     * @param {Actor} actor
     * @returns {Array<object>} readCondition() 済みの配列
     */
    static _gatherConditions(actor, ctx = null) {
        if (!actor) return [];
        // 実効コンディションのうち、無視ゲート済み(effectIgnored)を除いた=効果が実際に適用される行。
        // 存在自体(バッヂ表示・回復)は別経路(getEffectiveConditions を経由=ignore ゲートの単一正本)。
        // ここは達成値ペナルティ・電子妨害・重圧ブロックの消費に使う。
        // リアクションの判定では、リアクションの判定でだけ無視するもの(ignore.bs.<種別>.reaction)も無視する。
        // 判定についての条件(ignore.bs[combined.close_wounds==1] など)は、この判定の文脈で見る
        return getEffectiveConditions(actor, { reaction: TnxCheckFlow._isReactionCheck(ctx),
            context: ctx ? TnxCheckFlow._checkContext(actor, ctx) : null }).filter(c => !c.effectIgnored);
    }

    /**
     * カード選択後に報酬点の消費数を入力させる。
     * 報酬点が 0 の場合や制御判定・スート不一致の場合は呼び出さない。
     * ダイアログをキャンセルした場合は 0 を返す。
     * @param {number} bountyAvailable
     * @returns {Promise<number>}
     */
    static async _promptBountyUsage(bountyAvailable, { baseAchievement = null } = {}) {
        if (!bountyAvailable || bountyAvailable <= 0) return 0;

        const spinnerContent = await foundry.applications.handlebars.renderTemplate(
            "systems/tokyo-nova-axleration/templates/dialog/amount-input-dialog.hbs",
            { label: `使用する報酬点（0〜${bountyAvailable}）`, initialValue: 0, min: 0, max: bountyAvailable },
        );

        const achievementRow = baseAchievement !== null
            ? `<p>現在の達成値: <strong>${baseAchievement}</strong>（報酬点1点 = +1 加算）</p>`
            : `<p>報酬点を消費すると達成値に加算されます（1点 = +1）。</p>`;

        const result = await foundry.applications.api.DialogV2.wait({
            window:   { title: "報酬点の使用" },
            classes:  ["tokyo-nova", "tnx-amount-dialog"],
            position: { width: 480 },
            content:  `${achievementRow}${spinnerContent}`,
            actions: {
                decrement: (_event, target) => {
                    target.closest(".number-input-spinner")?.querySelector("input[type='number']")?.stepDown();
                },
                increment: (_event, target) => {
                    target.closest(".number-input-spinner")?.querySelector("input[type='number']")?.stepUp();
                },
            },
            buttons: [
                {
                    action:   "ok",
                    icon:     "fas fa-check",
                    label:    "確定",
                    default:  true,
                    callback: (_event, _button, dialog) => {
                        const raw = parseInt(dialog.element.querySelector("[name=amount]")?.value) || 0;
                        return Math.max(0, Math.min(raw, bountyAvailable));
                    },
                },
                {
                    action:   "cancel",
                    icon:     "fas fa-times",
                    label:    "使用しない",
                    callback: () => 0,
                },
            ],
            close: () => 0,
        });

        // 確定は 0 以上の数値(0=使わない)。中止(false / null)も 0 として扱う
        return Number.isInteger(result) ? result : 0;
    }

    // 使用回数の消費: 全ての消費は用途の消費先設定(consumeTargets)からのみ発生し、
    // 解決・確認・適用は usage-consumption.mjs が担う(ctx.consumeUses には適用可能な平プランが入る)

    static async _execute({ card, cardCheckValue, suit, ctx, fromDeck = false, trumpUsed = false, trumpCardId = null, suitMismatch = false, suitChangedFrom = null, cardOverride = null }) {
        if (Number.isFinite(cardCheckValue) && Number.isSafeInteger(cardOverride?.modifier)) {
            cardCheckValue += cardOverride.modifier;
        }
        const actor = game.actors.get(ctx.actorId);
        ctx.fromDeck = fromDeck === true; // 条件 card.fromDeck(スーパークール)
        if (!actor) {
            ui.notifications.error("判定するキャストが見つかりません。");
            TnxCheckFlow.cancel();
            return false;
        }

        const modifierError = TnxCheckFlow._refreshUsageModifiers(ctx, actor);
        if (modifierError) { ui.notifications.warn(modifierError); return false; }
        const reactionError = TnxCheckFlow._reactionBlockReason(ctx);
        if (reactionError) { ui.notifications.warn(reactionError); return false; }

        // 重圧(BS): 該当能力値を使う上方判定を完全にブロックする。
        // 判定に転送された(切り札リマップ後の) suit から能力値を拾う。カード実体は読まない。
        // ブロック時はカードを出さず判定状態も維持し、別カードを選び直せるようにする。
        let conditionError = TnxCheckFlow._conditionBlockReason(ctx, actor);
        if (!conditionError && !suitMismatch && ctx.type !== "controlCheck") {
            const block = getCheckBlock(TnxCheckFlow._gatherConditions(actor, ctx), {
                upward: true, ability: SUIT_TO_ABILITY[suit],
            });
            if (block.blocked) {
                conditionError = `「${block.by}」により、その能力値を使う判定はできません。別のスートのカードを使ってください。`;
            }
        }
        if (conditionError) {
            if (fromDeck && !ctx.suitReplay) {
                try {
                    if (!await card.recall()) throw new Error("元のカードが見つかりません");
                } catch (error) {
                    ui.notifications.error(`${conditionError} カードを戻せなかったため、RLは山札と捨て札を確認してください（${error.message}）。`);
                    return false;
                }
            }
            await TnxCheckFlow.noticeBlocked(conditionError);
            return false;
        }

        if (suitMismatch && !fromDeck && !ctx.suitReplay) {
            const decision = await foundry.applications.api.DialogV2.wait({
                window: { title: "スート不一致" },
                content: "<p>このカードを出すと判定は不成立（達成値0）で確定します。</p>",
                buttons: [
                    { action: "cancel", label: "判定をキャンセル", default: true },
                    { action: "play", label: "不成立でカードを出す" },
                ],
                rejectClose: false,
            });
            if (TnxCheckFlow._context !== ctx) return false;
            if (decision !== "play") { TnxCheckFlow.cancel(); return false; }
        }
        if (ctx.attack?.stunDeclared && ctx.attack.targets?.length > 1) {
            ctx.attack.targets = ctx.attack.targets.slice(0, 1);
        }
        // 使用回数を消費しない技能・対決欄を変える効果は、判定の画面で足した技能も含めてここで決める
        if (!ctx.isRecheck) ctx.consumeUses = TnxCheckFlow._consumeUsesOf(ctx, actor);
        TnxCheckFlow._settleConfrontation(ctx, actor);
        // メジャーアクションは、その分の AR と同時に払う用途のコストの AR を合わせて0未満にならないこと
        //。起動時にも確かめているが、カードを出すまでに AR が変わることがある
        if (!ctx.isRecheck && !ctx.majorChecked && isMajorActionTiming(ctx.usageTiming)) {
            const arCost = (ctx.consumeUses ?? []).filter(r => r.kind === "ar" && !r.after && r.actorId === actor.id)
                .reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
            if (!TnxCombat.canPerformMajorAction(actor, { arCost })) {
                if (fromDeck) {
                    try { await card.recall(); }
                    catch { ui.notifications.warn("カードの返却をRLが確認してください。"); }
                }
                await noticeDialog({ title: "メジャーアクションを行えません",
                    content: `<p>AR が足りないため、メジャーアクションを行えません（現在の AR ${Number(actor.system?.actionRank?.value) || 0}）。</p>` });
                return false;
            }
            ctx.majorChecked = true;
        }
        // 消費行の解決前／解決後: 解決前の行だけを今払う。解決後の行は成否が決まって効果が
        // 確定した時(攻撃はダメージの確定時)に、判定の結果を入れて量を決め直して払う。再判定は解決後の消費を起こさない
        const beforeUses = (ctx.consumeUses ?? []).filter(r => !r.after);
        const afterUses = ctx.isRecheck ? [] : (ctx.consumeUses ?? []).filter(r => r.after);
        const afterConsume = afterUses.length ? { itemId: ctx.sourceItemId ?? "", usageId: ctx.sourceUsageId ?? "",
            rows: afterUses.map(r => ({ index: r.index, key: r.key, ...(Number.isFinite(r.anyValue) ? { anyValue: r.anyValue } : {}) })) } : null;
        // 消費した点数(@consumed.<行番号>)。用途自身の消費行の分。再判定は元の判定の値を引き継ぐ
        if (!ctx.isRecheck) ctx.consumedAmounts = consumedAmountsOf((ctx.baseConsumeUses ?? []).filter(r => !r.after), ctx.consumeTargetCount ?? 0);
        const consumedAmounts = ctx.consumedAmounts ?? {};
        // 支払いの再試行中は同じカードと計画を保持する。手札・メジャー行動の確定は支払い後。
        if (beforeUses.length) {
            if (ctx.settlingCost) return false;
            ctx.settlingCost = true;
            try { await applyConsumptionPlan(beforeUses); }
            catch {
                if (fromDeck) {
                    try { await card.recall(); }
                    catch { ui.notifications.warn("コスト確定失敗後のカード返却をRLが確認してください。"); }
                }
                return false;
            } finally { delete ctx.settlingCost; }
        }
        // ダイアログを閉じて判定状態をクリア（カード選択後に即時）
        TnxCheckFlow._context   = null;
        TnxCheckFlow._trumpMode = false;
        TnxCheckFlow._closeDialog();

        // 手札からカードをプレイ（山札から判定の場合は既に捨て札にある。出し直しは元のカードのまま）
        if (!fromDeck && !ctx.suitReplay) {
            if (trumpCardId) await TnxActionHandler.useTrump(trumpCardId);
            await TnxActionHandler.playCard(card.id);
            // 手札を使用した直後に上限まで自動補充
            await TnxActionHandler.autoReplenishHand();
        }

        game.tnx.hud?.render(false);

        // メジャーアクション: カードプレイ＝確定トリガーでメジャーが実行された。
        // メジャータイミングの用途なら本人の AR の消費を決める(プロセス終了時に AR−1＋CSカレント0・
        // 1プロセスにつき一度)。カット進行中でなければ no-op。成否・スート不一致は問わない(実行済みだから)。
        if (!ctx.isRecheck && isMajorActionTiming(ctx.usageTiming)) await TnxCombat.markMajorAction(actor);

        // 《不可知》: 宣言で立てた「次の行動」の印をこの判定で消費し、結果に載せて攻撃カード・
        // ダメージカードへ運ぶ(リアクション不可・ダメージの状態に神業由来の印)。AR・CSカレントは
        // 割り込み機構(consumesAr=偽の挿入メイン)が担うのでここでは触らない
        const insensibleBy = actor.getFlag(SYSTEM_ID, "insensible") ?? null;
        if (insensibleBy) await actor.unsetFlag(SYSTEM_ID, "insensible");

        // 能力値コンテキストを先に構築（報酬点プレビュー計算と本計算で共用）
        const abilitiesCtx = suitMismatch ? null : TnxCheckFlow._buildAbilitiesCtx(actor, ctx);

        // 目標値「制御値」の用途: 対象の、出したスートの能力値の制御値を目標値にする(攻撃に限らない)
        if (ctx.controlTargetRef && !suitMismatch && ctx.type !== "controlCheck") {
            const target = await fromUuid(ctx.controlTargetRef.uuid).catch(() => null);
            if (target) ctx.targetValue = TnxCheckFlow._controlTargetValue(target, SUIT_TO_ABILITY[suit], actor, ctx);
        }
        // 判定バフ(check 時・同一効果の重複適用不可)を算出。内訳(sources)はチャットの内訳表示に使う
        const cardNumeric = cardCheckValue === "FIXED_21" ? 11 : (Number.isFinite(cardCheckValue) ? cardCheckValue : 0);
        const partial = { cardValue: cardNumeric, consumed: consumedAmounts };
        const checkInfo  = suitMismatch ? { total: 0, sources: [] } : TnxCheckFlow._computeCheckBonus(actor, ctx, SUIT_TO_ABILITY[suit], { result: partial, withReferences: true });
        let checkBonus = checkInfo.total;
        // 用途の判定ボーナス(達成値へ加算する式)。①用途自身の修正値(専用欄・親アイテム名で
        // 帰属)②供給元つきの追加行、の順に評価。式は @item.self=用途の親アイテム・@item.<識別キー>・
        // アクター @system.*・@card(判定に使用したカードの値=カードプレイ後のため参照可)を
        // 参照可。内訳に「判定ボーナス（供給元名）」として載せる。判定確定前のため @diff/@achievement は 0
        if (!suitMismatch) {
            const parentItem = ctx.sourceItemId ? actor.items.get(ctx.sourceItemId) : null;
            // 判定の文脈(武器の欄の条件・式の値に足す効果の条件 combined.*)
            const checkContext = TnxCheckFlow._checkContext(actor, ctx);
            const self = await evaluateSelfBonus(ctx.checkBonusSelf, actor, partial, null, parentItem, null,
                { withReferences: true, stackable: ctx.checkBonusSelfStackable === true, context: checkContext });
            // この判定で受けない修正(〈不屈の盾〉〈ウルトラリラックス〉)
            const ignoreNote = (value, item) => ignoredCheckModNote(checkInfo.ignored, { value, styleSkill: item?.type === "styleSkill" });
            const selfNote = self ? ignoreNote(self.value, parentItem) : "";
            if (self) {
                if (!selfNote) checkBonus += self.value;
                checkInfo.sources.push({ ...(selfNote ? { value: 0, note: selfNote } : self), name: `判定ボーナス（${self.name}）` });
            }
            if (ctx.checkBonuses?.length) {
                // 武器の欄の「条件」は、効果の条件と同じくこの判定の文脈で確かめる(self.* は武器の持ち主)
                const when = (text, row) => conditionTextMet(text, { bearer: actor.items.get(row.origin?.itemId) ?? actor }, checkContext);
                const { total, sources } = await evaluateBonusRows(ctx.checkBonuses, actor, partial, null, null, parentItem, { withReferences: true, when, context: checkContext,
                    ignoreNote: (value, row) => ignoreNote(value, actor.items.get(row.origin?.itemId)) });
                checkBonus += total;
                for (const s of sources) checkInfo.sources.push({ ...s, name: `判定ボーナス（${s.name}）` });
            }
            const baseline = [canonicalFormulaReference("check.card", { actor }),
                canonicalFormulaReference(`abilities.${SUIT_TO_ABILITY[suit]}.${ctx.type === "controlCheck" ? "control" : "value"}`, { actor })];
            const selected = selectFormulaContributions(checkInfo.sources, { baseline });
            checkBonus = selected.total;
            checkInfo.total = selected.total;
            checkInfo.sources = selected.sources;
            checkInfo.baseline = baseline;
        }

        // 通常の技能判定だけが、今使える報酬点を達成値へ加算できる。
        let bountyUsed = 0;
        const eligible = () => {
            if (ctx.recheckMessageId) {
                const message = game.messages.get(ctx.recheckMessageId);
                if (!message || (ctx.suitReplay ? suitReplayBlockReason(message) : TnxCheckFlow.recheckBlockReason(message))) return false;
            }
            return checkAllowsBounty(actor, ctx);
        };
        // スートを変えて出し直すときは、元の判定で使った報酬点をそのまま使う(払い直さない)
        const replayBounty = Number(ctx.suitReplay?.card?.bountyUsed) || 0;
        if (!suitMismatch && Number.isFinite(cardCheckValue) && replayBounty > 0) {
            bountyUsed = replayBounty;
        } else if (!suitMismatch && Number.isFinite(cardCheckValue) && eligible()) {
            const available = availableBounty(actor);
            if (available > 0) {
                const base = calcSkillCheck({ cardCheckValue, suit, abilitiesCtx, targetValue: ctx.targetValue,
                    checkBonus, manualMod: ctx.manualMod ?? 0 });
                const requested = await TnxCheckFlow._promptBountyUsage(available, { baseAchievement: base.achievement });
                if (eligible()) bountyUsed = await spendBounty(actor, requested, {
                    id: ctx.bountyRequestId ??= foundry.utils.randomID(),
                    check: { type: ctx.type, skillIds: ctx.skillIds ?? [], infoGathering: !!ctx.infoGathering,
                        recheckMessageId: ctx.suitReplay ? null : (ctx.recheckMessageId ?? null) },
                });
            }
        }
        // 報酬点を使ったときにだけ乗る判定の修正(条件 bounty.used・マネージメントブレイン)
        if (bountyUsed > 0) {
            const bountyContext = TnxCheckFlow._checkContext(actor, ctx, { bountyUsed: true });
            const bountyRows = gatherBountyCheckBonusSources(collectActorEffectBuffs(actor),
                TnxCheckFlow._checkCriteria(actor, ctx, SUIT_TO_ABILITY[suit]),
                createEffectBonusEvaluator(actor, { result: partial, withReferences: true, context: bountyContext }), bountyContext);
            for (const row of bountyRows) {
                checkBonus += row.value;
                checkInfo.sources.push(row);
            }
            checkInfo.total = checkBonus;
        }

        // 判定結果の計算
        let result;
        if (suitMismatch) {
            // スート不一致 → 判定不成立。不成立ゆえに達成値 0 の失敗（カードはプレイされる。
            // 差分値は成功時のみ算出される規約のため null）
            result = {
                fumble:      false,
                achievement: 0,
                cardValue:   0,
                abilityVal:  0,
                bountyUsed:  0,
                targetValue: ctx.targetValue,
                diff:        null,
                success:     false,
            };
        } else {
            if (ctx.type === "controlCheck") {
                result = calcControlCheck({ cardCheckValue, suit, abilitiesCtx, checkBonus, manualMod: ctx.manualMod ?? 0 });
            } else {
                result = calcSkillCheck({ cardCheckValue, suit, abilitiesCtx, bountyUsed, targetValue: ctx.targetValue, checkBonus, manualMod: ctx.manualMod ?? 0 });
            }
        }

        result.suitMismatch = suitMismatch;
        // 判定したカードのスート(判定のカードで決めるBS＝大音声)
        result.suit = suitMismatch ? "" : (suit ?? "");
        result.formulaContributions = { baseline: checkInfo.baseline ?? [], sources: checkInfo.sources };
        result.consumed = consumedAmounts;
        TnxCheckFlow._recordOverrides(ctx, result);

        // 代用判定: 指定と別の技能で判定した事実を結果に載せ、
        // 結果カードと要求カードの両方に明示する(可否・修正の裁定は卓)
        if (ctx.substitution) result.substitution = ctx.substitution;

        // スート変更: 元スートを結果に載せ、内訳に「スート変更（元→後）」を明示する
        if (suitChangedFrom !== null) result.suitChangedFrom = suitChangedFrom;

        // カード数字の上書き: 元→後を内訳に明示する
        if (cardOverride) result.cardOverride = cardOverride;
        if (insensibleBy) result.insensibleBy = insensibleBy;

        // 強制失敗: 登場：不可等でも
        // 判定は行える(=手札を入れ替える権利は平等)が、結果は達成値にかかわらず必ず失敗する。
        // 達成値・内訳は生かし、成否だけを落とす(理由は結果カードの成否バナーに出す)
        if (ctx.forcedFailure) {
            result.success = false;
            result.diff = null;
            result.forcedFailure = ctx.forcedFailure;
        }

        // 再判定コンテキスト: 元の構成から再実行するためのスナップショット(常時保存)。
        // 継続処理を持つ判定(リアクション/NPC取得/治療/移動/controlNegate)は状態機械のリセットが
        // 必要なため対象外
        // ほかの技能の効果に連動して付ける効果(一覧 B-13。ヘビィアクセル01・〈空ろなる中心Ⅱ〉・メイクバディ・〈宴の味〉):
        // 判定した人の効果を、この判定の文脈(組み合わせた技能・対象)で読み、カードの効果の欄に行を足す
        await TnxCheckFlow._applyLinkedGrants(actor, ctx);
        // 射程を延ばす効果で延ばしたときは、結果カードに延ばした射程を出す(〈念動手〉など)
        if (!result.rangeText) {
            const range = TnxCheckFlow.rangeInfoOf(ctx);
            if (range?.extendedBy) result.rangeText = `${range.text}（${range.extendedBy}で延長）`;
        }
        const nextCheckExpiry = { actorUuid: actor.uuid,
            entries: matchNextCheckEffects(actor, ctx.nextCheckCandidates, TnxCheckFlow._checkCriteria(actor, ctx, SUIT_TO_ABILITY[suit]),
                // 報酬点を使ったときだけ乗る効果(エンベトロープ)は、報酬点を使った判定で消える
                TnxCheckFlow._checkContext(actor, ctx, { bountyUsed: (result.bountyUsed ?? 0) > 0 })) };
        result.nextCheckExpiry = nextCheckExpiry;
        // 出したカードの記録(直前の判定のカードのスートを変える＝フォーリングスターで出し直すときに使う)。
        // この判定で消える「次の判定まで」の効果も控える(出し直す前に戻し、出し直しの判定にも効かせる)
        const expired = nextCheckExpiry.entries.map(entry => {
            const data = resolveNextCheckEntry(actor, entry)?.effect?.toObject?.();
            return data ? { itemId: entry.itemId ?? "", data } : null;
        }).filter(Boolean);
        ctx.playedCard = ctx.suitReplay
            ? { ...ctx.suitReplay.card, bountyUsed: result.bountyUsed ?? 0, expired }
            : { name: card?.name ?? "", rank: ctx.declaredRank ?? cardOverride?.to ?? (Number(card?.value) || 0),
                declared: Number.isFinite(ctx.declaredRank), fromDeck: fromDeck === true, suit: suitChangedFrom ?? suit ?? "",
                cardOverride: cardOverride ?? null, bountyUsed: result.bountyUsed ?? 0, expired };
        const recheckCtx = TnxCheckFlow._buildRecheckContext(ctx);
        // 攻撃はダメージ算出まで未解決。実体を残し、消費対象だけをカードへ運ぶ。
        if (ctx.attack?.isAttack) ctx.attack.nextCheckExpiry = nextCheckExpiry;
        // 消費した点数はダメージの式でも読む。攻撃の解決後の消費はダメージの確定時に行う(damage-flow)
        if (ctx.attack) ctx.attack.consumed = consumedAmounts;
        TnxCheckFlow._recordSkillKeys(actor, ctx);
        if (ctx.attack?.isAttack && afterConsume) ctx.attack.afterConsume = afterConsume;
        if (ctx.attack?.isAttack) {
            // 攻撃の相手への修正: 攻撃する側の式をここで数値にし、攻撃の記録に載せる
            const context = TnxCheckFlow._checkContext(actor, ctx);
            ctx.attack.opposingMods = await evaluateOpposingMods(ctx.attack, actor, result, actor.items?.get?.(ctx.sourceItemId) ?? null, context);
            // 攻撃の目標値になる対象の制御値への修正(system.opposingControl・ヴォーパル)
            ctx.attack.opposingMods.control = gatherOpposingControlSources(collectActorEffectBuffs(actor),
                createEffectBonusEvaluator(actor, { result, context }), context).map(({ name, value }) => ({ name, value }));
        }

        // チャットに結果を投稿。攻撃(ctx.attack)は通常の結果カードの代わりに攻撃カードを出す
        // (成否保留・リアクション導線つき。attack-flow は本フローを import するため動的 import)。
        // 移動(ctx.movement)も通常カードの代わりに移動結果カードを出す(達成値÷10 段階・12)。
        // 再判定(ctx.recheckMessageId)は新カードを出さず、元カードの達成値を置き換える。
        let resultMessage = null; // 通常の結果カード(情報収集の帰結行を実適用後に刻む宛先)
        if (ctx.recheckMessageId) {
            const replaced = await TnxCheckFlow._applyRecheckReplacement({ ctx, card, suit, result, cardCheckValue,
                fromDeck, trumpUsed, suitMismatch, checkSources: checkInfo.sources });
            if (!replaced) return false;
        } else if (ctx.attack) {
            const { postAttackCard } = await import("./attack-flow.mjs");
            resultMessage = await postAttackCard({ payload: ctx.attack, result, suit, cardCheckValue, card, fromDeck, trumpUsed, suitMismatch, checkSources: checkInfo.sources, recheckCtx });
        } else if (ctx.movement) {
            await postMovementCard({ payload: ctx.movement, result, suit, card, fromDeck, trumpUsed, suitMismatch, checkSources: checkInfo.sources, recheckCtx });
        } else if (!ctx.reaction || ctx.reaction.open === true) {
            // 対象ありのリアクションは通常の結果カードを出さない。書き換わった
            // シークレットリアクションカードが結果カードそのもの。再判定/修正の導線もそこへ載せる
            // (recheckCtx は下の completeReactionFromCheck がリアクションカードに保存する)。
            // 対象のない対決判定へのリアクションは**通常の結果カード**を出す——カード値・
            // 能力値等の計算内訳を持つ個別カードがリアクターごとに公開で残る(対決の帰結は能動側の
            // 対決判定カードにライブ表示)。再判定/修正の導線もこのカードに載る
            resultMessage = await TnxCheckFlow._postResultChat({ ctx, card, suit, result, fromDeck, trumpUsed, suitMismatch, checkSources: checkInfo.sources, recheckCtx });
        }

        // 完了継続の初回適用。種別・実行順・ポリシーの正本は CONTINUATIONS で、
        // ここは表を順に回すだけ。再判定(ctx.recheckMessageId)では _applyRecheckReplacement 内の
        // _rerunContinuation が種別ごとに再実行するため、ここでは二重実行しないようゲートする。
        const contEnv = {
            messageId: resultMessage?.id ?? null,
            actorId:   ctx.actorId,
            suitMismatch, recheckCtx,
            render: { skillLabel: ctx.skillLabel, card, suit, fromDeck, trumpUsed,
                      checkSources: checkInfo.sources },
        };
        const runContinuations = async (phase) => {
            if (ctx.recheckMessageId) return;
            for (const [key, cont] of Object.entries(CONTINUATIONS)) {
                if ((cont.phase ?? "afterSync") !== phase || !cont.apply || !ctx[key]) continue;
                await cont.apply(ctx[key], result, contEnv);
            }
        };

        // 要求カードへ送る前に効かせる継続(result そのものを書き換える種別=controlNegate)
        await runContinuations("beforeSync");

        // RL 要求フロー: GM に結果を送信(再判定でも要求カードは追随させるためゲートしない)。
        // FS 支援判定は、支援者が判定時に選んだ「支援する対象」を結果に載せる(per-target)。
        if (ctx.focusSupportTargetId) result.focusSupportTargetId = ctx.focusSupportTargetId;
        if (ctx.requestMessageId) {
            TnxSocketHandler.emitCheckResult(ctx.requestMessageId, ctx.actorId, result);
        }

        // 残りの継続(表の並び順が実行順)
        await runContinuations("afterSync");

        // 解決後の消費: 攻撃以外は結果が出た今。成功したとき(目標値の無い判定はファンブル等を除く)
        if (afterConsume && !ctx.attack?.isAttack && afterConsumptionApplies(result)) {
            await consumeAfterResolution(actor, afterConsume, result);
        }

        // 使うときに選んだアウトフィットを1つ消費する(グラスBEE「選択し、消費する」)。攻撃に使った武器の欄も見る。再判定では二重にしない
        if (!ctx.recheckMessageId && actor.isOwner) await consumeChosenItemsOnUse(actor, [...(ctx.skillIds ?? []), ...(ctx.attack?.attackWeaponIds ?? [])]);

        // 判定者を持たない人の判定(誰でも押せる再判定など)では、判定者の効果を消せないため触らない
        if (!ctx.attack?.isAttack) { if (actor.isOwner) await expireNextCheckEffects(actor, nextCheckExpiry); }
        else await expireResolvedAttackEffects(resultMessage ?? game.messages.get(ctx.recheckMessageId));

        return true;
    }

    static async _postResultChat({ ctx, card, suit, result, fromDeck, trumpUsed, suitMismatch = false, checkSources = [], recheckCtx = null }) {
        const actor = game.actors.get(ctx.actorId);
        const content = await TnxCheckFlow._renderResultContent({ ctx, card, suit, result, fromDeck, trumpUsed, suitMismatch, checkSources });

        return ChatMessage.create({
            content,
            speaker: actor ? ChatMessage.getSpeaker({ actor }) : undefined,
            flags: {
                [SYSTEM_ID]: {
                    checkResult: { actorId: ctx.actorId, result },
                    // 用途の適用効果(あれば)。カードに「効果を適用」ボタンを出す
                    ...(ctx.usageEffects ? { usageEffects: ctx.usageEffects } : {}),
                    // 再判定スナップショット(あれば・常時保存)。導線はコンテキストメニュー/再判定付与
                    ...(recheckCtx ? { checkRecheck: recheckCtx } : {}),
                },
            },
        });
    }

    /** 結果カードの本文を構築する(新規投稿と再判定の置き換え着地で共用)。
     *  基底コンテキスト(buildCheckCardContext=カード行・標準計算行)に結果カード固有分
     *  (成否・目標値・差分値・制御判定)を足す。 */
    static async _renderResultContent({ ctx, card, suit, result, fromDeck, trumpUsed, suitMismatch = false, checkSources = [], isRecheck = false, infoDisclosed = false }) {
        const actor = game.actors.get(ctx.actorId);
        const TYPE_LABEL = { skillCheck: "技能判定", controlCheck: "制御判定", abilityCheck: "能力値判定" };
        const isControlCheck = ctx.type === "controlCheck";
        // 登場判定・情報収集判定: 用途を持たない判定のため、専用カードは
        // 判定文脈をキーにした描画の分岐で実現する(攻撃カード・移動カードと同型)
        const appearance = appearanceCardInfo(ctx.appearance, result);
        const purchase = purchaseCardInfo(ctx.purchase, result);
        // 帰結行は開示の実適用と一致させる: 初回描画では出さず、適用後に GM が挿入する。
        // 再判定の置き換え再構築では checkResult.infoDisclosed フラグから引き継ぐ
        const infoCheck = ctx.infoGathering
            ? { title: ctx.infoGathering.title ?? "", disclosed: infoDisclosed === true }
            : null;
        return foundry.applications.handlebars.renderTemplate(
            "systems/tokyo-nova-axleration/templates/chat/check-result.hbs",
            {
                ...buildCheckCardContext({
                    skillLabel: ctx.skillLabel,
                    typeLabel:  appearance ? "登場判定"
                        : (purchase && !purchase.acquire ? "購入判定"
                        : (infoCheck ? "情報収集判定" : (CHECK_KINDS[ctx.checkKind] ?? TYPE_LABEL[ctx.type] ?? ctx.type))),
                    card, suit, result, fromDeck, trumpUsed, suitMismatch, checkSources, isRecheck,
                }),
                appearance,
                purchase,
                infoCheck,
                actor,
                actorName:    actor?.name ?? "不明",
                cardImg:      card?.img ?? "",
                isControlCheck,
                hasTargetValue: ctx.targetValue !== null,
                // 差分値の表示規約(Check_Rules): 目標値があれば判定の種類を問わず必ず表示
                diffDisplay:  Number.isFinite(result.diff) ? (result.diff >= 0 ? `+${result.diff}` : `${result.diff}`) : null,
                // 強制失敗は目標値なし(登場：不可)でも成否バナーを出す(必ず「失敗」+理由)
                showSuccess:  !isControlCheck
                    ? ((ctx.targetValue !== null || !!result.forcedFailure || !!result.reactionFailed) && !result.fumble)
                    : !result.fumble,
            }
        );
    }

    /**
     * 再判定の置き換え着地。新カードを投稿せず、元の結果カード/攻撃カードの
     * 達成値を再判定の結果で置き換える。内訳も新しい判定の構成のみに差し替える(元判定に働いた
     * 一回性の増強はルール上失われるため=事後修正 checkMods もリセット)。
     * - 攻撃: リアクションのやり直しはしない=解決済みなら保存済みの相手値で成否・差分を再解決
     *   (resolveAttackRecheckState)。ダメージ算出後は startRecheck 側でタイミング不可として弾く。
     * - 一度だけ: checkRecheck.rechecked=true(再判定系は「1度だけ」の能力)。以後の導線は閉じる。
     * - 非作者は GM へソケット委譲(applyMessagePatch・content 込み)。
     */
    static async _applyRecheckReplacement({ ctx, card, suit, result, cardCheckValue = null, fromDeck, trumpUsed, suitMismatch = false, checkSources = [] }) {
        const message = game.messages.get(ctx.recheckMessageId);
        if (!message) { ui.notifications.warn("再判定する元のカードが見つかりません。"); return false; }
        // スートを変えて出し直すのは再判定ではない(再判定したカードでもよく、再判定の印も付けない)
        const blocked = ctx.suitReplay ? suitReplayBlockReason(message) : TnxCheckFlow.recheckBlockReason(message);
        if (blocked) { ui.notifications.warn(blocked); return false; }
        // カードの「再判定」の札は、カードを出し直した結果にだけ付ける
        const isRecheck = !ctx.suitReplay || message.getFlag(SYSTEM_ID, "checkRecheck")?.rechecked === true;

        // 判定へのリアクション: リアクションのやり直しはしない=保存済みのリアクションで勝敗を導き直す
        // (対象のない対決判定へのリアクションと同じ)。負けていれば判定は失敗・達成値 0
        const crF = ctx.attack ? null : message.getFlag(SYSTEM_ID, "checkReaction");
        let checkReactionPatch = null;
        if (crF) {
            const raw = Number(result.achievement) || 0;
            const outcome = checkReactionOutcome(raw, crF.reactions ?? []);
            checkReactionPatch = { ...crF, achievement: raw, failed: outcome.failed };
            result = outcome.failed
                ? { ...result, achievement: 0, success: false, diff: null, reactionFailed: CHECK_REACTION_FAILURE }
                : { ...result, reactionFailed: null };
        }

        // 継続判定(治療/回復/controlNegate=B)の「失敗→成功のみ適用」ゲート用に旧成否を控える
        const previousResult = message.getFlag(SYSTEM_ID, "checkResult")?.result ?? {};
        const oldSuccess = previousResult.success === true;
        // Foundry はフラグのオブジェクトを再帰マージする。旧カードだけの内訳・固定値フラグを除く。
        const replacement = { ...result };
        for (const key of Object.keys(previousResult)) {
            if (!Object.hasOwn(result, key)) replacement[key] = forcedDeletion();
        }

        const patch = {
            ...(ctx.suitReplay ? {} : { [`flags.${SYSTEM_ID}.checkRecheck.rechecked`]: true }),
            ...(ctx.playedCard ? { [`flags.${SYSTEM_ID}.checkRecheck.playedCard`]: ctx.playedCard } : {}),
            // RL が代わりに書き込むとき(commitMessagePatch)は自スコープのパス形式のキーだけを通す
            [`flags.${SYSTEM_ID}.checkMods`]: forcedDeletion(),
            [`flags.${SYSTEM_ID}.checkResult`]: { actorId: ctx.actorId, result: replacement },
        };
        // 組み合わせを変えて出し直せるので、続きの処理が読む文脈も新しい判定のものにする
        for (const key of ["reaction", "covering", "damageModify"]) {
            if (ctx[key]) patch[`flags.${SYSTEM_ID}.checkRecheck.${key}`] = structuredClone(ctx[key]);
        }
        if (checkReactionPatch) patch[`flags.${SYSTEM_ID}.checkReaction`] = checkReactionPatch;

        if (ctx.attack) {
            // 命中判定は全対象で共有(複数対象一括)。再ロールした達成値で対象リスト全体を
            // 再解決し(リアクションのやり直しはしない)、上位状態も導き直す。
            const prev = message.getFlag(SYSTEM_ID, "attackCheck") ?? {};
            const { buildAttackCardContent, rebuildRecheckedTargets } = await import("./attack-flow.mjs");
            const newTargets = await rebuildRecheckedTargets(prev.targets ?? [], {
                achievement: result.achievement, fumble: result.fumble === true, suitMismatch, suit,
                controlMods: ctx.attack.opposingMods?.control ?? prev.opposingMods?.control ?? [], usageType: prev.usageType, record: ctx.attack,
                controlOnly: !isOpposedConfrontation(ctx.attack.confrontation) || !!prev.insensibleBy,
                isAttack: ctx.attack.isAttack !== false,
            });
            let overall = result.fumble ? "fumble"
                : (suitMismatch ? "miss" : ((prev.targets?.length) ? "active" : "open"));
            // 対象のない対決判定へのリアクション: 保存済みのリアクション達成値で再解決する
            // (リアクションのやり直しはしない=対象リストの再解決と同型)
            if (overall === "open") {
                if (prev.openReactions?.length) {
                    // 任意・複数化: 成立の最高達成値1件との受動有利で再導出
                    if (resolveOpenReactions(result.achievement ?? 0, prev.openReactions).failed) overall = "failed";
                } else if (prev.openReaction?.resolved && prev.openReaction.mode) {
                    // 旧形式(先着1件)の互換
                    const { hit } = resolveOpposed(result.achievement ?? 0, prev.openReaction.reactionAchievement ?? 0);
                    if (!hit) overall = "failed";
                }
            }
            // 移動: 達成値10未満(=0段階)はその時点で移動失敗=判定失敗扱い。
            // 再判定で回復すれば failedReason も外す
            if (ctx.attack.movement && overall !== "fumble" && overall !== "miss") {
                const movementFailed = movementStagesFromAchievement(Number(result.achievement) || 0) === 0;
                if (movementFailed) overall = "failed";
                patch[`flags.${SYSTEM_ID}.attackCheck.failedReason`] = movementFailed ? "movement" : null;
            }
            // 対象なしの対決で openReactions が未作成(作成時に全体失敗/移動失敗だった)なら、
            // 仕切り直しで器を敷く=回復時にリアクション導線が開くように
            if (!(prev.targets?.length) && !prev.openReactions
                && overall !== "fumble" && overall !== "miss") {
                if (isOpposedConfrontation(ctx.attack.confrontation) && !prev.insensibleBy) {
                    patch[`flags.${SYSTEM_ID}.attackCheck.openReactions`] = [];
                }
            }
            patch.content = await buildAttackCardContent({
                payload: ctx.attack, result, suit, card, fromDeck, trumpUsed, suitMismatch, checkSources, isRecheck,
            });
            patch[`flags.${SYSTEM_ID}.attackCheck.achievement`] = result.achievement;
            patch[`flags.${SYSTEM_ID}.attackCheck.cardValue`] =
                cardCheckValue === "FIXED_21" ? 11 : (Number.isFinite(cardCheckValue) ? cardCheckValue : 0);
            patch[`flags.${SYSTEM_ID}.attackCheck.suit`] = suit;
            patch[`flags.${SYSTEM_ID}.attackCheck.state`] = overall;
            patch[`flags.${SYSTEM_ID}.attackCheck.targets`] = newTargets;
            for (const key of ["damageBonuses", "damageBonusSelf", "damageBonusSelfStackable",
                "damageBonusSelfCondition", "damageType", "damageTypeOptions", "opposingMods"]) {
                if (ctx.attack[key] !== undefined) patch[`flags.${SYSTEM_ID}.attackCheck.${key}`] = ctx.attack[key];
            }
            if (ctx.attack.isAttack) patch[`flags.${SYSTEM_ID}.attackCheck.nextCheckExpiry`] = result.nextCheckExpiry;
        } else if (ctx.movement) {
            // 操縦移動は通常結果カードでなく移動カード。達成値÷10 段階を新達成値で描き直す(表示のみ=A)
            patch.content = await buildMovementCardContent({
                payload: ctx.movement, result, suit, card, fromDeck, trumpUsed, suitMismatch, checkSources, isRecheck,
            });
        } else if (ctx.reaction && ctx.reaction.open !== true) {
            // 対象ありのリアクション: 元カードが「リアクション判定の結果カード」。本文を基底＋対決情報で
            // 再構築する(内訳も新しい判定の構成に差し替え)。対決の再解決・フラグ更新は
            // 下の _rerunContinuation(completeReactionFromCheck allowResolved)が行う。
            // 対象のない対決判定へのリアクションは通常の結果カードのため下の通常再描画に乗せる
            const { buildReactionResultContent } = await import("./attack-flow.mjs");
            const rf = message.getFlag(SYSTEM_ID, "attackReaction");
            if (rf) {
                patch.content = await buildReactionResultContent({
                    reactionFlags: rf, mode: ctx.reaction.mode,
                    skillLabel: ctx.skillLabel, card, suit, result,
                    fromDeck, trumpUsed, suitMismatch, checkSources, isRecheck,
                });
                patch[`flags.${SYSTEM_ID}.attackReaction.contentResolved`] = true;
            }
        } else {
            patch.content = await TnxCheckFlow._renderResultContent({
                ctx, card, suit, result, fromDeck, trumpUsed, suitMismatch, checkSources, isRecheck,
                infoDisclosed: message.getFlag(SYSTEM_ID, "checkResult")?.infoDisclosed === true,
            });
        }

        // フラグ・本文の更新(非作者・非GM は GM へ委譲=applyMessagePatch)
        await TnxCheckFlow._resolveReactionEffects(message, patch);
        // RL が許可しなかった・依頼が届かなかったときは、カードは元のまま。続きの処理もしない
        if (await TnxSocketHandler.applyMessagePatch(message, patch) === false) return false;
        // 作者でも RL でもない人が再判定したときは、書き込んだ RL の側が続きの処理を行う(commitCardUpdate)
        if (game.user.isGM || message.isAuthor) {
            await TnxCheckFlow._finishRecheck(message, ctx, { ...result, suitMismatch }, { oldSuccess, suit });
        }
        return true;
    }

    /**
     * 再判定をカードに書き込んだあとの処理。カードを書き込んだ側(RL か作者)で行う。
     * @param {ChatMessage} message 再判定したカード
     * @param {object} cc 判定の文脈(ctx か、カードに控えた checkRecheck)
     * @param {object} result 新しい判定結果
     * @param {{oldSuccess?:boolean, suit?:?string}} [opts] oldSuccess=再判定の前の成否
     */
    static async _finishRecheck(message, cc, result, { oldSuccess = false, suit = message.getFlag(SYSTEM_ID, "attackCheck")?.suit ?? null } = {}) {
        // 攻撃の再判定: 未解決の個別リアクションカードを新しい攻撃達成値へ追従(全体失敗なら削除)
        if (cc?.attack) {
            const { refreshReactionCardsAfterRecheck } = await import("./attack-flow.mjs");
            await refreshReactionCardsAfterRecheck(message, {
                achievement: result.achievement, suit,
                wholeFail: result.fumble === true || result.suitMismatch === true,
            });
        }
        // 継続処理の再実行(リアクション対決再解決/治療等の失敗→成功のみ適用/NPC・移動は表示のみ)
        await TnxCheckFlow._rerunContinuation(cc, result, { oldSuccess, messageId: message.id });
    }

    /**
     * 再判定(カードを出し直して判定値を再決定)用のコンテキストを、
     * 結果カードのフラグに保存できる形で組み立てる。**スナップショットは常時保存**する
     * (結果カードの右クリックメニューの再判定・達成値の修正が判定後に働くための前提)。
     * 継続処理を持つ判定の再判定(全種対応)。継続文脈を rc に載せ、
     * 再判定/修正の着地で `_rerunContinuation` が種別ごとに再実行する(ポリシーは CONTINUATIONS)。
     * よって除外はしない(スナップショットは常時保存)。
     * @param {object} ctx 判定コンテキスト
     * @returns {object|null}
     */
    static _buildRecheckContext(ctx) {
        const cont = {};
        for (const k of Object.keys(CONTINUATIONS)) {
            if (ctx[k]) cont[k] = ctx[k];
        }
        return {
            allowNumberChange: ctx.allowNumberChange === true,
            checkKind:       ctx.checkKind ?? "",   // 判定ダイアログで選んだ判定の種類(条件 kind.<種類>)
            allowSuitChange: ctx.allowSuitChange === true, // スート変更可能(用途の設定・再判定でも維持)
            usageAllowsSuitChange: ctx.usageAllowsSuitChange,
            type:            ctx.type,
            actorId:         ctx.actorId,
            skillIds:        ctx.skillIds ?? [],
            skillLabel:      ctx.skillLabel ?? "",
            validSuits:      ctx.validSuits ?? [],
            targetValue:     ctx.targetValue ?? null,
            editableTargetValue: ctx.editableTargetValue === true,
            usageSettingsInput: ctx.usageSettingsInput,
            usageType: ctx.usageType,
            usageKind: ctx.usageKind,
            attackWeaponKind: ctx.attackWeaponKind,
            usageTiming: ctx.usageTiming,
            usageTarget: ctx.usageTarget ?? "",
            usageExtraCheckBonuses: ctx.usageExtraCheckBonuses,
            checkBonuses:    ctx.checkBonuses ?? [],
            checkBonusSelf:  ctx.checkBonusSelf ?? "",
            checkBonusSelfStackable: ctx.checkBonusSelfStackable === true,
            sourceItemId:    ctx.sourceItemId ?? "",
            sourceUsageId:   ctx.sourceUsageId ?? "",
            consumedAmounts: ctx.consumedAmounts ?? {},
            substitution:    ctx.substitution ?? null,
            manualMod:       ctx.manualMod ?? 0,
            requestMessageId: ctx.requestMessageId ?? null,
            // 強制失敗: 再判定でも失敗は覆らない(判定し直す権利はあるが帰結は同じ)
            forcedFailure:   ctx.forcedFailure ?? null,
            playedCard:      ctx.playedCard ?? null, // 出したカード(フォーリングスターで出し直す)
            ...(ctx.attack ? { attack: ctx.attack } : {}),
            ...(ctx.usageEffects ? { usageEffects: ctx.usageEffects } : {}),
            ...cont, // 継続文脈(CONTINUATIONS の各キー)
        };
    }

    /**
     * 継続処理を再判定/修正の結果で再実行する。種別と再実行ポリシーは
     * CONTINUATIONS レジストリが正本。継続は1判定に1種のため、
     * 最初に見つかったキーだけを扱う。
     * @param {object} cc 継続キーを持つオブジェクト(ctx か checkRecheck スナップショット)
     * @param {object} result 新しい判定結果(success/achievement/fumble)
     * @param {{oldSuccess?:boolean}} [opts] 旧成否(rerunOnSuccessOnly の遷移ゲート)
     */
    static async _rerunContinuation(cc, result, { oldSuccess = false, messageId = null } = {}) {
        if (!cc) return;
        const key = Object.keys(CONTINUATIONS).find(k => cc[k]);
        if (!key) return;
        const def = CONTINUATIONS[key];
        if (!def.rerun) return; // npcAcquire / movement: 表示のみ(再実行なし)
        // 失敗→成功の遷移でのみ副作用を適用(冪等な除去ハンドラを再呼び)。成功→失敗は表示のみ(手動復元)
        if (def.rerunOnSuccessOnly && !(result.success === true && oldSuccess !== true)) return;
        await def.rerun(cc[key], result, { oldSuccess, actorId: cc.actorId, messageId });
    }

    /**
     * 再判定を不可にする理由を返す(なければ null)。導線(コンテキストメニュー)と
     * startRecheck 本体が共用する。
     * - 一度だけ: 再判定系は「1度だけ」の能力=置き換え済みカードは不可。
     * - ダメージ算出後: 再判定系のタイミングは「判定の成功/失敗時」であり、
     *   ダメージ算出後はタイミングが合わないため不可(巻き戻し禁止ではなくタイミング不一致が理由)。
     * @param {ChatMessage} message
     * @returns {string|null} 警告文(可能なら null)
     */
    static recheckBlockReason(message) {
        return recheckBlockReason(message);
    }

    /** リアクション・カバーの結果カードではダメージ算出の状態は元攻撃が持つ。 */
    static _damageRolledForCheck(message) {
        return damageRolledForCheck(message);
    }

    /**
     * 再判定を開始する(結果カードの右クリックメニューから。誰でも使える)。
     * 保存済みコンテキストで判定フローを開き直し(カードを出し直して判定値を再決定)、
     * 完了時に元カードの達成値を置き換える(recheckMessageId)。
     * 使用回数は元判定で消費済みのため再消費しない。
     * @param {ChatMessage} message 再判定する結果カード
     */
    static async startRecheck(message) {
        const rc = message.getFlag(SYSTEM_ID, "checkRecheck");
        if (!rc) return;
        const blocked = TnxCheckFlow.recheckBlockReason(message);
        if (blocked) { ui.notifications.warn(blocked); return; }
        const actor = game.actors.get(rc.actorId);
        if (!actor) { ui.notifications.warn("再判定するアクターが見つかりません。"); return; }
        // 誰でも再判定を始められる。カードは押した人の手札か山札から出す
        await TnxCheckFlow.open(TnxCheckFlow._recheckOpenOptions(message, rc, actor));
        return true;
    }

    /**
     * 直前の判定のカードのスートを変えて出し直す(宣言の効果。フォーリングスター)。
     * 元の判定で消えた「次の判定まで」の効果を戻し、元の判定の構成で、同じカードの数字と選んだスートで
     * 達成値を出し直して元のカードを置き換える(カードは出さない・判定のダイアログは開かない)。
     * @param {ChatMessage} message 出し直す結果カード
     * @param {string} suit 変えたあとのスート
     * @returns {Promise<boolean>} 出し直したか
     */
    static async replayWithSuit(message, suit) {
        const reason = suitReplayBlockReason(message);
        if (reason) { await TnxCheckFlow.noticeBlocked(reason); return false; }
        const rc = message.getFlag(SYSTEM_ID, "checkRecheck");
        const actor = game.actors.get(rc.actorId);
        if (!actor) { ui.notifications.warn("判定したアクターが見つかりません。"); return false; }
        await restoreExpiredEffects(actor, rc.playedCard.expired);
        return (await TnxCheckFlow.open({ ...TnxCheckFlow._recheckOpenOptions(message, rc, actor),
            suitReplay: { suit, card: rc.playedCard } })) === true;
    }

    /**
     * 出し直しの実行: 出したカードの記録から、カードの値・A の使い方・スートが合うかを決めて判定を実行する。
     * やめたとき(A の使い方を選ばなかった・使えない)は判定を閉じる。
     * @returns {Promise<boolean>}
     */
    static async _executeSuitReplay(ctx) {
        const { suit, card: played } = ctx.suitReplay;
        const card = { id: null, name: played.name, value: played.rank };
        const common = { ctx, fromDeck: played.fromDeck === true, cardOverride: played.cardOverride ?? null,
            suitChangedFrom: played.suit && played.suit !== suit ? played.suit : null };
        let ok;
        if (!TnxCheckFlow.isValidSuit(ctx, suit)) {
            ok = await TnxCheckFlow._execute({ ...common, card, cardCheckValue: null, suit, suitMismatch: true });
        } else if (Number(played.rank) === 1 && ctx.type !== "controlCheck") {
            ok = await TnxCheckFlow._handleAceChoice(card, suit, ctx, { fromDeck: common.fromDeck,
                cardOverride: common.cardOverride, suitChangedFrom: common.suitChangedFrom });
        } else {
            ok = await TnxCheckFlow._execute({ ...common, card, cardCheckValue: replayCardCheckValue(played), suit });
        }
        if (!ok && TnxCheckFlow._context === ctx) TnxCheckFlow.cancel();
        return ok === true;
    }

    /** 保存した構成(再判定のスナップショット)から、判定を開き直すときの設定を組む(再判定・出し直しで共用)。 */
    static _recheckOpenOptions(message, rc, actor) {
        const { skillIds, skillLabel, validSuits } = rc;

        let supplied = { type: rc.attack?.isAttack ? `${rc.attack.category}Attack` : "check",
            skillRefs: skillIds.map(itemId => ({ itemId })), checkBonuses: rc.checkBonuses ?? [],
            damageBonuses: rc.attack?.damageBonuses ?? [],
            checkBonusSelfStackable: rc.checkBonusSelfStackable,
            damageBonusSelfStackable: rc.attack?.damageBonusSelfStackable,
            damageBonusSelfCondition: rc.attack?.damageBonusSelfCondition,
            damageType: rc.attack?.damageType, damageTypeOptions: rc.attack?.damageTypeOptions };
        const parent = actor.items.get(rc.sourceItemId) ?? { id: rc.sourceItemId, type: "generalSkill", system: {} };
        supplied = syncUsageSkills({ ...(rc.usageSettingsInput ?? { ...supplied,
            checkBonusSelf: rc.checkBonusSelf, damageBonusSelf: rc.attack?.damageBonusSelf }),
            skillRefs: skillIds.map(itemId => ({ itemId })) }, parent, id => actor.items.get(id));
        return {
            type:            rc.type,
            usageType: rc.usageType ?? rc.usageSettingsInput?.type ?? rc.attack?.usageType ?? (rc.reaction ? "reaction" : null),
            usageKind: rc.usageKind ?? (rc.reaction ? "reaction" : rc.attack?.isAttack ? "attack" : null),
            attackWeaponKind: rc.attackWeaponKind ?? rc.attack?.attackWeaponKind,
            usageTiming: rc.usageTiming,
            usageTarget: rc.usageTarget ?? "",
            actorId:         rc.actorId,
            skillIds,
            skillLabel,
            validSuits,
            targetValue:     rc.targetValue,
            editableTargetValue: rc.editableTargetValue === true,
            consumeUses:     [], // 元判定の消費は済み
            consumedAmounts: rc.consumedAmounts ?? {},   // 元の判定で消費した点数(@consumed)
            requestMessageId: rc.requestMessageId,
            checkBonuses:    supplied.checkBonuses,
            usageSettingsInput: supplied.usageSettingsInput,
            usageExtraCheckBonuses: rc.usageExtraCheckBonuses ?? (rc.usageSettingsInput?.settingsVersion === 1
                ? (rc.checkBonuses ?? []).filter(row => !row.origin) : []),
            checkBonusSelf:  supplied.checkBonusSelf ?? rc.checkBonusSelf,
            checkBonusSelfStackable: (supplied.checkBonusSelfStackable ?? rc.checkBonusSelfStackable) === true,
            sourceItemId:    rc.sourceItemId,
            sourceUsageId:   rc.sourceUsageId,
            substitution:    rc.substitution,
            manualMod:       rc.manualMod,
            ...(rc.forcedFailure ? { forcedFailure: rc.forcedFailure } : {}),
            ...(rc.attack ? { attack: { ...rc.attack, damageBonuses: supplied.damageBonuses,
                damageBonusSelf: supplied.damageBonusSelf ?? rc.attack.damageBonusSelf,
                damageBonusSelfStackable: supplied.damageBonusSelfStackable ?? rc.attack.damageBonusSelfStackable,
                damageBonusSelfCondition: supplied.damageBonusSelfCondition ?? rc.attack.damageBonusSelfCondition,
                damageType: supplied.damageType || rc.attack.weaponDamageType || rc.attack.damageType,
                damageTypeOptions: supplied.damageTypeOptions } } : {}),
            ...(rc.usageEffects ? { usageEffects: rc.usageEffects } : {}),
            // 継続文脈を再判定の実行 ctx へ引き継ぐ(_applyRecheckReplacement が種別ごとに再実行する)。種別は CONTINUATIONS レジストリから導出
            ...Object.fromEntries(Object.keys(CONTINUATIONS)
                .filter(k => rc[k]).map(k => [k, rc[k]])),
            allowNumberChange: rc.allowNumberChange === true,
            checkKind:       rc.checkKind ?? "",
            allowSuitChange: rc.allowSuitChange === true,
            usageAllowsSuitChange: rc.usageAllowsSuitChange ?? supplied.allowSuitChange ?? false,
            isRecheck:       true,
            recheckMessageId: message.id, // 置き換え着地: 完了時に元カードの達成値を置き換える
        };
    }

    // ─── 達成値クリック待ちアクション ─────────────────────────────
    // 神業の防御(防ぐ・打ち消し・回避)の使用で「クリック待ち」モードに入り、チャットカードのクリックで発動する
    // 共通機構。kind で動作とクリック先を分岐する。
    // 排他(同時に1つ)・同じ用途の再使用でキャンセル。

    /** @type {{kind:"protect"|"negate"|"evade", actorId:string, skillItemId:string, skillName:string, usageId:string, consumeUses:Array}|null} */
    static _clickState = null;

    /** クリック待ち状態を kind 指定で覗く(発動側の判定用・damage-flow のダメージクリックが使用)。 */
    static peekAchievementAction(kind) {
        return TnxCheckFlow._clickState?.kind === kind ? TnxCheckFlow._clickState : null;
    }

    /**
     * クリック待ちモードを開始する。
     * @param {"protect"|"negate"|"evade"} kind
     * @param {Actor} actor 用途の使用者
     * @param {Item} skill 用途の親技能
     * @param {{usageId?:string, consumeUses?:Array}} [opts]
     */
    static startAchievementAction(kind, actor, skill, { usageId = "", usage = null, consumeUses = [], asOther = null } = {}) {
        const MSG = {
            // 防御タイプの神業: 発動点はそれぞれ別のカード
            protect: {
                cancel: "防御をキャンセルしました。",
                start:  `ダメージ・チャットカードの対象をクリックすると、「${skill.name}」でそのダメージを防ぎます（「${skill.name}」をもう一度使用するとキャンセル）。`,
            },
            negate: {
                cancel: "打ち消しをキャンセルしました。",
                start:  `判定結果カードの達成値、または宣言カードの効果をクリックすると、「${skill.name}」でそれを打ち消します（「${skill.name}」をもう一度使用するとキャンセル）。`,
            },
            evade: {
                cancel: "回避をキャンセルしました。",
                start:  `攻撃カードの自分の対象行をクリックすると、「${skill.name}」でその攻撃を回避します（「${skill.name}」をもう一度使用するとキャンセル）。`,
            },
        }[kind];
        if (TnxCheckFlow._clickState?.skillItemId === skill.id && TnxCheckFlow._clickState?.kind === kind) {
            TnxCheckFlow.cancelAchievementAction();
            ui.notifications.info(MSG.cancel);
            return;
        }
        // usage=待ち受け開始時の用途そのもの(他の神業として使う神業は参照先の用途を持つ)・
        // asOther=その参照先(印に添える)
        TnxCheckFlow._clickState = {
            kind, actorId: actor.id, skillItemId: skill.id, skillName: skill.name, usageId, usage, consumeUses, asOther,
        };
        document.body.classList.add("tnx-click-pending");
        ui.notifications.info(MSG.start);
    }

    static cancelAchievementAction() {
        TnxCheckFlow._clickState = null;
        document.body.classList.remove("tnx-click-pending");
    }

    /**
     * 達成値クリックの処理。クリック待ちモード中の《奇跡》の打ち消しだけが、判定の結果カードの達成値で発動する。
     * 対象選択中以外は何もしない。防ぐ・回避の発動点は別のカード(damage-flow・attack-flow 側)。
     */
    static async _onGrantAchievementClick(message) {
        if (TnxCheckFlow._clickState?.kind !== "negate") return;
        const { handleNegateAchievementClick } = await import("./miracle-flow.mjs");
        await handleNegateAchievementClick(message);
    }

    /**
     * 判定の事後修正を適用する(GM の手動修正と、判定へのリアクションの一覧の更新)。技能による事後修正
     * (用途「判定を修正」)はない。フラグの達成値を更新し、目標値つき判定は
     * 成否・差分値を再計算、攻撃カードは解決済みなら対決を再解決する(ダメージカード算出後は不可)。
     * 修正の内訳はフラグ checkMods に積み、カードにライブ描画する。
     * 事後修正された判定を再判定すると修正はリセットされる(再判定はスナップショット=元の構成から
     * 再実行するため)。
     * manual: GMメニュー「達成値を修正(手動)」からの裁定ツール経路({label,mod} 確定済み・
     * 消費なし・ダメージ算出後も制限しない)。
     */
    static async _applyCheckModify(message, { manual = null, checkReactions = null } = {}) {
        if (TnxCheckFlow.suitMismatchLocked(message)) {
            ui.notifications.warn("スート不一致で不成立のため達成値は修正できません。");
            return;
        }
        const rc = message.getFlag(SYSTEM_ID, "checkRecheck");
        const attackF = message.getFlag(SYSTEM_ID, "attackCheck");
        const checkF = message.getFlag(SYSTEM_ID, "checkResult");
        if (!checkF && !attackF) return;
        // 判定へのリアクション: checkReactions はリアクションの一覧の更新(修正値なし・行を積まない)。
        // 締切(ダメージ算出)は呼び出し側で検査済み。21固定でもリアクションに負ければ失敗する
        const crF = attackF ? null : (message.getFlag(SYSTEM_ID, "checkReaction") ?? null);
        const reactionUpdate = Array.isArray(checkReactions) && !!crF;
        if (Array.isArray(checkReactions) && !crF) return;

        // ダメージ算出後の攻撃は修正不可(算出済みダメージの巻き戻しは整合を壊す)。
        // 手動修正(GMメニュー・manual)は卓の最終裁定ツールのため制限しない
        if (!manual && !reactionUpdate && TnxCheckFlow._damageRolledForCheck(message)) {
            ui.notifications.warn("ダメージカードを出した後の攻撃判定は修正できません。");
            return;
        }

        // A の 21固定=バフもデバフも無視する完全固定。engine 段階でも報酬点・
        // 能力値・判定バフ/ボーナス・状況修正は無視済みだが、事後修正(判定へのリアクションの一覧の更新)も弾く。
        // GM 手動(manual)は管理者権限の最終裁定として通す。
        if (!reactionUpdate && checkF?.result?.fixedAt21 === true && !(manual && game.user.isGM)) {
            ui.notifications.warn("21固定（Aの完全固定）の判定は事後修正できません。");
            return;
        }

        // リアクションを受けた判定の修正は、リアクション前の達成値に対して行う(勝敗はそこから導き直す)
        const prevAch = Number(attackF?.achievement ?? crF?.achievement ?? checkF?.result?.achievement) || 0;
        let mod, label, overrideTo;
        if (reactionUpdate) {
            mod = 0;
        } else if (manual) {
            // 手動修正(GMメニュー「達成値を修正」): 差分/上書きは呼び出し側で確定済み
            ({ mod, label, overrideTo } = manual);
        } else {
            // 技能による事後修正(用途「判定を修正」)はない。手動修正・リアクション以外では何もしない
            return;
        }

        // 入力ダイアログが開いている間に再判定が確定した場合も、消費前に検査する。
        if (!reactionUpdate && (TnxCheckFlow.suitMismatchLocked(message) ||
            (!manual && TnxCheckFlow._damageRolledForCheck(message)) ||
            (message.getFlag(SYSTEM_ID, "checkResult")?.result?.fixedAt21 && !(manual && game.user.isGM)))) return;

        // 達成値の更新と帰結の再計算(上書きは差分に正規化済み=既存の合算機構にそのまま乗る)。
        // 事後修正でも達成値は 0 未満にならない(下限クランプ)
        const newAch = Math.max(0, prevAch + mod);
        const mods = foundry.utils.deepClone(message.getFlag(SYSTEM_ID, "checkMods") ?? { rows: [] });
        if (!reactionUpdate) mods.rows.push({ label, value: mod, ...(overrideTo !== undefined ? { overrideTo } : {}) });
        mods.achievement = newAch;

        const patch = {};
        if (!reactionUpdate || mods.rows.length) patch[`flags.${SYSTEM_ID}.checkMods`] = mods;
        // 継続再実行の遷移判定用(目標値つきは下で更新)。
        // 目標値の無い判定の成否「なし」(null)は、そのまま残す(失敗にしない)
        let newSuccess = checkF?.result?.success ?? null;
        if (checkF) {
            patch[`flags.${SYSTEM_ID}.checkResult.result.achievement`] = newAch;
            // 目標値つきは成否・差分値を再計算(差分値は成功時のみ=Check_Rules)。
            // 強制失敗は達成値を修正しても成否が覆らない=成否の再計算をしない
            const tv = rc?.targetValue ?? checkF.result?.targetValue ?? null;
            if (rc?.forcedFailure || checkF.result?.forcedFailure || checkF.result?.fumble) {
                newSuccess = false;
                patch[`flags.${SYSTEM_ID}.checkResult.result.diff`] = null;
            } else if (tv !== null && !attackF) {
                const success = newAch >= tv;
                newSuccess = success;
                const diff = success ? newAch - tv : null;
                patch[`flags.${SYSTEM_ID}.checkResult.result.diff`] = diff;
                mods.success = success;
                mods.diff = diff;
                mods.targetValue = tv;
            }
            patch[`flags.${SYSTEM_ID}.checkResult.result.success`] = newSuccess;
        }
        // 判定へのリアクション: リアクション前の達成値で勝敗を導き直す。負けていれば判定は失敗・達成値 0
        let effectiveAch = newAch;
        let reactionFailed = null;
        if (crF && checkF) {
            const reactions = reactionUpdate ? checkReactions : (crF.reactions ?? []);
            const outcome = checkReactionOutcome(newAch, reactions);
            patch[`flags.${SYSTEM_ID}.checkReaction`] = { ...crF, reactions, achievement: newAch, failed: outcome.failed };
            if (outcome.failed) {
                effectiveAch = 0;
                reactionFailed = CHECK_REACTION_FAILURE;
                newSuccess = false;
                patch[`flags.${SYSTEM_ID}.checkResult.result.achievement`] = 0;
                patch[`flags.${SYSTEM_ID}.checkResult.result.success`] = false;
                patch[`flags.${SYSTEM_ID}.checkResult.result.diff`] = null;
            } else if ((rc?.targetValue ?? checkF.result?.targetValue ?? null) === null
                && !rc?.forcedFailure && !checkF.result?.forcedFailure && !checkF.result?.fumble) {
                // 目標値の無い判定は成否を持たない。リアクションの失敗が外れたら受付時の成否へ戻す
                newSuccess = crF.success ?? null;
                patch[`flags.${SYSTEM_ID}.checkResult.result.success`] = newSuccess;
            }
            patch[`flags.${SYSTEM_ID}.checkResult.result.reactionFailed`] = reactionFailed;
        }
        const attackState = attackF?.state;
        if (attackF) {
            patch[`flags.${SYSTEM_ID}.attackCheck.achievement`] = newAch;
            if (attackF.targets?.length) {
                const { rebuildRecheckedTargets } = await import("./attack-flow.mjs");
                patch[`flags.${SYSTEM_ID}.attackCheck.targets`] = await rebuildRecheckedTargets(attackF.targets, {
                    achievement: newAch, suit: attackF.suit, controlMods: attackF.opposingMods?.control ?? [], usageType: attackF.usageType, record: attackF,
                    fumble: attackF.state === "fumble", suitMismatch: false,
                });
            }
            // 解決済みなら保存済みの相手値に対して再解決(pending は以後の解決が新しい値を使う)
            if (attackState === "hit" || attackState === "miss") {
                const r = attackF.resolution === "none"
                    ? resolveNoReaction(newAch, attackF.targetValue)
                    : resolveOpposed(newAch, attackF.reactionAchievement ?? 0);
                patch[`flags.${SYSTEM_ID}.attackCheck.state`] = r.hit ? "hit" : "miss";
                patch[`flags.${SYSTEM_ID}.attackCheck.diff`] = r.diff;
            }
            // 対象のない対決判定へのリアクション: 保存済みのリアクション達成値で再解決(ライブ成否)
            if (attackState === "open" || attackState === "failed") {
                // 移動: 達成値10未満(=0段階)は移動失敗=判定失敗扱い(回復すれば解除)
                let movementFailed = false;
                if (attackF.movement) {
                    movementFailed = movementStagesFromAchievement(newAch) === 0;
                    patch[`flags.${SYSTEM_ID}.attackCheck.failedReason`] = movementFailed ? "movement" : null;
                }
                if (movementFailed) {
                    patch[`flags.${SYSTEM_ID}.attackCheck.state`] = "failed";
                } else if (attackF.openReactions?.length) {
                    // 任意・複数化: 成立の最高達成値1件との受動有利で再導出
                    const { failed } = resolveOpenReactions(newAch, attackF.openReactions);
                    patch[`flags.${SYSTEM_ID}.attackCheck.state`] = failed ? "failed" : "open";
                } else if (attackF.openReaction?.resolved && attackF.openReaction.mode) {
                    // 旧形式(先着1件)の互換
                    const { hit } = resolveOpposed(newAch, attackF.openReaction.reactionAchievement ?? 0);
                    patch[`flags.${SYSTEM_ID}.attackCheck.state`] = hit ? "open" : "failed";
                } else if (attackF.movement) {
                    // 移動失敗のみで failed だったカードが回復した場合
                    patch[`flags.${SYSTEM_ID}.attackCheck.state`] = "open";
                }
            }
        }

        const updatedResult = { ...checkF?.result, achievement: effectiveAch, success: newSuccess,
            diff: patch[`flags.${SYSTEM_ID}.checkResult.result.diff`] ?? null, reactionFailed };
        // リアクションの結果カードは成否をリアクションの欄(被弾/リアクション成功)で示すので、成否の行を足さない
        const reactionCard = !!message.getFlag(SYSTEM_ID, "attackReaction");
        patch.content = updateCheckResultContent(message.content ?? "", updatedResult, {
            showSuccess: !attackF && rc?.type !== "controlCheck"
                && (Number.isFinite(rc?.targetValue) || Number.isFinite(checkF?.result?.targetValue) || !!updatedResult.forcedFailure
                    || (!!reactionFailed && !reactionCard)),
            targetValue: rc?.targetValue ?? checkF?.result?.targetValue ?? null,
            // リアクションの勝敗が覆った目標値なしの判定は、足していた失敗の行を外す
            removeBanner: !!crF && !reactionCard,
        });
        // フラグと本文を同時に更新する。
        await TnxCheckFlow._resolveReactionEffects(message, patch);
        // 作者でも RL でもない人の依頼は、RL が元のカードから計算し直して、要求カードへの反映と続きの処理まで行う
        // (commitCardUpdate)。届かなかった・断られたときは、カードは元のままなので何もしない
        if (await TnxSocketHandler.applyMessagePatch(message, patch) === false || !(game.user.isGM || message.isAuthor)) return;
        if (attackF) {
            const { refreshReactionCardsAfterRecheck } = await import("./attack-flow.mjs");
            await refreshReactionCardsAfterRecheck(message, {
                achievement: newAch, suit: attackF.suit,
                wholeFail: attackState === "fumble" || attackState === "miss",
            });
        }

        // 判定要求由来なら要求カードの結果表示を追随させる
        if (rc?.requestMessageId && checkF) {
            TnxSocketHandler.emitCheckResult(rc.requestMessageId, rc.actorId, updatedResult);
        }

        // 継続処理の再実行(再判定と同型): rc に載る継続文脈を新達成値で再実行。
        // リアクション=対決再解決/治療・回復・controlNegate=失敗→成功のみ適用/NPC・移動=表示のみ。
        await TnxCheckFlow._rerunContinuation(rc, updatedResult,
            { oldSuccess: checkF?.result?.success === true, messageId: message.id });
    }

    /**
     * GMメニュー「達成値を修正(手動)」: 加減算(既定)か上書き(チェック)で
     * 達成値を修正し、事後修正(手動修正)行として適用する。処理が壊れた時の卓の最終裁定ツールの
     * ため制限しない(ダメージ算出後も可)。
     */
    static canManageCheckResult(message) {
        // 誰でも使える
        return !!message?.getFlag(SYSTEM_ID, "checkRecheck");
    }

    static suitMismatchLocked(message) {
        const mismatch = message?.getFlag(SYSTEM_ID, "checkResult")?.result?.suitMismatch;
        // 旧カードでは確定時の不一致表示だけが残る。通常の達成値0もあり得る。
        return mismatch ?? /class="[^"]*\b(?:cr-badge--mismatch|cr-mismatch-label)\b[^"]*"/.test(message?.content ?? "");
    }

    static async manualEditAchievement(message) {
        if (!TnxCheckFlow.canManageCheckResult(message) || TnxCheckFlow.suitMismatchLocked(message)) return;
        if (message.getFlag(SYSTEM_ID, "checkResult")?.result?.fixedAt21 && !game.user.isGM) return;
        const attackF = message.getFlag(SYSTEM_ID, "attackCheck");
        const checkF = message.getFlag(SYSTEM_ID, "checkResult");
        if (!checkF && !attackF) return;
        const current = Number(attackF?.achievement ?? checkF?.result?.achievement) || 0;
        const input = await AmountInputDialog.prompt({
            title: `達成値を修正（現在 ${current}）`,
            label: "達成値への修正値（ペナルティは負の値）",
            initialValue: 0, min: -99, max: 99, okLabel: "適用",
            allowOverride: true, overrideLabel: "上書き（入力値をそのまま新しい達成値にする）",
        });
        if (!input || !Number.isFinite(input.value)) return;
        const manual = input.override
            ? { label: "手動修正", mod: input.value - current, overrideTo: input.value }
            : { label: "手動修正", mod: input.value };
        if (manual.mod === 0 && manual.overrideTo === undefined) return;
        await TnxCheckFlow._applyCheckModify(message, { manual });
    }

    static _closeDialog() {
        for (const app of foundry.applications.instances.values()) {
            if (app.id === "tnx-check-dialog") {
                app.close({ animate: false });
                break;
            }
        }
    }

    static _refreshDialog() {
        for (const app of foundry.applications.instances.values()) {
            if (app.id === "tnx-check-dialog") {
                app.render(false);
                break;
            }
        }
    }
}


/**
 * 結果カード/攻撃カードの装飾を描画する(renderChatMessageHTML・tnx.mjs から登録)。
 * checkRecheck フラグ(スナップショット=常時保存)を持つカードにのみ効く。
 * 再判定・修正の入口は結果カードの右クリックメニューに置く(誰でも使える)。
 * - 達成値クリック: 《奇跡》の打ち消しの対象選択中だけ有効。通常時は装飾せず、操作も行わない。
 */
export function renderRecheckButton(message, html) {
    const rc = message.getFlag(SYSTEM_ID, "checkRecheck");
    if (!rc) return;
    const host = html.querySelector(".tnx-card") ?? html;
    // 達成値クリック(《奇跡》の打ち消し): 達成値行の数値をクリック可能に
    for (const row of host.querySelectorAll(".tnx-card__field, .tnx-card__field--total")) {
        const label = row.querySelector(".tnx-card__field-label");
        const num = row.querySelector(".tnx-card__field-value--total");
        if (!label || !num || label.textContent.trim() !== "達成値") continue;
        if (num.classList.contains("tnx-click-target")) continue; // 二重バインド防止
        num.classList.add("tnx-click-target");
        num.addEventListener("click", () => TnxCheckFlow._onGrantAchievementClick(message));
    }

    // 事後修正の内訳(手動修正・判定へのリアクション。フラグ checkMods からライブ描画)
    const mods = message.getFlag(SYSTEM_ID, "checkMods");
    if (mods?.rows?.length) {
        const esc = foundry.utils.escapeHTML;
        let area = host.querySelector(".tnx-checkmod-area");
        if (area) area.remove(); // フラグ更新でのライブ再描画に備え作り直す
        area = document.createElement("div");
        area.className = "tnx-checkmod-area";
        const line = (label, val, cls = "") => {
            const div = document.createElement("div");
            div.className = `tnx-card__field ${cls}`.trim();
            div.innerHTML = `<span class="tnx-card__field-label">${label}</span><span class="${cls ? "tnx-card__field-value--total" : "tnx-card__field-value"}">${val}</span>`;
            area.appendChild(div);
        };
        for (const r of mods.rows) {
            const v = Number(r.value) || 0;
            // 上書きは「→N」表記(内部では差分に正規化して合算している)
            line(`修正（${esc(r.label)}）`, r.overrideTo !== undefined ? `→${r.overrideTo}` : (v >= 0 ? `+${v}` : String(v)));
        }
        host.appendChild(area);
    }

    // 再判定はコンテキストメニューから開始する。
}
