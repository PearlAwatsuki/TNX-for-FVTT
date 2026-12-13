/**
 * @fileoverview 用途で、値や設定の切り替えによって非表示になる項目(2026-12-06)。
 *
 * ユーザー方針(2026-12-01・2026-12-06「非表示になる項目はリセットしてください。例外はありません」
 * 「このシステム全体の方針です」): 値やフラグを切り替えて非表示になったパラメータは初期値へ戻す。
 * 用途の書き込みはすべて updateUsageActions(core/usage-derivation.mjs)を通るので、そこで
 * 変更後の用途にこの表を当てはめる。親アイテムの切り替え(組み合わせ不可・小分類)で隠れる項目は、
 * アイテムシートの更新(TokyoNovaItemSheet#_withHiddenResets)でも当てはめる。
 *
 * **表示条件の正本はテンプレート**(templates/app/usage-sheet.hbs・usage-sheet-combo.hbs)。
 * ここはそれと同じ条件の写しなので、テンプレートの {{#if}} を変えたらここも合わせる。
 * 対象は「用途の中で切り替えられる状態」で隠れる項目。タイプは作成時に決まり変えられないので、
 * タイプだけで常に出ない項目(その用途では一度も表示されない項目)はここでは扱わない。
 * 値はスキーマ(data/item/common/usage.mjs)の初期値(テストで突き合わせる)。
 */

import { USAGE_TYPE_DEFS, isAttackType, executionFormOf } from "./usage-types.mjs";
import { RANGE_SPAN_CAPABLE } from "./usage-autofill.mjs";
import { OUTFIT_ITEM_TYPES } from "../data/helpers.mjs";
import { ATTACK_WEAPON_TARGETS, attackWeaponTargetResource } from "./attack-weapons.mjs";

const NO_REF = () => ({ uuid: "", name: "" });
const SKILL_PARTICIPATION = [
    { path: "baseSkillRef", value: () => ({ itemId: "" }) },
    { path: "baseSkillCleared", value: false },
    { path: "skillRefs", value: () => [] },
    { path: "ignoreComboSkills", value: () => [] },
    { path: "autoRequiredSkillIds", value: () => [] },
];
const CHECK_SECTION = [
    { path: "requiresVehicle", value: false },
    { path: "vehicleRef", value: () => ({ itemId: "" }) },
    { path: "checkBonusSelf", value: "" },
    { path: "checkBonusSelfStackable", value: false },
    { path: "checkBonuses", value: () => [] },
    { path: "checkKind", value: "" },
];

/**
 * 用途の親の情報(親で決まる表示条件)。
 * @typedef {{parentType?: string, isExtraOutfit?: boolean, noCombo?: boolean}} UsageEnv
 */

