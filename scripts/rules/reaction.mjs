/**
 * @fileoverview リアクション併存の純ロジック(Foundry 非依存・テスト対象)。
 * 正本: Combat_Flow.md「リアクションの併存ルール」「移動・離脱の任意リアクション」。
 *
 * - 本人のリアクションと代理リアクションは併存し、特殊な効果がなければ**高い方が適用**される。
 * - 命中=対象の**全防御要素**(本人スキップ時の制御値＋各リアクションの独立対決[受動有利])を
 *   破った場合のみ。
 * - 受け値=成立したパリーの**最大1つのみ**。防御力は常に攻撃対象自身(ダメージ側)。
 * - 社会ダメージの報酬点軽減ゲート=**代理でも成立していれば開く**(消費は対象本人の報酬点)。
 * - 対象のない対決判定へのリアクション=キャラごとに任意でクリック・結果は最高達成値の1件のみ。
 */

import { resolveNoReaction, resolveOpposed } from "./attack-flow.mjs";

/**
 * リアクション要素。
 * @typedef {object} ReactionEntry
 * @property {string} mode リアクション手段(dodge/parry/mentalReaction/…/reaction/other)
 * @property {number} achievement リアクション判定の達成値
 * @property {boolean} established 判定の成立(ファンブル/スート不一致でなければ成立・勝敗不問)
 * @property {number} [parryGuard] パリー受け値(パリー時のみ)
 * @property {number} [damageReduction] 受けるダメージの軽減(技能の設定)
 * @property {string} [reactorName] リアクター名
 * @property {boolean} [isSelf] 攻撃対象本人のリアクションか
 */

/** リアクションの実効達成値(不成立は 0 として対決する)。 */
const effAch = (r) => (r.established ? (Number(r.achievement) || 0) : 0);

/**
 * 対象1体の防御合成。
 * 防御要素: 本人スキップ時の制御値(達成値≥制御値で命中)＋各リアクション(受動有利=上回りで命中)。
 * 命中は**全要素を破った場合のみ**。表示上の適用リアクション=実効達成値が最高の1件。
 * @param {number} attackAchievement 攻撃(能動)側の達成値
 * @param {object} p
 * @param {number} [p.controlValue] 対象の対応制御値(本人スキップ時の防御要素)
 * @param {"reacted"|"skipped"|null} [p.selfDecision] 本人の決断(null=未決断)
 * @param {ReactionEntry[]} [p.reactions] 本人＋代理のリアクション
 * @returns {{state:"pending"|"hit"|"miss", resolution:string|null, reactionAchievement:number|null,
 *   diff:number|null, parryGuard:number, damageReduction:number, reactionEstablished:boolean, reactionSkillKeys:string[]}}
 */
export function resolveTargetDefense(attackAchievement, { controlValue = 0, selfDecision = null, reactions = [] } = {}) {
    const atk = Number(attackAchievement) || 0;
    const elements = [];
    if (selfDecision === "skipped") elements.push(resolveNoReaction(atk, controlValue));
    for (const r of reactions) elements.push(r.suitMismatch ? { hit: true, diff: atk } : resolveOpposed(atk, effAch(r)));

    // 適用リアクション=実効達成値が最高の1件(高い方が適用)
    let effective = null;
    for (const r of reactions) {
        if (!effective || effAch(r) > effAch(effective)) effective = r;
    }

    // 受け値=成立したパリーの最大1つのみ
    const parryGuard = reactions
        .filter(r => r.mode === "parry" && r.established)
        .reduce((max, r) => Math.max(max, Number(r.parryGuard) || 0), 0);
    // ダメージ軽減も受け値と同じく、成立したリアクションの最大1つ
    const damageReduction = reactions
        .filter(r => r.established)
        .reduce((max, r) => Math.max(max, Number(r.damageReduction) || 0), 0);

    // 成立ゲート(社会軽減)=代理でも成立していれば開く
    const reactionEstablished = reactions.some(r => r.established === true);
    // 本人のリアクションに組み合わせた技能(受けるダメージの条件 reaction.combined.*。スタントスタッフ)
    const reactionSkillKeys = [...new Set(reactions.filter(r => r.isSelf).flatMap(r => r.skillKeys ?? []))];

    // 状態: いずれかの要素に止められたら miss(確定)。全要素を破っていても本人未決断なら pending
    let state;
    if (elements.some(e => !e.hit)) state = "miss";
    else if (!elements.length || selfDecision === null) state = "pending";
    else state = "hit";

    // 差分値=最も固い防御要素との差(全要素命中時のみ・min)
    const diff = state === "hit"
        ? elements.reduce((min, e) => Math.min(min, e.diff), Infinity)
        : null;

    return {
        state,
        resolution: effective ? effective.mode : (selfDecision === "skipped" ? "none" : null),
        reactionAchievement: effective ? effAch(effective) : null,
        diff: Number.isFinite(diff) ? diff : null,
        parryGuard,
        damageReduction,
        reactionEstablished,
        reactionSkillKeys,
    };
}

