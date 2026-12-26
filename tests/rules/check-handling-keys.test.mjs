/** 判定・攻撃の扱いを変える効果のキー(対決不可・リアクションの組み合わせの禁止・制御判定の自動失敗・軽減できないダメージ・状態の置き換え)。 */
import { describe, it, expect } from "vitest";
import { parseEffectTargetKey, checkContextConditionsMet, conditionTextMet, evalEffectConditions, gatherDamageTagMods, resolveItemTotalPath } from "../../scripts/data/item/helpers.mjs";
import { confrontationWithEffects, resolveReactionQualification } from "../../scripts/rules/reaction-qualification.mjs";
import { controlAutoFailSources } from "../../scripts/rules/control-auto-success.mjs";
import { damageRollHandling } from "../../scripts/rules/damage-handling.mjs";
import { deriveTarget, deriveRange } from "../../scripts/rules/usage-parameters.mjs";
import { buildFormulaData } from "../../scripts/rules/tnx-formula.mjs";
import { appearanceCheckParams, addAppearanceTargetMod, appearanceTargetModTotal, appearanceTargetModLabel } from "../../scripts/rules/appearance.mjs";

const effect = (changes, more = {}) => ({ name: "効果", active: true, flags: {}, changes: changes.map(([key, value = "1"]) => ({ key, value, type: "add" })), ...more });
const SKILL_ROW = { value: "skillName", name: "evasion", skillDict: "general", skillGroup: "initialSkill", skillSub: "" };

describe("対決不可・リアクションの組み合わせの禁止", () => {
    it("check.unopposable は、この判定の対決欄に「不可」を足す(ジェノサイドモード)", () => {
        const rows = confrontationWithEffects([SKILL_ROW], [effect([["system.check.unopposable"]])], { skillKeys: ["melee"] });
        expect(rows).toEqual([SKILL_ROW, { value: "cannot" }]);
        // 2度目は足さない(再判定)
        expect(confrontationWithEffects(rows, [effect([["system.check.unopposable"]])], { skillKeys: ["melee"] })).toEqual(rows);
    });
    it("条件に合わなければ足さない。対決の無い判定にも足さない", () => {
        const e = [effect([["system.check.unopposable[combined.backdoor==1]"]])];
        expect(confrontationWithEffects([SKILL_ROW], e, { skillKeys: ["melee"] })).toEqual([SKILL_ROW]);
        expect(confrontationWithEffects([SKILL_ROW], e, { skillKeys: ["backdoor"] })).toHaveLength(2);
        const none = [{ value: "none" }];
        expect(confrontationWithEffects(none, e, { skillKeys: ["backdoor"] })).toBe(none);
    });
    it("対決欄の「組み合わせ不可の技能」は、その技能を組み合わせたリアクションを止める(〈プレッシャー〉＝〈知覚〉)", () => {
        const rows = [SKILL_ROW, { value: "forbidSkill", name: "perception" }];
        const suits = { spade: true, heart: true, diamond: true, club: true };
        const skill = (id, key, name, extra = {}) => ({ id, name, type: "generalSkill", system: { identificationKey: key, level: 1, suits, ...extra } });
        const evasion = skill("a", "evasion", "回避", { isAction: true });
        const perception = skill("b", "perception", "知覚");
        const q = (participants) => resolveReactionQualification({ base: evasion, participants, usage: { type: "reaction" }, mode: "reaction", rows });
        expect(q([])).toEqual({ ok: true, reason: null });
        expect(q([perception])).toEqual({ ok: false, reason: "この判定へのリアクションには〈知覚〉を組み合わせられません。" });
    });
});

describe("制御判定の自動失敗", () => {
    it("controlCheck.autoFail.<能力値> の出どころを返す(クロックアッパー)", () => {
        const e = [effect([["system.controlCheck.autoFail.life"], ["system.controlCheck.autoFail.reason[control.fromDamage==1]"]], { name: "クロックアッパー" })];
        expect(controlAutoFailSources(e, "life", {})).toEqual([{ name: "クロックアッパー" }]);
        expect(controlAutoFailSources(e, "passion", {})).toEqual([]);
        expect(controlAutoFailSources(e, "reason", { controlFromDamage: false })).toEqual([]);
        expect(controlAutoFailSources(e, "reason", { controlFromDamage: true })).toHaveLength(1);
    });
});

