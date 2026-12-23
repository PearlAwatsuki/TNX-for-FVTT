/**
 * @fileoverview アイテムシートの「1回だけ行う処理」の欄(技能とアウトフィットの「エフェクト」タブ)。
 * 決まりは rules/once-process.mjs、画面は templates/item/parts/once-processes.hbs。
 */
import { ONCE_PROCESS_OPTIONS, processFields, processLabel, reduceProcess } from "../rules/once-process.mjs";
import { removeEffectRows } from "../core/usage-derivation.mjs";
import { bindRowListEditor } from "./row-list-editor.mjs";

/**
 * 画面に出す行。show は種類ごとに要る項目。
 * @param {Item} item
 * @param {object} context シートの context(書き込む)
 */
export function prepareOnceProcessContext(item, context) {
    if (!Array.isArray(item.system?.processes)) return;
    context.onceProcesses = item.system.processes.map((p, index) => ({
        index, p, label: processLabel(p), show: Object.fromEntries(processFields(p).map(key => [key, true])),
    }));
    context.onceProcessOptions = ONCE_PROCESS_OPTIONS;
}

/** @param {object} sheet アイテムシート(item・element・_update を持つ) */
export function bindOnceProcessEditor(sheet) {
    bindRowListEditor(sheet, { key: "processes", prefix: "tnx-process", create: { kind: "outfitStatus" }, reduce: reduceProcess,
        onDelete: id => removeEffectRows(sheet.item, id) });
}
