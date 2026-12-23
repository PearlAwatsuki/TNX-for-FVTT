/**
 * @fileoverview スタイル技能シートの「組み合わせた1回に働く効果」の欄。決まりは rules/combined-rules.mjs、
 * 画面は templates/item/parts/combined-rules.hbs。
 */
import { COMBINED_RULE_OPTIONS, combinedRuleFields, combinedRuleLabel, reduceCombinedRule } from "../rules/combined-rules.mjs";
import { CONDITION_KINDS, conditionDisplayName } from "../rules/conditions.mjs";
import { readChoiceDefs } from "../rules/item-choices.mjs";
import { bindRowListEditor } from "./row-list-editor.mjs";

/**
 * @param {Item} item
 * @param {object} context シートの context(書き込む)
 * @param {Record<string,string>} skillNames 技能の識別キーから名前
 */
export function prepareCombinedRuleContext(item, context, skillNames = {}) {
    const statuses = Object.fromEntries(Object.entries(CONDITION_KINDS).filter(([, def]) => def.group === "incapacitation")
        .map(([key]) => [key, conditionDisplayName(key)]));
    const names = { ...skillNames, ...statuses };
    context.combinedRules = (item.system?.combinedRules ?? []).map(rule => ({
        rule, label: combinedRuleLabel(rule, names), show: Object.fromEntries(combinedRuleFields(rule).map(key => [key, true])),
    }));
    context.combinedRuleOptions = { ...COMBINED_RULE_OPTIONS, skill: skillNames, status: statuses,
        choice: Object.fromEntries(readChoiceDefs(item).filter(d => d.kind === "item").map(d => [d.key, d.label || d.key])) };
}

/** @param {object} sheet スタイル技能シート */
export function bindCombinedRuleEditor(sheet) {
    bindRowListEditor(sheet, { key: "combinedRules", prefix: "tnx-combined-rule", create: { kind: "noReductionSkill" }, reduce: reduceCombinedRule });
}
