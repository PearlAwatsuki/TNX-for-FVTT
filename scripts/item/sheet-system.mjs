/**
 * @fileoverview シートの表示用に、アイテムのデータ(system)を写す。
 */

/**
 * シートの中で書き換えてよい写しを作る。foundry.utils.deepClone は DataModel を写さずにそのまま返すので、写したつもりで
 * 書き換えると、アイテムそのものの値が変わる(編集中に出す「効果で変わる前の分類・部位」が、シートを閉じても残る)。
 * 欄ごとに写し、親(parent)とクラスの側の計算は元のものを使う。
 * @param {object} system アイテムの system
 * @returns {object}
 */
export function copyItemSystem(system) {
    const fields = Object.getOwnPropertyDescriptors(system);
    for (const field of Object.values(fields)) {
        if (field.enumerable && "value" in field) field.value = foundry.utils.deepClone(field.value);
    }
    return Object.create(Object.getPrototypeOf(system), fields);
}
