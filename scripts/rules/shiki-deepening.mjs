/** 式神の深化。プレアクトの選択だけを保存し、技能とカット中の付与は呼ぶたびに判定する。 */
import { SYSTEM_ID } from "../constants.mjs";

export const SHIKI_KEYS = Object.freeze({
    "system.shiki.single": "式神装備が1つなら深化し、攻撃力か防御力に技能レベルを加算",
    "system.shiki.limit": "プレアクトの深化選択数（技能レベルに値を加算）",
    "system.shiki.all": "すべての式神装備を深化させる",
});

export function shikiPlan(actor) {
    const items = Array.from(actor?.items?.values?.() ?? actor?.items ?? []);
    const outfits = items.filter(i => i.system?.isShiki === true);
    // 変形先は同じ取得の別データ。以前のデータは派生元が一意のときに限り結び直す。
    const roots = new Map();
    for (const item of outfits) {
        if (!item.system.isDerivedData) continue;
        const parents = outfits.filter(i => !i.system.isDerivedData && (item.system.shikiSourceId
            ? i.id === item.system.shikiSourceId
            : i.system.derivedDataRefs?.some(ref => ref.name && ref.name === item.name)));
        if (parents.length === 1) roots.set(item.id, parents[0]);
    }
    const acquired = outfits.filter(i => !roots.has(i.id));
    let all = false, limit = 0, single = 0;
    for (const source of [actor, ...items.filter(i => i.type === "styleSkill")]) {
        for (const effect of source?.effects ?? []) {
            if (effect.disabled || (source !== actor && effect.transfer === false)) continue;
            if (!(effect.system?.changes ?? effect.changes ?? []).some(c => Object.hasOwn(SHIKI_KEYS, c.key))) continue;
            if (effect.flags?.[SYSTEM_ID]?.deepening || effect.active === false) continue;
            for (const change of effect.system?.changes ?? effect.changes ?? []) {
                if (!Object.hasOwn(SHIKI_KEYS, change.key)) continue;
                const level = Number(source.system?.levelTotal ?? source.system?.level) || 0;
                if (change.key === "system.shiki.all" && ["true", "1"].includes(String(change.value))) all = true;
                if (change.key === "system.shiki.single" && acquired.length === 1 && level > 0
                    && ["true", "1"].includes(String(change.value))) single = Math.max(single, level);
                if (change.key === "system.shiki.limit" && level > 0)
                    limit = Math.max(limit, Math.trunc(level + (Number(change.value) || 0)));
            }
        }
    }
    const selected = acquired.filter(i => i.system.shikiSelected);
    const chosen = new Set(selected.slice(0, limit).map(i => i.id));
    return { outfits, roots, limit, single, all, selected, chosen };
}

export function isDeepened(item, plan) {
    if (!item?.system?.isShiki) return false;
    const p = plan ?? shikiPlan(item.actor ?? item.parent);
    return p.all || p.single > 0 || p.chosen.has(p.roots.get(item.id)?.id ?? item.id);
}

export function shikiSelectionError(item) {
    if (item.system?.shikiSelected) return "";
    if (!item.system?.isShiki) return "式神装備を選んでください。";
    const p = shikiPlan(item.actor ?? item.parent);
    if (p.roots.has(item.id)) return "派生元の式神装備で選択してください。";
    if (!p.limit) return "プレアクトに深化する式神装備を選ぶには〈覚醒深化〉が必要です。";
    return p.selected.length >= p.limit ? `深化する式神装備は${p.limit}個までです。先に選択を外してください。` : "";
}

export function prepareShiki(actor) {
    const plan = shikiPlan(actor);
    for (const item of plan.outfits) {
        const s = item.system;
        s.shikiPicked = (plan.roots.get(item.id) ?? item).system.shikiSelected;
        s.shikiDeepened = isDeepened(item, plan);
        s.shikiSingle = plan.single > 0;
        s.shikiLimit = plan.limit;
        if (!plan.single) continue;
        if (s.defence && (s.shikiBonus === "defence" || !s.attack)) {
            for (const type of ["S", "P", "I"]) s.defence[type + "_total"] = Number(s.defence[type + "_total"] ?? s.defence[type + "_defence"] ?? 0) + plan.single;
        } else if (s.attack) s.attack.total = Number(s.attack.total ?? s.attack.value ?? 0) + plan.single;
    }
}

/** 使った時に付けた効果は固有の持続に従う。供給元と自動転送だけを制限する。 */
export function deepeningEffectAllowed(effect, item = effect?.parent) {
    const flags = effect?.flags?.[SYSTEM_ID];
    return !flags?.deepening || !!flags.grantedFrom || !!flags.grantInstanceId || isDeepened(item);
}

export function usageDeepeningAllowed(item, usage) {
    return !usage?.deepeningOnly || isDeepened(item);
}
