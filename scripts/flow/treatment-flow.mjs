/**
 * @fileoverview シートの状態のクリックから始める治療。治療する人と用途を選び、回復の処理(recovery-flow)へ渡す。
 * どのダメージをどの用途で治療できるかは卓が判断する(用途は絞らない)。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { CONDITION_KINDS, getConditionKinds } from "../rules/conditions.mjs";
import { TargetSelectionDialog } from "../ui/tnx-dialog.mjs";
import { itemDisplayName } from "../core/identification.mjs";
import { usageDisplayName } from "../rules/usage-types.mjs";
import { usageParentName } from "../core/usage-derivation.mjs";
import { buildIncapableEffectData } from "../rules/time-boundary.mjs";
import { getSessionState } from "../session/session-state.mjs";
import { OUTFIT_STATUS_GRANTS } from "../rules/outfit-status-grant.mjs";


/**
 * クリックされた状態をダメージインスタンス(負傷＋紐づき戦闘不能/支配)の kind 集合へ展開する。
 * 治療メニューの対象かどうかの判定に使う。対象でない状態(BS 等)は null
 * (BS の回復はアイテムロール経路=recovery-flow の対象選択で行う)。
 * @param {Actor} patient
 * @param {ActiveEffect} effect クリックされた状態(負傷 or 戦闘不能)
 * @returns {?string[]}
 */
export function resolveTreatmentKinds(patient, effect) {
    if (!effect) return null;
    const kind = getConditionKinds(effect)[0];
    const def = CONDITION_KINDS[kind];
    if (!def) return null;
    if (def.group === "incapacitation") {
        const woundId = effect.flags?.[SYSTEM_ID]?.woundSource || "";
        const wound = woundId ? patient.effects.get(woundId) : null;
        return wound ? woundInstanceKinds(patient, wound) : [kind]; // 孤立戦闘不能は単独
    }
    if (def.type === "wound") return woundInstanceKinds(patient, effect);
    return null;
}

/** 負傷の kind＋紐づく戦闘不能系(支配含む)の kind。BS は独立効果のためインスタンスに含めない。 */
function woundInstanceKinds(patient, wound) {
    const linked = patient.effects
        .filter(e => e.flags?.[SYSTEM_ID]?.woundSource === wound.id)
        .map(e => getConditionKinds(e)[0])
        .filter(k => CONDITION_KINDS[k]?.group === "incapacitation");
    return [getConditionKinds(wound)[0], ...linked];
}

/**
 * 治療を開始する(負傷/戦闘不能のクリックから)。治療者の治療用途を集め、判定システムへ渡す。
 * @param {Actor} patient 負傷したアクター
 * @param {string} effectId クリックされた状態の AE id
 */
export async function startTreatment(patient, effectId) {
    const effect = patient.effects.get(effectId);
    const kinds = resolveTreatmentKinds(patient, effect);
    if (!kinds) {
        ui.notifications.warn("この状態は治療の対象ではありません。");
        return;
    }

    // 治療者の選択: 操作可能なキャスト/ゲスト(既定=担当キャラ)。担当キャラ固定は RL(複数ゲスト操作)で
    // 破綻するため選択制。治療に使う技能は選んだ治療者自身のものだけを照合する
    const treater = await pickTreater();
    if (!treater) return;

    // 治療用途の全数収集(アイテム型は不問=アイテムロール経路と同じ資格)。技能の組み合わせ(アクター内用途)も
    // 含める(技能タブの並びと同じく先頭)。組み合わせはベース技能をアイテムとして起動するため、ベース技能を
    // 持たないものは起動できず並べない
    const matches = [];
    for (const usage of (treater.system.actions ?? [])) {
        if (usage.type !== "treatment") continue;
        const base = treater.items.get(usage.baseSkillRef?.itemId ?? "");
        if (!base) continue;
        matches.push({ item: base, usage, label: usageDisplayName(usage, usageParentName(treater, usage)) });
    }
    for (const item of [...treater.items].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))) {
        for (const usage of (item.system.actions ?? [])) {
            if (usage.type !== "treatment") continue;
            matches.push({ item, usage });
        }
    }
    if (!matches.length) {
        ui.notifications.warn(`「${treater.name}」にこのダメージを治療できる技能がありません。`);
        return;
    }

    // 治療用途が複数あれば用途を選んでもらう(範囲の設定では絞らない)
    let picked = matches[0];
    if (matches.length > 1) {
        const options = matches.map((m, i) => ({
            value: String(i),
            label: m.label ?? `${itemDisplayName(m.item)}: ${usageDisplayName(m.usage, m.item.name)}`,
        }));
        const idx = await TargetSelectionDialog.prompt({
            title: "治療に使用する用途の選択",
            label: "この治療に使用する用途を選択してください。",
            options,
            selectLabel: "治療へ",
        });
        if (idx === null || idx === undefined || idx === "") return;
        picked = matches[Number(idx)] ?? matches[0];
    }

    // 状態タブ起点は患者(状態の所有アクター)へレティクルを自動付与する——
    // 以後の対象解決(決定表駆動)と適用効果が患者をターゲットとして読める
    patient.getActiveTokens?.()[0]?.setTarget(true, { releaseOthers: true });

    // 起動は唯一の起動関数へ集約。患者とクリック状態を prebound 文脈として
    // 注入するだけで、実行(消費・宣言/判定・除去)は recovery-flow が担う
    const { activateItemCheck } = await import("./item-activation.mjs");
    await activateItemCheck(treater, picked.item, {
        usageId: picked.usage._id,
        treatment: { patientUuid: patient.uuid, effectId: effect.id },
    });
}

