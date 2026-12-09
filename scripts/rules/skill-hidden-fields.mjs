/**
 * @fileoverview 技能シートで、値やフラグの切り替えによって非表示になる項目(2026-12-01)。
 *
 * ユーザー指示(2026-12-01):「値を切り替えたり、フラグを切り替えたりした場合、非表示になる
 * パラメータはリセットされるべき」。シートの更新はすべて、変更後の状態でこの表を評価し、
 * 非表示になった項目を初期値へ戻す(TokyoNovaItemSheet#_withHiddenResets)。
 *
 * **表示条件の正本はテンプレート**(行動=templates/item/parts/skill-actions.hbs・それ以外=
 * templates/item/style-skill-sheet.hbs)。ここはそれと同じ条件を持つ写しなので、テンプレートの
 * {{#if}} を変えたらここも合わせる。
 * 行ごとの配列(タイミング・技能・対決の各行)の中の出し分けは、行の値を変える処理
 * (_onSelectChange)が行ごとに戻す。ここはスカラーと、まとまり単位の項目だけを扱う。
 *
 * value を持たない項目はスキーマの初期値へ戻す(シート側で解決する)。
 */

const PHYSICAL_ONLY = ["damageType", "canStun"];
const DAMAGE_FIELDS = ["attackMethod", ...PHYSICAL_ONLY, "damageBonusCategories", "damageBonusSelf",
    "damageBonusSelfStackable", "damageBonusSelfCondition"];

/** @typedef {Array<{hidden: (s: object, env: object) => boolean, fields: Array<string|{path: string, value: *}>}>} HiddenRules */

/** 行動(一般技能・スタイル技能に共通。templates/item/parts/skill-actions.hbs) @type {HiddenRules} */
const SKILL_ACTION_RULES = [
    // 行動: 攻撃(dealsDamage)。種別・スタンは物理のときだけ。対象条件の詳細は条件の種類しだい
    { hidden: s => !s.dealsDamage, fields: DAMAGE_FIELDS },
    { hidden: s => !!s.dealsDamage && s.attackMethod !== "physical", fields: PHYSICAL_ONLY },
    { hidden: s => !!s.dealsDamage && !["style", "works"].includes(s.damageBonusSelfCondition?.kind ?? "none"),
        fields: ["damageBonusSelfCondition.key"] },
    { hidden: s => !!s.dealsDamage && (s.damageBonusSelfCondition?.kind ?? "none") === "none",
        fields: ["damageBonusSelfCondition.mode"] },
    // 行動: リアクション・カバー・購入(2026-12-08)。オフなら中身を戻す(行動資格は空=リアクションに使えない)
    { hidden: s => !s.reacts, fields: ["actionQualifications", "reactionFailsCheck", "reactionMultiTarget", "ignoresUnopposable",
        "damageReductionCategories", "damageReductionSelf", "damageReductionSelfStackable", "guardBonusSelf", "guardBonusSelfStackable"] },
    { hidden: s => !s.covers, fields: ["coverCategories"] },
    { hidden: s => !s.purchases, fields: ["acquisitionModification"] },
];

/**
 * 一般技能だけが持つ項目(templates/item/general-skill-sheet.hbs)。区分(env.onomasticType)は
 * フィールド優先・識別キーのプレフィックス導出(onomasticTypeOf)の結果をシートから受け取る。
 * @type {HiddenRules}
 */
const GENERAL_SKILL_RULES = [
    // 種別: 初期技能は初期スート、固有名詞技能は区分と区分ごとの欄
    { hidden: s => s.generalSkillCategory !== "initialSkill", fields: ["initialSkill.initialSuit"] },
    { hidden: s => s.generalSkillCategory === "initialSkill", fields: ["onomasticType"] },
    { hidden: (s, env) => s.generalSkillCategory === "initialSkill" || env.onomasticType !== "society", fields: ["societyClass"] },
    { hidden: (s, env) => s.generalSkillCategory === "initialSkill" || env.onomasticType !== "craft", fields: ["craftCategory"] },
    // 初期取得レベルは社会・コネのときだけ(旧 isInitial は互換印なので一緒に戻す)
    { hidden: (s, env) => s.generalSkillCategory === "initialSkill" || !["society", "contact"].includes(env.onomasticType),
        fields: ["onomasticSkill.initialLevels", "onomasticSkill.isInitial"] },
];

