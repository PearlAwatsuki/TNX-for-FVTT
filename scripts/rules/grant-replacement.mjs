/**
 * @fileoverview 効果の置き換え(AE 設定・flags.grantReplacement)。付与する時点で、変更の値の式を
 * 誰の値で数値に置き換えるかを決める(D&D 5e 6.0 の Replacement に倣う)。
 * 呼び出し元: 用途の効果トレイ(usage-effects.mjs)・RL 任意付与(tnx-rl-grant-effect-app.mjs)。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { buildFormulaData, evaluateFormulaSync } from "./tnx-formula.mjs";
import { resolvedFormulaData } from "./formula-overrides.mjs";

/**
 * 置き換えの選択肢(AE 設定シートの表示名)。
 * - "" (なし・既定): 式のまま付与し、受け取ったアクターの値で評価し続ける
 * - "source" (使用者): 付与する時点の使用者の値で数値に置き換える
 * - "target" (対象): 付与する時点の受け取る側の値で数値に置き換える
 * どちらの置き換えでも、付与したカードの判定結果(@achievement・@diff・@card)をその時点の値で使う。
 * 置き換えた値は数値として固定され、その後の値の変化には追従しない。
 */
export const GRANT_REPLACEMENTS = Object.freeze({ "": "なし", source: "使用者", target: "対象" });

/**
 * 効果データの変更の値のうち式(`@` を含む)を、与えた評価データで数値に置き換える。
 * 評価できない式は 0 にする(受け取った側で評価できない式が 0 になるのと同じ扱い)。
 * 置き換え済みの付与コピーに置き換えの設定は残さない。
 * @param {object} data 効果データ(書き換える)
 * @param {object} formulaData 評価データ
 * @returns {object} data
 */
export function replaceGrantFormulaData(data, formulaData) {
    const changes = data.system?.changes ?? data.changes;
    for (const change of (Array.isArray(changes) ? changes : [])) {
        if (typeof change?.value !== "string" || !change.value.includes("@")) continue;
        const value = evaluateFormulaSync(change.value, formulaData);
        change.value = String(Number.isFinite(value) ? value : 0);
    }
    // 重ねたときの上限の式(破砕剣の［レベル］回)も同じ値で数字にする
    const f = data.flags?.[SYSTEM_ID];
    if (typeof f?.stackMax === "string" && f.stackMax.includes("@")) {
        const cap = evaluateFormulaSync(f.stackMax, formulaData);
        f.stackMax = String(Number.isFinite(cap) ? cap : 0);
    }
    if (f) delete f.grantReplacement;
    return data;
}

/**
 * 付けるBSの強度を式で決める(flags.conditions.<種別>.magnitudeFormula。猛毒の金貨＝消費した報酬点 `@consumed.0`)。
 * 式のある種別は、式を評価して強度を数にし、式は残さない。評価できない式は 0。
 * 式が無ければ元のデータをそのまま返す(書き換えない)。
 * @param {object} data 効果データ
 * @param {(formula:string) => ?number} evaluate 式の評価(使用者の値と付けたカードの判定結果で。{@link grantSourceFormulaData})
 * @returns {object}
 */
export function replaceConditionMagnitudeFormulas(data, evaluate) {
    const conds = data?.flags?.[SYSTEM_ID]?.conditions ?? {};
    const kinds = Object.keys(conds).filter(k => String(conds[k]?.magnitudeFormula ?? "").trim());
    if (!kinds.length) return data;
    const clone = globalThis.foundry?.utils?.deepClone ?? structuredClone;
    const copy = clone(data);
    for (const kind of kinds) {
        const v = copy.flags[SYSTEM_ID].conditions[kind];
        let value = NaN;
        try { value = Number(evaluate(String(v.magnitudeFormula))); } catch { value = NaN; }
        v.magnitude = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
        delete v.magnitudeFormula;
    }
    return copy;
}

/**
 * 付ける時点の使用者の評価データ(置き換えと同じく、使用者の値・供給元アイテム・付けたカードの判定結果)。
 * @param {object} data 付与コピーのデータ
 * @param {{sourceActor?:Actor|null, result?:object|null}} context
 * @returns {object}
 */
export function grantSourceFormulaData(data, { sourceActor = null, result = null } = {}) {
    const sourceBearer = grantSourceItem(data);
    return resolvedFormulaData(sourceActor ?? sourceBearer?.actor ?? null, result, sourceBearer);
}

/**
 * 付与コピーの元の効果を持つアイテム(flags.grantedFrom の親)。アイテムでなければ null。
 * @param {object} data
 * @returns {?Item}
 */
export function grantSourceItem(data) {
    let bearer = null;
    try { bearer = data?.flags?.[SYSTEM_ID]?.grantedFrom ? globalThis.fromUuidSync?.(data.flags[SYSTEM_ID].grantedFrom)?.parent ?? null : null; }
    catch { bearer = null; }
    return bearer?.documentName === "Item" ? bearer : null;
}

/**
 * 付与コピーに置き換えの設定を適用する(設定が無ければそのまま返す)。
 * 使用者の値に使うアイテム(@item.self)は効果の供給元アイテム、使用者は渡されたアクターか、
 * 無ければ供給元アイテムの所持者。対象の値に使うアイテムは付与先のアイテム(アイテム着地のとき)。
 * @param {object} data 付与コピーのデータ(書き換えない)
 * @param {object} context
 * @param {Actor|null} [context.sourceActor] 使用者
 * @param {Actor|null} [context.targetActor] 受け取る側
 * @param {Item|null} [context.targetBearer] 受け取る側で効果が乗るアイテム
 * @param {{diff?:number|null, achievement?:number|null, cardValue?:number|null}|null} [context.result]
 *   付与したカードの判定結果
 * @returns {object} 置き換え後のデータ
 */
export function applyGrantReplacement(data, { sourceActor = null, targetActor = null, targetBearer = null, result = null } = {}) {
    const mode = data?.flags?.[SYSTEM_ID]?.grantReplacement;
    if (mode !== "source" && mode !== "target") return data;
    const clone = globalThis.foundry?.utils?.deepClone ?? structuredClone;
    const copy = clone(data);
    if (mode === "target") return replaceGrantFormulaData(copy, buildFormulaData(targetActor, result, targetBearer));
    return replaceGrantFormulaData(copy, grantSourceFormulaData(copy, { sourceActor, result }));
}
