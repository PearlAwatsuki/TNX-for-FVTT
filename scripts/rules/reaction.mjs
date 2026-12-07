/**
 * @fileoverview リアクション併存の純ロジック(Foundry 非依存・テスト対象・2026-07-18)。
 * 正本: Combat_Flow.md「リアクションの併存ルール」「移動・離脱の任意リアクション」
 * 「リアクション併存の裁定」。
 *
 * - 本人のリアクションと代理リアクションは併存し、特殊な効果がなければ**高い方が適用**される。
 * - 命中=対象の**全防御要素**(本人スキップ時の制御値＋各リアクションの独立対決[受動有利])を
 *   破った場合のみ。
 * - 受け値=成立したパリーの**最大1つのみ**。防御力は常に攻撃対象自身(ダメージ側)。
 * - 社会ダメージの報酬点軽減ゲート=**代理でも成立していれば開く**(消費は対象本人の報酬点)。
 * - オープンリアクション(対象なし対決)=キャラごとに任意でクリック・結果は最高達成値の1件のみ。
 */

import { resolveNoReaction, resolveOpposed, resolveAttackRecheckState } from "./attack-flow.mjs";
import { confrontationReactionTypes, confrontationSkillRows, confrontationHasCannot } from "./confrontation.mjs";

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
 * 対象1体の防御合成(2026-07-18 裁定)。
 * 防御要素: 本人スキップ時の制御値(達成値≥制御値で命中)＋各リアクション(受動有利=上回りで命中)。
 * 命中は**全要素を破った場合のみ**。表示上の適用リアクション=実効達成値が最高の1件。
 * @param {number} attackAchievement 攻撃(能動)側の達成値
 * @param {object} p
 * @param {number} [p.controlValue] 対象の対応制御値(本人スキップ時の防御要素)
 * @param {"reacted"|"skipped"|null} [p.selfDecision] 本人の決断(null=未決断)
 * @param {ReactionEntry[]} [p.reactions] 本人＋代理のリアクション
 * @returns {{state:"pending"|"hit"|"miss", resolution:string|null, reactionAchievement:number|null,
 *   diff:number|null, parryGuard:number, damageReduction:number, reactionEstablished:boolean}}
 */
export function resolveTargetDefense(attackAchievement, { controlValue = 0, selfDecision = null, reactions = [] } = {}) {
    const atk = Number(attackAchievement) || 0;
    const elements = [];
    if (selfDecision === "skipped") elements.push(resolveNoReaction(atk, controlValue));
    for (const r of reactions) elements.push(r.suitMismatch ? { hit: true, diff: atk } : resolveOpposed(atk, effAch(r)));

    // 適用リアクション=実効達成値が最高の1件(高い方が適用・2026-07-18 ユーザー提供ルール)
    let effective = null;
    for (const r of reactions) {
        if (!effective || effAch(r) > effAch(effective)) effective = r;
    }

    // 受け値=成立したパリーの最大1つのみ(2026-07-18 裁定)
    const parryGuard = reactions
        .filter(r => r.mode === "parry" && r.established)
        .reduce((max, r) => Math.max(max, Number(r.parryGuard) || 0), 0);
    // ダメージ軽減も受け値と同じく、成立したリアクションの最大1つ
    const damageReduction = reactions
        .filter(r => r.established)
        .reduce((max, r) => Math.max(max, Number(r.damageReduction) || 0), 0);

    // 成立ゲート(社会軽減)=代理でも成立していれば開く(2026-07-18 裁定)
    const reactionEstablished = reactions.some(r => r.established === true);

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
    };
}

/**
 * オープンリアクション(対象なし対決)の解決(2026-07-18)。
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

/** 判定へのリアクション(6-5)に負けた判定の成否欄に添える理由。 */
export const CHECK_REACTION_FAILURE = "リアクションによる";

/**
 * 判定へのリアクション(6-5・〈魔女の叫び〉〈黄金の精神〉など)の帰結。リアクションが勝てば判定自体が
 * 失敗し、達成値は 0 になる。勝敗はオープンリアクションと同じ=成立の最高達成値1件との受動有利。
 * rawAchievement はリアクションを受ける前の達成値(事後修正・再判定でここから導き直す)。
 * @returns {{failed: boolean, effective: ?object, achievement: number}}
 */
export function checkReactionOutcome(rawAchievement, reactions = []) {
    const raw = Number(rawAchievement) || 0;
    const { failed, effective } = resolveOpenReactions(raw, reactions);
    return { failed, effective, achievement: failed ? 0 : raw };
}

