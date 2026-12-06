/**
 * @fileoverview アクトシート(シナリオシート)で、値の切り替えによって非表示になる項目(2026-12-06)。
 *
 * ユーザー方針(2026-12-06「非表示になる項目はリセットしてください。例外はありません」
 * 「このシステム全体の方針です」): 値やフラグを切り替えて非表示になったパラメータは初期値へ戻す。
 * これにより、以前の「モードを戻せば元の指定が生きる」扱い(コネの指定方法ごとの置き場・
 * 巡回シーンのエリアと登場判定・登場不可シーンの指定技能)はやめ、隠れた時点で戻す。
 * アクトシートの書き込み(TnxScenarioSheet#_setFlag)が、行ごとにこの関数を当てる。
 *
 * **表示条件の正本はテンプレート**(templates/journal/scenario-sheet.hbs と、ダメージ付与
 * プリセットの欄を出し分ける TnxScenarioSheet#_onRender)。そちらを変えたらここも合わせる。
 * 初期値は新しい行を作るときの値(シーン=normalizeSceneRow・ハンドアウト=_onAddHandout・
 * ダメージ付与=newDamageGrantPreset)。フェーズで決まる出し分け(エンディングの登場判定)は扱わない。
 */

import { contactType, HANDOUT_STYLE_FREE } from "./session.mjs";
import { sceneAppearanceMode } from "./appearance.mjs";

/** obj の keys を initial の値へ戻した複製(どれも初期値なら同じオブジェクト) */
function resetKeys(obj, initial) {
    const changes = Object.entries(initial).filter(([k, v]) => obj[k] !== undefined && JSON.stringify(obj[k]) !== JSON.stringify(v));
    return changes.length ? { ...obj, ...Object.fromEntries(changes.map(([k, v]) => [k, structuredClone(v)])) } : obj;
}

/** ハンドアウト(ペルソナ・キー共通)の、ハンドアウト名の自由記述とコネの指定方法ごとの欄 */
function resetHandoutFields(row) {
    const hidden = {};
    if (row.recommendedStyle !== HANDOUT_STYLE_FREE) hidden.title = "";
    const type = contactType(row);
    if (type !== "free") hidden.actConnection = "";
    if (type !== "pc") hidden.actConnectionHandoutId = "";
    if (type !== "npc") hidden.actConnectionUuid = "";
    return resetKeys(row, hidden);
}

/**
 * ハンドアウト行で隠れている欄を戻した行(変わらなければ同じ行)。
 * キーハンドアウトを使わないときは、キーハンドアウトの中身ごと持たない。
 * @param {object} row flags.handouts の行
 * @param {{useKeyHandouts?: boolean}} env
 * @returns {object}
 */
export function resetHandoutRow(row, env = {}) {
    if (!row || typeof row !== "object") return row;
    let next = resetHandoutFields(row);
    if (row.keyHandout !== undefined) {
        if (!env.useKeyHandouts) {
            next = { ...next };
            delete next.keyHandout;
        } else if (row.keyHandout && typeof row.keyHandout === "object") {
            const key = resetHandoutFields(row.keyHandout);
            if (key !== row.keyHandout) next = { ...next, keyHandout: key };
        }
    }
    return next;
}

/**
 * シーン行で隠れている欄を戻した行(変わらなければ同じ行)。
 * @param {object} row flags.scenes の各フェーズの行
 * @returns {object}
 */
export function resetSceneRow(row) {
    if (!row || typeof row !== "object") return row;
    const hidden = {};
    // 起動条件はイベントシーンだけ
    if (row.kind !== "event") hidden.eventCondition = "";
    // 巡回シーンはシーンプレイヤー・エリア・登場判定を台本で持たない(入場のたびに決まる)
    if (row.kind === "rotation") {
        Object.assign(hidden, { playerHandoutId: "", playerUserId: "", isMasterScene: false, player: "",
            area: "", appearanceMode: "unset" });
    }
    // 登場判定の選び方はエリア未設定のときだけ。数値は「数値指定」のときだけ
    if (row.area) hidden.appearanceMode = "unset";
    if (sceneAppearanceMode(row) !== "fixed") hidden.appearanceValue = null;
    // 登場不可のシーンは登場判定が起きない=指定技能を持たない
    if (sceneAppearanceMode(row) === "none") hidden.appearanceSkills = [];
    return resetKeys(row, hidden);
}

/**
 * ダメージ付与プリセットの行で隠れている欄を戻した行(変わらなければ同じ行)。
 * 種別は物理のときだけ。カード×精神・社会はダメージ欄ごと出ない。
 * @param {object} row flags.damageGrants の行
 * @returns {object}
 */
export function resetDamageGrantRow(row) {
    if (!row || typeof row !== "object") return row;
    const hidden = {};
    const physical = (row.category ?? "physical") === "physical";
    if (!physical) hidden.damageType = "I";
    if (!physical && (row.mode ?? "fixed") === "card") hidden.value = 0;
    return resetKeys(row, hidden);
}
