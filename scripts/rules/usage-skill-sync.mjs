import { styleSkillUsageDefaults } from "./style-skill-usage-defaults.mjs";
import { effectiveBaseSkillId, isMiracleType, isReactionType, isAttackType } from "./usage-types.mjs";
import { deriveUsageParameters, applyUsageParameters, timingConflict, timingConflictMessage, comboRefusal, derivableUsageFields,
    planAutoConsumeTargets, consumeParticipant, planAutoEffects } from "./usage-parameters.mjs";
import { npcAcquireProviders, acquireCountOf, SKILL_ACQUIRE_MODES } from "./npc-acquisition.mjs";
import { overrideProblems } from "./formula-overrides.mjs";
import { OUTFIT_ITEM_TYPES } from "../data/helpers.mjs";

export const USAGE_SETTINGS_VERSION = 1;
const permissions = ["allowSuitChange", "canStun"];
const COVER_CATEGORIES = ["physical", "mental", "social"];
export const USAGE_SKILL_FIELDS = ["checkBonusSelf", "checkBonusSelfStackable", "checkBonuses",
    "damageBonusSelf", "damageBonusSelfStackable", "damageBonusSelfCondition", "damageBonuses",
    "guardBonusSelf", "guardBonusSelfStackable", "guardBonuses",
    ...permissions, "requiresVehicle", "damageType", "damageTypeOptions"];
const copy = value => structuredClone(value);

/** An exact match with today's skill is not proof of provenance. */
export function diagnoseUsageSettings(usage) {
    return { needsReview: usage.settingsVersion !== USAGE_SETTINGS_VERSION,
        fields: USAGE_SKILL_FIELDS.filter(key => Object.hasOwn(usage, key)),
        hasSyncHistory: Object.keys(usage.skillSettingsSync ?? {}).length > 0 };
}

const SKILL_TYPES = new Set(["generalSkill", "styleSkill"]);

/** 用途の参加者(親・実効のベース技能・組み合わせ技能)。解決できないものは除く。 */
function usageParticipants(usage, parent, getItem) {
    const baseId = effectiveBaseSkillId(usage, parent);
    const ids = [...new Set([parent.id, baseId, ...(usage.skillRefs ?? []).map(ref => ref.itemId)].filter(Boolean))];
    return ids.map(id => id === parent.id ? parent : getItem(id)).filter(Boolean);
}

/**
 * 組み合わせに合わせて用途へ書き入れる行(消費行・適用される効果の行)を計画する。用途シートで組み合わせを
 * 変えたとき・用途を作るとき(withParent)・参加技能を削除したとき・判定中に組み合わせを足したときに使う。
 * @param {object} usage 用途
 * @param {{id:string, type?:string, system?:object}} parent 用途の親
 * @param {(id: string) => ?object} [getItem] 参加技能の解決(アクター所持・辞典)
 * @param {{withParent?: boolean}} [options] withParent=親の技能の効果も入れる(用途を作るとき)
 * @returns {{patch: object, changed: boolean}} patch=用途へ合わせる欄
 */
export function planComboRows(usage, parent, getItem = () => null, { withParent = false } = {}) {
    const participants = usageParticipants(usage, parent, getItem);
    const { changed: consumeChanged, ...consume } =
        planAutoConsumeTargets(usage, participants.map(item => consumeParticipant(item, parent.id)));
    const { changed: effectsChanged, ...effects } = planAutoEffects(usage, participants, parent.id, { withParent });
    return { patch: { ...consume, ...effects }, changed: consumeChanged || effectsChanged };
}

/**
 * この用途の設定を、組み合わせた技能から導くか。導くのは、個別移行済みで、参加者に技能がある
 * (組み合わせがある)用途だけ。神業は判定を行わず、固定値判定は発動の項目を持たないため導かない。
 * @returns {boolean}
 */
export function usageDerivationApplies(usage, parent, getItem = () => null) {
    if (!usage || !parent || usage.settingsVersion !== USAGE_SETTINGS_VERSION) return false;
    if (parent.type === "miracle" || isMiracleType(usage.type) || Number.isFinite(usage.fixedResult)) return false;
    return usageParticipants(usage, parent, getItem).some(item => SKILL_TYPES.has(item.type));
}