/** 規則: hidden(用途, 親) が真なら fields を戻す。 */
const USAGE_RULES = [
    // 発動: 「アクション」「プロセス」「その他」を選んだときだけ出る入力
    { hidden: u => u.timing?.value !== "action", fields: [{ path: "timing.actionName", value: "blank" }] },
    { hidden: u => u.timing?.value !== "process", fields: [{ path: "timing.processName", value: "blank" }] },
    { hidden: u => u.timing?.value !== "other", fields: [{ path: "timing.timingOther", value: "" }] },
    { hidden: u => u.target !== "other", fields: [{ path: "targetOther", value: "" }] },
    { hidden: u => u.range !== "other", fields: [{ path: "rangeOther", value: "" }] },
    { hidden: u => !RANGE_SPAN_CAPABLE.has(u.range), fields: [{ path: "rangeMax", value: "none" }] },
    { hidden: u => u.targetValue !== "number", fields: [{ path: "targetValueNumber", value: 0 }] },
    { hidden: u => u.targetValue !== "other" && u.targetValue !== "explanation", fields: [{ path: "targetValueOther", value: "" }] },
    // 実行形式を選べるタイプ(治療・NPC取得)の宣言形: 参加技能と「判定」の欄が出ない
    { hidden: u => USAGE_TYPE_DEFS[u.type]?.selectableForm === true && u.executionForm === "declaration",
        fields: [...SKILL_PARTICIPATION, ...CHECK_SECTION] },
    // 使用ヴィークルは「ヴィークル準備時」がオンのときだけ
    { hidden: u => u.requiresVehicle !== true, fields: [{ path: "vehicleRef", value: () => ({ itemId: "" }) }] },
    // 組み合わせ不可の技能の用途: 組み合わせ技能・無視する指定技能が出ない
    { hidden: (u, env) => env.noCombo === true,
        fields: SKILL_PARTICIPATION.filter(f => f.path !== "baseSkillRef" && f.path !== "baseSkillCleared") },
    // 攻撃のダメージ修正値の対象条件: キーはスタイル・ワークスのとき、極性は条件があるときだけ
    { hidden: u => isAttackType(u.type) && !["style", "works"].includes(u.damageBonusSelfCondition?.kind ?? "none"),
        fields: [{ path: "damageBonusSelfCondition.key", value: "" }] },
    { hidden: u => isAttackType(u.type) && (u.damageBonusSelfCondition?.kind ?? "none") === "none",
        fields: [{ path: "damageBonusSelfCondition.mode", value: "exclude" }] },
    // 神業の防御: 打ち消せる神業は「打ち消し」、範囲・防げる系統は「適用前に防ぐ」のときだけ
    { hidden: u => u.type === "miracleDefence" && (u.defenceAction || "prevent") !== "negate",
        fields: [{ path: "negateMiracle", value: () => [] }] },
    { hidden: u => u.type === "miracleDefence" && (u.defenceAction || "prevent") !== "prevent",
        fields: [{ path: "defenceScope", value: "all" }, { path: "defenceCategories", value: () => ["physical", "mental", "social"] }] },
    // NPC取得: 取得先を用途で設定するのはアウトフィット(技能・組み合わせは技能から導く)
    { hidden: (u, env) => u.type === "npcAcquire" && !OUTFIT_ITEM_TYPES.has(env.parentType),
        fields: [{ path: "acquireMode", value: "extra" }, { path: "acquireItemRefs", value: () => [] },
            { path: "acquireActorRef", value: NO_REF }, { path: "acquireCount", value: 1 }] },
    // アウトフィットの NPC取得: 取得するエキストラはエキストラ(エキストラ自身の用途では自分に固定)、
    // 取得するアクターはトループ・エニグマ、召喚数は分身のときだけ
    { hidden: (u, env) => u.type === "npcAcquire" && OUTFIT_ITEM_TYPES.has(env.parentType)
        && ((u.acquireMode || "extra") !== "extra" || env.isExtraOutfit === true),
        fields: [{ path: "acquireItemRefs", value: () => [] }] },
    { hidden: (u, env) => u.type === "npcAcquire" && OUTFIT_ITEM_TYPES.has(env.parentType)
        && !["troop", "enigma"].includes(u.acquireMode || "extra"),
        fields: [{ path: "acquireActorRef", value: NO_REF }] },
    { hidden: (u, env) => u.type === "npcAcquire" && OUTFIT_ITEM_TYPES.has(env.parentType)
        && (u.acquireMode || "extra") !== "bunshin",
        fields: [{ path: "acquireCount", value: 1 }] },
];

/**
 * 消費行の解決前／解決後を選べる用途か(2026-12-13)。判定を行い、その結果で成否が決まる用途。
 * NPC取得(取得の処理が自分で消費する)と固定達成値の判定は選べない
 * @param {object} usage
 * @returns {boolean}
 */
export function consumeTimingSelectable(usage) {
    return executionFormOf(usage) === "check" && usage?.type !== "npcAcquire" && !Number.isFinite(usage?.fixedResult);
}

