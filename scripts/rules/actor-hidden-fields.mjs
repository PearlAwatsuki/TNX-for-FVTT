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

/**
 * 変更後のアクターで、非表示になっている埋め込みアイテムの戻し方を返す(2026-12-10)。
 * トループシート(templates/actor/parts/header.hbs・tnx-troop-sheet.mjs)の表示条件の写し:
 * - 分身以外: スタイルは1枠だけ表示 → 2つ目以降のスタイルは削除し、残る1つのレベルは1(1枠)に戻す。
 *   役割(ペルソナ/キー)も出ない → 初期値(オフ)へ戻す
 * - 所属(組織)は「ワークスを設定」オンのときだけ表示 → オフなら所属の組織を削除する
 * @param {string} actorType アクターの型
 * @param {object} system 変更を反映した後の system(素の値)
 * @param {Array<{id: string, type: string, system?: object}>} items アクターの埋め込みアイテム(並び順のまま)
 * @returns {{deleteIds: string[], updates: Array<object>}} updates は {_id, "system.x": 値} の形
 */
export function hiddenActorItems(actorType, system, items) {
    const out = { deleteIds: [], updates: [] };
    if (actorType !== "troop") return out;
    const s = system ?? {};
    const list = [...(items ?? [])];
    if (s.troopMode !== "bunshin") {
        const styles = list.filter(i => i?.type === "style");
        for (const extra of styles.slice(1)) out.deleteIds.push(extra.id);
        const first = styles[0];
        if (first) {
            const patch = {};
            if ((first.system?.level ?? 1) > 1) patch["system.level"] = 1;
            if (first.system?.isPersona) patch["system.isPersona"] = false;
            if (first.system?.isKey) patch["system.isKey"] = false;
            if (Object.keys(patch).length) out.updates.push({ _id: first.id, ...patch });
        }
    }
    if (s.hasWorks !== true) {
        for (const org of list.filter(i => i?.type === "organization")) out.deleteIds.push(org.id);
    }
    return out;
}
