/**
 * @fileoverview 用途の起動＝**唯一の起動関数** activateItemCheck とその周辺。
 *
 * 経緯: この関数は「シートの技能クリック」から生まれたためアクターシート基底の static メンバに
 * 置かれていたが、実体は用途を読んで各フローへ振り分ける**フローの入口**であり、シートの状態
 * (this)を一切使わない。置き場が実態と合わないせいで、フロー側から呼ぶ 13 箇所すべてが
 * `await import("../actor/tnx-character-sheet-base.mjs")` という循環回避の動的 import を書き、
 * 起動のたびに 3,000 行のシートクラスとその依存 56 本を評価していた。関数は 1 つのまま、
 * 呼ばれるべき階層へ移す(「起動関数を増やさない」規約は名前が 1 つであることを指す)。
 */

import { usageDeepeningAllowed } from "../rules/shiki-deepening.mjs";
import { usageWeaponSettingsInput, NO_VEHICLE_REASON } from "../rules/attack-weapons.mjs";
import { findReactionCombination, resolveReactionQualification, effectsAllowUnopposable, reactionRowsFor } from "../rules/reaction-qualification.mjs";
import { operateSkillKeysOf } from "../rules/action-qualifications.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { resolveUsageSettings } from "../rules/usage-skill-sync.mjs";
import { OUTFIT_ITEM_TYPES } from "../data/helpers.mjs";
import { isOutfitUnusable, isOutfitDestroyed, weaponUseBlockNames } from "../data/item/helpers.mjs";
import { TnxCheckFlow } from "./tnx-check-flow.mjs";
import { useLastCheckSuitChange } from "./suit-replay.mjs";
import { resolveConsumeRowsForActor, promptConsumption, applyConsumptionPlan } from "./usage-consumption.mjs";
import { useNpcAcquire } from "./npc-acquisition.mjs";
import { useRecovery } from "./recovery-flow.mjs";
import { useRepair } from "./repair-flow.mjs";
import { buildUsageCheckContext, resolveUsageSkillSet, consumeCheckContext, suitMarks, usageValidSuits } from "./usage-check-context.mjs";
import { buildParryGuardSnapshot } from "../rules/parry-weapons.mjs";
import { useAttack, useOpposedCheck, completeReactionFromCheck } from "./attack-flow.mjs";
import { prepareUsageEffectPayload } from "./usage-effects.mjs";
import { usageProcesses } from "../rules/once-process.mjs";
import { useMiracleWithoutUsage, postMiracleCard, resolveMiracleRewrite, useMiracleDamage, useMiracleDestroy, resolveMiracleCopyFromLog } from "./miracle-flow.mjs";
import { withDefaultMiracleConsumption, withRewriteConsumption, withoutConsumption } from "../rules/miracle.mjs";
import { isAttackUsage } from "../data/item/common/usage.mjs";
import { executionFormOf, usageDisplayName, isReactionType, isMiracleType, effectiveBaseSkillId } from "../rules/usage-types.mjs";
import { itemDisplayName } from "../core/identification.mjs";
import { isOpposedConfrontation } from "../rules/confrontation.mjs";
import { startPurchasePicker } from "./purchase-flow.mjs";
import { acquisitionFilterOf, acquisitionRecipients } from "../rules/acquisition-modification.mjs";
import { useModification } from "./modification-flow.mjs";
import { resolveUsageTargetRefs } from "./target-resolution.mjs";
import { ghostCanInteract, preparedVehicle } from "../session/vehicle-state.mjs";
import { getEffectiveConditions, moveActionBlockedBy } from "../rules/conditions.mjs";
import { effectiveUsageTiming } from "../data/item/modification-params.mjs";
import { ensureUseChoices } from "./item-choices-flow.mjs";

/** 選んだアウトフィットを得る判定にしない入口(選んだあとの合流と、何の判定かが入口で決まっているもの)。 */
const ACQUISITION_EXCLUDED_ENTRIES = ["purchase", "requestMessageId", "reaction", "appearance", "infoGathering", "damageModify"];

/** 攻撃のカードでカバーする対象を、判定の対象の形({uuid,name})にする。 */
function coveringTargetRefs(cover) {
    const targets = game.messages.get(cover?.attackMessageId)?.getFlag(game.system.id, "attackCheck")?.targets ?? [];
    return targets.filter(t => t.uuid === cover.targetUuid).map(({ uuid, name }) => ({ uuid, name }));
}

/**
 * ダメージのカードで選んだ対象の行を、判定の対象の形({uuid,name})にする。ほかの人が与えるダメージを増やす技能など、
 * ダメージの算出を行なう人を対象にするもの(atAttacker)では、その人。
 */
function damageModifyTargetRefs(cc) {
    const f = game.messages.get(cc?.messageId)?.getFlag(game.system.id, "damageRoll");
    if (cc?.atAttacker) {
        const doc = f?.attackerUuid ? fromUuidSync(f.attackerUuid, { strict: false }) : null;
        const attacker = doc?.actor ?? doc;
        return attacker ? [{ uuid: attacker.uuid, name: attacker.name }] : [];
    }
    return (cc?.targetIndices ?? []).map(i => f?.targets?.[i]).filter(Boolean).map(t => ({ uuid: t.uuid, name: t.name }));
}

/**
 * 使う技能に使用不可のもの(負傷の使用不可・効果の「この条件のとき使えない」)があれば、理由を警告の
 * ダイアログで知らせる。技能でないもの(アウトフィット・神業)は見ない。
 * @param {Actor} actor
 * @param {string[]} itemIds 使うアイテムの id
 * @param {object} [ctx] 判定の文脈(reaction・usageType=リアクションでだけ無視するバッドステータス)
 * @returns {Promise<boolean>} 止めたか
 */
