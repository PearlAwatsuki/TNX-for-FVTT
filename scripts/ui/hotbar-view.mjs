/**
 * @fileoverview HUD のホットバーに並べる中身を、キャラクターから組む。
 *
 * 使えるもの(選べる用途を持つ技能・アウトフィット、神業、技能の組み合わせ)だけを
 * マスにする。使えない状態のものも消さず、blocked を付けて押せるまま残す(理由は使ったときの処理が出す)。
 */

import { CHARACTER_ACTOR_TYPES, OUTFIT_ITEM_TYPES } from "../data/helpers.mjs";
import { isOutfitUnusable, weaponUseBlockNames } from "../data/item/helpers.mjs";
import { groupStyleSkillsByStyle } from "../core/style-skill-acquisition.mjs";
import { usageDisplayName } from "../rules/usage-types.mjs";
import { getComboSuits } from "../rules/tnx-check-engine.mjs";
import { usageDeepeningAllowed } from "../rules/shiki-deepening.mjs";
import { CONDITION_KINDS, conditionDisplayName, getEffectiveConditions } from "../rules/conditions.mjs";
import { arrangeSlots, slotSuits } from "../rules/hotbar.mjs";
import { detectUsageDefect, resolveUsageSkillSet, suitMarks, usageValidSuits } from "../flow/usage-check-context.mjs";
import { TnxCheckFlow } from "../flow/tnx-check-flow.mjs";
import { prepareComboList, prepareCombatData, prepareMiraclesForDisplay } from "../actor/combat-tab.mjs";
import { prepareOutfitGroups } from "../actor/outfit-tab.mjs";

const bySort = (a, b) => (a.sort ?? 0) - (b.sort ?? 0);

/** ホットバーに出すキャラクター: 選択中の、自分が操作できるコマ。無ければ担当キャラクター。 */
export function hotbarActor() {
    const usable = actor => !!actor?.isOwner && CHARACTER_ACTOR_TYPES.includes(actor.type);
    const token = (globalThis.canvas?.tokens?.controlled ?? []).find(t => usable(t.actor));
    if (token) return token.actor;
    return usable(game.user.character) ? game.user.character : null;
}

/** 使うときに選べる用途。 */
const selectableUsages = item => (item.system.actions ?? []).filter(u => !u.hideFromUsageSelection);

/**
 * お気に入りに登録できない理由。登録できるなら null。
 * 登録できるのは技能とアウトフィットで、選べる用途が無いもの(常時の効果だけのもの)はマスにできない。
 */
export function favoriteError(item) {
    if (!["generalSkill", "styleSkill"].includes(item.type) && !OUTFIT_ITEM_TYPES.has(item.type)) {
        return "お気に入りに登録できるのは、技能とアウトフィットだけです。";
    }
    return selectableUsages(item).length ? null : `「${item.name}」には選べる用途が無いため、ホットバーには出せません。`;
}

/** 使ったときに止められる状態か(表示を暗くするためだけに見る。止めるのは使ったときの処理)。 */
function isBlocked(actor, item, usages) {
    if (usages.length && usages.every(u => !usageDeepeningAllowed(item, u) || detectUsageDefect(item, u, actor))) return true;
    if (OUTFIT_ITEM_TYPES.has(item.type)) {
        return isOutfitUnusable(item.system) || weaponUseBlockNames(actor, [item.id]).length > 0;
    }
    // 判定の画面で技能を足せば使えるもの(〈帝王の庭〉と組み合わせる〈天災〉)は、押したときには止めないので暗くしない
    return item.type !== "miracle" && !!TnxCheckFlow._conditionBlockReason({ skillIds: [item.id] }, actor, { skillsCanChange: true });
}

/** アイテム1つのマス。選べる用途が無いもの(常時の効果だけのもの)は null。神業は用途が無くても使える。 */
function itemSlot(actor, item) {
    const usages = selectableUsages(item);
    if (!usages.length && item.type !== "miracle") return null;
    const perUsage = usages.map(usage => usageValidSuits(item, usage, actor));
    const shown = slotSuits(perUsage);
    // 技能は習得スート。用途によって実際に出せるスートが変わるので、用途ごとの内訳も出す
    const acquired = ["generalSkill", "styleSkill"].includes(item.type) ? getComboSuits([item.system]) : [];
    const differs = acquired.length > 0 && perUsage.some(suits => suits && suits.join() !== acquired.join());
    const { suits, note } = acquired.length ? { suits: acquired, note: "" } : shown;
    const isOutfit = OUTFIT_ITEM_TYPES.has(item.type);
    return {
        id: item.id, itemId: item.id, name: item.name, img: item.img, suits: suitMarks(suits), note,
        blocked: isBlocked(actor, item, usages),
        prepared: isOutfit && item.system.isPreparedEffective === true,
        // カーソルを合わせたときの内訳。ほかの技能と組み合わせて使うスタイル技能では必ず、
        // それ以外は用途が複数あるときと習得スートと違うときに出す
        breakdown: usages.length < 2 && !differs && item.type !== "styleSkill" ? [] : usages.map((usage, i) => ({
            name: usageDisplayName(usage, item.name),
            suits: perUsage[i] ? suitMarks(perUsage[i]).map(s => s.mark).join("") || "使えるスートなし" : "判定なし",
        })),
    };
}

/** 技能の組み合わせ(技能タブの一覧と同じ並び)。 */
export function comboEntries(actor) {
    const context = {};
    prepareComboList(actor, context);
    return (context.comboList?.groups ?? []).flatMap(group => group.entries.map(entry => ({ ...entry, timing: group.label })));
}