describe("与えるダメージの扱い", () => {
    it("damage.dealtNoReduction は、軽減も減少もできないダメージにする(覚醒者)", () => {
        const e = [effect([["system.damage.dealtNoReduction[combined.super_mind==1]"]], { bearer: { documentName: "Item", name: "覚醒者" } })];
        expect(damageRollHandling(e, "mental", { skillKeys: ["super_mind"] }).noReduction).toEqual({ by: "覚醒者" });
        expect(damageRollHandling(e, "mental", { skillKeys: [] }).noReduction).toBeNull();
    });
    it("damage.dealtReplaceTag・dealtAddTag は、攻撃する側の効果からこの攻撃の文脈で読む(洗脳・憑依)", () => {
        expect(parseEffectTargetKey("system.damage.dealtReplaceTag.stupor")).toMatchObject({ scope: "damageTag", mode: "replace", tag: "stupor" });
        expect(parseEffectTargetKey("system.damage.dealtAddTag.erased")).toMatchObject({ scope: "damageTag", mode: "add", tag: "erased" });
        // 受ける側のキーは無い
        expect(parseEffectTargetKey("damage.replaceTag.stupor")?.scope).not.toBe("damageTag");
        const e = [effect([["system.damage.dealtReplaceTag.stupor[combined.brainwash==1]", "dominated"], ["system.damage.dealtAddTag.erased", "dominated"]])];
        expect(gatherDamageTagMods(e, { skillKeys: ["brainwash"] })).toEqual({ replace: { stupor: "dominated" }, add: { erased: ["dominated"] } });
        expect(gatherDamageTagMods(e, { skillKeys: [] })).toEqual({ replace: {}, add: { erased: ["dominated"] } });
        expect(gatherDamageTagMods([], {})).toBeNull();
    });
    it("damage.dealtReplaceTagOption は、変えるかどうかを選べる置き換えとして、出どころごとにまとめる(不殺・急所外し)", () => {
        const e = [effect([["system.damage.dealtReplaceTagOption.dead", "faint"], ["system.damage.dealtReplaceTagOption.coma", "faint"]])];
        expect(gatherDamageTagMods(e, {})).toEqual({ replace: {}, add: {}, options: [{ by: expect.any(String), replace: { dead: "faint", coma: "faint" } }] });
    });
});

describe("条件 target.bs.<種類>", () => {
    it("対象がそのバッドステータスを受けているときだけ当てはまる(バックドア＝電子妨害)", () => {
        const facts = (statuses) => ({ bs: statuses.length, actor: { statuses: new Set(statuses) } });
        const key = "system.check.unopposable[target.bs.interference>=1]";
        expect(checkContextConditionsMet(key, {}, { target: facts(["interference"]) })).toBe(true);
        expect(checkContextConditionsMet(key, {}, { target: facts(["panic"]) })).toBe(false);
    });
});

describe("条件 bs.self.<種類>", () => {
    const actor = (...statuses) => ({ id: "a1", documentName: "Actor", system: { badStatusCount: statuses.length }, statuses: new Set(statuses), items: [], effects: [] });
    const skill = (owner) => ({ id: "s1", type: "styleSkill", actor: owner, parent: owner, system: { identificationKey: "bloodline_divine_demonic" }, effects: [] });

    it("この効果を持つキャラクターが、その状態を受けている(〈血脈⑬：神族（魔性）〉「［抹殺］を受けている間、あなたは〈血脈：神族〉を使用できない」)", () => {
        expect(conditionTextMet("bs.self.erased==1", { bearer: skill(actor("erased", "panic")) }, null)).toBe(true);
        expect(conditionTextMet("bs.self.erased==1", { bearer: skill(actor("panic")) }, null)).toBe(false);
        expect(conditionTextMet("bs.self.erased==0", { bearer: skill(actor()) }, null)).toBe(true);
    });

    it("判定・ダメージのキーにも書ける(灼鬼＝恐慌を受けている場合さらに)", () => {
        const key = "system.damage.dealt[bs.self.panic==1]";
        expect(checkContextConditionsMet(key, { bearer: actor("panic") }, {})).toBe(true);
        expect(checkContextConditionsMet(key, { bearer: actor("fear") }, {})).toBe(false);
    });

    it("能力値・制御値などのキーにも書ける", () => {
        const owner = actor("panic");
        const item = skill(owner);
        item.system.parent = item;
        expect(evalEffectConditions(item.system, parseEffectTargetKey("system.cs.value[bs.self.panic==1]").conditions)).toBe(true);
        expect(evalEffectConditions(item.system, parseEffectTargetKey("system.cs.value[bs.self.fear==1]").conditions)).toBe(false);
    });

    it("「あるものとして扱う」状態を先に読む(assumeFacts)", () => {
        const owner = actor();
        const item = skill(owner);
        owner.items = [item, { id: "x", type: "styleSkill", parent: owner, system: { identificationKey: "other" }, effects: [
            { id: "e", active: true, disabled: false, transfer: true, flags: { "tokyo-nova-axleration": { assumeSkills: "bloodline_divine_demonic", assumeFacts: "bs.self.panic=1" } } }] }];
        expect(checkContextConditionsMet("system.damage.dealt[bs.self.panic==1]", { bearer: item }, {})).toBe(true);
    });
});