/** スタイル技能だけが持つ項目 @type {HiddenRules} */
const STYLE_SKILL_RULES = [
    // 分類: ワークス技能のスイッチは種別が特技のときだけ出し、中身はスイッチがオンのときだけ出す。
    // 組織名の空は、組織名プルダウンの空(—)に合わせて ""(スキーマの初期値も "")
    { hidden: s => s.styleSkillCategory !== "special", fields: ["special.works.value"] },
    { hidden: s => s.styleSkillCategory !== "special" || !s.special?.works?.value,
        fields: [{ path: "special.works.organization", value: "" }, "special.works.isDepartment"] },
    // 分類: 神業の書き換えは「特別なスタイル技能」が神業書き換え技能のときだけ
    { hidden: s => s.unique !== "miracleChange", fields: ["miracleRewrite"] },
    { hidden: s => s.unique === "miracleChange" && s.miracleRewrite?.effect !== "ref", fields: ["miracleRewrite.refUuid"] },
    { hidden: s => s.unique === "miracleChange" && s.miracleRewrite?.effect !== "own", fields: ["miracleRewrite.description"] },
    { hidden: s => s.unique === "miracleChange"
        && !(s.miracleRewrite?.effect === "own" && s.miracleRewrite?.rewriteCondition === true),
        fields: ["miracleRewrite.condition"] },
    // 分類: NPC取得はトループ取得技能のときだけ。取得するアクターはトループ/エニグマ、召喚数は分身のときだけ
    { hidden: s => s.unique !== "troopAcquire", fields: ["npcAcquisition"] },
    { hidden: s => s.unique === "troopAcquire" && s.npcAcquisition?.mode === "bunshin", fields: ["npcAcquisition.actorRef"] },
    { hidden: s => s.unique === "troopAcquire" && s.npcAcquisition?.mode !== "bunshin", fields: ["npcAcquisition.count"] },
    // 記載: 「数字」「その他」を選んだときだけ出る入力
    { hidden: s => s.maxLevel !== "number", fields: ["maxLevelNumber"] },
    { hidden: s => s.maxLevel !== "other", fields: ["maxLevelOther"] },
    { hidden: s => s.target !== "other", fields: ["targetOther"] },
    { hidden: s => s.range !== "other", fields: ["rangeOther"] },
    { hidden: s => s.targetValue !== "number", fields: ["targetValueNumber"] },
    { hidden: s => s.targetValue !== "other", fields: ["targetValueOther"] },
    // 判定(許可): AR消費は割り込みがオンのときだけ
    { hidden: s => !s.grantsInterrupt, fields: ["interruptConsumesAr"] },
    // 他の技能との関係
    { hidden: s => !s.isSubstitute, fields: ["substituteTarget"] },
    { hidden: s => !s.levelRef?.enabled, fields: ["levelRef.key", "levelRef.fromDictionary"] },
    // 取得: 取得数は秘技・奥義のときだけ。武器使用義務は取得アイテムがあるときだけ
    { hidden: s => s.styleSkillCategory !== "secret" && s.styleSkillCategory !== "mystery", fields: ["excludeFromCount"] },
    { hidden: s => !(s.autoAcquireItems?.length > 0), fields: ["weaponUseMandatory"] },
];

function hiddenFields(rules, system, env = {}) {
    const out = new Map();
    for (const rule of rules) {
        if (!rule.hidden(system, env)) continue;
        for (const f of rule.fields) {
            const entry = typeof f === "string" ? { path: f } : f;
            out.set(entry.path, entry);
        }
    }
    // まとまりごと戻す項目(例: miracleRewrite)の中の項目は、まとまりの側で戻るので重ねない
    return [...out.values()].filter(e => ![...out.keys()].some(p => p !== e.path && e.path.startsWith(`${p}.`)));
}

/**
 * 変更後の一般技能の system で、非表示になっている項目を返す(行動＋一般技能固有)。
 * @param {object} system 変更を反映した後の system(素の値)
 * @param {{onomasticType?: string}} [env] 固有名詞技能の区分(onomasticTypeOf の結果)
 * @returns {Array<{path: string, value?: *}>} path は system からの相対パス。value が無い項目はスキーマの初期値へ戻す
 */
export function hiddenGeneralSkillFields(system, env = {}) {
    return hiddenFields([...GENERAL_SKILL_RULES, ...SKILL_ACTION_RULES], system, env);
}

/**
 * 変更後のスタイル技能の system で、非表示になっている項目を返す(行動＋スタイル技能固有)。
 * @param {object} system 変更を反映した後の system(素の値)
 * @returns {Array<{path: string, value?: *}>} path は system からの相対パス。value が無い項目はスキーマの初期値へ戻す
 */
export function hiddenStyleSkillFields(system) {
    return hiddenFields([...STYLE_SKILL_RULES, ...SKILL_ACTION_RULES], system);
}
