/**
 * @fileoverview 回復(治療の用途・神業の治癒)。使うときに、対象が今受けている状態と効果、［故障］［破壊］している
 * アウトフィットを並べ、選んだものを消す。消費・判定の引き継ぎ・紐づくダメージ・権限の無い相手への委譲をまとめて扱う。
 * 何を回復できるかは卓が判断する(用途の側に範囲の設定は無い)。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { TnxCheckFlow } from "./tnx-check-flow.mjs";
import { stampCardOutcome } from "../chat/chat-card.mjs";
import { nowrap } from "../chat/chat-text.mjs";
import { TnxSocketHandler } from "../core/tnx-socket-handler.mjs";
import { buildUsageCheckContext, consumeCheckContext } from "./usage-check-context.mjs";
import { currentTargetActors, resolveTargetedOrSelf } from "./target-resolution.mjs";
import { CONDITION_KINDS, conditionDisplayName, getConditionKinds, readCondition, woundChartValue, receivedSceneLabel } from "../rules/conditions.mjs";
import { resolveConsumeRowsForActor, promptConsumption, applyConsumptionPlan } from "./usage-consumption.mjs";
import { executionFormOf } from "../rules/usage-types.mjs";
import { buildPostTreatmentRest, clearRecoveredOutfits } from "./treatment-flow.mjs";
import { recoveryCandidateAllowed } from "../rules/miracle.mjs";
import { recoveryHold } from "../rules/time-boundary.mjs";
import { postMiracleCard } from "./miracle-flow.mjs";
import { prepareUsageEffectPayload } from "./usage-effects.mjs";
import { OUTFIT_STATUS_GRANTS } from "../rules/outfit-status-grant.mjs";
import { OUTFIT_TYPES } from "../data/item/outfit-categories.mjs";
import { itemDisplayName } from "../core/identification.mjs";


/** 回復の選択に並べる状態と効果。神業による状態は、神業でしか選べない。 */
export function listRecoverableEffects(patient, { byMiracle = false } = {}) {
    return [...(patient?.effects ?? [])].filter(e =>
        recoveryCandidateAllowed({ fromMiracle: e.flags?.[SYSTEM_ID]?.fromMiracle === true }, { byMiracle }));
}

/**
 * 回復の選択に並べる、［故障］［破壊］しているアウトフィット。両方の状態なら1行ずつ(片方だけ回復できるように)。
 * フラグそのものを見る(「［故障］しない」効果で隠れていても、フラグが残っていれば消せる)。
 * @returns {Array<{item: Item, status: string}>} status はフラグの名前(isMalfunction・isDestroyed)
 */
export function listRecoverableOutfits(patient) {
    return [...(patient?.items ?? [])].filter(it => OUTFIT_TYPES.has(it.type))
        .flatMap(item => Object.values(OUTFIT_STATUS_GRANTS).filter(def => item.system?.[def.param] === true)
            .map(def => ({ item, status: def.param })));
}

const outfitStatusLabel = status => Object.values(OUTFIT_STATUS_GRANTS).find(def => def.param === status)?.label ?? "";

/** 目標値の式で強度を読めるバッドステータス(`@condition.<種類>.magnitude`)。 */
const BS_KINDS = Object.keys(CONDITION_KINDS).filter(kind => CONDITION_KINDS[kind].group === "bs");

/**
 * 目標値の式へ渡す値(`@condition.*`)。選んだ状態の強度の最大・ダメージの値の最大と、バッドステータスの種類ごとの
 * 強度の最大(選んでいなければ 0)。種類ごとの値は「［BS：邪毒］を回復する場合、［強度＋10］」などに使う。
 * @param {Array<{patient: Actor, effects: ActiveEffect[]}>} selections
 */
export function recoveryFormulaValues(selections) {
    const values = { magnitude: 0, woundValue: 0, ...Object.fromEntries(BS_KINDS.map(kind => [kind, { magnitude: 0 }])) };
    for (const { patient, effects } of selections) for (const e of effects) {
        const kind = getConditionKinds(e)[0];
        const magnitude = Number(readCondition(e)?.magnitude) || 0;
        values.magnitude = Math.max(values.magnitude, magnitude);
        if (values[kind]) values[kind].magnitude = Math.max(values[kind].magnitude, magnitude);
        const wound = woundOf(patient, e);
        if (wound) values.woundValue = Math.max(values.woundValue, woundChartValue(wound));
    }
    return values;
}