/**
 * 対象のない対決判定へのリアクションの解決。
 * 結果=最終的な目標値として表示するのは**成立したリアクションの最高達成値の1件のみ**。
 * 受動有利: 実行側達成値が最高値を上回れば判定成功・同値以下は失敗。
 * @param {number} execAchievement 実行(能動)側の達成値
 * @param {ReactionEntry[]} reactions
 * @returns {{failed: boolean, effective: ReactionEntry|null}}
 */
export function resolveOpenReactions(execAchievement, reactions = []) {
    let effective = null;
    for (const r of reactions) {
        if (r.established !== true) continue;
        if (!effective || (Number(r.achievement) || 0) > (Number(effective.achievement) || 0)) effective = r;
    }
    if (!effective) return { failed: false, effective: null };
    const { hit } = resolveOpposed(execAchievement, effective.achievement);
    return { failed: !hit, effective };
}

/**
 * 判定そのものの失敗(ファンブル・スート不一致・移動失敗・打ち消し)。リアクションやスキップで覆さない。
 * @param {object} f attackCheck フラグ
 * @returns {boolean}
 */
export function wholeCheckFailed(f) {
    return ["fumble", "miss"].includes(f?.state) || (f?.state === "failed" && !!f.failedReason);
}

/**
 * 対象の状態をリアクション・スキップで書き換えないか。判定そのものの失敗と、神業で回避した対象は、
 * 決断やリアクションを記録するだけにする(入口は結果で閉じない)。
 * @param {object} f attackCheck フラグ
 * @param {object} t 対象の行
 * @returns {boolean}
 */
export function targetStateLocked(f, t) {
    return wholeCheckFailed(f) || !!t?.evadedBy;
}

/** ダメージカードを出した後に、リアクションを受け付けない理由。 */
export const REACTION_AFTER_DAMAGE = "ダメージカードを出した後はリアクションできません。";

/**
 * 対象へのリアクションを始めたあとに、行えなくなった理由(対象の変更で外された・同じキャラクターのリアクションが先に
 * 記録された)。カードを使う前と、結果を記録する前に見る。
 * @param {object} attack attackCheck フラグ
 * @param {{targetUuid:string, reactorUuid:string, reactorName:string}} reaction リアクションの文脈
 * @param {{recorded?:boolean}} [options] recorded=記録済みのリアクションの再判定・達成値の修正か
 * @returns {string} 行えるなら空
 */
export function lapsedReactionReason(attack, { targetUuid, reactorUuid, reactorName }, { recorded = false } = {}) {
    const target = (attack?.targets ?? []).find(t => t.uuid === targetUuid);
    if (!target) return "このリアクションの対象は、対象の変更で攻撃から外されました。";
    return !recorded && reactorUuid && (target.reactions ?? []).some(r => r.reactorUuid === reactorUuid)
        ? `「${reactorName}」は既にリアクションしています。` : "";
}

/** 判定へのリアクションに負けた判定の成否欄に添える理由。 */
export const CHECK_REACTION_FAILURE = "リアクションによる";

/**
 * 判定へのリアクション(〈魔女の叫び〉〈黄金の精神〉など)の帰結。リアクションが勝てば判定自体が
 * 失敗し、達成値は 0 になる。勝敗は対象のない対決判定へのリアクションと同じ=成立の最高達成値1件との受動有利。
 * rawAchievement はリアクションを受ける前の達成値(事後修正・再判定でここから導き直す)。
 * @returns {{failed: boolean, effective: ?object, achievement: number}}
 */
export function checkReactionOutcome(rawAchievement, reactions = []) {
    const raw = Number(rawAchievement) || 0;
    const { failed, effective } = resolveOpenReactions(raw, reactions);
    return { failed, effective, achievement: failed ? 0 : raw };
}

/**
 * 判定カードへリアクションできるか(右クリックメニュー「この判定にリアクションを行う」の表示条件)。
 * 攻撃・対決のカードは自前のリアクション導線を持つので対象外。制御判定は達成値を持たないので対象外。
 * 判定の結果(ファンブル・スート不一致・リアクションで失敗した判定)では閉じない。
 */
export function canAcceptCheckReaction({ checkResult, checkRecheck, attackCheck }) {
    if (!checkResult || !checkRecheck || attackCheck) return false;
    return checkRecheck.type !== "controlCheck";
}