/**
 * この用途で、組み合わせた技能から導く上書きの対象項目(導かない用途なら空)。用途シートはこの項目だけを
 * 導いた値として入力不可にする(スタイル技能が参加しない用途のタイミング・対象・射程・目標値は手で入れる)。
 * @returns {string[]}
 */
export function derivedUsageFields(usage, parent, getItem = () => null) {
    if (!usageDerivationApplies(usage, parent, getItem)) return [];
    return derivableUsageFields(usageParticipants(usage, parent, getItem).filter(item => SKILL_TYPES.has(item.type)));
}

/**
 * 用途の設定(タイミング・対象・射程・目標値・対決)を組み合わせた技能から導き、上書きのフラグが
 * 立っていない項目へ書き入れた用途を返す(rules/usage-parameters.mjs)。導くのは供給元が変化した
 * ときだけで、呼ぶ側が保存する(用途シートの更新・技能の更新・使用武器の変更)か、その判定限りの
 * 値として使う(判定中に組み合わせ技能を足したとき)。
 * @param {object} usage 用途
 * @param {{id:string, type?:string, system?:object}} parent 用途の親
 * @param {(id: string) => ?object} [getItem] 参加技能の解決(アクター所持・辞典)
 * @param {{resolveWeaponRange?: Function, skillHasReactionQualification?: Function}} [options]
 *        アクターの文脈が要る解決(射程「武器」の実射程・対決行の吸収判定)
 * @returns {{usage: object, changed: boolean, applies: boolean}}
 */
export function deriveUsageSettings(usage, parent, getItem = () => null, options = {}) {
    const next = copy(usage);
    if (!usageDerivationApplies(next, parent, getItem)) return { usage: next, changed: false, applies: false };
    const derived = deriveUsageParameters(next, {
        skills: usageParticipants(next, parent, getItem),
        resolveWeaponRange: options.resolveWeaponRange ?? null,
        skillHasReactionQualification: options.skillHasReactionQualification ?? (() => false),
    });
    const changed = applyUsageParameters(next, derived);
    return { usage: next, changed, applies: true };
}

/**
 * Pure resolution: local inputs persist; contributions and effective settings do not.
 * タイミング・対象・射程・目標値・対決は導出しない(保存された値を読む)。導出は供給元が変化した
 * ときだけ deriveUsageSettings で行い、用途へ保存する。
 * @param {object} usage 用途
 * @param {{id:string, type?:string, system?:object}} parent 用途の親
 * @param {(id: string) => ?object} [getItem] 参加技能の解決(アクター所持・辞典)
 * @param {{weapons?: object[]}} [options] weapons=この用途の使用武器(usageWeaponItems)。武器の「判定修正」
 *   「ダメージ修正」の欄を修正行として加える。判定修正は攻撃の判定に(パリーの判定には「パリーの判定にも
 *   加える」武器だけ)、ダメージ修正は攻撃の用途だけに乗る
 */