describe("ほかの技能の対象・射程を変える", () => {
    it("skill.<識別キー>.target・range・isFixedTarget は実効値へ書く(覚悟の灯Ⅱ＝「対象：単体※」「射程：至近」)", () => {
        expect(resolveItemTotalPath("target", {})).toBe("targetTotal");
        expect(resolveItemTotalPath("range", {})).toBe("rangeTotal");
        expect(resolveItemTotalPath("isFixedTarget", {})).toBe("isFixedTargetTotal");
        const skill = { type: "styleSkill", system: { target: "self", isFixedTarget: false, range: "blank", isFixedRange: false } };
        const changed = { type: "styleSkill", system: { ...skill.system, targetTotal: "single", isFixedTargetTotal: true, rangeTotal: "close" } };
        expect(deriveTarget([skill])).toMatchObject({ target: "self", isFixedTarget: false });
        expect(deriveTarget([changed])).toMatchObject({ target: "single", isFixedTarget: true });
        expect(deriveRange({ type: "check" }, [changed])).toMatchObject({ range: "close" });
    });
});

describe("選択項目で選んだものの値", () => {
    const F = "tokyo-nova-axleration";
    it("技能の選択項目は @chosen.<欄>.level でレベルを読む(パトロン＝組み合わせた〈コネ〉)", () => {
        const contact = { id: "c1", type: "generalSkill", system: { identificationKey: "contact_x", level: 2, levelTotal: 3 } };
        const host = { id: "s", type: "styleSkill", system: { identificationKey: "patron" }, flags: { [F]: { choices: [{ key: "a", kind: "skill", value: ["contact_x"] }] } } };
        expect(buildFormulaData({ system: {}, items: [contact] }, null, host).chosen.a.level).toBe(3);
    });
});

describe("シーンの登場目標値の増減", () => {
    it("処理で足した分を、エリアの目標値にも決めた目標値にも足す。0未満にはならない(結界石)", () => {
        expect(appearanceCheckParams({ area: "white", mod: 3 }).targetValue).toBe(15);
        expect(appearanceCheckParams({ area: "", mode: "fixed", fixedValue: 10, mod: 3 }).targetValue).toBe(13);
        expect(appearanceCheckParams({ area: "", mode: "fixed", fixedValue: 10, mod: -20 }).targetValue).toBe(0);
        // 目標値が決まっていなければ足さない
        expect(appearanceCheckParams({ area: "", mod: 3 }).targetValue).toBeNull();
    });
    it("同じ技能・アイテムの分は重ならず、大きいほうが残る。違うものは足し合わせる", () => {
        const stone = { key: "barrier_stone", name: "結界石", value: 3 }, door = value => ({ key: "inviting_door", name: "誘いの扉", value });
        const mods = [stone, door(-2), stone, door(-4), door(-1)].reduce(addAppearanceTargetMod, []);
        expect(mods).toEqual([stone, door(-4)]);
        expect(appearanceTargetModTotal(mods)).toBe(-1);
        expect(appearanceTargetModTotal(undefined)).toBe(0);
        expect(mods.map(appearanceTargetModLabel)).toEqual(["結界石＋3", "誘いの扉−4"]);
    });
});