/** 行の中の出し分け(行ごとに戻す)。 */
function resetRows(usage) {
    let changed = false;
    const next = { ...usage };
    // 消費: AR はアイテム・資源を持たない。「使用武器」は物理攻撃だけが選べ、資源は残弾(「使用武器（個数）」は個数)だけ
    if (Array.isArray(usage.consumeTargets)) {
        // 解決前／解決後は判定を行う用途だけが選べる(2026-12-13)
        const isCheck = consumeTimingSelectable(usage);
        const rows = usage.consumeTargets.map(raw => {
            const row = !isCheck && raw?.timing === "after" ? { ...raw, timing: "before" } : raw;
            if (row?.type === "actionRank") {
                return row.itemId !== "" || row.resource !== "uses" ? { ...row, itemId: "", resource: "uses" } : row;
            }
            // 「この用途の使用回数」は資源を選ばない(使用回数)
            if (row?.itemId === "@usage") return row.resource === "uses" ? row : { ...row, resource: "uses" };
            if (!row || !Object.hasOwn(ATTACK_WEAPON_TARGETS, row.itemId ?? "")) return row;
            if (usage.type !== "physicalAttack") return { ...row, itemId: "", resource: "uses" };
            const resource = attackWeaponTargetResource(row.itemId);
            return row.resource === resource ? row : { ...row, resource };
        });
        if (rows.some((r, i) => r !== usage.consumeTargets[i])) { next.consumeTargets = rows; changed = true; }
    }
    // 対決: 技能名の行だけが辞典の段と技能名を持つ
    if (Array.isArray(usage.confrontation)) {
        const rows = usage.confrontation.map(row => !row || ["skillName", "skillNameAsterisk"].includes(row.value)
            || ["name", "skillDict", "skillGroup", "skillSub"].every(k => (row[k] ?? "") === "")
            ? row : { ...row, name: "", skillDict: "", skillGroup: "", skillSub: "" });
        if (rows.some((r, i) => r !== usage.confrontation[i])) { next.confrontation = rows; changed = true; }
    }
    // 攻撃のダメージ修正の行の対象条件(自身の修正値と同じ出し分け)
    if (isAttackType(usage.type) && Array.isArray(usage.damageBonuses)) {
        const rows = usage.damageBonuses.map(row => {
            const cond = row?.targetCondition;
            if (!cond) return row;
            const kind = cond.kind ?? "none";
            const key = ["style", "works"].includes(kind) ? cond.key : "";
            const mode = kind === "none" ? "exclude" : cond.mode;
            return key === cond.key && mode === cond.mode ? row : { ...row, targetCondition: { ...cond, key, mode } };
        });
        if (rows.some((r, i) => r !== usage.damageBonuses[i])) { next.damageBonuses = rows; changed = true; }
    }
    // 【AR】・【CSカレント】の増減(2026-12-13): 攻撃では「誰の」を出さない(対象だけ)・攻撃でなければ「いつ」を出さない
    if (Array.isArray(usage.resourceChanges)) {
        const attack = isAttackType(usage.type);
        const rows = usage.resourceChanges.map(row => {
            if (!row) return row;
            if (attack && row.recipient !== "target") return { ...row, recipient: "target" };
            if (!attack && row.when !== "hit") return { ...row, when: "hit" };
            return row;
        });
        if (rows.some((r, i) => r !== usage.resourceChanges[i])) { next.resourceChanges = rows; changed = true; }
    }
    return changed ? next : usage;
}

function getPath(obj, path) {
    return path.split(".").reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
}

function setPath(obj, path, value) {
    const keys = path.split(".");
    const last = keys.pop();
    let cur = obj;
    for (const k of keys) {
        cur[k] = cur[k] && typeof cur[k] === "object" ? { ...cur[k] } : {};
        cur = cur[k];
    }
    cur[last] = value;
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * 変更後の用途で非表示になっている項目(path と戻す値)。
 * @param {object} usage 用途(素の値)
 * @param {UsageEnv} [env]
 * @returns {Array<{path: string, value: *}>}
 */
export function hiddenUsageFields(usage, env = {}) {
    const out = new Map();
    for (const rule of USAGE_RULES) {
        if (!rule.hidden(usage, env)) continue;
        for (const f of rule.fields) out.set(f.path, typeof f.value === "function" ? f.value() : f.value);
    }
    return [...out].map(([path, value]) => ({ path, value }));
}

/**
 * 非表示になっている項目を初期値へ戻した用途を返す(戻すものが無ければ同じオブジェクト)。
 * @param {object} usage
 * @param {UsageEnv} [env]
 * @returns {object}
 */
export function withUsageHiddenResets(usage, env = {}) {
    if (!usage || typeof usage !== "object") return usage;
    let next = resetRows(usage);
    for (const { path, value } of hiddenUsageFields(next, env)) {
        // 値を持たない項目はスキーマが初期値を入れるので、書き足さない
        const current = getPath(next, path);
        if (current === undefined || same(current, value)) continue;
        if (next === usage) next = { ...usage };
        setPath(next, path, value);
    }
    return next;
}

/**
 * 用途の親から、表示条件に要る情報を取り出す。
 * @param {{documentName?: string, type?: string, system?: object}} parent アイテムまたはアクター
 * @returns {UsageEnv}
 */
export function usageEnvOf(parent) {
    const system = parent?.system ?? {};
    return {
        parentType: parent?.type ?? "",
        isExtraOutfit: parent?.type === "general" && system.minorCategory === "extra",
        noCombo: parent?.documentName !== "Actor" && system.noCombo === true,
    };
}
