/**
 * @fileoverview スタイル技能の「組み合わせた1回に働く効果」(system.combinedRules)の決まり。
 *
 * 「組み合わせて与える肉体ダメージは［ダメージ軽減技能］で軽減できない」のように、組み合わせたその1回の判定・攻撃だけに
 * 働き、終わればあとに何も残らないものを、持続する効果(ActiveEffect)と分けて技能の欄に持つ。達成値とダメージの増減は
 * 「判定修正」「ダメージ修正」の欄が受け持ち、ここには入れない。
 *
 * 判定・ダメージの処理は、キャラクターの効果を集めるところ(collectActorEffectBuffs)でこの欄も一緒に受け取る。
 * 行はその技能を組み合わせたときだけ合う条件を持つので、組み合わせていない判定には働かない。
 *
 * ここは data/item/helpers.mjs から読まれるので、そちらを読み込まない。
 */
import { SYSTEM_ID } from "../constants.mjs";

const CATEGORY_LABELS = Object.freeze({ physical: "肉体", mental: "精神", social: "社会" });
const CATEGORIES = Object.keys(CATEGORY_LABELS);

/** 画面のプルダウンの選択肢(項目ごと)。 */
export const COMBINED_RULE_OPTIONS = Object.freeze({
    kind: Object.freeze({
        noReductionSkill: "［ダメージ軽減技能］で軽減できない",
        noReduction:      "軽減、減少できない",
        controlFail:      "対象の制御判定が自動的に失敗する",
        status:           "与える状態を変える",
        grantItem:        "ダメージを与えた時、選択したアウトフィットの効果を得る",
        forbidReaction:   "リアクションに組み合わせられない技能",
        unopposable:      "「対決：不可」にする",
        range:            "射程を1段階延ばす",
        ignoreBs:         "バッドステータスによる修正を受けない",
        ignoreStyleSkill: "スタイル技能による修正を受けない",
        ignoreStyleSkillMinus: "スタイル技能によるマイナスの修正を受けない",
        ignoreRecovering: "回復しようとしている状態の影響を受けない",
        cardValue:        "判定に使用したカードの数字を変える",
        card:             "スタイル技能の効果で参照する［カードの数字］を増減する",
        freeUses:         "組み合わせた技能の使用回数を消費しない",
        freeAr:           "組み合わせた技能の【AR】を消費しない",
        coverTaken:       "代わりに受けるダメージを増減する",
    }),
    category: CATEGORY_LABELS,
    range:    Object.freeze({ short: "近", middle: "中", long: "遠", superLong: "超遠" }),
    // 数字だけのキーは並びが変わるので、並べた一覧で持つ
    cardValue: Object.freeze(["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"].map(value => ({ value, label: value }))),
    mode:     Object.freeze({ replace: "代わりに与える", add: "同時に与える" }),
    miracle:  Object.freeze({ "": "働かない", gospel: "《神の御言葉》に働く", "*": "すべての神業に働く" }),
});

/** 種類ごとに要る項目。 */
const RULE_FIELDS = Object.freeze({
    noReductionSkill: ["categories", "condition"],
    noReduction:      ["categories", "condition"],
    controlFail:      ["categories", "condition"],
    status:           ["from", "mode", "to", "miracle", "condition"],
    grantItem:        ["choice", "categories", "condition"],
    forbidReaction:   ["skill", "condition"],
    unopposable:      ["condition"],
    range:            ["range", "categories", "condition"],
    ignoreBs:         ["condition"],
    ignoreStyleSkill: ["condition"],
    ignoreStyleSkillMinus: ["condition"],
    ignoreRecovering: ["condition"],
    cardValue:        ["cardValue", "condition"],
    card:             ["formula", "condition"],
    freeUses:         ["skill", "condition"],
    freeAr:           ["condition"],
    coverTaken:       ["formula", "condition"],
});

/** その種類で画面に出す項目。 */
export const combinedRuleFields = rule => [...(RULE_FIELDS[rule?.kind] ?? [])];

/** その種類に無い項目を落とす(種類を変えたときに、見えない設定を残さない)。 */
export const reduceCombinedRule = rule => Object.fromEntries(["_id", "kind", ...combinedRuleFields(rule)]
    .filter(key => rule[key] !== undefined).map(key => [key, rule[key]]));

const activeCategories = rule => CATEGORIES.filter(k => rule?.categories?.[k] === true);

/**
 * 行の内容の文。
 * @param {object} rule
 * @param {Record<string,string>} [names] 技能・状態のキーから名前
 */
