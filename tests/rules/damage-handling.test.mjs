import { describe, it, expect } from "vitest";
import "../setup.mjs";

// ダメージの扱いを足す(一覧 B-12)
const { parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs");
const {
    damageRollHandling, targetAsCondition, asConditionEffectData, damageTakenOptions, applyTakenOption, asConditionText,
    reductionSkillBlockReason, keepsReductionSkill, rowsReadFumble, damageTakenExpiryIds, cardSwapChoices, damageOverrideTotals, dealtTagOptions, chosenTagMods, lateHandlingPatch,
    gatherConditionChoices, dealtConditionOptions,
} = await import("../../scripts/rules/damage-handling.mjs");
const { applyDamageTagMods } = await import("../../scripts/rules/conditions.mjs");
const { buildCheckFormulaData } = await import("../../scripts/rules/tnx-formula.mjs");

const eff = (name, key, value, bearer = null) => ({ identity: name, name, active: true, stackable: false, bearer,
    changes: [{ key, value: String(value) }] });

describe("キーを読む", () => {
    it("与えるダメージの扱い", () => {
        expect(parseEffectTargetKey("system.damage.dealtApplyAs.social")).toMatchObject({ scope: "damageApplyAs", category: "social" });
        expect(parseEffectTargetKey("system.damage.dealtFinal[weapon.parent==1]")).toMatchObject({ scope: "damageFinal" });
        expect(parseEffectTargetKey("system.damage.dealtNoReductionSkill[weapon.self==1]")).toMatchObject({ scope: "damageNoReductionSkill" });
        expect(parseEffectTargetKey("system.damage.dealtAsCondition.interference")).toMatchObject({ scope: "damageAsCondition", kind: "interference" });
        expect(parseEffectTargetKey("system.damage.dealtAsConditionOption.faint")).toMatchObject({ scope: "damageAsConditionOption", kind: "faint" });
        // 報酬点を得ることは、効果では書けない(1回だけ行う処理で書く。〈営業〉)
        expect(parseEffectTargetKey("system.damage.dealtBounty.social")).toBeNull();
        expect(parseEffectTargetKey("system.damage.dealtApplyAs.mind")).toBeNull();
    });
    it("受けるダメージの扱い(ダメージの適用で選ぶ)", () => {
        expect(parseEffectTargetKey("system.damage.takenAsOption.mental")).toMatchObject({ scope: "damageTakenOption", mode: "category", category: "mental" });
        expect(parseEffectTargetKey("system.damage.takenChartShiftOption.mental")).toMatchObject({ scope: "damageTakenOption", mode: "chartShift", category: "mental" });
    });
});

describe("ダメージのカードを出すときに決まる扱い", () => {
    it("黒死の書: 社会ダメージを肉体ダメージチャートで適用する(系統の合うものだけ)", () => {
        const effects = [eff("黒死の書", "system.damage.dealtApplyAs.social", "physical")];
        expect(damageRollHandling(effects, "social", {}).applyAs).toEqual({ category: "physical", by: "黒死の書" });
        expect(damageRollHandling(effects, "physical", {}).applyAs).toBeNull();
    });
    it("着色弾: 準備した武器による攻撃のダメージを0に変更する(条件 weapon.parent)", () => {
        const bearer = { id: "ammo", system: { parentItemId: "gun" } };
        const effects = [eff("着色弾", "system.damage.dealtFinal[weapon.parent==1]", 0, bearer)];
        expect(damageRollHandling(effects, "physical", { weaponIds: ["gun"] }).finalOverride).toEqual({ value: 0, by: "着色弾" });
        expect(damageRollHandling(effects, "physical", { weaponIds: ["other"] }).finalOverride).toBeNull();
    });
    it("ノベンバーレイン: この武器による攻撃のダメージに［ダメージ軽減技能］を使えない", () => {
        const bearer = { id: "gun", system: {} };
        const effects = [eff("ノベンバーレイン", "system.damage.dealtNoReductionSkill[weapon.self==1]", 1, bearer)];
        expect(damageRollHandling(effects, "physical", { weaponIds: ["gun"] }).noReductionSkill).toEqual({ by: "ノベンバーレイン" });
        expect(damageRollHandling(effects, "physical", { weaponIds: [] }).noReductionSkill).toBeNull();
    });
});

describe("ダメージの代わりに、選んだアイテムの効果を与える(グラスBEE)", () => {
    const bearer = { id: "bee", name: "グラスBEE", system: {} };
    it("この武器による攻撃で、値のアイテム(選んだドラッグ)を指す", () => {
        const effects = [eff("グラスBEE", "system.damage.dealtAsItem[weapon.self==1]", "drug1", bearer)];
        expect(targetAsCondition(effects, { weaponIds: ["bee"] })).toEqual({ item: { id: "drug1" }, by: "グラスBEE" });
        expect(targetAsCondition(effects, { weaponIds: ["other"] })).toBeNull();
    });
    it("まだ選んでいない(ひな形のまま)なら何もしない", () => {
        const effects = [eff("グラスBEE", "system.damage.dealtAsItem[weapon.self==1]", "{choice.a}", bearer)];
        expect(targetAsCondition(effects, { weaponIds: ["bee"] })).toBeNull();
    });
    it("表示: BS は［ ］、アイテムは「名前」の効果", () => {
        expect(asConditionText({ item: { id: "d", name: "鉄鬼" }, by: "グラスBEE" })).toBe("「鉄鬼」の効果");
        expect(asConditionText({ kind: "interference", magnitude: 8, by: "パルサー" })).toBe("［電子妨害8］");
        expect(asConditionEffectData({ item: { id: "d" }, by: "x" }, 5)).toBeNull();
    });
});

describe("ダメージの代わりに BS を与える(パルサー・煙々羅)", () => {
    it("対象ごとの条件で決める(煙々羅＝ウェットでない対象だけ)", () => {
        const effects = [eff("煙々羅", "system.damage.dealtAsCondition.doped-minor[target.wet==0]", 1)];
        expect(targetAsCondition(effects, { target: { isWet: false } })).toEqual({ kind: "doped-minor", magnitude: 1, by: "煙々羅" });
        expect(targetAsCondition(effects, { target: { isWet: true } })).toBeNull();
    });
    it("強度 @damage は適用する前のダメージの値", () => {
        const effects = [eff("パルサー", "system.damage.dealtAsCondition.interference", "@damage")];
        const spec = targetAsCondition(effects, {});
        expect(spec).toEqual({ kind: "interference", magnitude: "@damage", by: "パルサー" });
        const data = asConditionEffectData(spec, 9);
        expect(data.statuses).toEqual(["interference"]);
        expect(data.flags["tokyo-nova-axleration"].conditions.interference.magnitude).toBe(9);
    });
    it("萎縮の対象は、ダメージを与えた人(レッドミスト)", () => {
        const data = asConditionEffectData({ kind: "fear", magnitude: 1, by: "レッドミスト" }, 4, { granterUuid: "Actor.me" });
        expect(data.flags["tokyo-nova-axleration"].conditions.fear.targetUuid).toBe("Actor.me");
    });
    it("BS でないものは読まない", () => {
        expect(targetAsCondition([eff("x", "system.damage.dealtAsCondition.nothing", 1)], {})).toBeNull();
    });
    it("ダメージが0なら与えない", () => {
        expect(asConditionEffectData({ kind: "interference", magnitude: "@damage", by: "パルサー" }, 0)).toBeNull();
    });
});

describe("受けるダメージを変える効果を、ダメージの適用で選ぶ(トランプ・ハピネス)", () => {
    const trump = eff("トランプ", "system.damage.takenAsOption.mental", "social", { id: "t1", name: "トランプ" });
    const happy = eff("ハピネス", "system.damage.takenChartShiftOption.mental", 1, { id: "h1", name: "ハピネス" });
    it("選択肢と出どころは、効果を持つアイテムの名前で出す", () => {
        const named = eff("トランプ（長い効果の名前）", "system.damage.takenAsOption.mental", "social", { id: "t1", name: "トランプ" });
        expect(damageTakenOptions([named], "mental", 7)[0]).toMatchObject({ label: "トランプ（社会ダメージとして受ける）", by: "トランプ" });
    });
    it("系統の合うものを選べる", () => {
        const options = damageTakenOptions([trump, happy], "mental", 7);
        expect(options.map(o => o.label)).toEqual([
            "トランプ（社会ダメージとして受ける）", "ハピネス（精神ダメージチャートをひとつ上に）", "ハピネス（精神ダメージチャートをひとつ下に）"]);
        expect(damageTakenOptions([trump, happy], "physical", 7)).toEqual([]);
    });
    it("宣言で自分に付けた効果(キャラクターが持つ効果)は、効果の名前の「（」より前を出どころにする", () => {
        const actor = { documentName: "Actor", id: "A", name: "山田" };
        const granted = eff("トランプ（次に受ける精神ダメージを社会ダメージに変更できる）", "system.damage.takenAsOption.mental", "social", actor);
        expect(damageTakenOptions([granted], "mental", 7)[0]).toMatchObject({ label: "トランプ（社会ダメージとして受ける）", by: "トランプ" });
    });
    it("チャートの端では、はみ出す向きを選べない", () => {
        expect(damageTakenOptions([happy], "mental", 1).map(o => o.delta)).toEqual([1]);
        expect(damageTakenOptions([happy], "mental", 25).map(o => o.delta)).toEqual([-1]);
    });
    it("選んだものを当てる", () => {
        const [toSocial, up, down] = damageTakenOptions([trump, happy], "mental", 7);
        expect(applyTakenOption({ applyCategory: "mental", final: 7, stage: 7 }, toSocial)).toEqual({ applyCategory: "social", final: 7, stage: 7 });
        expect(applyTakenOption({ applyCategory: "mental", final: 7, stage: 7 }, up)).toEqual({ applyCategory: "mental", final: 8, stage: 8 });
        expect(applyTakenOption({ applyCategory: "mental", final: 25, stage: 21 }, down)).toEqual({ applyCategory: "mental", final: 20, stage: 20 });
        expect(applyTakenOption({ applyCategory: "mental", final: 7, stage: 7 }, null)).toEqual({ applyCategory: "mental", final: 7, stage: 7 });
    });
});

describe("攻撃した側が「変更できる」状態を、ダメージの適用で選ぶ(不殺・〈急所外し〉)", () => {
    const tagMods = { replace: { stupor: "dominated" }, add: { erased: ["dominated"] },
        options: [{ by: "急所外し", replace: { dead: "faint", coma: "faint" } }, { by: "不殺", replace: { dead: "faint" } }] };
    const options = dealtTagOptions(tagMods);
    it("出どころごとに1つ、変える状態を書いて並べる", () => {
        expect(options.map(o => o.label)).toEqual(["急所外し（［完全死亡］［仮死］を［気絶］に変更）", "不殺（［完全死亡］を［気絶］に変更）"]);
        expect(new Set(options.map(o => o.value)).size).toBe(2);
        expect(dealtTagOptions(null)).toEqual([]);
        expect(dealtTagOptions({ replace: {}, add: {} })).toEqual([]);
    });
    it("選んでも、ダメージの値と系統は変わらない", () => {
        expect(applyTakenOption({ applyCategory: "physical", final: 25, stage: 21 }, options[0])).toEqual({ applyCategory: "physical", final: 25, stage: 21 });
    });
    it("選んだときだけ、必ず変わる分と合わせて負傷の印に渡す。選ばなければ必ず変わる分だけ", () => {
        expect(chosenTagMods(tagMods, options[0])).toEqual({ replace: { stupor: "dominated", dead: "faint", coma: "faint" }, add: { erased: ["dominated"] } });
        expect(chosenTagMods(tagMods, null)).toEqual({ replace: { stupor: "dominated" }, add: { erased: ["dominated"] } });
        expect(chosenTagMods({ replace: {}, add: {}, options: tagMods.options }, null)).toBeNull();
        expect(chosenTagMods(null, null)).toBeNull();
    });
    it("変えたあとの状態を負傷が付ける(［完全死亡］の代わりに［気絶］)", () => {
        const [state] = applyDamageTagMods([{ statuses: ["dead"], flags: {} }], chosenTagMods(tagMods, options[0]));
        expect(state.statuses).toEqual(["faint"]);
        const [kept] = applyDamageTagMods([{ statuses: ["dead"], flags: {} }], chosenTagMods(tagMods, null));
        expect(kept.statuses).toEqual(["dead"]);
    });
});

describe("ダメージを適用する代わりに状態を与えることを、ダメージの適用で選ぶ(〈点穴〉・鳥物)", () => {
    const press = eff("点穴", "system.damage.dealtAsConditionOption.faint", "20");
    it("値は、選べるようになる最終ダメージ(〈点穴〉「肉体ダメージが20点以上となった場合」)", () => {
        const list = gatherConditionChoices([press], {});
        expect(list).toEqual([{ kind: "faint", min: 20, by: "点穴" }]);
        expect(dealtConditionOptions(list, 19)).toEqual([]);
        expect(dealtConditionOptions(list, 20)).toEqual([{ value: "as:0", label: "点穴（ダメージの代わりに［気絶］を与える）", mode: "condition",
            asCondition: { kind: "faint", magnitude: 0, by: "点穴" }, by: "点穴" }]);
    });
    it("値が無いか0なら1点から選べる。ダメージが0なら選べない", () => {
        const list = gatherConditionChoices([eff("鳥物", "system.damage.dealtAsConditionOption.capture", "")], {});
        expect(list).toEqual([{ kind: "capture", min: 1, by: "鳥物" }]);
        expect(dealtConditionOptions(list, 0)).toEqual([]);
        expect(dealtConditionOptions(list, 1)).toHaveLength(1);
    });
    it("条件の合わない攻撃では選べない。状態でないものは読まない", () => {
        expect(gatherConditionChoices([eff("鳥物", "system.damage.dealtAsConditionOption.capture[weapon.self==1]", "1", { id: "bird", name: "鳥物" })], { weaponIds: ["other"] })).toEqual([]);
        expect(gatherConditionChoices([eff("鳥物", "system.damage.dealtAsConditionOption.capture[weapon.self==1]", "1", { id: "bird", name: "鳥物" })], { weaponIds: ["bird"] })).toHaveLength(1);
        expect(gatherConditionChoices([eff("x", "system.damage.dealtAsConditionOption.nothing", "1")], {})).toEqual([]);
        expect(dealtConditionOptions(null, 25)).toEqual([]);
    });
    it("選んでも、ダメージの値と系統は変わらない", () => {
        const [option] = dealtConditionOptions(gatherConditionChoices([press], {}), 25);
        expect(applyTakenOption({ applyCategory: "physical", final: 25, stage: 21 }, option)).toEqual({ applyCategory: "physical", final: 25, stage: 21 });
    });
});

describe("ダメージを修正する技能を使えないとき", () => {
    const reduction = { name: "障壁", system: { unique: "damageReduction" } };
    const increase = { name: "カミカゼ", system: { unique: "damageIncrease" } };
    it("ノベンバーレインのダメージには［ダメージ軽減技能］を使えない", () => {
        const f = { noReductionSkill: { by: "ノベンバーレイン" } };
        expect(reductionSkillBlockReason(f, [reduction])).toContain("ノベンバーレイン");
        expect(reductionSkillBlockReason(f, [increase])).toBeNull();
    });
    it("軽減、減少できないダメージ(カミカゼ)にも［ダメージ軽減技能］を使えない", () => {
        expect(reductionSkillBlockReason({ noReduction: { by: "カミカゼ" } }, [reduction])).toContain("カミカゼ");
        expect(reductionSkillBlockReason({}, [reduction])).toBeNull();
    });
    it("無効にされない［ダメージ軽減技能］(〈障壁〉「スタイル技能やアウトフィットで無効にできない」)は使える", () => {
        expect(reductionSkillBlockReason({ noReductionSkill: { by: "ノベンバーレイン" } }, [reduction], { keep: true })).toBeNull();
        expect(reductionSkillBlockReason({ noReduction: { by: "カミカゼ" } }, [reduction], { keep: true })).toBeNull();
    });
    it("system.damage.keepReductionSkill の行が、条件に合うときだけ働く(〈フラッシュガード〉「肉体ダメージを軽減する［ダメージ軽減技能］」)", () => {
        const guard = [eff("フラッシュガード", "system.damage.keepReductionSkill[attack.category.physical==1]", 1, {})];
        expect(keepsReductionSkill(guard, { attackCategory: "physical" })).toBe(true);
        expect(keepsReductionSkill(guard, { attackCategory: "mental" })).toBe(false);
        expect(keepsReductionSkill([], { attackCategory: "physical" })).toBe(false);
    });
});

describe("ラッキーストライク: 判定のファンブルを式で読む", () => {
    it("@check.fumble はファンブルなら1", () => {
        expect(buildCheckFormulaData({ cardValue: 7, fumble: true }).fumble).toBe(1);
        expect(buildCheckFormulaData({ cardValue: 7 }).fumble).toBe(0);
    });
    it("ファンブルを読む修正の行か", () => {
        expect(rowsReadFumble([{ formula: "@card * (1 - 2 * @check.fumble)" }])).toBe(true);
        expect(rowsReadFumble([{ formula: "@card" }])).toBe(false);
    });
});

describe("ショウアップ: 入れ替えられるカード", () => {
    it("ダメージカードと、ダメージを修正した判定のカード", () => {
        const f = { cards: [{ name: "5", suit: "spade", value: 5 }],
            modChecks: { m1: { skillName: "障壁", card: { name: "7", suit: "heart", value: 7 } } } };
        expect(cardSwapChoices(f)).toEqual([
            { value: "card:0", label: "ダメージカード（♠5）" },
            { value: "check:m1", label: "〈障壁〉の判定（♥7）" },
        ]);
    });
});

describe("着色弾: ダメージを決まった値に変える", () => {
    it("最終ダメージを上書きする", () => {
        expect(damageOverrideTotals({ final: 12, stage: 12 }, { finalOverride: { value: 0, by: "着色弾" } })).toEqual({ final: 0, stage: 0 });
        expect(damageOverrideTotals({ final: 12, stage: 12 }, {})).toEqual({ final: 12, stage: 12 });
    });
});

describe("「次に受けるダメージまで」の効果は、合う系統のダメージを受けたら消える(トランプ・ハピネス)", () => {
    const S = "tokyo-nova-axleration";
    const effect = (id, key, { duration = "nextDamageTaken", transfer = false } = {}) => ({ id, transfer,
        flags: { [S]: { tnxDuration: duration } }, changes: [{ key, value: "1" }] });
    it("精神ダメージを受けたら、精神ダメージを変える効果だけが消える", () => {
        const trump = effect("t", "system.damage.takenAsOption.mental");
        const physical = effect("p", "system.damage.takenAsOption.physical");
        expect(damageTakenExpiryIds([trump, physical], "mental")).toEqual(["t"]);
        expect(damageTakenExpiryIds([trump, physical], "social")).toEqual([]);
    });
    it("系統を持たない効果は、どのダメージでも消える。持続の違う効果・アイテムから移した効果は消さない", () => {
        const any = effect("a", "system.check.all");
        const scene = effect("s", "system.damage.takenAsOption.mental", { duration: "scene" });
        const transferred = effect("x", "system.damage.takenAsOption.mental", { transfer: true });
        expect(damageTakenExpiryIds([any, scene, transferred], "mental")).toEqual(["a"]);
    });
});

describe("ダメージのカードから使った技能が決める、カード全体の扱い(lateHandlingPatch)", () => {
    const goddess = { handling: { noReductionSkill: { by: "戦女神Ⅱ" } } };
    it("［ダメージ軽減技能］で軽減できないなどの扱いを、その判定の印を付けてカードに書く(〈戦女神Ⅱ〉)", () => {
        expect(lateHandlingPatch({}, goddess, "chk")).toEqual({ noReductionSkill: { by: "戦女神Ⅱ", checkMessageId: "chk" } });
    });
    it("攻撃がすでに決めている扱いは変えない", () => {
        expect(lateHandlingPatch({ noReductionSkill: { by: "ノベンバーレイン" } }, goddess, "chk")).toEqual({});
    });
    it("再判定で成立しなくなったら、その判定が書いた分だけを消す", () => {
        expect(lateHandlingPatch({ noReductionSkill: { by: "戦女神Ⅱ", checkMessageId: "chk" }, controlFail: { by: "乱気" } }, {}, "chk"))
            .toEqual({ noReductionSkill: null });
        expect(lateHandlingPatch({ noReductionSkill: { by: "戦女神Ⅱ", checkMessageId: "other" } }, {}, "chk")).toEqual({});
    });
    it("ダメージ種別を変え、元の種別を控える。再判定で成立しなくなったら戻す(〈腐敗の指先〉)", () => {
        const f = { damageType: "I" };
        const patch = lateHandlingPatch(f, { damageType: "X", by: "腐敗の指先" }, "chk");
        expect(patch).toEqual({ damageType: "X", damageTypeChange: { by: "腐敗の指先", from: "I", checkMessageId: "chk" } });
        expect(lateHandlingPatch({ ...f, ...patch }, { damageType: "X", by: "腐敗の指先" }, "chk")).toEqual({});
        expect(lateHandlingPatch({ ...f, ...patch }, {}, "chk")).toEqual({ damageType: "I", damageTypeChange: null });
        expect(lateHandlingPatch({ ...f, ...patch }, {}, "other")).toEqual({});
    });
});