/** その状態のもとになるダメージ。ダメージそのものならそれ、戦闘不能なら紐づくダメージ。無ければ null。 */
function woundOf(patient, effect) {
    const def = CONDITION_KINDS[getConditionKinds(effect)[0]];
    if (def?.type === "wound") return effect;
    if (def?.group !== "incapacitation") return null;
    const id = effect.flags?.[SYSTEM_ID]?.woundSource;
    return id ? patient.effects.get(id) ?? null : null;
}

/** 負傷の除去範囲(治療と同じ: 負傷+紐づきの非BS。BS は残る)。 */
function woundRemovalIds(patient, wound) {
    const linked = patient.effects.filter(e =>
        e.flags?.[SYSTEM_ID]?.woundSource === wound.id
        && CONDITION_KINDS[getConditionKinds(e)[0]]?.group !== "bs");
    return [wound.id, ...linked.map(e => e.id)];
}

/** 選んだものから、対象ひとりぶんの消すものを組む(判定の引き継ぎにもこの形で持つ)。
 *  表示名は、状態と［故障］［破壊］は「回復」、効果は「解除」で言い方が違うので分ける。 */
function buildRemovalPlan({ patient, effects, outfits }) {
    const ids = new Set();
    const conditionLabels = [];
    const effectLabels = [];
    for (const e of effects) {
        const kind = getConditionKinds(e)[0];
        // 表示は名前の書式規約に従う(戦闘不能のタグ＝［］・BS/負傷などの名前＝「」)。
        // **負傷(ダメージ)を［］でくくらない**——戦闘不能と読み違えるため
        if (kind) conditionLabels.push(conditionDisplayName(kind, { quote: true }));
        else effectLabels.push(`「${e.name}」`);
        // ダメージと戦闘不能は、元となる負傷(ダメージ)ごと治療する(戦闘不能はダメージそのもの)。
        // BS はその効果だけ(BS を回復してもダメージは治療されない)。紐づきの無い戦闘不能も単体
        const wound = woundOf(patient, e);
        for (const id of wound ? woundRemovalIds(patient, wound) : [e.id]) ids.add(id);
    }
    for (const { item, status } of outfits) conditionLabels.push(`「${itemDisplayName(item)}」の${outfitStatusLabel(status)}`);
    return { patientUuid: patient.uuid, removeIds: [...ids], outfits: outfits.map(({ item, status }) => ({ id: item.id, status })),
        conditionLabel: conditionLabels.join("・"), effectLabel: effectLabels.join("・") };
}

/** 回復の帰結行(アイコンと文)。「誰の何を回復し、何を解除したか」を対象ごとに1行で示す。
 *  文は組み立て済みの HTML 断片(状態名の塊は描画時に、言い回しはここで折らないようにする)。
 *  @param {Array<{name: string, conditionLabel?: string, effectLabel?: string}>} recovered */
function recoveryOutcome(recovered) {
    const esc = foundry.utils.escapeHTML;
    const lines = recovered.filter(r => r.conditionLabel || r.effectLabel).map(({ name, conditionLabel, effectLabel }) => {
        const parts = [];
        if (conditionLabel) parts.push(`${esc(conditionLabel)}${nowrap(effectLabel ? "を回復し、" : "を回復した")}`);
        if (effectLabel) parts.push(`${esc(effectLabel)}${nowrap("を解除した")}`);
        return `${esc(name)}の${parts.join("")}`;
    });
    return lines.length ? { icon: "fa-kit-medical", text: lines.join("<br>") } : null;
}

