/**
 * @fileoverview アイテムシートの「行の一覧」の欄の共通の配線(1回だけ行う処理・組み合わせた1回に働く効果)。
 *
 * 欄は name を持たず、変えるたびに配列全体を送る。フォームの送信に任せると、画面に出していない項目と、
 * ほかから参照される ID が消えるため。
 */

/** 欄の値。チェックは真偽、枚数は0以上の整数、ほかは文字。 */
function fieldValue(input) {
    if (input.type === "checkbox") return input.checked;
    if (input.type === "number") return Math.max(0, Math.trunc(Number(input.value) || 0));
    return input.value;
}

/**
 * @param {object} sheet アイテムシート(item・element・_update を持つ)
 * @param {{key:string, prefix:string, create:object, reduce:(row:object)=>object, onDelete?:(id:string)=>Promise<void>}} options
 *   key=system の配列の名前、prefix=クラス名の頭(-field・-add・-del)、create=足す行、reduce=種類に無い項目を落とす
 */
export function bindRowListEditor(sheet, { key, prefix, create, reduce, onDelete = null }) {
    const { item, element } = sheet;
    const rows = () => foundry.utils.deepClone([...(item._source?.system?.[key] ?? [])]);
    const save = list => sheet._update({ [`system.${key}`]: list });
    for (const input of element.querySelectorAll(`.${prefix}-field`)) {
        input.addEventListener("change", event => {
            // シートのプルダウン一括リスナとフォームの送信には渡さない
            event.stopImmediatePropagation();
            const { id, field } = input.dataset;
            const list = rows();
            const index = list.findIndex(r => r._id === id);
            if (index < 0) return;
            const [name, sub] = field.split(".");
            list[index] = reduce({ ...list[index], [name]: sub ? { ...list[index][name], [sub]: fieldValue(input) } : fieldValue(input) });
            save(list);
        });
    }
    element.querySelector(`.${prefix}-add`)?.addEventListener("click", event => {
        event.preventDefault();
        save([...rows(), { _id: foundry.utils.randomID(), ...create }]);
    });
    for (const button of element.querySelectorAll(`.${prefix}-del`)) {
        button.addEventListener("click", async event => {
            event.preventDefault();
            const { id } = button.dataset;
            await save(rows().filter(r => r._id !== id));
            await onDelete?.(id);
        });
    }
}
