/**
 * @fileoverview 用途の設定の導出と上書き(2026-11-28 ユーザー裁定・Foundry 非依存・テスト対象)。
 *
 * 正本: llm-wiki Usage_System「用途設定の導出と上書き」。用途の詳細設定は、組み合わせた技能・
 * 使用する武器からルールで一意に導き、供給元の変更に常に追従する。用途の側で決めたい項目は、
 * 項目ごとの上書きのフラグ(usage.overrides)を立てると、その項目だけ用途に保存した値を使う。
 * 優先度の規則そのものは usage-autofill.mjs(Check_Rules「組み合わせ後の対象」「組み合わせ後の射程」)。
 *
 * - 上書きのフラグを持つのは、優先度で一つに決まる項目だけ(タイミング・対象・射程・目標値・対決)。
 *   技能の寄与に用途の行を足して決まる項目(判定・ダメージ・受け値の修正、許可、ダメージ種別)は
 *   フラグを持たない(2026-11-28 ユーザー裁定)。
 * - 導けない項目(参加技能が値を持たない等)は用途に保存した値をそのまま使う。
 * - 消費は導出の結果を「消費先の設定そのもの」へ書き入れる(planAutoConsumeTargets)。実行時に
 *   消費を担保するのは保存された消費行だけで、ここで実行時に消費を足すことはしない
 *   (2026-07-04 の自動スキャン全廃を保つ・2026-11-28 ユーザー裁定)。
 */

import { resolveTarget, resolveRange, resolveTargetValue, resolveTiming } from "./usage-autofill.mjs";
import { isAttackType, attackCategoryOf, isReactionType, defaultConfrontationForType } from "./usage-types.mjs";
import { mergeConfrontationRows } from "./confrontation.mjs";

/** 上書きのフラグを持つ項目(usage.overrides のキー)。 */
export const USAGE_OVERRIDE_FIELDS = Object.freeze(["timing", "target", "range", "targetValue", "confrontation"]);

const SKILL_TYPES = new Set(["generalSkill", "styleSkill"]);

/**
 * 参加技能から、上書きのフラグを持つ各項目の導出値を求める。導けない項目は null。
 * @param {object} usage 用途(平データ)
 * @param {object} args
 * @param {Array<{id:string, type:string, system:object}>} args.skills 参加技能(親・ベース・組み合わせ。技能以外は無視)
 * @param {string} args.baseId 実効のベース技能 ID(effectiveBaseSkillId)
 * @param {(usage: object) => ({range:string, rangeMax:string}|null)} [args.resolveWeaponRange]
 *        射程「武器」を使用武器の実射程へ解決する(アクターが無ければ渡さない=「武器」のまま)
 * @param {(key: string, method: string) => boolean} [args.skillHasReactionQualification] 対決行の吸収判定
 * @returns {{timing:?object, target:?object, range:?object, targetValue:?object, confrontation:?Array<object>}}
 */
export function deriveUsageParameters(usage, { skills = [], baseId = "", resolveWeaponRange = null,
    skillHasReactionQualification = () => false } = {}) {
    const skillItems = skills.filter(s => s && SKILL_TYPES.has(s.type));
    const out = { timing: null, target: null, range: null, targetValue: null, confrontation: null };

    const t = resolveTarget(skillItems.map(s => ({
        target: s.system?.target, isFixed: !!s.system?.isFixedTarget, otherText: s.system?.targetOther,
    })));
    if (t) out.target = { target: t.target, isFixedTarget: !!t.isFixed, targetOther: t.target === "other" ? (t.otherText ?? "") : "" };

    // 精神攻撃・社会攻撃は武器を持たない(2026-07-18 ユーザー確定)=「射程：武器」を候補から除く
    const nonPhysicalAttack = isAttackType(usage.type) && attackCategoryOf(usage.type) !== "physical";
    const rangeEntries = skillItems.map(s => ({
        range: s.system?.range, isFixed: !!s.system?.isFixedRange, otherText: s.system?.rangeOther,
    }));
    const r = resolveRange(nonPhysicalAttack ? rangeEntries.filter(e => e.range !== "weapon") : rangeEntries);
    if (r) {
        out.range = { range: r.range, rangeMax: "none", isFixedRange: !!r.isFixed,
            rangeOther: r.range === "other" ? (r.otherText ?? "") : "" };
        // 射程「武器」は使用武器の実射程(幅のある武器は幅のまま)へ解決する(2026-07-13/16)
        if (r.range === "weapon" && resolveWeaponRange) {
            const span = resolveWeaponRange(usage);
            if (span) Object.assign(out.range, { range: span.range, rangeMax: span.rangeMax ?? "none" });
        }
    }

    // 目標値: NPC取得はモードで確定する(トループ/エニグマ=なし・分身=10固定)ため導出しない
    if (usage.npcAcquire !== true) {
        const tv = resolveTargetValue(skillItems.map(s => ({
            targetValue: s.system?.targetValue, number: s.system?.targetValueNumber, otherText: s.system?.targetValueOther,
        })));
        if (tv) out.targetValue = { targetValue: tv.targetValue, targetValueNumber: tv.targetValueNumber ?? 0,
            targetValueOther: tv.targetValueOther ?? "" };
    }

    // タイミング: ベース技能の最初の実値(非技能ベースは導出しない)
    const base = skillItems.find(s => s.id === baseId) ?? null;
    const bt = resolveTiming(base?.system?.timing);
    if (bt) out.timing = bt;

    // 対決: リアクション系は「なし」(リアクションされる側にならない・2026-07-18)で、参加技能の行は
    // 合算しない。その他はタイプの系統既定＋参加スタイル技能の対決行を、用途の行に合算する
    if (!isReactionType(usage.type)) {
        const incoming = [
            ...defaultConfrontationForType(usage.type),
            ...skillItems.filter(s => s.type === "styleSkill").flatMap(s => s.system?.confrontation ?? []),
        ];
        if (incoming.length) {
            out.confrontation = mergeConfrontationRows(usage.confrontation ?? [], incoming, { skillHasReactionQualification });
        }
    }
    return out;
}