async function noticeSkillUseBlock(actor, itemIds, ctx = {}) {
    const skillIds = [...new Set(itemIds)].filter(id => ["generalSkill", "styleSkill"].includes(actor.items.get(id)?.type));
    // 判定では、このあと画面で技能を足せる(足せば行えるようになるものは、カードを出すときに見る)
    const reason = skillIds.length ? TnxCheckFlow._conditionBlockReason({ ...ctx, skillIds }, actor, { skillsCanChange: true }) : null;
    if (!reason) return false;
    await TnxCheckFlow.noticeBlocked(reason);
    return true;
}

/** 深化しているときだけ使える用途を、深化していない式神装備で使おうとしたことを、警告のダイアログで知らせる。 */
async function noticeNotDeepened(item) {
    await TnxCheckFlow.noticeBlocked(`「${item.name}」は深化していないため、この用途は使用できません。`);
    return false;
}

/**
 * 技能/アイテムの用途起動＝**唯一の起動関数**。シートの技能クリックだけで
 * なく、リアクション・治療・操縦移動・判定要求・アイテムシートの使用ボタンなど**あらゆる技能起動は
 * この 1 関数を通す**(入口は多くてよいが、起動処理を実際に行うのはここだけ)。用途選択→分岐
 * (カバー/NPC取得/バフ宣言/回復/攻撃/固定値/宣言使用)→通常判定(共通前段=buildUsageCheckContext
 * →TnxCheckFlow.open)。**組み合わせ(コンボ)の可否はユーザー/RL が決めるものであり、システム側は
 * 一切制限しない。** extraOpen は各入口が注入する追加文脈(reaction/movement/requestMessageId/
 * substitution/manualMod・目標値上書き等)で、通常判定の open へ最後に合流する。treatment は
 * 治療メニュー起点の prebound 文脈で、回復フローの分岐が消費する(open へは流れない)。
 * usageId は用途の直接指定(アイテムシートの使用ボタン=ピッカーを出さない)。
 * @param {Actor} actor 起動アクター
 * @param {Item} item 起動する技能/アイテム
 * @param {object} [extraOpen] TnxCheckFlow.open へ合流する追加パラメータ(既定値を上書き可)。
 *   miracleFree={messageId}: 《プリーズ！》の要求カードから使わされる神業(残回数ゲートも消費も無い)。
 *   asOther={uuid,name,source}: 効果の参照/コピーの解決済みの参照先(再入時に載る)
 * @returns {Promise<boolean|undefined>} 神業の分岐は発動したか(要求カードが使用済みを記録する)。判定系は未定義
 */