/** ひとりぶんの選択欄(状態・効果・［故障］［破壊］しているアウトフィット)。どれも最初は選んでいない。 */
function recoverySelectionRows({ patient, effects: candidates, outfits }, index) {
    const esc = foundry.utils.escapeHTML;
    const sceneLabel = e => receivedSceneLabel(e.flags?.[SYSTEM_ID]?.receivedScene, game.journal);
    const conditions = candidates.filter(e => getConditionKinds(e)[0]);
    const effects = candidates.filter(e => !getConditionKinds(e)[0]);
    const row = (group, value, label) => `<div class="tnx-uses-row"><label>
            <input type="checkbox" name="${group}" data-patient="${index}" value="${esc(value)}">
            <span>${esc(label)}</span></label></div>`;
    const section = (group, label, rows) => (rows.length
        ? `<label><input type="checkbox" data-select-all="${group}" data-patient="${index}">${label}を全選択</label>${rows.join("")}` : "");

    const conditionRows = conditions.map(e => {
        const kind = getConditionKinds(e)[0];
        const def = CONDITION_KINDS[kind];
        const mag = Number(readCondition(e)?.magnitude) || 0;
        const wv = woundChartValue(e);
        const linkedWound = def?.group === "incapacitation" && e.flags?.[SYSTEM_ID]?.woundSource
            ? patient.effects.get(e.flags[SYSTEM_ID].woundSource) : null;
        const extra = def?.type === "wound"
            ? `（ダメージ値 ${wv}・紐づく戦闘不能・効果も除去）`
            : linkedWound
                ? `（元の負傷${CONDITION_KINDS[getConditionKinds(linkedWound)[0]]
                    ? conditionDisplayName(getConditionKinds(linkedWound)[0], { quote: true })
                    : `「${linkedWound.name}」`}ごと治療）`
                : (mag ? `（強度 ${mag}）` : "");
        const hold = recoveryHold(e, [...patient.effects]); // ふつうは回復しない状態。回復できるかは卓が決める(ブラックプレート「スタイル技能で解除できるまで」)
        return row("recover", e.id, `${def?.label ?? e.name}${extra}${hold ? `（${hold}）` : ""}${sceneLabel(e)}`);
    });
    return section("recover", "状態", conditionRows)
        + section("recoverEffect", "効果", effects.map(e => row("recoverEffect", e.id, `${e.name}${sceneLabel(e)}`)))
        + section("recoverOutfit", "アウトフィット", outfits.map(({ item, status }) =>
            row("recoverOutfit", `${item.id}:${status}`, `${itemDisplayName(item)}（${outfitStatusLabel(status)}）`)));
}

/**
 * 対象ごとに、回復する状態・効果・アウトフィットを選ぶ。対象が複数なら、ひとつのダイアログに名前を付けて並べる。
 * @param {Array<{patient: Actor, effects: ActiveEffect[], outfits: Array<{item: Item, status: string}>}>} entries
 * @returns {Promise<Array|null>} 選んだものがある対象だけの、同じ形の配列。null=中止
 */
