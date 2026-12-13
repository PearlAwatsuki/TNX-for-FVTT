/**
 * @fileoverview 判定のカードの右クリックメニュー「この判定の達成値を修正する技能を使う」で出す用途(2026-12-13)。
 *
 * 〈声援〉「“あなた以外の対象がなんらかの判定を行なった時”に使用する。その判定の達成値に＋［レベル×2］する」の
 * ように、出た判定の達成値を後から修正する技能を使う。ダメージのカードの「このダメージを修正する技能を使う」と同じく、押した人が操作して
 * いるキャラクターの技能から選ぶ。ここは DOM・game に触れない部分。
 */

const SKILL_TYPES = new Set(["generalSkill", "styleSkill"]);
/** 判定の後に使う技能のタイミング(「“…判定を行なった時”に使用する」は解説参照) */
const OPEN_TIMINGS = new Set(["blank", "other", "explanation"]);

const levelOk = item => Number(item.system?.levelTotal ?? item.system?.level) >= 1;
const openTiming = item => {
    const rows = item.system?.timing ?? [];
    return !rows.length || rows.some(t => OPEN_TIMINGS.has(t?.value || "blank"));
};
const hasCheckModify = item => String(item.system?.checkBonusSelf ?? "").trim() !== "";
/** 宣言の用途はそのまま、判定の用途(技能：単独の〈声援〉など)はその技能の判定をしてから積む */
const FORMS = { declaration: "declaration", check: "check" };
const usable = usage => !!FORMS[usage?.type] && !usage.hideFromUsageSelection;

/**
 * 判定のカードから使える技能の用途の一覧。判定の修正(式)を持ち、タイミングが解説参照・その他・空欄の、
 * レベル1以上の技能の宣言・判定の用途。
 * @param {object[]} skills キャラクターのアイテム
 * @returns {Array<{itemId:string, usageId:string, usageName:string, executionForm:"declaration"|"check"}>}
 */
export function enumerateCheckSkillOptions(skills) {
    const options = [];
    for (const item of skills ?? []) {
        if (!SKILL_TYPES.has(item?.type) || !levelOk(item) || !openTiming(item) || !hasCheckModify(item)) continue;
        const usages = (item.system?.actions ?? []).filter(usable);
        for (const usage of usages) {
            options.push({ itemId: item.id, usageId: usage._id ?? "", usageName: usages.length > 1 ? (usage.name ?? "") : "",
                executionForm: FORMS[usage.type] });
        }
    }
    return options;
}

/**
 * 用途の判定の修正の行のうち、その技能自身の判定の修正(元の判定へ積む値)か。
 * @param {{origin?: {kind?:string, itemId?:string, field?:string}}} row
 * @param {string} itemId 技能
 */
export function isOwnCheckModifyRow(row, itemId) {
    return row?.origin?.kind === "skill" && row.origin.itemId === itemId && row.origin.field === "checkBonusSelf";
}
