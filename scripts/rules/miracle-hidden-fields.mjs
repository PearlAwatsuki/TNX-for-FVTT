/**
 * @fileoverview 神業シートで、値の切り替えによって非表示になる項目(2026-12-06)。
 *
 * ユーザー方針(2026-12-06「非表示になる項目はリセットしてください。例外はありません」
 * 「このシステム全体の方針です」)。シートの更新はすべて、変更後の状態でこの表を評価して戻す
 * (TokyoNovaItemSheet#_withHiddenResets)。**表示条件の正本はテンプレート**
 * (templates/item/miracle-sheet.hbs)。テンプレートの {{#if}} を変えたらここも合わせる。
 */

/**
 * 変更後の神業の system で、非表示になっている項目を返す。
 * @param {object} system 変更を反映した後の system(素の値)
 * @returns {Array<{path: string, value?: *}>} path は system からの相対パス。value が無い項目はスキーマの初期値へ戻す
 */
export function hiddenMiracleFields(system) {
    // 効果の参照: この神業の効果と対応表は、選び方が「選ぶ」のときだけ
    if (system?.asOther && system.asOther.mode !== "choice") {
        return [{ path: "asOther.selected" }, { path: "asOther.choices" }];
    }
    return [];
}