/** 技能の組み合わせのマス。お気に入りに必ず入り、ここからは外せない。 */
function comboSlots(actor) {
    return comboEntries(actor).map(entry => {
        const base = actor.items.get(entry._id);
        const usage = actor.system.actions.find(a => a._id === entry.usageId);
        const { suits, note } = slotSuits([base ? usageValidSuits(base, usage, actor) : []]);
        const ids = base ? resolveUsageSkillSet(base, usage, actor).allSkillIds : [];
        return {
            id: entry.usageId, comboId: entry.usageId, baseId: base?.id ?? "", name: entry.name, img: base?.img ?? "", suits: suitMarks(suits), note,
            blocked: !base || !!detectUsageDefect(base, usage, actor) || !!TnxCheckFlow._conditionBlockReason({ skillIds: ids }, actor, { skillsCanChange: true }),
            combo: true,
            breakdown: [{ name: ids.map(id => actor.items.get(id)?.name).filter(Boolean).join("＋") || "ベース技能なし",
                suits: suitMarks(suits).map(s => s.mark).join("") }, { name: "タイミング", suits: entry.timing }],
        };
    });
}

/** 神業のパネルのマス(枠の数はシートと同じ=最大3)。使い切った枠は「使用済み」。 */
export function buildMiracleSlots(actor) {
    return prepareMiraclesForDisplay(actor.items.filter(i => i.type === "miracle").sort(bySort))
        .map(slot => ({ ...itemSlot(actor, actor.items.get(slot._id)), note: "", breakdown: [],
            ...(slot.isDisabled ? { spent: true, blocked: true, note: "使用済み" } : {}) }));
}

/** タブに並べるもの。位置の決まっていないものはこの順(シートと同じ並び。お気に入りは技能の組み合わせが先)に入る。 */
async function tabSlots(actor, tab, saved) {
    const slotsOf = items => items.map(item => item && itemSlot(actor, item)).filter(Boolean);
    if (tab === "favorites") {
        const items = saved.map(id => actor.items.get(id)).filter(item => item && !favoriteError(item));
        return [...comboSlots(actor), ...slotsOf(items)];
    }
    if (tab === "general") return slotsOf(actor.items.filter(i => i.type === "generalSkill").sort(bySort));
    if (tab === "style") {
        const skills = actor.items.filter(i => i.type === "styleSkill").sort(bySort);
        const styles = actor.items.filter(i => i.type === "style").map(s => ({ key: s.system.identificationKey, name: s.name }));
        const groups = groupStyleSkillsByStyle(skills.map(i => ({ id: i.id, style: i.system.style })), styles);
        return slotsOf(groups.flatMap(group => group.skillIds).map(id => actor.items.get(id)));
    }
    const rows = (await prepareOutfitGroups(actor)).flatMap(group => group.items);
    return slotsOf(rows.map(row => actor.items.get(row._id)));
}

/**
 * タブの中身のマス(「操作」以外)。空のマスは null。
 * @param {Actor} actor
 * @param {string} tab HOTBAR_TABS の key
 * @param {Array<?string>} saved 覚えている並び。お気に入りでは、登録したアイテムもここから読む
 * @returns {Promise<Array<?object>>}
 */
export async function buildHotbarSlots(actor, tab, saved) {
    const slots = new Map((await tabSlots(actor, tab, saved)).map(slot => [slot.id, slot]));
    return arrangeSlots(saved, [...slots.keys()]).map(id => slots.get(id) ?? null);
}

/** 報酬点(初期値＋修正)と、これ以上減らせないか。 */
function bountyOf(actor) {
    const value = (actor.system.bountyBase ?? 0) + (actor.system.bounty ?? 0);
    return { value, atMin: value <= 0 };
}

/** 「操作」タブの中身。無い項目は null(エキストラの武器・CS・AR など)。 */
export function buildHotbarOperations(actor) {
    const system = actor.system;
    const context = {};
    if (system.weaponRefs && actor.type !== "extra") prepareCombatData(actor, context);
    // 選べるものが1つだけのとき(ゴースト登場中など)は、表示だけにする
    const weapon = (key, label, choices) => choices && {
        key, label, choices, selected: system.weaponRefs[key] ?? "", locked: Object.keys(choices).length < 2,
    };
    const counter = (field, label, value) => ({ field, label, value });
    // CSカレントと AR は、カット進行中にだけある値(シートの AR と同じ「—」で示し、増減もさせない)
    const inCut = system.actionRank?.inCombat === true;
    const cutCounter = (field, label, value) => (inCut ? counter(field, label, value) : { field, label, value: "—", none: true });
    const kinds = new Set(getEffectiveConditions(actor).map(c => c.kind).filter(kind => CONDITION_KINDS[kind]?.payment));
    return {
        weapons: [weapon("attackItemId", "攻撃", context.combatAttackWeaponChoices),
            weapon("parryItemId", "パリー", context.combatParryWeaponChoices)].filter(Boolean),
        counters: system.combatSpeed ? [
            counter("system.combatSpeed.value", "CS", system.combatSpeed.valueTotal ?? system.combatSpeed.value),
            cutCounter("system.combatSpeed.current", "CSカレント", system.combatSpeed.currentTotal ?? system.combatSpeed.current),
            cutCounter("system.actionRank.value", "AR", system.actionRank.value),
        ] : null,
        // 報酬点を持つのはキャストとゲストだけ(シートと同じ)
        bounty: ["cast", "guest"].includes(actor.type) ? bountyOf(actor) : null,
        conditions: [...kinds].map(kind => ({ kind, name: conditionDisplayName(kind) })),
        boarding: context.boarding ?? null,
    };
}