/** 治療者を選ぶ(操作可能なキャスト/ゲスト。既定=担当キャラ)。1体だけなら即返す。 */
async function pickTreater() {
    const candidates = game.actors.filter(a =>
        (a.type === "cast" || a.type === "guest") && (game.user.isGM || a.isOwner));
    if (!candidates.length) { ui.notifications.warn("治療を行えるキャラクターがいません。"); return null; }
    if (candidates.length === 1) return candidates[0];

    const mine = game.user.character?.id;
    const options = candidates
        .sort((a, b) => a.name.localeCompare(b.name, "ja"))
        .map(a => ({ value: a.id, label: a.name, selected: a.id === mine }));
    const id = await TargetSelectionDialog.prompt({
        title: "治療者の選択",
        label: "治療を行うキャラクターを選択してください。",
        options,
        selectLabel: "治療へ",
    });
    return id ? game.actors.get(id) : null;
}

/** GM が委譲された治療/回復を代行する(treatmentApply ソケット)。 */
export async function applyTreatmentDelegated({ patientUuid, removeIds, outfits = [], byMiracle = false }) {
    const patient = await fromUuid(patientUuid).catch(() => null);
    if (!patient) return;
    const ids = (removeIds ?? []).filter(id => patient.effects.get(id));
    const rest = byMiracle ? null : buildPostTreatmentRest(patient, ids);
    if (ids.length) await patient.deleteEmbeddedDocuments("ActiveEffect", ids);
    if (rest) await patient.createEmbeddedDocuments("ActiveEffect", [rest]);
    await clearRecoveredOutfits(patient, outfits);
}

/**
 * 回復したアウトフィットの［故障］［破壊］のフラグを切る(それ以外の欄は書き換えない)。
 * @param {Actor} patient
 * @param {Array<{id: string, status: string}>} outfits status はフラグの名前(isMalfunction・isDestroyed)
 */
export async function clearRecoveredOutfits(patient, outfits) {
    for (const { id, status } of outfits ?? []) {
        const field = Object.values(OUTFIT_STATUS_GRANTS).find(def => def.param === status)?.field;
        const outfit = field ? patient.items.get(id) : null;
        if (outfit) await outfit.update({ [field]: false });
    }
}

/**
 * 仮死/昏睡を治療したときに乗せる「行動不可」(正本 Damage_Rules「『行動可』までの間は
 * 何もできない」)。**除去の直前に**呼んで、これから消える状態に仮死/昏睡が含まれるかを見る。
 *
 * 除去経路は2つ(所有者が直接消す/GM へ委譲)あるので、両方からここを通す。境界での死亡遷移や
 * アクト終了の後始末は別経路(time-boundary)なので、ここには来ない＝治療のときだけ乗る。
 * @param {Actor} patient
 * @param {string[]} removeIds これから除去する効果の id
 * @returns {?object} 付与する AE データ(対象でなければ null)
 */
export function buildPostTreatmentRest(patient, removeIds) {
    const treatedDeep = (removeIds ?? []).some(id => {
        const effect = patient?.effects?.get(id);
        return effect && getConditionKinds(effect).some(k => k === "coma" || k === "stupor");
    });
    if (!treatedDeep) return null;
    return buildIncapableEffectData(getSessionState()?.sceneNumber ?? 0);
}
