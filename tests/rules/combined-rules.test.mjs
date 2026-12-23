/** 技能の「組み合わせた1回に働く効果」の欄(system.combinedRules)。持続する効果(AE)としては持たない。 */
import { describe, it, expect } from "vitest";
import { combinedRuleBuffs, combinedRuleFields, combinedRuleLabel, reduceCombinedRule } from "../../scripts/rules/combined-rules.mjs";
import { collectActorEffectBuffs, actorCardValueOverride, gatherIgnoredCheckMods, ignoredCheckModNote, gatherDamageTagMods, gatherUsesFreeKeys } from "../../scripts/data/item/helpers.mjs";
import { damageRollHandling } from "../../scripts/rules/damage-handling.mjs";
import { confrontationWithEffects } from "../../scripts/rules/reaction-qualification.mjs";
import { resolveConsumeRowsForActor } from "../../scripts/flow/usage-consumption.mjs";
import { usageRangeBonusesOf } from "../../scripts/rules/usage-range.mjs";
import { buildFormulaData, evaluateBonusRows } from "../../scripts/rules/tnx-formula.mjs";

const F = "tokyo-nova-axleration";
const ALL = { physical: true, mental: true, social: true };
const skill = (key, rules, more = {}) => ({ id: key, name: key, type: "styleSkill", effects: [], system: { identificationKey: key, combinedRules: rules }, ...more });
const actorOf = (...items) => { const a = { id: "A", uuid: "Actor.A", type: "cast", system: {}, effects: [], items }; items.get = id => items.find(i => i.id === id); return a; };
const buffs = (...items) => collectActorEffectBuffs(actorOf(...items));