export async function activateItemCheck(actor, item, extraOpen = {}) {
    // usageId(用途の直接指定)は起動制御のみに使い、open へは流さない
    const { usageId: directUsageId, ...openExtra } = extraOpen;

    // 故障/破壊: 故障または破壊したアウトフィットはロール(使用)できない。修理用途は
    // 〈製作〉技能側にあるため対象外——ここでブロックされるのは壊れたアウトフィット自身のロール
    // (その武器を使う攻撃判定の禁止は useAttack 側)。サービス大分類は免疫(isOutfitUnusable=false)。
    if (OUTFIT_ITEM_TYPES.has(item.type) && isOutfitUnusable(item.system)) {
        const state = isOutfitDestroyed(item.system) ? "破壊" : "故障";
        await TnxCheckFlow.noticeBlocked(`「${item.name}」は${state}しているため使用できません。`);
        return;
    }

    // 技能の使用不可(負傷・効果の「この条件のとき使えない」＝〈八卦〉〈ヘヴィファイト〉など)。
    // 用途の無い技能の解説の表示も使うことなので、用途を選ぶ前に止める
    if (await noticeSkillUseBlock(actor, [item.id], { reaction: openExtra.reaction })) return false;

    // アウトフィットの効果の「この条件のとき使えない」(妖精の手袋＝ウェットのみ使用可能 self.wet==0、
    // 出前＝カット進行中は使用できない cut.active==1)。照合は武器と同じ(weaponUseBlockNames)
    if (OUTFIT_ITEM_TYPES.has(item.type)) {
        const blocks = weaponUseBlockNames(actor, [item.id]);
        if (blocks.length) {
            await TnxCheckFlow.noticeBlocked(`「${blocks.join("」「")}」により、このアイテムは使用できません。`);
            return false;
        }
    }

    // 使うときの選択項目(強化「能力値ひとつを選択する」・刃研石「白兵武器ひとつ」)。用途を使う前に尋ね、
    // 選んだ値で効果の行を書き換えてから進む(rules/item-choices.mjs)
    if (!(await ensureUseChoices(item))) return false;

    // 既定の挙動: 用途が無ければ、解説をそのままチャット表示する(アイテムの基本機能)。
    // 用途があればその実行に切り替わる(経路の漏れを作らない)。
    // **用途は種別で絞らない**——
    // フラグ無しの宣言も含め全用途が候補。下の分岐がすべての用途に実行経路を持つ(宣言は
    // _useDeclarationUsage=消費と適用効果)ため、除外すると到達不能な用途が生まれる。
    // フラグ無し宣言も除外しない=アウトフィットのように宣言用途しか
    // 持たないアイテムがロールできず解説カードに落ちるため。
    // ※判定要求への応答は別規則(canAnswerCheckRequest=判定タイプ限定)。
    // 効果の参照(《万能道具》《神意》《半身》)は**実体を写す**方式。
    // 効果を決めた時点で参照先の用途と経験点条件がこの神業へコピーされているので、
    // ここでは何もしない(実行時の間接参照は《突然変異》のコピーだけ=openExtra.asOther)
    let asOther = openExtra.asOther ?? null;

    // 神業書き換え技能(スタイル技能・神業と同じタイミングで使い、その1回の効果を書き換える):
    // 対応する技能を使用回数を残して持っていれば、ここで「書き換えるか」を尋ねる。書き換えを
    // 選ぶと、以降は効果の出どころが差し替わったまま既存の分岐を通る(技能の使用回数は神業と一緒に減る)
    // (名前・使用回数・神業由来の印は元の神業のまま)。再入(出どころが決まっている)では尋ねない。
    // 《プリーズ！》で使わされる神業でも尋ねる——使うのは本人であり、書き換えるのも本人のため
    if (item.type === "miracle" && !asOther) {
        const rewritten = await resolveMiracleRewrite(actor, item, { free: !!openExtra.miracleFree });
        if (rewritten === "cancel") return false;
        if (rewritten) {
            asOther = rewritten;
            openExtra.asOther = rewritten; // 再入する分岐(アウトフィットの入手など)へも引き継ぐ
        }
    }

    const allUsages = (asOther?.source ?? item).system.actions ?? [];
    const reaction = openExtra.reaction;
    const reactionEligible = usage => !!findReactionCombination({
        base: item, skills: actor.items.filter(i => ["generalSkill", "styleSkill"].includes(i.type)), usage,
        mode: reaction.selectionMode ?? (reaction.open ? "open" : reaction.mode),
        rows: reactionRowsFor(reaction.confrontation ?? [], actor.effects), hasVehicle: !!preparedVehicle(actor),
        operateSkillKeys: operateSkillKeysOf(preparedVehicle(actor)),
        allowsUnopposable: effectsAllowUnopposable(actor.effects),
    });
    const reactionUsages = reaction ? allUsages.filter(reactionEligible) : allUsages;

    // 用途を決定（直接指定→カバー再入の引き継ぎ→1つなら自動選択→複数はピッカー表示）。
    // カバーの判定起動(covering)は、待ち受け開始時に確定した用途を再選択せず引き継ぐ。
    // 技能の組み合わせ(アクター内用途)は、ベース技能をアイテムとして起動される。
    // 用途 id がアイテムの用途に無く、アクターの用途にあり、そのベース技能がこのアイテムなら、それを使う。
    // リアクションでは、アイテムの用途と同じ資格の判定を通るものだけ(リアクションの組み合わせ)
    const comboUsage = id => {
        if (asOther) return null;
        const usage = (actor.system.actions ?? []).find(a => a._id === id && a.baseSkillRef?.itemId === item.id);
        return usage && (!reaction || reactionEligible(usage)) ? usage : null;
    };
    let selectedUsage;
    if (reaction?.usage) {
        // リアクションの一覧で選んだ組み合わせ: 用途の構成と違うときは、その構成を書き入れた
        // 保存しない用途が渡される(selectReactionSkill)。資格は判定の直前に最終検証で確かめる
        selectedUsage = reaction.usage;
    } else if (openExtra.damageModify?.usage) {
        // ダメージのカードの「このダメージを修正する技能・アイテムを使う」で選んだ組み合わせ: 構成を書き入れた保存しない用途。
        // 判定の文脈(完了継続 damageModify)には用途そのものは持たせない
        const { usage, ...rest } = openExtra.damageModify;
        selectedUsage = usage;
        openExtra.damageModify = rest;
    } else if (openExtra.purchase?.usage) {
        // 辞典の画面で選んだアウトフィットに合わせて〈製作〉を組み合わせた、保存しない用途(〈レプリカ〉)
        const { usage, ...rest } = openExtra.purchase;
        selectedUsage = usage;
        openExtra.purchase = rest;
    } else if (directUsageId) {
        selectedUsage = reactionUsages.find(a => a._id === directUsageId) ?? comboUsage(directUsageId);
        if (!selectedUsage) return;
    } else if (openExtra.covering?.usageId) {
        selectedUsage = allUsages.find(a => a._id === openExtra.covering.usageId) ?? comboUsage(openExtra.covering.usageId);
        if (!selectedUsage) return;
    } else {
        const shownUsages = reactionUsages.filter(u => !u.hideFromUsageSelection);
        const selectableUsages = shownUsages.filter(u => usageDeepeningAllowed(item, u));
        // 深化しているときの用途しか無い式神装備: 解説のカードを出さずに、使えない理由を知らせる
        if (shownUsages.length && !selectableUsages.length) return noticeNotDeepened(item);
        if (!selectableUsages.length) {
            if (reaction) { ui.notifications.warn("実行可能なリアクション用途がありません。"); return; }
            // 神業は用途が無くても機能する: 残回数ゲート→使用回数の消費→神業カード。
            // 用途は前提条件でなく、固有の挙動(打ち消し・防御・ダメージ等)を足すためのもの
            // 《プリーズ！》で使わされる(openExtra.miracleFree)ときは残回数ゲートも消費も無い
            if (item.type === "miracle") return useMiracleWithoutUsage(item, { free: !!openExtra.miracleFree, asOther });
            await item.postDescriptionCard();
            return;
        } else if (selectableUsages.length === 1) {
            selectedUsage = selectableUsages[0];
        } else {
            selectedUsage = await promptCheckUsage(selectableUsages, item, actor);
            if (!selectedUsage) return;
        }
    }

    if (!usageDeepeningAllowed(item, selectedUsage)) return noticeNotDeepened(item);
    // 神業: 消費先が空の用途は自身の使用回数×1を既定消費する(使用＝回数消費が定義に
    if (!openExtra.appearance && item.type !== "miracle" && !openExtra.infoGathering && !ghostCanInteract(actor)) {
        ui.notifications.warn("ゴーストが行動するにはドローンで登場してください。");
        return false;
    }
    // ムーブアクションを止めるBS(狼狽)。判定も宣言もここで止める
    const moveBy = moveActionBlockedBy(getEffectiveConditions(actor).filter(c => !c.effectIgnored),
        effectiveUsageTiming(selectedUsage, item.system));
    if (moveBy) {
        ui.notifications.warn(`「${moveBy}」により、ムーブアクションは行えません。`);
        return false;
    }
    // 含まれる。実行時のみ補い保存しない)。用途の分岐(宣言・クリック待ち・治療 等)のどれを
    // 通っても効くよう、用途が決まった直後のここ1か所で差し替える。神業は判定を行わない
    // 《プリーズ！》で使わされる神業(openExtra.miracleFree)は「使用済みにならない」=既定消費を補わず
    // 消費先を空にする。以降の全分岐は消費行ゼロで動き(消費ダイアログも出ない)、神業の挙動だけが起こる
    if (item.type === "miracle") {
        selectedUsage = openExtra.miracleFree ? withoutConsumption(selectedUsage) : withDefaultMiracleConsumption(selectedUsage);
        // 神業を書き換えた技能の使用回数も、神業と一緒に消費する(使うのをやめたり、消費が足りなかったりすれば減らない)
        selectedUsage = withRewriteConsumption(selectedUsage, actor.items.get(asOther?.via?.itemId));
    }

    const resolution = resolveUsageSettings(selectedUsage, item, id => actor.items.get(id),
        usageWeaponSettingsInput(actor, selectedUsage, item));
    const errors = resolution.diagnostics.filter(d => d.error);
    if (errors.length) { ui.notifications.warn(errors.map(d => d.message).join("\n")); return false; }
    selectedUsage = resolution.effective;

    // 組み合わせた技能の使用不可。判定は TnxCheckFlow.open でも止まるが、宣言はここでしか照合しない
    if (await noticeSkillUseBlock(actor, [item.id, ...(selectedUsage.skillRefs ?? []).map(r => r?.itemId)],
        { reaction: openExtra.reaction, usageType: selectedUsage.type })) return false;

    // 用途に組み合わせてある技能の「使うときに選ぶ」欄(〈歪曲〉「使用した武器」)。用途を持つアイテムの分は用途を選ぶ前に、
    // 判定の画面で足した技能の分は足したときに尋ねている。やめたら使わない
    const combinedIds = new Set([effectiveBaseSkillId(selectedUsage, item), ...(selectedUsage.skillRefs ?? []).map(r => r?.itemId)]);
    for (const id of combinedIds) {
        const skill = id && id !== item.id ? actor.items.get(id) : null;
        if (skill && !(await ensureUseChoices(skill))) return false;
    }

    // カバー: 攻撃のカードの「カバーリング」から、
    // covering 文脈つきで本関数へ入る(下の通常判定へ合流)。アイテムから使ったときはボタンから使うよう知らせる
    if (selectedUsage.type === "covering" && !openExtra.covering) {
        ui.notifications.info("攻撃のカードの「カバーリング」から使ってください。");
        return;
    }

    // 購入: 購入用途をアイテムロールから起動したら、アウトフィットのみの
    // 辞典ブラウザ(選択モード)を開いて対象を選ばせる(D&D のドロップエリア起動と同型)。対象の
    // 購入ボタンで購入文脈(openExtra.purchase)つきで本関数へ合流し、通常判定へ流れる
    if (selectedUsage.type === "purchase" && !openExtra.purchase) {
        await startPurchasePicker(actor, item, selectedUsage);
        return;
    }
    // 判定で、選んだアウトフィットを得る・作り出す技能(〈サバイバルサーチ〉〈レプリカ〉〈瞬間適応〉): 辞典の画面で選ぶと、
    // その購入値を目標値にした判定として、本関数へ合流する。判定要求への応答など、入口が決まっている判定はふつうの判定
    if (selectedUsage.type === "check" && !ACQUISITION_EXCLUDED_ENTRIES.some(key => openExtra[key])
        && acquisitionFilterOf(item, selectedUsage) !== null) {
        await startPurchasePicker(actor, item, selectedUsage);
        return;
    }

    // ヴィークル準備時: 用途フラグ requiresVehicle がオンなら準備済みヴィークルが
    // 無ければ判定できない。参照は完全に単一(空=準備済みを自動解決)。移動タイプは移動文脈
    // (達成値÷10 段階の移動カード)をここで注入する
    if (selectedUsage.requiresVehicle === true) {
        const refId = selectedUsage.vehicleRef?.itemId || "";
        const vehicle = preparedVehicle(actor, refId);
        if (!vehicle) {
            await TnxCheckFlow.noticeBlocked(NO_VEHICLE_REASON);
            return;
        }
        if (selectedUsage.type === "move" && !openExtra.movement) {
            openExtra.movement = { actorId: actor.id, vehicleName: vehicle.name, skillName: item.name };
        }
    }

    // NPC取得は専用フローへ(消費・対象解決・判定・転記・配置を一貫して扱う)
    if (selectedUsage.type === "npcAcquire") {
        try {
            await useNpcAcquire(item, selectedUsage);
        } catch (err) {
            console.error("TNX | NPC取得の実行に失敗しました", err);
            ui.notifications.error(`NPC取得の実行に失敗しました: ${err.message}`);
        }
        return;
    }

    // 治療: 常に回復フローへ。
    // 治療メニュー起点(openExtra.treatment=患者・クリック状態が確定済み)は prebound 文脈として
    // 渡し、対象解決・回復対象の選択をスキップする(宣言形=即除去/判定形=完了継続 ctx.recovery)
    if (selectedUsage.type === "treatment") {
        try {
            await useRecovery(item, selectedUsage, openExtra.treatment ?? null);
        } catch (err) {
            console.error("TNX | 治療の実行に失敗しました", err);
            ui.notifications.error(`治療の実行に失敗しました: ${err.message}`);
        }
        return;
    }

    // 修理(タイプ化): 専用フローへ(対象解決→修理可能な故障アウトフィットの選択→
    // 判定へ。完了継続 ctx.repair が成功で故障を解除)。判定のみ(selectableForm なし)。
    if (selectedUsage.type === "repair" && !openExtra.repair) {
        try {
            await useRepair(item, selectedUsage);
        } catch (err) {
            console.error("TNX | 修理の実行に失敗しました", err);
            ui.notifications.error(`修理の実行に失敗しました: ${err.message}`);
        }
        return;
    }

    // 改造: 専用フローへ(対象解決→対象アウトフィット選択→項目選択(判定前)→判定。
    // 完了継続 ctx.modification が成功で改造行を適用)
    if (selectedUsage.type === "modification" && !openExtra.modification) {
        try {
            await useModification(item, selectedUsage);
        } catch (err) {
            console.error("TNX | 改造の実行に失敗しました", err);
            ui.notifications.error(`改造の実行に失敗しました: ${err.message}`);
        }
        return;
    }

    // 攻撃(攻撃タイプ)は専用フローへ(武器解決・対象決定・成否保留の
    // 対決判定カード・リアクション対決)
    if (isAttackUsage(selectedUsage)) {
        try {
            await useAttack(item, selectedUsage);
        } catch (err) {
            console.error("TNX | 攻撃の実行に失敗しました", err);
            ui.notifications.error(`攻撃の実行に失敗しました: ${err.message}`);
        }
        return;
    }

    // 対決判定: 対決欄に「-」「なし」以外の行がある判定は、成否保留の
    // 対決判定カードへ(攻撃は上の専用フローが同カードを出す)。リアクション・カバー・判定要求の
    // 文脈で行う判定は対決の入れ子にしない(その判定自体が対決・要求の解決側のため)
    if (executionFormOf(selectedUsage) === "check" && !Number.isFinite(selectedUsage.fixedResult)
        && isOpposedConfrontation(selectedUsage.confrontation)
        && !openExtra.reaction && !openExtra.covering && !openExtra.requestMessageId && !openExtra.damageModify) {
        try {
            await useOpposedCheck(item, selectedUsage, openExtra);
        } catch (err) {
            console.error("TNX | 対決判定の実行に失敗しました", err);
            ui.notifications.error(`対決判定の実行に失敗しました: ${err.message}`);
        }
        return;
    }

    if (openExtra.reaction?.mode === "parry") {
        const snapshot = buildParryGuardSnapshot(actor, selectedUsage, item);
        if (!snapshot.weapons.length || snapshot.invalid.length) {
            const details = snapshot.invalid.map(x => `${x.name ?? x.id}: ${x.reason}`).join("、");
            ui.notifications.warn(details || "パリー用途に使用武器が設定されていません。");
            return;
        }
        openExtra.reaction = {
            ...openExtra.reaction,
            parryWeapons: snapshot.weapons,
            parryGuardBase: snapshot.base,
            guardBonusSelf: selectedUsage.guardBonusSelf ?? "",
            guardBonusSelfStackable: selectedUsage.guardBonusSelfStackable === true,
            guardBonuses: selectedUsage.guardBonuses ?? [],
            guardBonusSourceItemId: item.id,
        };
    }

    // 固定達成値の用途(Check_Rules「固定値判定」): カードも出さず能力値も参照せず、
    // 記載の数値がそのまま達成値になる。エキストラが行える唯一の判定形(他アクターでも使用可)
    if (Number.isFinite(selectedUsage.fixedResult)) {
        let skillKeys = [];
        if (reaction) {
            const { allSkillIds } = resolveUsageSkillSet(item, selectedUsage, actor);
            const participants = allSkillIds.map(id => actor.items.get(id)).filter(Boolean);
            const vehicle = preparedVehicle(actor);
            const legality = resolveReactionQualification({ base: participants[0], participants, usage: selectedUsage,
                mode: reaction.selectionMode ?? (reaction.open ? "open" : reaction.mode),
                rows: reactionRowsFor(reaction.confrontation ?? [], actor.effects), hasVehicle: !!vehicle, operateSkillKeys: operateSkillKeysOf(vehicle),
                allowsUnopposable: effectsAllowUnopposable(actor.effects) });
            if (!legality.ok) { ui.notifications.warn(legality.reason); return; }
            skillKeys = participants.map(s => s.system?.identificationKey).filter(Boolean);
        }
        // 対象のあるリアクションでは、リアクションの結果のカードが判定の結果のカードを兼ねる(カードを出す判定と同じ)
        const result = reaction && !reaction.open ? fixedCheckResult(selectedUsage)
            : await postFixedCheckResult(actor, item, selectedUsage);
        if (reaction) await completeReactionFromCheck({ ...openExtra.reaction, skillKeys }, result,
            { actorId: actor.id, render: { skillLabel: itemDisplayName(item) } });
        return;
    }

    // 宣言(実行フラグなし)の使用: 判定を行わず消費と適用効果だけ処理する。用途の直接指定
    // (アイテムシートの使用ボタン)に加え、**アイテムロールからも到達する**
    // (候補から除外しない。実行本体は同じ)
    // 防御タイプ(神業専用): 動作で分岐する。受けた後に消す=治療の宣言形(回復フロー)。
    // 適用前に防ぐ/打ち消し/回避=クリック待ち(消費は待ち受け開始時に確定し発動時に適用)
    if (selectedUsage.type === "miracleDefence") {
        const action = selectedUsage.defenceAction || "prevent";
        if (action === "cure") {
            try {
                return await useRecovery(item, selectedUsage, openExtra.treatment ?? null, { asOther }) === true;
            } catch (err) {
                console.error("TNX | 神業の治癒の実行に失敗しました", err);
                ui.notifications.error(`神業の治癒の実行に失敗しました: ${err.message}`);
                return false;
            }
        }
        const kind = { prevent: "protect", negate: "negate", evade: "evade" }[action] ?? "protect";
        const rows = resolveConsumeRowsForActor(actor, item, selectedUsage.consumeTargets, { usage: selectedUsage });
        const plan = await promptConsumption(actor, rows, { name: item.name });
        if (plan === null) return;
        TnxCheckFlow.startAchievementAction(kind, actor, item, {
            usageId: selectedUsage._id, usage: selectedUsage, consumeUses: plan, asOther,
        });
        return true;
    }

    // 即死・社会戦: 対象解決→消費→結果の選択→神業版のダメージカード(軽減を通さない)
    if (selectedUsage.type === "miracleKill" || selectedUsage.type === "miracleSocial") {
        try {
            return await useMiracleDamage(actor, item, selectedUsage, { asOther });
        } catch (err) {
            console.error("TNX | 神業のダメージの実行に失敗しました", err);
            ui.notifications.error(`神業のダメージの実行に失敗しました: ${err.message}`);
            return false;
        }
    }
    // 破壊: 対象解決→未破壊のアウトフィットを選ぶ→神業カードに結果行と適用ボタン
    if (selectedUsage.type === "miracleDestroy") {
        try {
            return await useMiracleDestroy(actor, item, selectedUsage, { asOther });
        } catch (err) {
            console.error("TNX | 神業の破壊の実行に失敗しました", err);
            ui.notifications.error(`神業の破壊の実行に失敗しました: ${err.message}`);
            return false;
        }
    }
    // 宣言の効果(神業の宣言タイプ): 設定があれば専用の流れ。addUse/requestUse=他の神業への
    // 干渉(対象1人→消費→神業カードの段・適用/使用は対象の操作者)／swapDamage=《神出鬼没》(状態の
    // 入れ替え・適用は RL か両者の操作者)／acquireOutfit=《タイムリー》《買収》(辞典ブラウザで選んで
    // 再入→複製を付与・神業由来の印=常備化できない)／insensible=《不可知》(次の行動に印)
    if (selectedUsage.type === "miracleDeclaration" && selectedUsage.miracleEffect) {
        const effect = selectedUsage.miracleEffect;
        if (effect === "acquireOutfit" && !openExtra.purchase) {
            const { TnxDictionaryBrowser } = await import("../app/tnx-dictionary-browser.mjs");
            TnxDictionaryBrowser.openOutfitPicker({
                actorId: actor.id, itemId: item.id, usageId: selectedUsage._id, miracle: true,
                asOtherUuid: asOther?.uuid ?? "", rewriteId: asOther?.via?.itemId ?? "",
            });
            return false;
        }
        // 見聞きした神業のコピー(《突然変異》): コピー元を決めて**その用途で再入**する。
        // 名前・使用回数・印・消費・話者は元の神業のまま(効果の参照と同じ再入の仕組み)
        if (effect === "copyUsed" && !asOther) {
            const picked = await resolveMiracleCopyFromLog(actor, item);
            if (!picked) return false;
            return activateItemCheck(actor, item, { ...openExtra, asOther: picked });
        }
        try {
            const mf = await import("./miracle-flow.mjs");
            if (effect === "swapDamage")    return await mf.useMiracleSwap(actor, item, selectedUsage, { asOther });
            if (effect === "acquireOutfit") return await mf.useMiracleAcquire(actor, item, selectedUsage, { uuid: openExtra.purchase.uuid, asOther });
            if (effect === "insensible")    return await mf.useMiracleInsensible(actor, item, selectedUsage, { asOther });
            return await mf.useMiracleInterference(actor, item, selectedUsage, { asOther });
        } catch (err) {
            console.error("TNX | 神業の宣言の効果の実行に失敗しました", err);
            ui.notifications.error(`神業の宣言の効果の実行に失敗しました: ${err.message}`);
            return false;
        }
    }

    // 神業専用タイプは判定を行わない。宣言は宣言の経路(神業カード＋適用効果)
    if (selectedUsage.type === "declaration" || isMiracleType(selectedUsage.type)) {
        return await useDeclarationUsage(actor, item, selectedUsage, { asOther, damageModify: openExtra.damageModify ?? null }) === true;
    }

    // リアクションの適用効果は攻撃者へ返す(リアクションの対象は「なし」=万一 AE があれば攻撃者に
    // 付与)。攻撃者を対象上書きとして渡し、対象確認ダイアログを挟まない。
    let effectTargetOverride;
    if (openExtra.reaction) {
        effectTargetOverride = [];
        const atkMsg = openExtra.reaction.attackMessageId
            ? game.messages.get(openExtra.reaction.attackMessageId) : null;
        const atkF = atkMsg?.getFlag(game.system.id, "attackCheck");
        if (atkF?.attackerUuid) {
            const atkDoc = await fromUuid(atkF.attackerUuid).catch(() => null);
            const atkActor = atkDoc?.actor ?? atkDoc;
            if (atkActor) effectTargetOverride = [{ uuid: atkActor.uuid, name: atkActor.name }];
        } else if (atkMsg?.getFlag(game.system.id, "checkReaction")) {
            // 判定へのリアクション: 判定したキャラクターへ返す
            const checker = game.actors.get(atkMsg.getFlag(game.system.id, "checkRecheck")?.actorId);
            if (checker) effectTargetOverride = [{ uuid: checker.uuid, name: checker.name }];
        }
    }

    // 判定起動の共通前段(エキストラ制限・不備検知・参加技能・報酬点・消費・適用効果・目標値)。
    // 攻撃/NPC取得/回復の専用フローも同じ前段を通る
    const base = await buildUsageCheckContext(actor, item, selectedUsage, {
        effectTargetOverride,
        // ダメージのカードから使う判定は、カードで選んだ対象の行。攻撃のカードの「カバーリング」は、カバーする対象。
        // どちらもトークンのターゲットを求めない
        ...(openExtra.damageModify ? { presetTargetRefs: damageModifyTargetRefs(openExtra.damageModify) }
            : openExtra.covering ? { presetTargetRefs: coveringTargetRefs(openExtra.covering) } : {}),
        // HUD情報収集はゴースト単独でも可能。対象解決層まで明示的に伝える。
        allowGhostWithoutDrone: !!openExtra.infoGathering,
    });
    if (!base) return;

    // リアクション用途の追加挙動(範囲攻撃へのリアクション/攻撃を失敗させる)を reaction 文脈へ載せる
    // (完了継続 completeReactionFromCheck が参照する)

    // extraCheckBonuses: 入口が供給する追加の判定ボーナス行(固定ラベル可)。上書きでなく
    // 共通前段の checkBonuses へ**追記**する(例=登場判定の危険値ペナルティ)
    const { extraCheckBonuses, ...restOpen } = openExtra;
    // 判定で得る・作り出したアウトフィット: 用途の対象にほかのキャラクターがいれば、その対象が手に入れる(〈差し入れ〉)
    const recipients = restOpen.purchase?.acquire ? acquisitionRecipients(base.usageEffectTargets, actor.uuid) : null;
    if (recipients) restOpen.purchase = { ...restOpen.purchase, recipients };
    await TnxCheckFlow.open({
        ...base,
        // 各入口が注入する追加文脈(reaction/treatment/movement/requestMessageId・目標値上書き等)を
        // 最後に合流(既定値を上書き可)。起動集約の要=各入口はここに文脈を載せるだけ
        ...restOpen,
        // 入口が目標値を差し替えたら、それは用途から来た目標値ではない(導き直さない)
        ...(Object.hasOwn(restOpen, "targetValue") ? { targetValueFromUsage: false } : {}),
        usageExtraCheckBonuses: extraCheckBonuses ?? [],
        ...(extraCheckBonuses?.length
            ? { checkBonuses: [...(base.checkBonuses ?? []), ...extraCheckBonuses] }
            : {}),
    });
}

