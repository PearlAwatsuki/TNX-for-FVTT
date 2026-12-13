/**
 * @fileoverview 技能の旧欄「ダメージ軽減」(damageReductionSelf ほか・〜2026-12-12)を保存データから消す移行(2026-12-13)。
 *
 * 旧欄は読み込みのたびに migrateDamageReduction(data/item/common/skill-base.mjs)がダメージ修正の欄へ移すが、
 * 保存データに残ると、ダメージ修正の欄を書き換えても次の読み込みで旧欄の値が上書きする。
 * Foundry は読み込み時に元データをその場で移すため、旧欄が残っているかは手元からは見えず、旧欄の強制削除も
 * 手元の検査(スキーマに無い欄)と migrateDamageReduction で落ちる。そこで技能の system を、移した後の値で
 * 丸ごと置き換える(差分を取らず・入れ子をマージしない)。値は今の手元の値と同じなので、変わるのは保存データだけ。
 */

const SKILL_TYPES = ["generalSkill", "styleSkill"];

/** この移行の書き込みの印。技能の更新に連動する処理(用途の導き直し・部隊名の同期)はこの印で動かない。 */
export const SKILL_STORAGE_MIGRATION = "tnxSkillStorageMigration";

const OPTIONS = { diff: false, recursive: false, render: false, [SKILL_STORAGE_MIGRATION]: true };

/**
 * ワールドの技能と、アクターの技能の system を、移した後の値で置き換える。
 * @param {object} game Foundry の game(items・actors を読む)
 * @returns {Promise<number>} 置き換えた技能の数
 */
export async function rewriteSkillSystems(game) {
    const replacements = items => items.filter(item => SKILL_TYPES.includes(item.type))
        .map(item => ({ _id: item.id, system: item.toObject().system }));
    let count = 0;
    const world = replacements(game.items?.contents ?? []);
    if (world.length) {
        await game.items.documentClass.updateDocuments(world, OPTIONS);
        count += world.length;
    }
    for (const actor of game.actors?.contents ?? []) {
        const updates = replacements(actor.items?.contents ?? []);
        if (!updates.length) continue;
        await actor.updateEmbeddedDocuments("Item", updates, OPTIONS);
        count += updates.length;
    }
    return count;
}
