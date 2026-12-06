/**
 * @fileoverview アクターシートで、値の切り替えによって非表示になる項目(2026-12-06)。
 *
 * ユーザー方針(2026-12-06「非表示になる項目はリセットしてください。例外はありません」
 * 「このシステム全体の方針です」): 値やフラグを切り替えて非表示になったパラメータは初期値へ戻す。
 * アクターシートの更新はすべて、変更後の状態でこの表を評価して戻す(TnxCharacterSheetBase#_withHiddenResets)。
 * 宿主はカゲムシャのスタイルの有無で出し分けるので、そのスタイルを外したときにも戻す
 * (register-document-hooks.mjs の deleteItem)。
 *
 * **表示条件の正本はテンプレート**(templates/actor/parts/sidebar.hbs・header.hbs)。テンプレートの
 * {{#if}} を変えたらここも合わせる。アクターの型だけで出ない欄(sheetFeatures)は扱わない。
 */

/** カゲムシャのスタイルの識別キー(宿主の欄を出す) */
export const KAGEMUSHA_STYLE_KEY = "kagemusha";

/**
 * アクターがカゲムシャのスタイルを持つか(宿主の欄の表示条件)。
 * @param {Iterable<{type: string, system?: object}>} items
 * @returns {boolean}
 */
export function hasKagemushaStyle(items) {
    for (const i of items ?? []) if (i?.type === "style" && i.system?.identificationKey === KAGEMUSHA_STYLE_KEY) return true;
    return false;
}

/**
 * 変更後のアクターの system で、非表示になっている項目を返す。
 * @param {string} actorType アクターの型
 * @param {object} system 変更を反映した後の system(素の値)
 * @param {{hasKagemusha?: boolean}} [env] カゲムシャのスタイルを持つか
 * @returns {Array<{path: string}>} path は system からの相対パス。スキーマの初期値へ戻す
 */
export function hiddenActorFields(actorType, system, env = {}) {
    const s = system ?? {};
    const out = [];
    if (actorType === "troop") {
        // 「ワークスを設定」はトループのときだけ。人数(エニグマポイント)とトループレベルは分身では出ない
        if (s.troopMode !== "troop") out.push({ path: "hasWorks" });
        if (s.troopMode === "bunshin") out.push({ path: "heads.value" }, { path: "heads.max" }, { path: "troopLevel" });
    }
    // 宿主はカゲムシャのスタイルを持つときだけ
    if (s.host && !env.hasKagemusha) out.push({ path: "host" });
    return out;
}
