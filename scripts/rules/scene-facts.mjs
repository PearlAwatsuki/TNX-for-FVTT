/**
 * @fileoverview 効果の条件 scene.* が読む、今のシーンのこと(フェイズ・エリア・舞台・舞台裏・登場しているキャラクター・チーム)。
 *
 * 条件を評価するモジュール(data/item/helpers.mjs)はセッションの状態を直接読まない(Foundry の設定・台本への依存を
 * 持ち込まないため)。セッションの側が起動時に {@link setSceneFactsProvider} で読み方を渡す(session/session-state.mjs)。
 * テストは読み方を直接渡す。
 */

/**
 * @typedef {object} SceneFacts
 * @property {string} [phase] 今のフェイズ(opening / research / climax / ending)
 * @property {string} [area] 今のシーンのエリア(red / yellow / green / white / sanctuary。未設定は "")
 * @property {string} [stage] 舞台に選んだ住宅施設("<アクター id>:<アイテム id>"。選んでいなければ "")
 * @property {?object} [stageOwner] 舞台に選んだ住宅施設の持ち主(Actor。登場しているとは限らない)
 * @property {{open?:boolean, spotActorId?:string}} [backstage] 舞台裏(開いているか・今スポットの当たっているキャラクター)
 * @property {Array<object>} [appearing] 今のシーンに登場しているキャラクター(Actor)
 * @property {Array<{memberActorIds:string[]}>} [teams] チーム(〈スタジアム〉「チームを組んでいるキャラクター」)
 */

/** @type {?() => SceneFacts} */
let provider = null;

/**
 * 今のシーンのことの読み方を渡す。null で外す。
 * @param {?() => SceneFacts} fn
 */
export function setSceneFactsProvider(fn) {
    provider = typeof fn === "function" ? fn : null;
}

/**
 * 今のシーンのこと。読み方が無ければ空(どの条件にも当てはまらない)。
 * @returns {SceneFacts}
 */
export function sceneFacts() {
    try {
        return provider?.() ?? {};
    } catch {
        return {};
    }
}