/**
 * 宣言(実行フラグなし)の使用: 判定を行わず、
 * 使用回数の消費(使用時に確定・適用)→解説カード(postDescriptionCard)を投稿する。
 * 適用効果があればカード末尾に「効果を適用」ボタンが注入される。
 * @param {object} [options]
 * @param {?object} [options.damageModify] ダメージのカードで選んだ、修正する対象と行(damage-skill-use.mjs)。対象はその行の人
 */
export async function useDeclarationUsage(actor, item, usage, { asOther = null, damageModify = null } = {}) {
    const processes = usageProcesses(actor, item, usage).map(e => e.process.kind);
    // 直前の判定のカードのスートを変える(フォーリングスター): 使った人の直前の判定を出し直す。対象は決めない。
    // 消費は出し直しが済んでから
    if (processes.includes("suit")) return useLastCheckSuitChange(actor, item, usage);
    // そのダメージだけを増減する(鎧皮)をシートなどから宣言した: 適用していない一番新しいダメージのカードに使う
    if (!damageModify && processes.includes("damageModify")) {
        const { planLatestDamageModify } = await import("./damage-skill-use.mjs");
        damageModify = await planLatestDamageModify(actor, item, usage);
        if (!damageModify) return;
    }
    // 対象解決: 宣言も判定系と同じ決定表駆動の対象解決を通す(自身/単体の
    // 自動セルフ等)。レティクル頼みにしない=対象=自身の宣言がノーターゲットで
    // 「対象なし」になるのを避ける。キャンセルは中止(消費より前に置く)
    const resolvedTargetRefs = damageModify ? damageModifyTargetRefs(damageModify) : await resolveUsageTargetRefs(actor, usage);
    if (resolvedTargetRefs === null) return;

    // 分身は本体側カウンターへ差し替えて共有(Troops.md)。神業の既定消費は起動関数で用途に
    // 補われて届く
    const rows = resolveConsumeRowsForActor(actor, item, usage.consumeTargets, { usage, targetCount: resolvedTargetRefs.length,
        checkContext: consumeCheckContext(actor, [item], { targetRefs: resolvedTargetRefs }) });
    const plan = await promptConsumption(actor, rows, { name: usage.name || item.name });
    if (plan === null) return;
    await applyConsumptionPlan(plan);
    if (damageModify) {
        const { completeDamageModify } = await import("./damage-skill-use.mjs");
        await completeDamageModify(damageModify, null, { actorId: actor.id });
    }

    // 用途の適用効果: ペイロードを組んで解説カードに載せる(判定を伴わない用途=宣言等)。
    // 使用カードはアイテムの解説カードに統合——宣言は
    // 判定を行わず組み合わせも無いため、効果文=解説をカードで卓に提示する。適用効果が
    // あれば効果セクション(トレイ)が末尾に注入され、無くてもカードは出す
    // 神業は神業カード(印つき・条件と残り使用回数を持つ)で出す。神業は「適用される効果」を
    // 持たない(用途シートにそのセクションは無い)ため、ペイロードも組まない。
    // 解説の段(効果文と条件)は**具体的な効果を持たない宣言**のときだけ出す。
    // 宣言の効果(使用回数+1・神業を使わせる・入れ替え 等)を持つ用途は結果がカードに出る
    if (item.type === "miracle") { await postMiracleCard(item, { asOther }); return true; }
    const usageEffects = await prepareUsageEffectPayload(actor, asOther?.source ?? item, usage,
        { targetOverride: resolvedTargetRefs });
    await item.postDescriptionCard({ usageEffects });
    return true; // 発動した(神業の要求カードが使用済みを記録する)
}

