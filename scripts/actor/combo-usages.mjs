/**
 * @fileoverview 技能の組み合わせ(アクター内用途・2026-11-29)の作成・編集・複製・削除。
 *
 * アクターを親とする用途(actor.system.actions)。保存先はアクター自身、作成は技能タブ先頭の
 * 組み合わせの一覧の見出し、ゲスト・トループも同じ構成(2026-11-28 ユーザー裁定)。作れるのは判定を
 * 行うタイプだけ(宣言は作れない=組み合わせは判定でしか使えない・同日ユーザー裁定)。
 * 起動は唯一の起動関数 activateItemCheck に、ベース技能をアイテムとして用途 id を渡す(一覧のチップ)。
 */

import { USAGE_TYPE_DEFS, usageDisplayName, defaultConfrontationForType } from "../rules/usage-types.mjs";
import { updateUsageActions, deriveUsageAutoFill, usageParentName } from "../core/usage-derivation.mjs";
import { TnxUsageSheet } from "../app/tnx-usage-sheet.mjs";

/**
 * 技能の組み合わせで作れるタイプ(キー → ラベル)。判定を行うタイプ(宣言・神業専用は作れない)。
 * リアクションも作れる(2026-11-30 ユーザー指示)。タイミングがリアクションの組み合わせは、
 * リアクションのボタンを押したときの技能選択ダイアログから選ぶ(attack-flow の selectReactionSkill)。
 * @returns {Record<string, string>}
 */
export function comboUsageTypeLabels() {
    return Object.fromEntries(Object.entries(USAGE_TYPE_DEFS)
        .filter(([key, def]) => key !== "declaration" && def.kind !== "miracle")
        .map(([key, def]) => [key, def.label]));
}

/** 用途シートを開く(同じ用途のシートが開いていれば前面に出す)。 */
export function openComboUsage(actor, usageId) {
    const existing = [...foundry.applications.instances.values()]
        .find(app => app instanceof TnxUsageSheet && app._usageId === usageId);
    if (existing) return existing.bringToTop();
    new TnxUsageSheet(actor, usageId).render({ force: true });
}

/** 技能の組み合わせを作る: タイプを選ぶ → 用途を作る → 用途シートを開く。 */
export async function createComboUsage(actor) {
    if (!actor?.isOwner || !Array.isArray(actor.system?.actions)) return;
    // タイプの選択はアイテムの用途と同じダイアログ(用途タイプ選択の基盤 _promptUsageType)。
    // アイテムシートはアクターシートの読み込みに不要なので、使うときに読み込む
    const { TokyoNovaItemSheet } = await import("../item/tnx-item-sheet.mjs");
    const type = await TokyoNovaItemSheet._promptUsageType(comboUsageTypeLabels(), "check");
    if (!type) return;
    const entry = {
        _id:          foundry.utils.randomID(),
        settingsVersion: 1,
        type,
        name:         "",
        description:  "",
        timing:       { value: "blank", actionName: "blank", processName: "blank", timingOther: "" },
        target:       "blank",
        effects:      [],
        baseSkillRef: { itemId: "" },
        skillRefs:    [],
        weaponRefs:   [],
        damageType:   "",
        checkBonuses: [],
        damageBonuses: [],
        confrontation: defaultConfrontationForType(type),
        // ヴィークル準備時は、参加した技能の行動ごとの印から導く(2026-12-12)
        requiresVehicle: false,
        consumeTargets: [],
        ...(USAGE_TYPE_DEFS[type]?.selectableForm ? { executionForm: "check" } : {}),
    };
    foundry.utils.mergeObject(entry, await deriveUsageAutoFill(actor, entry));
    try {
        await updateUsageActions(actor, actions => [...actions, entry]);
    } catch (err) {
        console.error("TNX | 技能の組み合わせの追加に失敗しました", err);
        ui.notifications.error("技能の組み合わせの追加に失敗しました。コンソールを確認してください。");
        return;
    }
    openComboUsage(actor, entry._id);
}

/** 技能の組み合わせを複製する(直後に並べる)。 */
export async function duplicateComboUsage(actor, usageId) {
    if (!actor?.isOwner) return;
    await updateUsageActions(actor, actions => {
        const index = actions.findIndex(u => u._id === usageId);
        if (index < 0) return null;
        const source = actions[index];
        // 用途の使用回数の消費済みは複製に持ち越さない(2026-12-13)
        const copy = { ...foundry.utils.deepClone(source), _id: foundry.utils.randomID(),
            ...(source.uses ? { uses: { ...foundry.utils.deepClone(source.uses), spent: 0 } } : {}),
            name: `${usageDisplayName(source, usageParentName(actor, source))}(コピー)` };
        actions.splice(index + 1, 0, copy);
        return actions;
    });
}

/** 技能の組み合わせを削除する(開いている用途シートは先に閉じる)。 */
export async function deleteComboUsage(actor, usageId) {
    if (!actor?.isOwner) return;
    for (const app of foundry.applications.instances.values()) {
        if (app instanceof TnxUsageSheet && app._usageId === usageId) app.close();
    }
    try {
        await updateUsageActions(actor, actions => {
            const index = actions.findIndex(u => u._id === usageId);
            if (index < 0) return null;
            actions.splice(index, 1);
            return actions;
        });
    } catch (err) {
        console.error("TNX | 技能の組み合わせの削除に失敗しました", err);
        ui.notifications.error("技能の組み合わせの削除に失敗しました。コンソールを確認してください。");
    }
}
