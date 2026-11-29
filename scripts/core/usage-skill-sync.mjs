/**
 * Skill changes invalidate open views. 技能の寄与(判定・ダメージ・受け値の修正、許可)は用途へ
 * 書き戻さない。上書きのフラグを持つ5項目(タイミング・対象・射程・目標値・対決)の導き直しと保存は
 * registerUsageDerivationHooks(core/usage-derivation.mjs・2026-11-29)が行う。
 */
export function registerUsageSkillSync() {
    const refresh = () => {
        for (const app of foundry.applications.instances?.values() ?? []) {
            if (app._usageId && app._item && app.rendered) app.render({ force: true });
        }
    };
    Hooks.on("updateItem", refresh);
    // 技能の組み合わせ(アクター内用途・2026-11-29)は親がアクター=アクターの更新で描き直す
    Hooks.on("updateActor", refresh);
    Hooks.on("createItem", refresh);
    Hooks.on("deleteItem", refresh);
}