export function combinedRuleLabel(rule, names = {}) {
    const nameOf = key => names[key] || (key ? "不明" : "未選択");
    const damage = `与える${activeCategories(rule).map(k => CATEGORY_LABELS[k]).join("・")}ダメージ`;
    switch (rule?.kind) {
        case "noReductionSkill": return `${damage}は［ダメージ軽減技能］で軽減できない`;
        case "noReduction":      return `${damage}は軽減、減少できない`;
        case "controlFail":      return `${damage}による対象の制御判定は自動的に失敗する`;
        case "status":           return `［${nameOf(rule.from)}］を与える場合、［${nameOf(rule.to)}］を${COMBINED_RULE_OPTIONS.mode[rule.mode] ?? "代わりに与える"}`;
        case "grantItem":        return `${damage}があった時、選択したアウトフィットの効果を得る`;
        case "forbidReaction":   return `リアクションに〈${nameOf(rule.skill)}〉を組み合わせられない`;
        case "range":            return `射程を1段階延ばす（最大で${COMBINED_RULE_OPTIONS.range[rule.range] ?? "遠"}）`;
        case "cardValue":        return `判定に使用したカードの数字を${rule.cardValue || "A"}に変更する`;
        case "card":             return `スタイル技能の効果で参照する［カードの数字］に［${rule.formula ?? ""}］を足す`;
        case "freeUses":         return `組み合わせた〈${nameOf(rule.skill)}〉の使用回数を消費しない`;
        case "coverTaken":       return `代わりに受けるダメージに［${rule.formula ?? ""}］を足す`;
        default:                 return COMBINED_RULE_OPTIONS.kind[rule?.kind] ?? "";
    }
}

/** 選択項目で選んだ値。 */
function chosenValues(item, key) {
    const defs = item?.flags?.[SYSTEM_ID]?.choices;
    const def = Array.isArray(defs) ? defs.find(d => d?.key === key) : null;
    return [].concat(def?.value ?? []).map(v => String(v ?? "").trim()).filter(Boolean);
}

/** 行を、判定・ダメージの処理が読む {キー, 値} にする。項目が足りなければ空。 */
function ruleChanges(rule, item) {
    const extra = String(rule.condition ?? "").trim();
    const with_ = (key, value, ...conditions) => ({ key: `${key}[${[...conditions, extra].filter(Boolean).join(";")}]`, type: "add", value });
    const self = `combined.${item.system.identificationKey}==1`;
    const categories = activeCategories(rule);
    const inCategory = categories.length === CATEGORIES.length ? "" : `attack.category.${categories.join("|")}==1`;
    const damage = (key, value = "1") => (categories.length ? [with_(key, value, self, inCategory)] : []);
    const formula = String(rule.formula ?? "").trim();
    switch (rule.kind) {
        case "noReductionSkill": return damage("system.damage.dealtNoReductionSkill");
        case "noReduction":      return damage("system.damage.dealtNoReduction");
        case "controlFail":      return damage("system.damage.dealtControlFail");
        case "range":            return damage(`system.usageRange.stepUpTo.${rule.range || "long"}`);
        case "grantItem":        return chosenValues(item, rule.choice).flatMap(id => damage("system.grant.withItem.self.onDamage", id));
        case "status": {
            if (!rule.from || !rule.to) return [];
            const key = `system.damage.${rule.mode === "add" ? "dealtAddTag" : "dealtReplaceTag"}.${rule.from}`;
            // 神業は組み合わせではないので、その技能を持つ人の神業として別に見る
            const miracle = { gospel: ["kind.miracle==1", "combined.gospel==1"], "*": ["kind.miracle==1"] }[rule.miracle];
            return [with_(key, rule.to, self), ...(miracle ? [with_(key, rule.to, ...miracle)] : [])];
        }
        case "forbidReaction":   return rule.skill ? [with_(`system.check.reactionForbids.${rule.skill}`, "1", self)] : [];
        case "freeUses":         return rule.skill ? [with_(`system.uses.free.${rule.skill}`, "1", self)] : [];
        case "unopposable":      return [with_("system.check.unopposable", "1", self)];
        case "freeAr":           return [with_("system.uses.free.@ar", "1", self)];
        case "ignoreBs":         return [with_("system.ignore.bs", "1", self)];
        case "ignoreStyleSkill": return [with_("system.ignore.check.styleSkill", "1", self)];
        case "ignoreStyleSkillMinus": return [with_("system.ignore.check.styleSkillMinus", "1", self)];
        case "cardValue":        return [{ ...with_("system.check.cardValue", rule.cardValue || "A", self), type: "override" }];
        case "ignoreRecovering": return [with_("system.ignore.recovering", "1", self)];
        case "card":             return formula ? [with_("system.formula.card", formula, self, "formula.styleSkill==1")] : [];
        // 代わりに受けるダメージを受けるのは判定のあとなので、カバーの判定に組み合わせたことを見る
        case "coverTaken":       return formula ? [with_("system.damage.taken", formula, "covering.self==1")] : [];
        default:                 return [];
    }
}

/**
 * 技能の欄を、効果を集めた結果と同じ形にする(collectActorEffectBuffs が足す)。文書は作らない。
 * @param {Item} item
 * @returns {Array<object>}
 */
export function combinedRuleBuffs(item) {
    const rules = item?.system?.combinedRules;
    if (!Array.isArray(rules) || !rules.length || !item.system.identificationKey) return [];
    return rules.map((rule, index) => ({ rule, id: `combined:${item.system.identificationKey}:${rule._id ?? index}`, changes: ruleChanges(rule, item) }))
        .filter(r => r.changes.length)
        .map(({ id, changes }) => ({ identity: id, instance: `${item.uuid ?? item.id}:${id}`, name: item.name, stackable: false, active: true,
            changes, bearer: item, grantedFrom: "", flags: {}, stackMax: "" }));
}