/** 固定達成値の判定結果(Check_Rules「固定値判定」)。カード・能力値・報酬点を使わない。 */
function fixedCheckResult(usage) {
    return {
        achievement: Math.max(0, Number(usage.fixedResult) || 0),
        cardValue: 0, abilityVal: 0, bountyUsed: 0,
        targetValue: null, diff: null,
        success: null, fixed: true,
    };
}

/**
 * 固定達成値の判定結果をチャットへ出す。通常の判定フロー(TnxCheckFlow)を経由しない。
 * flags は通常判定と同じ checkResult 形で持たせ、対決の読み取り等から同様に扱えるようにする。
 */
export async function postFixedCheckResult(actor, item, usage) {
    const result = fixedCheckResult(usage);
    // 通常の判定結果カード(check-result.hbs)の固定値分岐で描画する(レイアウト統一)。
    // カードを引かないためカード行はバッジ「固定値」のみ・計算内訳は達成値の合計行のみ
    const content = await foundry.applications.handlebars.renderTemplate(
        "systems/tokyo-nova-axleration/templates/chat/check-result.hbs",
        {
            actor,
            actorName:      actor?.name ?? "不明",
            typeLabel:      "技能判定",
            skillLabel:     itemDisplayName(item),
            isFixedCheck:   true,
            result,
            checkSources:   [],
            hasCheckBonus:  false,
            isControlCheck: false,
            isFixed21:      false,
            hasTargetValue: false,
            showSuccess:    false,
        }
    );
    await ChatMessage.create({
        content,
        speaker: ChatMessage.getSpeaker({ actor }),
        flags: {
            [SYSTEM_ID]: {
                checkResult: { actorId: actor.id, result },
            },
        },
    });
    return result;
}