describe("組み合わせた1回に働く効果", () => {
    it("組み合わせた攻撃だけ、軽減できない(霞斬り＝肉体ダメージは［ダメージ軽減技能］で軽減できない)", () => {
        const b = buffs(skill("mist_slash", [{ _id: "r", kind: "noReductionSkill", categories: { physical: true, mental: false, social: false } }]));
        const at = (skillKeys, attackCategory) => damageRollHandling(b, attackCategory, { skillKeys, attackCategory }).noReductionSkill;
        expect(at(["mist_slash"], "physical")).toEqual({ by: "mist_slash" });
        expect(at(["mist_slash"], "mental")).toBeNull();
        expect(at([], "physical")).toBeNull();
    });
    it("軽減も減少もできない(覚醒者)・制御判定に自動的に失敗する(乱気)", () => {
        const b = buffs(skill("super_mind", [{ kind: "noReduction", categories: { ...ALL, physical: false, social: false } }]), skill("chaotic_qi", [{ kind: "controlFail", categories: ALL }]));
        const h = damageRollHandling(b, "mental", { skillKeys: ["super_mind", "chaotic_qi"], attackCategory: "mental" });
        expect(h.noReduction).toEqual({ by: "super_mind" });
        expect(h.controlFail).toEqual({ by: "chaotic_qi" });
        expect(damageRollHandling(b, "mental", { skillKeys: [], attackCategory: "mental" }).controlFail).toBeNull();
    });
    it("条件を足せる(幻想の爪「アヤカシの対象には適用されない」)", () => {
        const b = buffs(skill("claws", [{ kind: "noReductionSkill", categories: ALL, condition: "target.style.ayakashi==0" }]));
        const at = styles => damageRollHandling(b, "physical", { skillKeys: ["claws"], attackCategory: "physical", target: { styles } }).noReductionSkill;
        expect(at(["kabuki"])).not.toBeNull();
        expect(at(["ayakashi"])).toBeNull();
    });
    it("リアクションに組み合わせられない技能(プレッシャー)", () => {
        const row = { value: "skillName", name: "evasion" };
        const b = buffs(skill("pressure", [{ kind: "forbidReaction", skill: "perception" }]));
        expect(confrontationWithEffects([row], b, { skillKeys: ["pressure"] })).toEqual([row, { value: "forbidSkill", name: "perception" }]);
        expect(confrontationWithEffects([row], b, { skillKeys: [] })).toEqual([row]);
    });
    it("組み合わせた技能の使用回数を消費しない(霞斬りⅡ)", () => {
        const b = buffs(skill("mist_slash_2", [{ kind: "freeUses", skill: "mist_slash" }]));
        expect([...gatherUsesFreeKeys(b, { skillKeys: ["mist_slash", "mist_slash_2"] })]).toEqual(["mist_slash"]);
        expect([...gatherUsesFreeKeys(b, { skillKeys: ["mist_slash"] })]).toEqual([]);
    });
    it("組み合わせた技能の【AR】を消費しない(パーソナルバリアⅡ)。条件を足せる(奈落堕ちⅡ＝対象がバッドステータスを受けている場合)", () => {
        const base = { id: "pb", name: "パーソナルバリア", type: "styleSkill", effects: [], system: { identificationKey: "pb" } };
        const ar = { type: "actionRank", itemId: "", resource: "uses", amount: 1 };
        const gain = { ...ar, amount: -1 };
        const rows = (rules, context, more = []) => resolveConsumeRowsForActor(Object.assign(actorOf(base, skill("pb2", rules), ...more), { system: { actionRank: { value: 0 } } }),
            base, [ar, gain], { checkContext: context }).filter(r => r.consumeType === "actionRank" || r.kind === "ar" || r.type === "actionRank").length;
        const free = [{ kind: "freeAr" }];
        expect(rows(free, { skillKeys: ["pb"] })).toBe(2);
        expect(rows(free, { skillKeys: ["pb", "pb2"] })).toBe(1);
        const ifBs = [{ kind: "freeAr", condition: "target.bs>=1" }];
        expect(rows(ifBs, { skillKeys: ["pb", "pb2"], targets: [{ bs: 0 }] })).toBe(2);
        expect(rows(ifBs, { skillKeys: ["pb", "pb2"], targets: [{ bs: 1 }] })).toBe(1);
    });
    it("使用回数を消費しない技能の用途でも、【AR】の行は残す(霞斬りⅡ)", () => {
        const base = { id: "k", name: "霞斬り", type: "styleSkill", effects: [], system: { identificationKey: "mist_slash", uses: {} } };
        const actor = Object.assign(actorOf(base, skill("mist_slash_2", [{ kind: "freeUses", skill: "mist_slash" }])), { system: { actionRank: { value: 1 } } });
        const rows = resolveConsumeRowsForActor(actor, base, [{ type: "actionRank", itemId: "", resource: "uses", amount: 1 }], { checkContext: { skillKeys: ["mist_slash", "mist_slash_2"] } });
        expect(rows).toHaveLength(1);
    });
    it("組み合わせた判定を「対決：不可」にする(オープンドア。バックドア＝電子妨害を受けている対象だけ)", () => {
        const row = { value: "skillName", name: "evasion" };
        const b = buffs(skill("backdoor", [{ kind: "unopposable", condition: "target.bs.interference>=1" }]));
        const at = s => confrontationWithEffects([row], b, { skillKeys: ["backdoor"], targets: [{ bs: 1, actor: { statuses: new Set(s) } }] });
        expect(at(["interference"])).toEqual([row, { value: "cannot" }]);
        expect(at(["panic"])).toEqual([row]);
    });
    it("与える状態の置き換え。その技能を持つ人の神業にも働く(洗脳＝《神の御言葉》・憑依＝神業すべて)", () => {
        const b = buffs(skill("brainwash", [{ kind: "status", mode: "replace", from: "stupor", to: "dominated", miracle: "gospel" }]));
        const hit = { replace: { stupor: "dominated" }, add: {} };
        expect(gatherDamageTagMods(b, { skillKeys: ["brainwash"] })).toEqual(hit);
        expect(gatherDamageTagMods(b, { skillKeys: ["gospel"], checkKind: "miracle" })).toEqual(hit);
        expect(gatherDamageTagMods(b, { skillKeys: ["melee"] })).toBeNull();
        const p = buffs(skill("possession", [{ kind: "status", mode: "add", from: "erased", to: "dominated", miracle: "*" }]));
        expect(gatherDamageTagMods(p, { skillKeys: ["other"], checkKind: "miracle" })).toEqual({ replace: {}, add: { erased: ["dominated"] } });
        expect(gatherDamageTagMods(p, { skillKeys: ["other"] })).toBeNull();
    });
    it("物理攻撃の射程を1段階延ばす(念動手＝最大で遠)", () => {
        const b = buffs(skill("invisible_hand", [{ kind: "range", range: "long", categories: { physical: true, mental: false, social: false } }]));
        expect(usageRangeBonusesOf(b, { skillKeys: ["invisible_hand"], attackCategory: "physical" })).toHaveLength(1);
        expect(usageRangeBonusesOf(b, { skillKeys: [], attackCategory: "physical" })).toHaveLength(0);
    });
    it("判定の修正を受けない・カードの数字・カバーのダメージの行", () => {
        const keys = rule => combinedRuleBuffs(skill("k", [rule])).flatMap(e => e.changes.map(c => `${c.key} ${c.value}`));
        expect(keys({ kind: "ignoreBs" })).toEqual(["system.ignore.bs[combined.k==1] 1"]);
        expect(keys({ kind: "ignoreStyleSkill" })).toEqual(["system.ignore.check.styleSkill[combined.k==1] 1"]);
        expect(keys({ kind: "ignoreRecovering" })).toEqual(["system.ignore.recovering[combined.k==1] 1"]);
        expect(keys({ kind: "card", formula: "@abilities.passion.value" })).toEqual(["system.formula.card[combined.k==1;formula.styleSkill==1] @abilities.passion.value"]);
        expect(keys({ kind: "coverTaken", formula: "-(@skill.k.level + 1)" })).toEqual(["system.damage.taken[covering.self==1] -(@skill.k.level + 1)"]);
    });
    it("スタイル技能によるマイナスの修正だけを受けない(岩の拳「達成値を減少させるスタイル技能の効果を無視できる」)", () => {
        const b = buffs(skill("rock_fist", [{ kind: "ignoreStyleSkillMinus" }]));
        const note = (row, skillKeys = ["rock_fist"]) => ignoredCheckModNote(gatherIgnoredCheckMods(b, { skillKeys }), row);
        expect(note({ value: -4, styleSkill: true })).toContain("rock_fist");
        expect(note({ value: 4, styleSkill: true })).toBe("");
        expect(note({ value: -4, styleSkill: false })).toBe("");
        expect(note({ value: -4, styleSkill: true }, [])).toBe("");
    });
    it("判定に使用したカードの数字を変える(ブルズアイ＝エース)。組み合わせた判定だけに働く", () => {
        const a = actorOf(skill("bullseye", [{ kind: "cardValue", cardValue: "A" }]));
        expect(actorCardValueOverride(a, { skillKeys: ["bullseye"] })).toBe(1);
        expect(actorCardValueOverride(a, { skillKeys: ["ranged"] })).toBeNull();
        expect(combinedRuleLabel({ kind: "cardValue", cardValue: "A" })).toBe("判定に使用したカードの数字をAに変更する");
    });
    it("選択項目で選んだアウトフィットの効果(宴の味)。選んでいなければ働かない", () => {
        const rules = [{ kind: "grantItem", choice: "a", categories: { physical: true, mental: false, social: false } }];
        const choices = value => ({ flags: { [F]: { choices: [{ key: "a", kind: "item", value }] } } });
        expect(combinedRuleBuffs(skill("k", rules, choices(["FOOD"])))[0].changes).toEqual([
            { key: "system.grant.withItem.self.onDamage[combined.k==1;attack.category.physical==1]", type: "add", value: "FOOD" }]);
        expect(combinedRuleBuffs(skill("k", rules, choices([])))).toEqual([]);
    });
    it("項目が足りない行・識別キーの無い技能の行は働かない", () => {
        expect(combinedRuleBuffs(skill("k", [{ kind: "freeUses", skill: "" }, { kind: "status", from: "", to: "" }]))).toEqual([]);
        expect(combinedRuleBuffs(skill("", [{ kind: "ignoreBs" }]))).toEqual([]);
    });
    it("種類ごとに要る項目だけを残し、設定から文を作る", () => {
        expect(combinedRuleFields({ kind: "freeUses" })).toEqual(["skill", "condition"]);
        expect(reduceCombinedRule({ _id: "r", kind: "ignoreBs", skill: "x", formula: "1" })).toEqual({ _id: "r", kind: "ignoreBs" });
        expect(combinedRuleLabel({ kind: "forbidReaction", skill: "perception" }, { perception: "知覚" })).toBe("リアクションに〈知覚〉を組み合わせられない");
        expect(combinedRuleLabel({ kind: "noReductionSkill", categories: { physical: true } })).toBe("与える肉体ダメージは［ダメージ軽減技能］で軽減できない");
    });
});