async function promptRecoverySelection(entries) {
    const esc = foundry.utils.escapeHTML;
    const several = entries.length > 1;
    const picked = await foundry.applications.api.DialogV2.wait({
        window: { title: several ? "回復対象の選択" : `回復対象の選択: ${entries[0].patient.name}` },
        classes: ["tokyo-nova", "tnx-dialog", "tnx-uses-dialog"],
        position: { width: 420 },
        render: (_event, dialog) => {
            for (const toggle of dialog.element.querySelectorAll('[data-select-all]')) {
                toggle.addEventListener("change", () => {
                    const { selectAll, patient } = toggle.dataset;
                    for (const input of dialog.element.querySelectorAll(`input[name="${selectAll}"][data-patient="${patient}"]`)) input.checked = toggle.checked;
                });
            }
        },
        content: `<div class="tnx-uses-consume">${entries.map((entry, i) =>
            (several ? `<p><strong>${esc(entry.patient.name)}</strong></p>` : "") + recoverySelectionRows(entry, i)).join("")}</div>`,
        buttons: [
            { action: "ok", icon: "fas fa-check", label: "決定", default: true,
              callback: (_e, _b, dialog) => ({ picks: entries.map((_entry, i) => {
                  const values = group => [...dialog.element.querySelectorAll(`input[name="${group}"][data-patient="${i}"]:checked`)].map(cb => cb.value);
                  return { patient: i, effects: [...values("recover"), ...values("recoverEffect")], outfits: values("recoverOutfit") };
              }) }) },
            { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
        ],
        close: () => null,
    });
    // DialogV2 は「コールバックの戻り値 ?? ボタンの action」を返す——キャンセルの戻り値 null は
    // 文字列 "cancel" になって届く。中止は**選択結果(オブジェクト)でないこと**で判定する
    if (!picked || typeof picked !== "object") return null;
    const selections = picked.picks.map(({ patient, effects, outfits }) => ({ patient: entries[patient].patient,
        effects: entries[patient].effects.filter(e => effects.includes(e.id)),
        outfits: entries[patient].outfits.filter(o => outfits.includes(`${o.item.id}:${o.status}`)),
    })).filter(s => s.effects.length || s.outfits.length);
    if (!selections.length) { ui.notifications.warn("回復・解除するものが選ばれていません。"); return null; }
    return selections;
}

/** 回復の対象: ターゲットしているキャラクター全員・いなければ自分(し忘れの自動解決)。
 *  対象欄の値では分岐・ブロックしない。 */
function resolveRecoveryPatients(actor) {
    const targeted = currentTargetActors();
    return targeted.length ? targeted : [resolveTargetedOrSelf(actor)];
}

/** 対象ひとりぶんの回復を行う(所有権が無ければ treatmentApply ソケットで GM 委譲=治療と同じ経路)。
 *  @param {{removeIds: string[], outfits?: Array<{id:string, status:string}>}} plan
 *  @param {{actorUuid?: ?string, byMiracle?: boolean}} [opts] actorUuid=治療する人(委譲の受理条件に使う)。
 *    神業の治癒は、［仮死］［昏睡］を治しても「行動不可」を付けない(「そのまま戦闘行動を続行できる」) */
async function applyRecoveryRemoval(patient, { removeIds, outfits = [] }, { actorUuid = null, byMiracle = false } = {}) {
    if (patient.isOwner) {
        const ids = removeIds.filter(id => patient.effects.get(id));
        const rest = byMiracle ? null : buildPostTreatmentRest(patient, ids);
        if (ids.length) await patient.deleteEmbeddedDocuments("ActiveEffect", ids);
        if (rest) await patient.createEmbeddedDocuments("ActiveEffect", [rest]);
        await clearRecoveredOutfits(patient, outfits);
        return true;
    }
    if (game.users.activeGM) {
        TnxSocketHandler.emitTreatmentApply({ patientUuid: patient.uuid, removeIds, outfits, actorUuid, ...(byMiracle ? { byMiracle } : {}) });
        return true;
    }
    ui.notifications.warn("対象の所有権がなく RL も不在のため、回復を適用できません。");
    return false;
}

/**
 * 治療用途を使用する(アイテムロールから・タイプ化)。実行形式は用途の設定
 * (executionForm): 宣言=即時除去/判定=判定へ(完了継続で除去)。
 * 治療メニュー(状態クリック)起点は prebound 文脈(患者・クリック状態が確定済み)で呼ばれ、
 * 対象解決と回復対象の選択をスキップする(除去する範囲は入口=startTreatment が
 * ダメージインスタンスへ展開済み)。
 * @param {Item} item 治療タイプの用途を持つアイテム
 * @param {object} usage type="treatment" の用途エントリ
 * @param {?{patientUuid:string, effectId:string}} [prebound] 治療メニュー起点の確定済み文脈
 */
export async function useRecovery(item, usage, prebound = null, { asOther = null } = {}) {
    const actor = item.actor;
    if (!actor) { ui.notifications.warn("治療はアクターが所持しているアイテムから使用してください。"); return; }

    let selections;
    // 神業の治癒: 用途の親が神業なら印のゲートを通れる
    const byMiracle = item.type === "miracle";
    if (prebound) {
        const patient = await fromUuid(prebound.patientUuid).catch(() => null);
        const effect = patient?.effects?.get(prebound.effectId);
        if (!effect) { ui.notifications.warn("治療対象の状態が見つかりません。"); return; }
        // 神業由来の状態は神業でしか治せない(印のゲートの受け側)
        if (effect.flags?.[SYSTEM_ID]?.fromMiracle === true && !byMiracle) {
            ui.notifications.warn("この状態は神業によるもので、神業以外では治療できません。");
            return;
        }
        selections = [{ patient, effects: [effect], outfits: [] }];
    } else {
        const patients = resolveRecoveryPatients(actor);
        const entries = patients.map(patient => ({ patient,
            effects: listRecoverableEffects(patient, { byMiracle }), outfits: listRecoverableOutfits(patient) }))
            .filter(e => e.effects.length || e.outfits.length);
        if (!entries.length) {
            ui.notifications.warn(`「${patients.map(p => p.name).join("」「")}」に回復対象となる状態がありません。`);
            return;
        }
        selections = await promptRecoverySelection(entries);
        if (!selections) return;
    }
    const plans = selections.map(buildRemovalPlan);

    // 宣言形(判定なし・実行形式は用途の設定): 消費(使用時に確定・適用)→すぐに回復する
    if (executionFormOf(usage) !== "check") {
        const rows = resolveConsumeRowsForActor(actor, item, usage.consumeTargets, { usage, targetCount: selections.length,
            checkContext: consumeCheckContext(actor, [item], { targetRefs: selections.map(({ patient }) => ({ uuid: patient.uuid })) }) });
        const usesPlan = await promptConsumption(actor, rows, { name: item.name });
        if (usesPlan === null) return;
        await applyConsumptionPlan(usesPlan);
        const recovered = [];
        for (const [i, plan] of plans.entries()) {
            const { patient } = selections[i];
            if (await applyRecoveryRemoval(patient, plan, { actorUuid: actor.uuid, byMiracle })) recovered.push({ name: patient.name, ...plan });
        }
        if (!recovered.length) return;
        // 回復したことは、**その使用を表しているカードの帰結行**として出す——
        // 帰結だけの短いカードを別に出さない。神業の治癒は神業カード(神業の使用を卓に提示する・
        // 使用ログの記帳点)、それ以外は他の宣言用途と同じアイテムの解説カード(「適用される効果」も同じように載せる)
        const outcome = recoveryOutcome(recovered);
        if (item.type === "miracle") {
            await postMiracleCard(item, { asOther, outcome });
        } else {
            const usageEffects = await prepareUsageEffectPayload(actor, item, usage,
                { targetOverride: selections.map(({ patient }) => ({ uuid: patient.uuid, name: patient.name })) });
            await item.postDescriptionCard({ usageEffects, outcome });
        }
        return true; // 発動した(神業の要求カードが使用済みを記録する)
    }

    // 判定(check): 共通前段(不備検知・参加技能・報酬点・消費・適用効果・目標値)で解決して通常の
    // 判定フローへ(適用効果・報酬点ブロックもここで読む)。
    // 目標値は発動タブの設定が正——解説参照/その他の式には、選んだ状態の値(@condition.*)を渡す
    const base = await buildUsageCheckContext(actor, item, usage, {
        targetValueExtra: { condition: recoveryFormulaValues(selections) },
    });
    if (!base) return;

    await TnxCheckFlow.open({
        ...base,
        editableTargetValue: true,
        // 完了継続(TnxCheckFlow._execute → resolveRecoveryFromCheck)。
        // actorUuid=治療する人(委譲の受理条件に使う。修理・改造と同じ)
        recovery: { actorUuid: actor.uuid, patients: plans },
    });
}

/**
 * 回復判定の完了継続(TnxCheckFlow._execute から)。成功で回復・失敗はそのまま。
 * 目標値なし(成否 null)は達成値の報告のみで回復せず、適用は卓裁定(結果カードから判断)。
 * 回復したことは**判定結果カードの帰結行**として刻む(別カードを出さない)。
 * 失敗は結果カード自身が「失敗」と示すため、帰結行は刻まない。
 * @param {{actorUuid?: ?string, patients: Array<{patientUuid:string, removeIds:string[],
 *   outfits:Array<{id:string, status:string}>, conditionLabel:string, effectLabel:string}>}} ctx
 *   前のカードの再判定では、対象ひとりぶんの値がそのまま入っている(patients なし。表示は label 1本のものもある)
 * @param {object} result 判定結果
 * @param {{messageId?: ?string}} [args] messageId=帰結行を刻む判定結果カード
 */
export async function resolveRecoveryFromCheck(ctx, result, { messageId = null } = {}) {
    if (result?.success !== true) return; // 失敗・目標値なし(成否は卓裁定=回復は手動)

    const recovered = [];
    for (const plan of ctx.patients ?? [ctx]) {
        const patient = await fromUuid(plan.patientUuid).catch(() => null);
        if (!patient || !await applyRecoveryRemoval(patient, plan, { actorUuid: ctx.actorUuid })) continue;
        recovered.push({ name: patient.name, conditionLabel: plan.conditionLabel ?? plan.label ?? "", effectLabel: plan.effectLabel ?? "" });
    }
    const message = messageId ? game.messages.get(messageId) : null;
    const outcome = recoveryOutcome(recovered);
    if (message && outcome) await stampCardOutcome(message, outcome);
}