/**
 * 導出値を実効の用途へ反映する(上書きのフラグが立っている項目・導けなかった項目は用途の値のまま)。
 * @param {object} effective 実効の用途(その場で書き換える)
 * @param {{overrides?: object}} local 用途に保存された入力
 * @param {ReturnType<typeof deriveUsageParameters>} derived
 * @returns {Record<string, boolean>} 項目ごとに「導出値を使ったか」
 */
export function applyUsageParameters(effective, local, derived) {
    const applied = {};
    for (const field of USAGE_OVERRIDE_FIELDS) {
        const value = derived[field];
        applied[field] = false;
        if (local.overrides?.[field] === true || value === null || value === undefined) continue;
        if (field === "timing") effective.timing = { ...(effective.timing ?? {}), ...value };
        else if (field === "confrontation") effective.confrontation = structuredClone(value);
        else Object.assign(effective, value);
        applied[field] = true;
    }
    return applied;
}

/**
 * 組み合わせに合わせて、消費先の設定へ書き入れる消費行を計画する(冪等)。
 * 導出規則は従来の自動入力と同じ「使用回数に制限のある参加技能 ×1」(deriveConsumeTargets)。
 * autoConsumeItemIds は「システムが書き入れを済ませた参加技能」の記録で、組み合わせの必須技能の
 * 自動補完(autoRequiredSkillIds)と同じ考え方をとる:
 * - 新たに加わった制限つき技能は、その技能の消費行が無ければ足す
 * - 外れた技能は、システムが入れた形(消費数 1)のままの行だけ外す(手で量を変えた行は残す)
 * - 記録済みの技能は触らない(手で消した行を戻さない・手で変えた量を戻さない)
 * @param {{consumeTargets?: Array<object>, autoConsumeItemIds?: string[]}} usage
 * @param {Array<{key: string, isLimit: boolean}>} participants 参加技能(key: 親自身は ""・他はアイテム ID)
 * @returns {{consumeTargets: Array<object>, autoConsumeItemIds: string[], changed: boolean}}
 */
export function planAutoConsumeTargets(usage, participants) {
    const rows = structuredClone(usage.consumeTargets ?? []);
    const tracked = new Set(usage.autoConsumeItemIds ?? []);
    const desired = [...new Set((participants ?? []).filter(p => p?.isLimit).map(p => p.key ?? ""))];
    const isRowFor = (row, key) => (row?.type ?? "item") === "item" && (row?.itemId ?? "") === key
        && (row?.resource ?? "uses") === "uses";
    let changed = false;
    for (const key of tracked) {
        if (desired.includes(key)) continue;
        const idx = rows.findIndex(row => isRowFor(row, key) && (row.amount ?? 1) === 1);
        if (idx >= 0) { rows.splice(idx, 1); changed = true; }
    }
    for (const key of desired) {
        if (tracked.has(key) || rows.some(row => isRowFor(row, key))) continue;
        rows.push({ type: "item", itemId: key, resource: "uses", amount: 1 });
        changed = true;
    }
    const before = [...(usage.autoConsumeItemIds ?? [])];
    if (before.length !== desired.length || before.some((k, i) => k !== desired[i])) changed = true;
    return { consumeTargets: rows, autoConsumeItemIds: desired, changed };
}
