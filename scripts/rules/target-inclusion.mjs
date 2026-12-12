/**
 * @fileoverview 判定・宣言の対象一覧のチェック(2026-12-12 ユーザー指示)。効果とダメージは、どちらも
 * チェックの付いた対象から決まる。
 * - 宣言と、対決でない判定では、全対象が命中したのと同じ状態(全対象が付く)。
 * - 対決判定では、対象のリアクションの成否によって変わるだけ(失敗した対象=miss が外れる)。
 * - 誰でも手で付け直せ、外せる。変えた値は対象の included に保存する。
 */

/**
 * 対象にチェックが付いているか。
 * @param {{included?:boolean, state?:string}} t 対象(攻撃カードの対象行・用途の対象)
 * @param {{opposed?:boolean}} [opts] opposed=対決判定のカードか
 * @returns {boolean}
 */
export function targetIncludedOf(t, { opposed = false } = {}) {
    if (t?.included === true || t?.included === false) return t.included;
    return opposed ? t?.state !== "miss" : true;
}
