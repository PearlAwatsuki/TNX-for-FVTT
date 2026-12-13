/**
 * 用途の「【AR】・【CSカレント】の増減」(2026-12-13 計画 タスク11)。
 *
 * 消費(使う人が払うもの)とは別の、用途の設定。行ごとに、何を(【AR】/【CSカレント】)・誰の(対象/自分)・
 * どう(増減する/その値にする)・量(式)・いつ(命中したとき/1点以上のダメージを与えたとき)を持つ。
 * 技能も同じ行を持ち、技能が参加した用途に集まる(rules/usage-skill-sync.mjs)。
 *
 * - 攻撃の用途: 式は攻撃の判定のとき攻撃する側で数値にし、ダメージのカードで対象の行を適用するときに
 *   その対象へ効く(damage-flow)。「1点以上のダメージを与えたとき」はその対象へ1点以上与えたときだけ。
 *   攻撃の用途では対象の行だけが効く(自分の行は使わない)。
 * - 攻撃でない用途: カードの「効果を適用」で、チェックした対象(自分の行は使った本人)へ効く(usage-effects)。
 * - 【AR】は0未満にしない。【CSカレント】は0未満にもなる(オーバーカム「【CSカレント】を－1に変更」)。
 * - カット進行中でなければ何もしない(【AR】【CSカレント】はカット進行の値のため)。
 */

import { buildFormulaData, evaluateFormula } from "./tnx-formula.mjs";
import { RESOURCE_CHANGE_RESOURCES } from "./resource-change-fields.mjs";

/**
 * 行の量を数値にする(攻撃する側・使った本人の値で)。量が空・評価できない行は落とす。
 * @param {Array<object>} rows 用途の実効の行(label・amount ほか)
 * @param {Actor} actor 使った本人
 * @param {?object} result 判定の結果(式の @card など)
 * @param {?Item} bearer 用途の親(式の @item.self)
 * @returns {Promise<Array<{name:string, resource:string, recipient:string, mode:string, when:string, value:number}>>}
 */
export async function evaluateResourceChanges(rows, actor, result = null, bearer = null) {
    const out = [];
    if (!rows?.length) return out;
    const data = buildFormulaData(actor, result, bearer);
    for (const row of rows) {
        if (!String(row?.amount ?? "").trim()) continue;
        const value = await evaluateFormula(row.amount, data);
        if (!Number.isFinite(value)) continue;
        out.push({ name: row.label || "用途", resource: row.resource, recipient: row.recipient ?? "target",
            mode: row.mode ?? "add", when: row.when ?? "hit", value: Math.trunc(value) });
    }
    return out;
}

/**
 * 行を対象に当てたときの変化を求める(純関数)。同じ対象・同じ値への複数の行は順に重ねて1件にまとめる。
 * 変わらないものは返さない。
 * @param {Array<{name:string, resource:string, mode:string, when:string, value:number}>} rows 数値にした行
 * @param {{targets: Array<{actorUuid:string, ar:number, cs:number, inCut:boolean, damageDealt?:number}>}} opts
 *   damageDealt=その対象に与えたダメージ(未定義なら「1点以上のダメージを与えたとき」の行は効かない)
 * @returns {Array<{actorUuid:string, resource:string, before:number, after:number, name:string}>}
 */
export function planResourceChanges(rows, { targets = [] } = {}) {
    const out = [];
    for (const t of targets) {
        if (!t?.inCut) continue;
        for (const resource of Object.keys(RESOURCE_CHANGE_RESOURCES)) {
            const applicable = (rows ?? []).filter(r => r.resource === resource
                && (r.when !== "damage" || (Number(t.damageDealt) || 0) >= 1));
            if (!applicable.length) continue;
            const before = Number(resource === "actionRank" ? t.ar : t.cs) || 0;
            let after = before;
            for (const r of applicable) after = r.mode === "set" ? Number(r.value) || 0 : after + (Number(r.value) || 0);
            if (resource === "actionRank") after = Math.max(0, after);
            if (after === before) continue;
            out.push({ actorUuid: t.actorUuid, resource, before, after, name: applicable.map(r => r.name).join("・") });
        }
    }
    return out;
}

/**
 * 変化をアクターの更新にする。
 * @param {Array<{resource:string, after:number}>} changes
 * @returns {object}
 */
export function resourceChangePatch(changes) {
    const patch = {};
    for (const c of changes ?? []) {
        patch[c.resource === "actionRank" ? "system.actionRank.value" : "system.combatSpeed.current"] = c.after;
    }
    return patch;
}

/**
 * アクターに行を当てる(書き込める人が呼ぶ)。カット進行外なら何もしない。
 * @param {Actor} actor
 * @param {Array<object>} rows 数値にした行
 * @param {{damageDealt?:number}} [opts]
 * @returns {Promise<string>} 変化の説明(「【AR】2→1」。変化なしは空)
 */
export async function applyResourceChangesToActor(actor, rows, { damageDealt } = {}) {
    if (!actor?.system || !rows?.length) return "";
    const changes = planResourceChanges(rows, { targets: [{ actorUuid: actor.uuid,
        ar: actor.system.actionRank?.value, cs: actor.system.combatSpeed?.current,
        inCut: actor.system.actionRank?.inCombat === true, damageDealt }] });
    if (!changes.length) return "";
    await actor.update(resourceChangePatch(changes));
    return changes.map(c => `${RESOURCE_CHANGE_RESOURCES[c.resource]}${c.before}→${c.after}`).join("・");
}
