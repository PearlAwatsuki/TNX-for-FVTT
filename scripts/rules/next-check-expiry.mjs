/** 判定1回持続の対象を開始時に固定し、確定時に条件を照合する。 */
import { reactionCheckTypes } from "./action-qualifications.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { checkChangeMatches, parseEffectTargetKey, nextCheckConditionsMet, isActionTiming } from "../data/item/helpers.mjs";

const flagsOf = effect => effect.flags?.[SYSTEM_ID] ?? {};
const sourceOf = effect => effect.toObject ? effect.toObject() : structuredClone(effect);
const fingerprint = effect => JSON.stringify(sourceOf(effect));

/** 自動適用のパッシブ・供給元・転送コピーは消費対象にしない。 */
export function isNextCheckInstance(effect, item = null) {
    const flags = flagsOf(effect);
    return flags.tnxDuration === "nextCheck" && effect.transfer !== true
        && !flags.transferredFrom && !effect.disabled && effect.active !== false
        && (!item || flags.grantedFrom !== undefined || !!flags.grantInstanceId);
}

export function captureNextCheckEffects(actor) {
    const entries = [];
    const collect = (owner, item = null) => {
        for (const effect of owner?.effects ?? []) {
            if (!isNextCheckInstance(effect, item)) continue;
            entries.push({ itemId: item?.id ?? null, effectId: effect.id,
                fingerprint: fingerprint(effect) });
        }
    };
    collect(actor);
    for (const item of actor?.items ?? []) collect(item, item);
    return entries;
}

export function checkCriteria(actor, ctx, ability) {
    // 用途タイプ・タイミング・特殊判定情報を criteria へ付加(usageCheck/timingCheck/specialCheck 対応)。
    const usageExtra = {
        usageType:       ctx.usageType ?? null,
        reactionCheckTypes: reactionCheckTypes(ctx.reaction),
        usageKind:       ctx.usageKind ?? null,
        attackWeaponKind: ctx.attackWeaponKind ?? null,
        usageTiming:     ctx.usageTiming ?? null,
        // 特殊判定種別: "appearance"(登場判定) / "information"(情報収集判定) / null(通常判定)
        checkSubKind:    ctx.appearance ? "appearance" : ctx.infoGathering ? "information" : null,
        // 登場エリアキー: ctx.appearance が存在するとき ctx.appearance.area から供給
        // (appearance-check.mjs は scene.area を openExtra.appearance.area として渡す)
        appearanceArea:  ctx.appearance?.area ?? null,
    };
    if (ctx.type === "controlCheck") return { type: "control", ability, ...usageExtra };
    if (ctx.type === "abilityCheck" || !ctx.skillIds?.length) return { type: "ability", ability, ...usageExtra };
    // ability: カードのスートで決まった能力値(check.withAbility.* の照合用)
    return { type: "skill", ability, ...usageExtra, skills: ctx.skillIds.map(id => actor.items.get(id)).filter(item => item?.system?.identificationKey)
        .map(({ type, system }) => ({ key: system.identificationKey, style: system.style ?? "",
            // 技能の品の種類(check.general.alone の照合用)
            itemType: type,
            organization: system.special?.works?.organization ?? "",
            // スタイル技能の「特殊」と「組み合わせ」の値(check.unique.* / check.comboSkill.*)
            unique: system.unique ?? "",
            comboSkill: (system.comboSkill ?? []).map(r => r?.value).filter(Boolean),
            societyClass: system.societyClass || ctx.societyClassByKey?.[system.identificationKey] || "" })) };
}

export function resolveNextCheckEntry(actor, entry) {
    const owner = entry.itemId ? actor?.items?.get(entry.itemId) : actor;
    const effect = owner?.effects?.get(entry.effectId);
    if (!effect || !isNextCheckInstance(effect, entry.itemId ? owner : null)
        || fingerprint(effect) !== entry.fingerprint) return null;
    return { owner, effect };
}

/** 判定に働く行のキーの種類 */
const CHECK_ROW_SCOPES = ["anyCheck", "withAbilityCheck", "abilityCheck", "controlCheck", "controlAutoSuccess", "controlAutoFail", "skillCheck",
    "usageCheck", "timingCheck", "specialCheck", "cardValue", "suitChange", "extraSuit", "checkTargetValue", "unopposable"];

/** 途中で新規付与・再付与・変更された効果は、この判定では消費しない。 */
/**
 * 開始時に固定した「次の判定まで」の効果のうち、この判定で消えるもの。
 * @param {Actor} actor
 * @param {Array<object>} entries captureNextCheckEffects の結果
 * @param {object} criteria この判定の照合条件(checkCriteria)
 * @param {?object} [context] この判定の文脈。行の条件のうち判定の文脈の条件(判定の種類・組み合わせた技能など)を確かめる
 * @param {?string} [onlyScope] この種類の行だけで決める(カードを出さない購入＝目標値への修正の行だけが働く)
 * @returns {Array<object>}
 */
export function matchNextCheckEffects(actor, entries, criteria, context = null, onlyScope = null) {
    return (entries ?? []).filter(entry => {
        const current = resolveNextCheckEntry(actor, entry);
        if (!current) return false;
        // 〈エンカレッジ〉はダメージを与える行動には加算しないが、メジャーアクションで終了する。
        if (flagsOf(current.effect).nextCheckOnMajor === true) {
            return isActionTiming(context?.timing ?? criteria.usageTiming, "major");
        }
        const changes = current.effect.system?.changes ?? current.effect.changes ?? [];
        const parsed = changes.map(change => ({ change, parsed: parseEffectTargetKey(change.key) }));
        const checkRows = parsed.filter(row => (onlyScope ? row.parsed?.scope === onlyScope : CHECK_ROW_SCOPES.includes(row.parsed?.scope)));
        if (onlyScope && !checkRows.length) return false;
        const rows = checkRows.length ? checkRows : parsed;
        if (!rows.length) return true;
        return rows.some(({ change, parsed: target }) => target
            && nextCheckConditionsMet(target.conditions, current.owner, context, flagsOf(current.effect).grantedFrom)
            // パリーの受け値だけを変える効果(熾天門)は、パリーの判定(リアクションの文脈)で消える
            && (target.scope !== "parryGuard" || !context || context.parryFlesh !== undefined)
            && (!checkRows.length || (target.scope === "suitChange"
                // 制御判定用(check.suitChange.control＝奇跡の生還)は制御判定で、ふつうのものはそれ以外の判定で消える
                ? !!target.control === (criteria.type === "control")
                : ["cardValue", "extraSuit", "checkTargetValue", "unopposable"].includes(target.scope)
                    ? criteria.type !== "control" : checkChangeMatches(change.key, criteria))));
    });
}