describe("ダメージ修正の欄で、選択項目を読む", () => {
    const choices = (kind, value) => ({ flags: { [F]: { choices: [{ key: "a", kind, value }] } } });
    it("能力値の選択項目は @chosen.<欄>.value(離れ業)", () => {
        const host = skill("stunt", [], choices("ability", ["life"]));
        const actor = { system: { life: { total: 7, value: 7 } }, items: [host] };
        expect(buildFormulaData(actor, null, host).chosen.a.value).toBe(buildFormulaData(actor).abilities.life.value);
    });
    it("対象条件の文の {choice.<欄>} と、攻撃の系統(ハンター・伝説の一族)", async () => {
        const row = (id, key) => ({ formula: "6", origin: { itemId: id }, targetCondition: { kind: "condition", mode: "only", key } });
        const target = { type: "cast", system: {}, effects: [], items: [{ type: "style", system: { identificationKey: "kabuki" } }] };
        const hunter = v => actorOf(skill("hunter", [], choices("style", v)));
        const total = async (actor, r, context = null) => (await evaluateBonusRows([r], actor, null, {}, target, null, { context })).total;
        const h = row("hunter", "target.style.{choice.a}==1");
        expect(await total(hunter(["kabuki"]), h)).toBe(6);
        expect(await total(hunter(["kaze"]), h)).toBe(0);
        expect(await total(hunter([]), h)).toBe(0);
        const legend = actorOf(skill("legend", [], choices("option", ["mental"])));
        const l = row("legend", "attack.category.{choice.a}==1");
        expect(await total(legend, l, { attackCategory: "mental" })).toBe(6);
        expect(await total(legend, l, { attackCategory: "physical" })).toBe(0);
    });
});