/** 複数の用途を D&D スタイルの縦ボタンダイアログで選択させる */
export async function promptCheckUsage(usages, item, actor) {
    const skillName = item.name;
    const usageSuits = usages.map(usage => usageValidSuits(item, usage, actor));
    // 宣言(判定を行わない用途)は判定と並ぶため別アイコンで区別する(に候補へ復帰)
    const iconFor = (u) => u.type === "npcAcquire" ? "fas fa-users"
        : isAttackUsage(u) ? "fas fa-burst"
            : isReactionType(u.type) ? "fas fa-shield-halved"
                : executionFormOf(u) === "declaration" ? "fas fa-bullhorn" : "fas fa-diamond";
    // 名前が空のときは実効名「タイプ名（親アイテム名）」(usageDisplayName と同一規約)。
    // 親名は素の名前=実効名規約どおり(呼び出し側は item.name を渡す)
    const labelFor = (u) => usageDisplayName(u, skillName);
    const buttons = [
        ...usages.map((u, i) => ({
            action:   String(i),
            icon:     iconFor(u),
            label:    labelFor(u),
            callback: () => i,
        })),
        { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
    ];

    const idx = await foundry.applications.api.DialogV2.wait({
        window:   { title: skillName },
        classes:  ["tokyo-nova", "tnx-dialog", "tnx-usage-picker"],
        position: { width: 320 },
        content:  "",
        buttons,
        // 用途ごとの使用可能スートを、名前の下に出す(ボタンのラベルは文字だけのため、描いたあとに足す)
        // 判定をする用途が1つも無い(神業など)なら、「判定なし」が並ぶだけなので出さない
        render: (_event, dialog) => usageSuits.some(Boolean) && usageSuits.forEach((suits, i) => {
            const line = document.createElement("small");
            line.className = "tnx-usage-suits";
            if (!suits) line.textContent = "判定なし";
            for (const { mark, red } of suitMarks(suits ?? [])) {
                const span = document.createElement("span");
                span.textContent = mark;
                if (red) span.className = "is-red";
                line.append(span);
            }
            dialog.element.querySelector(`button[data-action="${i}"] > span`)?.append(line);
        }),
        close:    () => null,
    });

    // 確定は**数値の添字**(0 を含む)。中止(false / null)と 0 を取り違えないよう整数で判定する
    return Number.isInteger(idx) ? (usages[idx] ?? null) : null;
}
