/** 「判定修正」「ダメージ修正」の式に書く、その1回の判定・攻撃だけの上書き(@override.…)。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { splitFormulaOverrides } from "../../scripts/rules/formula-override-syntax.mjs";
import { overrideBuffs, overrideLabels, overrideProblems, overrideRowsOf, overrideNotes } from "../../scripts/rules/formula-overrides.mjs";
import { formulaReferenceKeys } from "../../scripts/rules/formula-duplicates.mjs";
import { actorCardValueOverride, bracketAttackGain, effectRowConditionsMet, gatherDamageTagMods, gatherIgnoredCheckMods, ignoredCheckModNote, parseEffectTargetKey } from "../../scripts/data/item/helpers.mjs";
import { damageRollHandling } from "../../scripts/rules/damage-handling.mjs";
import { getEffectiveConditions } from "../../scripts/rules/conditions.mjs";
import { ArithmeticRoll } from "../helpers/arithmetic-roll.mjs";
import { createEffectBonusEvaluator, evaluateBonusRows, evaluateFormula, evaluateFormulaSync, evaluateSelfBonus } from "../../scripts/rules/tnx-formula.mjs";

const SYS = "tokyo-nova-axleration";
beforeEach(() => vi.stubGlobal("Roll", ArithmeticRoll));
afterEach(() => vi.unstubAllGlobals());

const skill = (key, more = {}) => ({ id: key, name: key, type: "styleSkill", effects: [], system: { identificationKey: key, level: 2, levelTotal: 2 }, ...more });
const actorOf = (items = [], { effects = [], system = {} } = {}) => {
    const actor = { id: "A", uuid: "Actor.A", type: "cast", system, effects };
    const list = [...items];
    list.get = id => list.find(i => i.id === id);
    actor.items = list;
    for (const i of list) i.actor = actor;
    return actor;
};
const row = (formula, itemId = "", more = {}) => ({ formula, source: itemId, label: itemId, origin: { kind: "skill", itemId, field: "checkBonusSelf" }, ...more });

describe("式から上書きを取り出す", () => {
    it("足す数と上書きを分ける(幻想の爪)", () => {
        const { formula, overrides } = splitFormulaOverrides("@skill.claws_of_illusion.level * 3 + @override.damage.dealtNoReductionSkill");
        expect(formula).toBe("@skill.claws_of_illusion.level * 3 + 0");
        expect(overrides).toEqual([{ key: "damage.dealtNoReductionSkill", conditions: "", value: null, broken: false,
            text: "@override.damage.dealtNoReductionSkill" }]);
    });
    it("条件と、中に括弧のある値を読む", () => {
        const { formula, overrides } = splitFormulaOverrides("@override.formula.vehicle.speedFactor.value[self.prepared.cat.vehicle>=1](min(@vehicle.speedFactor.value + 1, 9)) + 2");
        expect(formula).toBe("0 + 2");
        expect(overrides[0]).toMatchObject({ key: "formula.vehicle.speedFactor.value", conditions: "self.prepared.cat.vehicle>=1",
            value: "min(@vehicle.speedFactor.value + 1, 9)" });
    });
    it("いくつも書ける。上書きだけの式・軽減の行(正負を反転したもの)からも取り出す", () => {
        const two = splitFormulaOverrides("@override.damage.dealtReplaceTag.mind-break(dominated) + @override.damage.dealtReplaceTag.stupor(dominated)");
        expect(two.formula).toBe("0 + 0");
        expect(two.overrides.map(o => `${o.key}=${o.value}`)).toEqual(["damage.dealtReplaceTag.mind-break=dominated", "damage.dealtReplaceTag.stupor=dominated"]);
        expect(splitFormulaOverrides("-(@override.formula.card(@card + 3) + 2)").formula).toBe("-(0 + 2)");
        expect(splitFormulaOverrides("@skill.x.level + 1")).toEqual({ formula: "@skill.x.level + 1", overrides: [] });
        expect(splitFormulaOverrides(null)).toEqual({ formula: "", overrides: [] });
    });
    it("閉じていない括弧は、読めない上書きにする", () => {
        expect(splitFormulaOverrides("@override.check.cardValue(A").overrides[0].broken).toBe(true);
        expect(splitFormulaOverrides("@override.ignore.bs[self.wet==1").overrides[0].broken).toBe(true);
    });
});

describe("式の計算", () => {
    it("上書きは数としては 0。残りの式はそのまま計算する", async () => {
        const data = { skill: { x: { level: 2 } } };
        expect(await evaluateFormula("@skill.x.level * 3 + @override.damage.dealtNoReductionSkill", data)).toBe(6);
        expect(evaluateFormulaSync("@skill.x.level * 3 + @override.damage.dealtNoReductionSkill", data)).toBe(6);
        expect(await evaluateFormula("@override.ignore.bs", data)).toBe(0);
        expect(evaluateFormulaSync("@override.check.cardValue(A)", data)).toBe(0);
    });
    it("上書きの中の式キーは、同じ式キーの重複に数えない", () => {
        const actor = actorOf();
        expect(formulaReferenceKeys("@card + @override.formula.card(@card + @abilities.passion.value)", { actor }))
            .toEqual(formulaReferenceKeys("@card", { actor }));
    });
});

describe("書き方の間違いは、理由を出す", () => {
    const problems = (formula, more) => overrideProblems(row(formula, "s", more));
    it("読めるものには何も出さない", () => {
        for (const f of ["@override.ignore.bs", "@override.ignore.bs.poison", "@override.ignore.recovering", "@override.ignore.check.styleSkill",
            "@override.ignore.check.styleSkillMinus", "@override.check.cardValue(A)", "@override.check.cardValue(10)", "@override.formula.card(@card + 1)",
            "@override.formula.vehicle.speedFactor.value[self.prepared.cat.vehicle>=1](@vehicle.speedFactor.value + 1)",
            "@override.damage.dealtNoReductionSkill", "@override.damage.dealtNoReduction", "@override.damage.dealtControlFail",
            "@override.damage.dealtReplaceTag.stupor(dominated)", "@override.damage.dealtAddTag.erased(dominated)", "3 + @skill.s.level",
            "@override.damage.dealtApplyAs.mental(physical)", "@override.damage.keepReductionSkill", "@override.check.meleeAsFlesh[weapon.melee==1]",
            "@override.bracket.attack[combined.element_*==1]", "@override.check.vehicleAsWeapon"])
            expect(problems(f), f).toEqual([]);
    });
    it("無いキー・この1回の上書きに使えないキー", () => {
        for (const f of ["@override.noReductionSkill", "@override.check.all(3)", "@override.cs.value(3)", "@override.check.unopposable", "@override.uses.free.melee",
            "@override.bracket.guard", "@override.bracket.range", "@override.bracket.hide"])
            expect(problems(f), f).toEqual([expect.stringContaining("使えません")]);
    });
    it("値が足りない・値の間違い・要らない値", () => {
        expect(problems("@override.check.cardValue")[0]).toContain("（ ）の中に");
        expect(problems("@override.check.cardValue(15)")[0]).toContain("カードの数字");
        expect(problems("@override.formula.card")[0]).toContain("（ ）の中に");
        expect(problems("@override.damage.dealtAddTag.erased(xxx)")[0]).toContain("状態");
        expect(problems("@override.damage.dealtAddTag.xxx(dominated)")[0]).toContain("状態");
        expect(problems("@override.ignore.bs(1)")[0]).toContain("要りません");
        expect(problems("@override.damage.dealtApplyAs.mental(body)")[0]).toContain("系統");
        expect(problems("@override.damage.keepReductionSkill(1)")[0]).toContain("要りません");
        expect(problems("@override.bracket.attack(8)")[0]).toContain("要りません");
    });
    it("ヴィークルを武器にする上書きは、攻撃を始める前に決めるので、条件のある行では使えない", () => {
        expect(problems("@override.check.vehicleAsWeapon(1)")[0]).toContain("要りません");
        expect(problems("@override.check.vehicleAsWeapon[self.wet==1]")[0]).toContain("条件");
        expect(problems("@override.check.vehicleAsWeapon", { targetCondition: { kind: "wet", mode: "exclude", key: "" } })[0]).toContain("対象条件");
        expect(problems("3", { targetCondition: { kind: "wet", mode: "exclude", key: "" } })).toEqual([]);
    });
    it("閉じていない括弧・読めない条件", () => {
        expect(problems("@override.check.cardValue(A")[0]).toContain("括弧");
        expect(problems("@override.ignore.bs[self.wet]")[0]).toContain("条件");
        expect(problems("@override.ignore.bs[foo.bar==1]")[0]).toContain("条件");
    });
    it("対象条件「条件」の除外は、条件が1つのときだけ上書きにも使える", () => {
        const cond = key => ({ targetCondition: { kind: "condition", mode: "exclude", key } });
        expect(problems("@override.damage.dealtNoReduction", cond("target.wet==1"))).toEqual([]);
        expect(problems("@override.damage.dealtNoReduction", cond("target.wet==1;target.bs>=1"))[0]).toContain("対象条件");
        expect(problems("3", cond("target.wet==1;target.bs>=1"))).toEqual([]);
        // キーの [ ] には「または」を書けないので、上書きのある行では読めない
        const only = { targetCondition: { kind: "condition", mode: "only", key: "weapon.flesh==1 || weapon.cat.biotech==1" } };
        expect(problems("@override.damage.dealtNoReduction", only)[0]).toContain("対象条件");
        expect(problems("3", only)).toEqual([]);
    });
});

describe("上書きの内容の文", () => {
    const label = formula => overrideLabels(row(formula, "s")).map(l => l.text);
    it("何がどう変わるかを、ルールブックの語で出す", () => {
        expect(label("3 + @override.ignore.bs")).toEqual(["バッドステータスの影響を受けない"]);
        expect(label("@override.ignore.bs.poison")).toEqual(["「邪毒」の影響を受けない"]);
        expect(label("@override.ignore.recovering")).toEqual(["回復しようとしている状態の影響を受けない"]);
        expect(label("@override.ignore.check.styleSkill")).toEqual(["スタイル技能による修正を受けない"]);
        expect(label("@override.ignore.check.styleSkillMinus")).toEqual(["スタイル技能によるマイナスの修正を受けない"]);
        expect(label("@override.ignore.check.bs")).toEqual(["バッドステータスによる修正を受けない"]);
        expect(label("@override.check.cardValue(A)")).toEqual(["判定に使用したカードの数字をAに変更する"]);
        expect(label("@override.formula.card(@card + @abilities.passion.value)")).toEqual(["スタイル技能の効果で参照する［カードの数字］を［@card + @abilities.passion.value］にする"]);
        expect(label("@override.formula.vehicle.speedFactor.value(@vehicle.speedFactor.value + 1)")).toEqual(["スタイル技能の効果で参照するヴィークルのSFを［@vehicle.speedFactor.value + 1］にする"]);
        expect(label("@override.damage.dealtNoReductionSkill")).toEqual(["与えるダメージは［ダメージ軽減技能］で軽減できない"]);
        expect(label("@override.damage.dealtNoReduction")).toEqual(["与えるダメージは軽減、減少できない"]);
        expect(label("@override.damage.dealtControlFail")).toEqual(["与えるダメージによる対象の制御判定は自動的に失敗する"]);
        expect(label("@override.damage.dealtApplyAs.mental(physical)")).toEqual(["与える精神ダメージは、肉体ダメージチャートを参照する"]);
        expect(label("@override.damage.keepReductionSkill")).toEqual(["使用する［ダメージ軽減技能］は無効にされない"]);
        expect(label("@override.check.meleeAsFlesh")).toEqual(["白兵武器を使用した物理攻撃とパリーを、“生身”を使用したものとしても扱う"]);
        expect(label("@override.bracket.attack")).toEqual(["この武器の攻撃力を、括弧内の値にする"]);
        expect(label("@override.check.vehicleAsWeapon")).toEqual(["準備しているヴィークルを武器とした物理攻撃を行なう。白兵武器を使用した攻撃として扱う"]);
        expect(label("@override.damage.dealtReplaceTag.stupor(dominated)")).toEqual(["［昏睡］を与える場合、代わりに［支配］を与える"]);
        expect(label("@override.damage.dealtAddTag.erased(dominated)")).toEqual(["［抹殺］を与える場合、同時に［支配］を与える"]);
        expect(label("@override.damage.dealtReplaceTagOption.dead(faint)")).toEqual(["［完全死亡］を与える場合、［気絶］に変更できる"]);
        expect(label("@override.damage.dealtAsConditionOption.faint(20)")).toEqual(["最終ダメージが20点以上なら、ダメージの代わりに［気絶］を与えることを選べる"]);
    });
    it("条件を添える。読めない上書きは出さない", () => {
        expect(overrideLabels(row("@override.ignore.bs[self.wet==1] + @override.nothing", "s"))).toEqual([{ text: "バッドステータスの影響を受けない", conditions: "self.wet==1" }]);
    });
});

describe("上書きを持つ行だけを、カードに記録する", () => {
    it("上書きの無い行は入れない。要る項目だけを残す", () => {
        const rows = [row("3", "a"), row("@override.ignore.bs", "b", { stackable: true, targetCondition: { kind: "none", mode: "exclude", key: "" } }), null];
        expect(overrideRowsOf(rows)).toEqual([{ formula: "@override.ignore.bs", source: "b", label: "b", origin: { itemId: "b" } }]);
        const wet = { kind: "wet", mode: "exclude", key: "" };
        expect(overrideRowsOf([row("@override.damage.dealtNoReduction", "c", { targetCondition: wet, when: "timing.major==1", categories: { physical: true, mental: false, social: false } })])[0])
            .toMatchObject({ targetCondition: wet, when: "timing.major==1", categories: { physical: true, mental: false, social: false } });
    });
});

describe("この1回の判定に働く", () => {
    it("判定に使用したカードの数字を変える(ブルズアイ)。持続する効果より、この1回の上書きが先", () => {
        const actor = actorOf([skill("bullseye")], { effects: [{ id: "k", name: "ライトマン", active: true, changes: [{ key: "system.check.cardValue", type: "override", value: "K" }], flags: {} }] });
        const overrides = overrideBuffs([row("@override.check.cardValue(A)", "bullseye")], actor);
        expect(actorCardValueOverride(actor, { overrides })).toBe(1);
        expect(actorCardValueOverride(actor, {})).toBe(13);
    });
    it("バッドステータスの影響を受けない(クローズウーンズ)・回復しようとしている状態だけ(獅子心)", () => {
        const bs = (id, kind) => ({ id, disabled: false, active: true, statuses: new Set([kind]), name: kind, changes: [], flags: { [SYS]: { conditionKind: kind } } });
        const actor = actorOf([skill("close_wounds")], { effects: [bs("a", "doped-minor"), bs("b", "doped-major")] });
        const ignored = context => getEffectiveConditions(actor, { context }).filter(c => c.effectIgnored).map(c => c.kind);
        const all = overrideBuffs([row("@override.ignore.bs", "close_wounds")], actor);
        expect(ignored({ overrides: all })).toEqual(["doped-minor", "doped-major"]);
        expect(ignored({})).toEqual([]);
        expect(ignored(null)).toEqual([]);
        const recovering = overrideBuffs([row("@override.ignore.recovering", "close_wounds")], actor);
        expect(ignored({ overrides: recovering, recoveringIds: ["a"] })).toEqual(["doped-minor"]);
    });
    it("スタイル技能による修正を受けない(ウルトラリラックス)・マイナスだけ受けない(岩の拳)", () => {
        const actor = actorOf([skill("s")]);
        const note = (formula, r) => ignoredCheckModNote(gatherIgnoredCheckMods(overrideBuffs([row(formula, "s")], actor), {}), r);
        expect(note("@override.ignore.check.styleSkill", { value: 4, styleSkill: true })).toContain("s");
        expect(note("@override.ignore.check.styleSkillMinus", { value: -4, styleSkill: true })).toContain("s");
        expect(note("@override.ignore.check.styleSkillMinus", { value: 4, styleSkill: true })).toBe("");
    });
    it("スタイル技能の効果で参照する［カードの数字］(ロックンロール)。スタイル技能の行だけに働く", async () => {
        const actor = actorOf([skill("rock"), skill("hit"), { ...skill("gun"), type: "weapon" }], { system: { passion: { total: 5, value: 5 } } });
        const overrides = overrideBuffs([row("@override.formula.card(@card + @abilities.passion.value)", "rock")], actor);
        const total = async (r, context) => (await evaluateBonusRows([r], actor, { cardValue: 7 }, {}, null, null, { context })).total;
        expect(await total(row("@card", "hit"), { overrides })).toBe(12);
        expect(await total(row("@card", "hit"), {})).toBe(7);
        expect(await total(row("@card", "gun"), { overrides })).toBe(7);
        expect((await evaluateSelfBonus("@card", actor, { cardValue: 7 }, null, actor.items.get("hit"), null, { context: { overrides } })).value).toBe(12);
        // スタイル技能が持つ効果の値も、スタイル技能の効果
        const evaluate = context => createEffectBonusEvaluator(actor, { result: { cardValue: 7 }, context })("@card", { bearer: actor.items.get("hit") });
        expect(evaluate({ overrides })).toBe(12);
        expect(evaluate({})).toBe(7);
    });
    it("いくつもの技能が同じ値を増やすときは、増やす分を足し合わせる", async () => {
        const actor = actorOf([skill("a"), skill("b"), skill("hit")]);
        const overrides = overrideBuffs([row("@override.formula.card(@card + 2)", "a"), row("@override.formula.card(@card + 3)", "b")], actor);
        expect((await evaluateBonusRows([row("@card", "hit")], actor, { cardValue: 7 }, {}, null, null, { context: { overrides } })).total).toBe(12);
    });
    it("条件に合うときだけ働く(スピードファイト＝ヴィークルを操縦しているとき)", async () => {
        const car = { id: "car", name: "車", type: "vehicle", effects: [], system: { identificationKey: "car", isPrepared: true, majorCategory: "vehicle", speedFactor: { value: 3, total: 3 } } };
        const total = async (items) => {
            const actor = actorOf([skill("speed"), skill("hit"), ...items]);
            const overrides = overrideBuffs([row("@override.formula.vehicle.speedFactor.value[self.prepared.cat.vehicle>=1](@vehicle.speedFactor.value + 1)", "speed")], actor);
            return (await evaluateBonusRows([row("@vehicle.speedFactor.value", "hit")], actor, null, {}, null, null, { context: { overrides } })).total;
        };
        expect(await total([car])).toBe(4);
        expect(await total([])).toBe(0);
    });
});

describe("この1回の攻撃に働く", () => {
    const handling = (rows, category, context = {}) => {
        const actor = actorOf([skill("claws")]);
        return damageRollHandling(overrideBuffs(rows, actor), category, { attackCategory: category, ...context });
    };
    it("［ダメージ軽減技能］で軽減できない・軽減、減少できない・制御判定は自動的に失敗する", () => {
        expect(handling([row("@override.damage.dealtNoReductionSkill", "claws")], "physical").noReductionSkill).toEqual({ by: "claws" });
        expect(handling([row("@override.damage.dealtNoReduction", "claws")], "mental").noReduction).toEqual({ by: "claws" });
        expect(handling([row("@override.damage.dealtControlFail", "claws")], "mental").controlFail).toEqual({ by: "claws" });
        expect(handling([row("3", "claws")], "physical").noReductionSkill).toBeNull();
    });
    it("ダメージ算出後に参照するチャートを変える(〈精神爆破〉「組み合わせて与える精神攻撃では…肉体ダメージチャートを参照する」)", () => {
        const rows = [row("@override.damage.dealtApplyAs.mental(physical)", "claws")];
        expect(handling(rows, "mental").applyAs).toEqual({ category: "physical", by: "claws" });
        expect(handling(rows, "social").applyAs).toBeNull();
    });
    it("行の対象条件(幻想の爪「アヤカシの対象には適用されない」)は、上書きにも働く", () => {
        const rows = [row("@skill.claws.level * 3 + @override.damage.dealtNoReductionSkill", "claws", { targetCondition: { kind: "style", mode: "exclude", key: "ayakashi" } })];
        const at = styles => handling(rows, "physical", { target: { styles } }).noReductionSkill;
        expect(at(["kabuki"])).toEqual({ by: "claws" });
        expect(at(["ayakashi"])).toBeNull();
    });
    it("行の対象条件「条件」・行の条件も、上書きにも働く", () => {
        const only = [row("@override.damage.dealtNoReduction", "claws", { targetCondition: { kind: "condition", mode: "only", key: "target.wet==1" } })];
        const not = [row("@override.damage.dealtNoReduction", "claws", { targetCondition: { kind: "condition", mode: "exclude", key: "target.wet==1" } })];
        const at = (rows, isWet) => handling(rows, "physical", { target: { isWet } }).noReduction;
        expect([at(only, true), at(only, false), at(not, true), at(not, false)].map(Boolean)).toEqual([true, false, false, true]);
        const when = [row("@override.damage.dealtNoReduction", "claws", { when: "attack.single==1" })];
        expect(handling(when, "physical", { attackTarget: "single" }).noReduction).toEqual({ by: "claws" });
        expect(handling(when, "physical", { attackTarget: "area" }).noReduction).toBeNull();
    });
    it("行の適用系統(覚醒者＝精神ダメージだけ)", () => {
        const rows = [row("@override.damage.dealtNoReduction", "claws", { categories: { physical: false, mental: true, social: false } })];
        expect(handling(rows, "mental").noReduction).toEqual({ by: "claws" });
        expect(handling(rows, "physical").noReduction).toBeNull();
    });
    it("与える状態の置き換え・追加(洗脳・憑依)", () => {
        const actor = actorOf([skill("brainwash"), skill("possession")]);
        const replace = overrideBuffs([row("@override.damage.dealtReplaceTag.mind-break(dominated) + @override.damage.dealtReplaceTag.stupor(dominated)", "brainwash")], actor);
        expect(gatherDamageTagMods(replace, {})).toEqual({ replace: { "mind-break": "dominated", stupor: "dominated" }, add: {} });
        const add = overrideBuffs([row("@override.damage.dealtAddTag.erased(dominated)", "possession")], actor);
        expect(gatherDamageTagMods(add, {})).toEqual({ replace: {}, add: { erased: ["dominated"] } });
        const option = overrideBuffs([row("@skill.possession.level + 2 + @override.damage.dealtReplaceTagOption.dead(faint) + @override.damage.dealtReplaceTagOption.coma(faint)", "possession")], actor);
        expect(gatherDamageTagMods(option, {})).toEqual({ replace: {}, add: {}, options: [{ by: "possession", replace: { dead: "faint", coma: "faint" } }] });
    });
    it("読めない上書き・上書きに使えない対象条件の行は働かない", () => {
        const actor = actorOf([skill("s")]);
        expect(overrideBuffs([row("@override.check.all(3) + @override.nothing", "s"), row("2", "s"), null], actor)).toEqual([]);
        expect(overrideBuffs([row("@override.damage.dealtNoReduction", "s", { targetCondition: { kind: "condition", mode: "exclude", key: "target.wet==1;target.bs>=1" } })], actor)).toEqual([]);
        expect(overrideBuffs(null, actor)).toEqual([]);
    });
    it("名前は、行を出した技能・武器。無ければ用途", () => {
        const actor = actorOf([skill("s", { name: "幻想の爪" })]);
        expect(overrideBuffs([{ formula: "@override.ignore.bs", source: "s", origin: { itemId: "s" } }], actor)[0].name).toBe("幻想の爪");
        expect(overrideBuffs([{ formula: "@override.ignore.bs" }], actor)[0].name).toBe("用途");
    });
});

describe("この1回の攻撃だけ、武器の攻撃力を括弧内の値にする", () => {
    // 元力剣「攻：S+5（8）」「〈元力〉を組み合わせて攻撃する場合、「攻」をカッコ内に変更する」
    const sword = (id = "sword", more = {}) => ({ id, name: "元力剣", type: "weapon", effects: [], system: { identificationKey: "elemental_sword", isMeleeWeapon: true, isRangedWeapon: false,
        attack: { value: 5, total: 5, damageType: "S" }, brackets: [{ param: "attack", value: 8 }], bracketOn: {}, ...more } });
    const attacker = (...weapons) => actorOf([...weapons, skill("shield_bash")], { system: { weaponRefs: { attackItemId: weapons[0]?.id ?? "" } } });
    const FORMULA = "@override.bracket.attack[combined.element_*==1]";
    const contextOf = (actor, rows, more = {}) => ({ weaponIds: ["sword"], skillKeys: ["melee", "element_fire"], overrides: overrideBuffs(rows, actor), ...more });
    const gain = (actor, context, id = "sword") => bracketAttackGain(actor.items.get(id), context);

    it("条件に合う攻撃なら、括弧内の値との差だけ変わる", () => {
        const actor = attacker(sword());
        expect(gain(actor, contextOf(actor, [row(FORMULA, "sword")]))).toBe(3);
        expect(gain(actor, contextOf(actor, [row(FORMULA, "sword")], { skillKeys: ["melee"] }))).toBe(0);
        expect(gain(actor, contextOf(actor, []))).toBe(0);
        expect(gain(actor, null)).toBe(0);
        expect(bracketAttackGain(null, contextOf(actor, [row(FORMULA, "sword")]))).toBe(0);
    });
    it("もう括弧内の値になっている武器・括弧内の値の無い武器は変わらない", () => {
        const on = attacker(sword("sword", { attack: { value: 5, total: 8, damageType: "S" }, bracketOn: { attack: true } }));
        expect(gain(on, contextOf(on, [row(FORMULA, "sword")]))).toBe(0);
        const none = attacker(sword("sword", { brackets: [] }));
        expect(gain(none, contextOf(none, [row(FORMULA, "sword")]))).toBe(0);
    });
    it("上書きを書いた武器だけに働く(2本で攻撃しても、もう1本は変わらない)。同じ武器に2行あっても1回だけ", () => {
        const actor = attacker(sword(), sword("other"));
        const context = contextOf(actor, [row(FORMULA, "sword"), row("@override.bracket.attack", "sword")], { weaponIds: ["sword", "other"] });
        expect([gain(actor, context), gain(actor, context, "other")]).toEqual([3, 0]);
    });
    it("武器の攻撃力を読む式も、変わったあとの値で計算する(〈盾打ち〉「攻撃力を「P＋使用した武器の受け値」とする」)", async () => {
        const actor = attacker(sword("sword", { guardValue: { mode: "value", value: 1, total: 1 } }));
        const total = async context => (await evaluateBonusRows([row("@weapon.guard.value - @weapon.attack.value", "shield_bash")], actor, null, null, null, null, { context })).total;
        expect(await total(contextOf(actor, []))).toBe(-4);
        expect(await total(contextOf(actor, [row(FORMULA, "sword")]))).toBe(-7);
        expect(createEffectBonusEvaluator(actor, { context: contextOf(actor, [row(FORMULA, "sword")]) })("@weapon.attack.value", { bearer: actor.items.get("shield_bash") })).toBe(8);
    });
    it("使った武器の攻撃力の条件も、変わったあとの値で見る(〈重破撃〉「攻撃力が7以上の射撃武器を使用した物理攻撃」)", () => {
        const actor = attacker(sword());
        const met = (rows, text) => effectRowConditionsMet(parseEffectTargetKey(`system.damage.dealt.physical[${text}]`).conditions, { bearer: actor.items.get("shield_bash") }, contextOf(actor, rows));
        expect([met([], "weapon.melee.attack.7==1"), met([row(FORMULA, "sword")], "weapon.melee.attack.7==1")]).toEqual([false, true]);
        expect(met([row(FORMULA, "sword")], "weapon.melee.attack.9==1")).toBe(false);
        // 上書きの条件に、その武器の攻撃力を書いても止まらない(元の値で見る)
        expect(gain(actor, contextOf(actor, [row("@override.bracket.attack[weapon.attack.7==1]", "sword")]))).toBe(0);
        expect(gain(actor, contextOf(actor, [row("@override.bracket.attack[weapon.attack.5==1]", "sword")]))).toBe(3);
    });
});

describe("シートに出す文", () => {
    it("上書きの内容と条件、読めないものの理由を並べる。上書きが無ければ何も出さない", () => {
        expect(overrideNotes({ formula: "2 + @override.ignore.bs + @override.damage.dealtNoReductionSkill[target.style.ayakashi==0]" })).toEqual({
            labels: ["バッドステータスの影響を受けない", "与えるダメージは［ダメージ軽減技能］で軽減できない（条件: target.style.ayakashi==0）"], problems: [] });
        expect(overrideNotes({ formula: "@override.nothing" }).problems).toHaveLength(1);
        expect(overrideNotes({ formula: "2 + @card" })).toBeNull();
        expect(overrideNotes({ formula: "" })).toBeNull();
    });
});
