import { executionFormOf, isAttackType, attackCategoryOf } from "./usage-types.mjs";

export const SKILL_ATTACK_METHODS = Object.freeze({
    physical: "物理", mental: "精神", social: "社会",
});

export function styleSkillAttackType(system) {
    if (!system?.dealsDamage) return null;
    return { physical: "physicalAttack", mental: "mentalAttack", social: "socialAttack" }[system.attackMethod] ?? "physicalAttack";
}

const DAMAGE_SKILL_KINDS = Object.freeze({ damageReduction: "reduction", damageIncrease: "increase" });

/** 用途タイプに適用できる技能定義を抽出する。保存用途を書き換えない。 */
export function styleSkillUsageDefaults(system, usage) {
    const patch = {};
    const check = executionFormOf(usage) === "check";
    if (check || usage.type === "declaration") {
        for (const key of ["checkBonusSelf", "checkBonusSelfStackable", "grantsInterrupt", "interruptConsumesAr"])
            if (system[key] !== undefined) patch[key] = system[key];
        patch.allowRecheck = system.allowRecheck === true || system.checkMode === "grant";
        patch.grantRecheck = false;
        patch.modifyCheck = false;
    }
    if (check) {
        for (const key of ["allowRecheck", "allowSuitChange"])
            if (system[key] !== undefined) patch[key] = system[key];
        patch.allowRecheck = (system.allowRecheck === true) || system.checkMode === "grant";
        // ヴィークル準備時(2026-12-12): 移動・離脱の印を持つ技能の、その行動の用途。
        // 移動用途などのタイプ既定を、未指定の false で消さない。
        if (["move", "escape"].includes(usage.type) && (system.vehicleActions ?? []).includes(usage.type))
            patch.requiresVehicle = true;
    }
    if (usage.type === "reaction") {
        for (const key of ["guardBonusSelf", "guardBonusSelfStackable", "reactionFailsCheck", "reactionMultiTarget", "ignoresUnopposable"])
            if (system[key] !== undefined) patch[key] = system[key];
    }
    // ダメージ修正(2026-12-12 1つの欄にまとめた)。どこで効くかは用途の種類で決まる(usage-skill-sync.mjs):
    // 攻撃=与えるダメージ(攻撃の系統が適用系統に入るときだけ)・リアクション=成立したときの軽減・
    // それ以外の判定と宣言=ダメージのカードから使ったときのそのダメージ(系統は使うときにダメージの系統で絞る)。
    // 攻撃の資格(dealsDamage)からは切り離してある(組み合わせてダメージを増やすだけの技能は攻撃の資格を持たない)
    const attack = isAttackType(usage.type);
    if ((attack || check || usage.type === "declaration")
        && (!attack || system.damageBonusCategories?.[attackCategoryOf(usage.type)] !== false)) {
        for (const key of ["damageBonusSelf", "damageBonusSelfStackable", "damageBonusManual"])
            if (system[key] !== undefined) patch[key] = system[key];
        if (system.damageBonusSelfCondition) patch.damageBonusSelfCondition = { ...system.damageBonusSelfCondition };
        if (system.damageBonusCategories) patch.damageBonusCategories = { ...system.damageBonusCategories };
        // ［ダメージ軽減技能］［ダメージ増加技能］の属性(特別なスタイル技能)
        patch.damageSkillKind = DAMAGE_SKILL_KINDS[system.unique] ?? "";
    }
    if (usage.type === "physicalAttack") {
        patch.damageType = system.damageType ?? "";
        patch.canStun = system.canStun === true;
    }
    return patch;
}
