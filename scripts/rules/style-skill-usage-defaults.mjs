import { executionFormOf, isAttackType, attackCategoryOf } from "./usage-types.mjs";

export const SKILL_ATTACK_METHODS = Object.freeze({
    physical: "物理", mental: "精神", social: "社会",
});

export function styleSkillAttackType(system) {
    if (!system?.dealsDamage) return null;
    return { physical: "physicalAttack", mental: "mentalAttack", social: "socialAttack" }[system.attackMethod] ?? "physicalAttack";
}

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
        for (const key of ["guardBonusSelf", "guardBonusSelfStackable", "reactionFailsCheck", "reactionMultiTarget", "ignoresUnopposable",
            "damageReductionSelf", "damageReductionSelfStackable"])
            if (system[key] !== undefined) patch[key] = system[key];
        if (system.damageReductionCategories) patch.damageReductionCategories = { ...system.damageReductionCategories };
    }
    // ダメージの修正は攻撃の資格(dealsDamage)から切り離した(2026-12-12)。攻撃の判定に加われば、適用系統の
    // 範囲で供給する(組み合わせてダメージを増やすだけの技能は攻撃の資格を持たない)
    if (isAttackType(usage.type)) {
        const applies = system.damageBonusCategories?.[attackCategoryOf(usage.type)] !== false;
        if (applies) {
            for (const key of ["damageBonusSelf", "damageBonusSelfStackable"])
                if (system[key] !== undefined) patch[key] = system[key];
            if (system.damageBonusSelfCondition) patch.damageBonusSelfCondition = { ...system.damageBonusSelfCondition };
        }
        if (usage.type === "physicalAttack") {
            patch.damageType = system.damageType ?? "";
            patch.canStun = system.canStun === true;
        }
    }
    return patch;
}
