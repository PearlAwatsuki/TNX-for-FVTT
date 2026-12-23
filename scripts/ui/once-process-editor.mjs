/**
 * @fileoverview アイテムシートの「1回だけ行う処理」の欄(技能とアウトフィットの「エフェクト」タブ)。
 * 決まりは rules/once-process.mjs、画面は templates/item/parts/once-processes.hbs。
 *
 * 欄は name を持たず、変えるたびに配列全体を送る。フォームの送信に任せると、画面に出していない項目と、
 * 用途から参照される ID が消えるため。
 */
import { ONCE_PROCESS_OPTIONS, processFields, processLabel, reduceProcess } from "../rules/once-process.mjs";
import { removeEffectRows } from "../core/usage-derivation.mjs";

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

/** 欄の値。チェックは真偽、枚数は0以上の整数、ほかは文字。 */
function fieldValue(input) {
    if (input.type === "checkbox") return input.checked;
    if (input.type === "number") return Math.max(0, Math.trunc(Number(input.value) || 0));
    return input.value;
}

/**
 * 欄と、追加・削除のボタンを配線する。
 * @param {object} sheet アイテムシート(item・element・_update を持つ)
 */
export function bindOnceProcessEditor(sheet) {
    const { item, element } = sheet;
    const rows = () => foundry.utils.deepClone([...(item._source?.system?.processes ?? [])]);
    const save = list => sheet._update({ "system.processes": list });

    for (const input of element.querySelectorAll(".tnx-process-field")) {
        input.addEventListener("change", event => {
            // シートのプルダウン一括リスナとフォームの送信には渡さない
            event.stopImmediatePropagation();
            const { id, field } = input.dataset;
            const list = rows();
            const index = list.findIndex(p => p._id === id);
            if (index < 0) return;
            const [key, sub] = field.split(".");
            const next = { ...list[index], [key]: sub ? { ...list[index][key], [sub]: fieldValue(input) } : fieldValue(input) };
            list[index] = reduceProcess(next);
            save(list);
        });
    }
    element.querySelector(".tnx-process-add")?.addEventListener("click", event => {
        event.preventDefault();
        save([...rows(), { _id: foundry.utils.randomID(), kind: "outfitStatus" }]);
    });
    for (const button of element.querySelectorAll(".tnx-process-del")) {
        button.addEventListener("click", async event => {
            event.preventDefault();
            const { id } = button.dataset;
            await save(rows().filter(p => p._id !== id));
            await removeEffectRows(item, id);
        });
    }
}