export function resolveUsageSettings(usage, parent, getItem = () => null, { weapons = [], weaponOptions = [] } = {}) {
    const local = copy(usage.usageSettingsInput ?? usage);
    delete local.usageSettingsInput;
    const effective = copy(local);
    const diagnostics = [];
    const contributions = { checkBonuses: [], damageBonuses: [], guardBonuses: [], damageReductions: [] };
    effective.usageSettingsInput = copy(local);
    if (diagnoseUsageSettings(local).needsReview) {
        diagnostics.push({ code: "legacy-settings", message: "旧用途の保存値を保持しています。技能由来と用途固有の設定を確認して個別移行してください。" });
        return { local, effective, contributions, diagnostics };
    }
    const ids = [...new Set([parent.id, local.baseSkillRef?.itemId,
        ...(local.skillRefs ?? []).map(ref => ref.itemId)].filter(Boolean))];
    // 一般技能も行動(攻撃・パリーの受け値・ヴィークル準備時)を持つ。持たない項目は未定義なので供給しない
    const skills = ids.map(id => id === parent.id ? parent : getItem(id)).filter(item => SKILL_TYPES.has(item?.type));
    const settings = skills.map(item => ({ item, data: styleSkillUsageDefaults(item.system, local) }));
    // 組み合わせの条件「全技能のタイミングが同じ」(用途シートに出し、判定の起動を止める)
    const conflict = timingConflict(skills, { reaction: isReactionType(local.type) });
    if (conflict) diagnostics.push({ code: "timing-conflict", error: true, message: timingConflictMessage(conflict) });
    const refused = comboRefusal(skills);
    if (refused) diagnostics.push({ code: "combo-refused", error: true, message: refused });
    // ダメージ修正は用途の種類で行き先が変わる: リアクションとカバーでは、成立したときに受けるダメージの軽減
    // (正＝軽減の行へ正負反転して)、それ以外では修正行(系統・手入力・属性つき)
    const reaction = isReactionType(local.type);
    const reduces = reaction || local.type === "covering";
    for (const self of ["checkBonusSelf", "damageBonusSelf", "guardBonusSelf"]) {
        for (const { item, data } of settings) {
            const damage = self === "damageBonusSelf";
            const rows = damage ? (reduces ? "damageReductions" : "damageBonuses") : { checkBonusSelf: "checkBonuses", guardBonusSelf: "guardBonuses" }[self];
            const formula = String(data[self] ?? "").trim();
            const manual = damage && !reduces && data.damageBonusManual === true;
            if (!formula && !manual) continue;
            const source = item.system.identificationKey ?? "";
            if (item.id !== parent.id && !source && /@item\.self\b/.test(formula)) {
                diagnostics.push({ code: "missing-formula-key", error: true, itemId: item.id,
                    message: `「${item.name ?? item.id}」の修正式には識別キーが必要です。` });
                continue;
            }
            const resolved = item.id === parent.id ? formula : formula.replace(/@item\.self\b/g, () => `@item.${source}`);
            const categories = copy(data.damageBonusCategories ?? { physical: true, mental: true, social: true });
            contributions[rows].push({ source, label: item.name ?? item.id,
                formula: rows === "damageReductions" ? `-(${resolved})` : resolved,
                stackable: data[`${self}Stackable`] === true,
                origin: { kind: "skill", itemId: item.id, field: self },
                ...(rows === "damageBonuses" ? { targetCondition: copy(data.damageBonusSelfCondition ?? { kind: "none", mode: "exclude", key: "" }),
                    categories, manual, skillKind: data.damageSkillKind ?? "" } : {}),
                ...(rows === "damageReductions" ? { categories, ...(data.damageSkillKind ? { skillKind: data.damageSkillKind } : {}) } : {}) });
        }
    }
    // 使用武器の修正欄。技能の行と同じ形で、同じ合算・重複の処理に通す
    for (const item of weapons ?? []) {
        const data = item?.system ?? {};
        const source = data.identificationKey ?? "";
        for (const self of ["checkBonusSelf", "damageBonusSelf"]) {
            const damage = self === "damageBonusSelf";
            if (damage && (reaction || !isAttackType(local.type))) continue;
            // 判定修正は攻撃の判定に乗る。パリーの判定には「パリーの判定にも加える」武器だけ
            // (本文が「この武器による〈白兵〉の達成値」のストームレイド)
            if (!damage && !isAttackType(local.type) && data.checkBonusSelfParry !== true) continue;
            const formula = String(data[self] ?? "").trim();
            if (!formula) continue;
            if (!source && /@item\.self\b/.test(formula)) {
                diagnostics.push({ code: "missing-formula-key", error: true, itemId: item.id,
                    message: `「${item.name ?? item.id}」の修正式には識別キーが必要です。` });
                continue;
            }
            const resolved = formula.replace(/@item\.self\b/g, () => `@item.${source}`);
            // 欄の「条件」(効果のキーの [ ] の中と同じ書き方)。判定・ダメージの評価で、その文脈で確かめる
            const when = String(data[`${self}When`] ?? "").trim();
            contributions[damage ? "damageBonuses" : "checkBonuses"].push({ source, label: item.name ?? item.id,
                formula: resolved, stackable: data[`${self}Stackable`] === true,
                origin: { kind: "weapon", itemId: item.id, field: self },
                ...(when ? { when } : {}),
                ...(damage ? { targetCondition: copy(data.damageBonusSelfCondition ?? { kind: "none", mode: "exclude", key: "" }),
                    categories: { physical: true, mental: false, social: false }, manual: false, skillKind: "" } : {}) });
        }
    }
    // 攻撃の相手への修正: 攻撃の用途で、参加した技能と使用武器の欄を行にする。評価は攻撃の判定のとき
    // 攻撃する側で行う(rules/opposing-mods.mjs)。用途自身はこの欄を持たない
    const opposing = { opposingParryGuardBonus: "opposingParryGuardBonuses", opposingDodgeBonus: "opposingDodgeBonuses",
        targetDefenceBonus: "targetDefenceBonuses" };
    for (const rows of Object.values(opposing)) effective[rows] = [];
    if (isAttackType(local.type) && !reaction) {
        const providers = [...skills.map(item => ({ item, kind: "skill" })), ...(weapons ?? []).map(item => ({ item, kind: "weapon" })),
            // 使用武器に準備したオプションの欄も、その武器による攻撃に効く(迷彩処理)
            ...(weaponOptions ?? []).map(item => ({ item, kind: "weapon" }))];
        for (const { item, kind } of providers) {
            const data = item?.system ?? {};
            const source = data.identificationKey ?? "";
            if (kind === "weapon" && data.opposingDodgeModTotal) {
                effective.opposingDodgeBonuses.push({ source, label: item.name ?? item.id,
                    formula: String(data.opposingDodgeModTotal), origin: { kind, itemId: item.id, field: "opposingDodgeMod" } });
            }
            for (const [field, rows] of Object.entries(opposing)) {
                const formula = String(data[field] ?? "").trim();
                if (!formula) continue;
                const self = kind === "skill" && item.id === parent.id;
                if (!self && !source && /@item\.self\b/.test(formula)) {
                    diagnostics.push({ code: "missing-formula-key", error: true, itemId: item.id,
                        message: `「${item.name ?? item.id}」の修正式には識別キーが必要です。` });
                    continue;
                }
                effective[rows].push({ source, label: item.name ?? item.id,
                    formula: self ? formula : formula.replace(/@item\.self\b/g, () => `@item.${source}`),
                    origin: { kind, itemId: item.id, field },
                    ...(field === "targetDefenceBonus" ? { vehicleOnly: data.targetDefenceVehicleOnly === true } : {}) });
            }
        }
    }
    // source is attribution, never ownership. Even identical manual rows are preserved.
    for (const rows of ["checkBonuses", "damageBonuses", "guardBonuses", "damageReductions"]) {
        effective[rows] = [...(local[rows] ?? []).map((row, index) => ({ ...copy(row),
            origin: { kind: "usage", field: rows, index } })), ...contributions[rows]];
    }
    // 修正の式に書いた上書き(@override.…)が読めないときは、黙って無視せず、理由を出して判定を止める
    const own = ["checkBonusSelf", "damageBonusSelf", "guardBonusSelf"].map(field => ({ formula: local[field],
        targetCondition: field === "damageBonusSelf" ? local.damageBonusSelfCondition : null }));
    const rows = ["checkBonuses", "damageBonuses", "guardBonuses", "damageReductions", ...Object.values(opposing)].flatMap(key => effective[key]);
    for (const row of [...own, ...rows]) for (const problem of overrideProblems(row))
        diagnostics.push({ code: "formula-override", error: true, itemId: row.origin?.itemId ?? "",
            message: `「${row.label || "この用途"}」の修正の式: ${problem}` });
    for (const key of permissions) effective[key] = local[key] === true || settings.some(s => s.data[key] === true);
    // リアクションの効果は技能だけが持つ(用途には無い)
    for (const key of ["reactionFailsCheck", "reactionMultiTarget"]) effective[key] = settings.some(s => s.data[key] === true);
    // 対決不可へのリアクションは許可: 用途か、参加した技能のどれかが持っていれば有効
    effective.ignoresUnopposable = local.ignoresUnopposable === true || settings.some(s => s.data.ignoresUnopposable === true);
    // 自身に適用できない: 対象の制限なので、タイプによらず用途か参加した技能のどれかが持っていれば有効
    effective.cannotTargetSelf = local.cannotTargetSelf === true || skills.some(item => item.system?.cannotTargetSelf === true);
    // シーンにいないキャラクターも対象に選べる: 技能だけが持つ設定。参加した技能のどれかが持っていれば有効
    const absent = skills.filter(item => item.system?.targetAbsent === true);
    effective.targetAbsent = absent.length > 0;
    // その一覧から選べる人数の上限(式)。いくつもあれば小さいほう
    const limits = absent.map(item => String(item.system.targetAbsentMax ?? "").trim()).filter(Boolean);
    effective.targetAbsentMax = limits.length > 1 ? `min(${limits.join(", ")})` : limits[0] ?? "";
    // カバーできる系統: 参加技能すべてで可の系統だけ(技能の初期値は3系統とも可)
    effective.coverCategories = Object.fromEntries(COVER_CATEGORIES.map(key =>
        [key, skills.every(item => item.system?.coverCategories?.[key] !== false)]));
    // NPC取得: 行動はタイプで使う側が選ぶ。技能・組み合わせの用途では、取得先を
    // 参加したトループ取得技能から導く(取得類型・取得するアクター・召喚数)。アウトフィットは用途が持つ。
    // acquireSourceId=レベルを写す技能
    if (local.type === "npcAcquire" && !OUTFIT_ITEM_TYPES.has(parent.type)) {
        const acquirers = npcAcquireProviders(skills);
        if (acquirers.length === 1) {
            const [acquirer] = acquirers;
            const own = acquirer.system.npcAcquisition ?? {};
            const mode = SKILL_ACQUIRE_MODES.includes(own.mode) ? own.mode : "troop";
            Object.assign(effective, { executionForm: "check", acquireMode: mode, acquireItemRefs: [],
                acquireActorRef: mode === "bunshin" ? { uuid: "", name: "" } : copy(own.actorRef ?? { uuid: "", name: "" }),
                acquireCount: mode === "bunshin" ? acquireCountOf(acquirer) : 1, acquireSourceId: acquirer.id });
        } else {
            diagnostics.push({ code: "npc-acquire-source", error: true, message: acquirers.length
                ? "トループ取得技能が2つ以上参加しているため、取得先が決まりません。"
                : "トループ取得技能が参加していないため、取得先が決まりません。" });
        }
    }
    // All supplied requirements must be met. This flag is a requirement, not a permission.
    effective.requiresVehicle = local.requiresVehicle === true || settings.some(s => s.data.requiresVehicle === true);
    const types = [local.damageType, ...(local.damageTypeOptions ?? []), ...settings.map(s => s.data.damageType)].filter(t => ["S", "P", "I", "X"].includes(t));
    effective.damageTypeOptions = [...new Set(types)];
    effective.damageType = local.damageType || effective.damageTypeOptions[0] || "";
    return { local, effective, contributions, diagnostics };
}

/** Compatibility name: no mutation and no persistence. */
export function syncUsageSkills(usage, parent, getItem) {
    return resolveUsageSettings(usage, parent, getItem).effective;
}

/** Explicit decisions, separate from diagnosis. Store the complete original for restoration. */
export function migrateUsageSettings(usage, decisions) {
    if (!diagnoseUsageSettings(usage).needsReview) throw new Error("この用途は移行済みです。");
    const result = copy(usage);
    for (const key of USAGE_SKILL_FIELDS) {
        const choice = decisions[key];
        if (!choice || !["keep", "replace"].includes(choice.action)) throw new Error(`未確認の設定: ${key}`);
        if (choice.action === "replace") result[key] = copy(choice.value);
    }
    result.settingsVersion = USAGE_SETTINGS_VERSION;
    result.settingsBackup = copy(usage);
    delete result.skillSettingsSync;
    return result;
}

export function restoreUsageSettings(usage) {
    if (!usage.settingsBackup) throw new Error("移行前のバックアップがありません。");
    return copy(usage.settingsBackup);
}