/**
 * 判定カードがリアクションを受け付けられるか(GM メニュー「リアクションを受け付ける」の表示条件)。
 * 攻撃・対決のカードは自前のリアクション導線を持つので対象外。制御判定は達成値を持たないので対象外。
 */
export function canAcceptCheckReaction({ checkResult, checkRecheck, attackCheck, checkReaction }) {
    if (!checkResult || !checkRecheck || attackCheck || checkReaction) return false;
    if (checkRecheck.type === "controlCheck") return false;
    const r = checkResult.result ?? {};
    return r.fumble !== true && r.suitMismatch !== true;
}

/**
 * 対決欄からリアクションボタン構成を導く(2026-07-18 ユーザー確定)。
 * - ドッジ/パリー行=それぞれ専用ボタン。
 * - それ以外のリアクション系行(精神/社会/移動妨害/離脱妨害)・技能名行=**「リアクション」1ボタンに統合**。
 *   資格タイプは該当行のタイプ∪汎用「リアクション」・候補には無印技能名行の列挙技能も加える。
 * - 「リアクション（その他）」=統合リアクションボタンが**無いときだけ**置く(「リアクション、
 *   リアクション」と並ぶ見た目の悪さを避ける裁定の一般形。ドッジ/パリーのみの物理攻撃と
 *   「不可」のみ[対決不可無視の入口]で出る)。
 * @param {Array<{value:string, name?:string}>} rows 対決欄
 * @returns {{cannot:boolean, dodge:boolean, parry:boolean,
 *   reaction: {types:string[], skillKeys:string[]}|null, other:boolean}}
 */
export function reactionButtonPlan(rows) {
    const types = confrontationReactionTypes(rows);
    const dodge = types.includes("dodge");
    const parry = types.includes("parry");
    const unifiedTypes = types.filter(t => t !== "dodge" && t !== "parry");
    const skillRows = confrontationSkillRows(rows);
    const reaction = (unifiedTypes.length || skillRows.length)
        ? {
            // 汎用「リアクション」タイプは常に資格に含める(行に汎用行があっても重複しない)
            types: [...new Set([...unifiedTypes, "reaction"])],
            skillKeys: skillRows.filter(r => !r.asterisk).map(r => r.key),
        }
        : null;
    return {
        cannot: confrontationHasCannot(rows),
        dodge, parry, reaction,
        other: !reaction,
    };
}

/**
 * 対象ごとの勝敗を手で決めた結果(2026-12-07・ロードマップ 6-3)。攻撃カードの右クリックメニュー(RL)で
 * 対象ごとに命中か回避かを選び直したもの(〈呼吸〉〈死の眼光〉〈ミラクルショーダウン〉等の再現)。
 * 解決済み(命中/回避)の対象にだけ効き、リアクションや再判定で計算し直しても残る。リアクションの
 * 受け値・軽減(parryGuard/damageReduction)と差分値は変えない(純関数)。
 * @param {object} t 攻撃カードの対象
 * @returns {object} 手で決めた結果を当てた対象(当てるものが無ければそのまま)
 */
export function applyManualTargetState(t) {
    if (t?.manualState !== "hit" && t?.manualState !== "miss") return t;
    if (t.state !== "hit" && t.state !== "miss") return t;
    return t.state === t.manualState ? t : { ...t, state: t.manualState };
}

/**
 * 手で決めた結果を外したときの、判定どおりの勝敗(純関数)。保存済みの防御要素(制御値・リアクション)を
 * 今の攻撃達成値に当て直す。神業による回避・範囲攻撃へのリアクションは回避のまま。
 * @param {object} t 攻撃カードの対象
 * @param {number} achievement 攻撃の達成値
 * @returns {"hit"|"miss"|"pending"}
 */
export function naturalTargetState(t, achievement) {
    if (t?.resolution === "miracleEvade" || t?.resolution === "areaCover") return "miss";
    const composite = Array.isArray(t?.reactions) && (t.reactions.length || t.selfDecision);
    if (composite) {
        return resolveTargetDefense(achievement, {
            controlValue: t.controlValue, selfDecision: t.selfDecision ?? null, reactions: t.reactions,
        }).state;
    }
    return resolveAttackRecheckState(
        { state: "hit", resolution: t?.resolution ?? null, targetValue: t?.controlValue ?? 0,
            reactionAchievement: t?.reactionAchievement ?? null, targetUuid: t?.uuid ?? null },
        { achievement, fumble: false, suitMismatch: false },
    ).state;
}
