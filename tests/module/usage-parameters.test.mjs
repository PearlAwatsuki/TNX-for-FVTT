/**
 * 用途の設定の導出と上書き(rules/usage-parameters.mjs・rules/usage-skill-sync.mjs deriveUsageSettings)。
 * 期待値の根拠:
 * - 優先度: Check_Rules「組み合わせ後の対象」(自身>単体※>チーム>シーン(選択)>シーン>範囲(選択)>範囲>単体)・
 *   「組み合わせ後の射程」(至近※>武器>超遠>遠>中>近>至近・※が複数ならその中で最も短い)・
 *   「スタイル技能が目標値を内包する場合」(最も高い目標値)。解説参照/その他は最下位で「その他」へ
 * - タイミング: Check_Rules「組み合わせの条件」(組み合わせる全技能のタイミングが一致)・
 *   「タイミング「-」はどのタイミングとも組み合わせ可能」・一般技能はタイミングを持たず縛らない
 * - タイミングが複数設定されている時点で自動導出はしない。自動導出は、そのパラメータが
 *   一意に決まる時にのみ行い、そうでない場合は「-」をひとまず入力する(タイミングに限らず全パラメータ)
 * - 対決: Check_Rules「組み合わせ判定の対決欄＝構成技能の対決欄の合算(和集合・重複は吸収)」・リアクション系は「なし」
 * - 上書きのフラグ: 立てた項目は導出で書き換えない
 * - 消費: 導出結果を消費先の設定へ書き入れ、実行時は保存された行だけが消費を担保する
 * - 適用される効果: どの効果を付けるかは用途だけが決める(用途が使うときの実質的な主体)。組み合わせた技能の
 *   効果は、消費行と同じ考え方で用途の一覧へ書き入れ、用途で外せる。タイミングは一覧の所属で決まる(AE には持たせない)
 */
import { describe, it, expect } from "vitest";
import {
    deriveUsageParameters, applyUsageParameters, planAutoConsumeTargets, USAGE_OVERRIDE_FIELDS, BLANK_PARAMETERS,
    consumeParticipant,
    deriveTiming, deriveTarget, deriveRange, deriveTargetValue, deriveConfrontation, splitConfrontationRows,
    planAutoEffects, withoutEffectRows,
} from "../../scripts/rules/usage-parameters.mjs";
import { deriveUsageSettings, resolveUsageSettings, usageDerivationApplies, derivedUsageFields } from "../../scripts/rules/usage-skill-sync.mjs";

const style = (id, system = {}) => ({ id, name: id, type: "styleSkill", system: {
    identificationKey: id, timing: [], target: "blank", isFixedTarget: false, range: "blank", isFixedRange: false,
    targetValue: "blank", confrontation: [], ...system,
} });
const general = (id, system = {}) => ({ id, name: id, type: "generalSkill", system: { identificationKey: id, ...system } });
const major = { value: "action", actionName: "major", processName: "blank", timingOther: "" };
const reaction = { value: "action", actionName: "reaction", processName: "blank", timingOther: "" };
const usage = extra => ({ settingsVersion: 1, type: "check", skillRefs: [], baseSkillRef: { itemId: "" },
    timing: { value: "action", actionName: "minor", processName: "blank", timingOther: "" },
    target: "self", isFixedTarget: false, targetOther: "", range: "long", rangeMax: "none", isFixedRange: false,
    rangeOther: "", targetValue: "number", targetValueNumber: 7, targetValueOther: "", confrontation: [],
    consumeTargets: [], ...extra });

describe("上書きのフラグを持つ項目", () => {
    it("タイミング・対象・射程・目標値・対決の5項目だけ", () => {
        expect(USAGE_OVERRIDE_FIELDS).toEqual(["timing", "target", "range", "targetValue", "confrontation"]);
    });
});

describe("deriveTiming(組み合わせる全技能のタイミングが一致)", () => {
    it("参加スタイル技能のタイミングが一つに揃えばそれを導く(ベースが一般技能でも)", () => {
        expect(deriveTiming([general("g"), style("a", { timing: [major] }), style("b", { timing: [major] })])).toEqual(major);
    });

    it("一般技能とタイミング「-」の技能は絞り込みに加わらない", () => {
        expect(deriveTiming([general("g"), style("a", { timing: [{ value: "blank" }] }), style("b", { timing: [major] })])).toEqual(major);
    });

    it("参加技能のどれかにタイミングが複数設定されていたら導出しない(重なりが一つでも)", () => {
        expect(deriveTiming([style("a", { timing: [major, reaction] }), style("b", { timing: [major] })]))
            .toEqual(BLANK_PARAMETERS.timing);
    });

    it("「組み合わせた技能のタイミングを問わない」技能があれば、そのタイミングを導く", () => {
        const changer = style("c", { timing: [reaction], ignoresComboTiming: true });
        expect(deriveTiming([style("a", { timing: [major] }), changer])).toEqual(reaction);
    });

    it("共通のタイミングが無ければ「-」", () => {
        expect(deriveTiming([style("a", { timing: [major] }), style("b", { timing: [reaction] })])).toEqual(BLANK_PARAMETERS.timing);
    });

    it("一般技能だけの組み合わせは導くものが無いので導かない(用途の値のまま・一般技能はタイミングの欄を持たない)", () => {
        expect(deriveTiming([general("g")])).toBeNull();
    });

    it("解説参照は「その他」へ・「その他」は自由記入を写す・選んだ種別と無関係な副欄は落とす", () => {
        expect(deriveTiming([style("a", { timing: [{ value: "explanation" }] })]))
            .toEqual({ value: "other", actionName: "blank", processName: "blank", timingOther: "" });
        expect(deriveTiming([style("a", { timing: [{ value: "other", timingOther: "解決時" }] })]))
            .toEqual({ value: "other", actionName: "blank", processName: "blank", timingOther: "解決時" });
        expect(deriveTiming([style("a", { timing: [{ value: "action", actionName: "explanation", processName: "setup" }] })]))
            .toEqual({ value: "action", actionName: "other", processName: "blank", timingOther: "" });
    });

    it("「その他」の自由記入が違えば一意に決まらない", () => {
        expect(deriveTiming([style("a", { timing: [{ value: "other", timingOther: "A" }] }),
            style("b", { timing: [{ value: "other", timingOther: "B" }] })])).toEqual(BLANK_PARAMETERS.timing);
    });
});

describe("deriveTarget(組み合わせ後の対象)", () => {
    it("優先度で決まる(自身 > 単体・単体※ > チーム)", () => {
        expect(deriveTarget([style("a", { target: "single" }), style("b", { target: "self" })]))
            .toEqual({ target: "self", isFixedTarget: false, targetOther: "" });
        expect(deriveTarget([style("a", { target: "team" }), style("b", { target: "single", isFixedTarget: true })]))
            .toEqual({ target: "single", isFixedTarget: true, targetOther: "" });
    });

    it("有効値が1つでもあれば解説参照/その他は勝たない・それだけなら「その他」", () => {
        expect(deriveTarget([style("a", { target: "explanation" }), style("b", { target: "area" })]).target).toBe("area");
        expect(deriveTarget([style("a", { target: "other", targetOther: "任意のトループ" })]))
            .toEqual({ target: "other", isFixedTarget: false, targetOther: "任意のトループ" });
        expect(deriveTarget([style("a", { target: "explanation" })]))
            .toEqual({ target: "other", isFixedTarget: false, targetOther: "" });
    });

    it("同じ順位に異なる値が並べば「-」(「その他」の自由記入が違う)", () => {
        expect(deriveTarget([style("a", { target: "other", targetOther: "A" }), style("b", { target: "other", targetOther: "B" })]))
            .toEqual(BLANK_PARAMETERS.target);
    });

    it("同じ値が並ぶのは一意", () => {
        expect(deriveTarget([style("a", { target: "team" }), style("b", { target: "team" })]).target).toBe("team");
    });

    it("値が無ければ「-」・欄を持つ技能が参加しなければ導かない・技能でない参加者は数えない", () => {
        expect(deriveTarget([style("a")])).toEqual(BLANK_PARAMETERS.target);
        expect(deriveTarget([general("g")])).toBeNull();
        expect(deriveUsageParameters(usage(), { skills: [{ id: "w", type: "weapon", system: { target: "self" } }] }).target)
            .toBeNull();
    });
});

describe("deriveRange(組み合わせ後の射程)", () => {
    it("至近※が最優先・※が複数ならその中で最も短い", () => {
        expect(deriveRange(usage(), [style("a", { range: "long" }), style("b", { range: "close", isFixedRange: true })]))
            .toMatchObject({ range: "close", isFixedRange: true });
        expect(deriveRange(usage(), [style("a", { range: "middle", isFixedRange: true }), style("b", { range: "short", isFixedRange: true })]))
            .toMatchObject({ range: "short", isFixedRange: true });
    });

    it("「なし」は未設定と区別し、具体的な射程があればそちらを優先", () => {
        expect(deriveRange(usage(), [style("a", { range: "none" })]).range).toBe("none");
        expect(deriveRange(usage(), [style("a", { range: "none" }), style("b", { range: "short" })]).range).toBe("short");
    });

    it("同じ順位に異なる値が並べば「-」", () => {
        expect(deriveRange(usage(), [style("a", { range: "other", rangeOther: "視界" }), style("b", { range: "other", rangeOther: "隣接" })]))
            .toEqual(BLANK_PARAMETERS.range);
    });

    it("射程「武器」は使用武器の実射程へ解決する(解決手段が無ければ「武器」のまま)", () => {
        const a = style("a", { range: "weapon" });
        expect(deriveRange(usage({ type: "physicalAttack" }), [a]).range).toBe("weapon");
        expect(deriveRange(usage({ type: "physicalAttack" }), [a], () => ({ range: "short", rangeMax: "long" })))
            .toMatchObject({ range: "short", rangeMax: "long" });
    });

    it("精神攻撃・社会攻撃は「射程：武器」を候補から除く(武器を持たない)", () => {
        expect(deriveRange(usage({ type: "mentalAttack" }), [style("a", { range: "weapon" }), style("b", { range: "middle" })]).range)
            .toBe("middle");
        expect(deriveRange(usage({ type: "mentalAttack" }), [style("a", { range: "weapon" })])).toEqual(BLANK_PARAMETERS.range);
    });
});

describe("deriveTargetValue(最も高い目標値)", () => {
    it("数値があれば最大", () => {
        expect(deriveTargetValue([style("a", { targetValue: "number", targetValueNumber: 8 }),
            style("b", { targetValue: "number", targetValueNumber: 12 }), style("c", { targetValue: "control" })]))
            .toMatchObject({ targetValue: "number", targetValueNumber: 12 });
    });

    it("数値が無ければ実値が解説参照/その他より優先・解説参照/その他だけなら「その他」", () => {
        expect(deriveTargetValue([style("a", { targetValue: "explanation" }), style("b", { targetValue: "control" })]).targetValue)
            .toBe("control");
        expect(deriveTargetValue([style("a", { targetValue: "other", targetValueOther: "@system.reason.value" })]))
            .toMatchObject({ targetValue: "other", targetValueOther: "@system.reason.value" });
        // 解説参照も式を持てる(〈スーパードクター〉「目標値は治療する肉体ダメージ」)
        expect(deriveTargetValue([style("a", { targetValue: "explanation", targetValueOther: "@condition.woundValue" })]))
            .toMatchObject({ targetValue: "other", targetValueOther: "@condition.woundValue" });
    });

    it("式(@ で書いたもの)も数字と比べて、最も高いものを目標値にする", () => {
        // 〈スーパードクター〉(式)と〈スーパードクターⅡ〉(目標値10)を組み合わせた〈医療〉
        expect(deriveTargetValue([style("a", { targetValue: "explanation", targetValueOther: "@condition.woundValue" }),
            style("b", { targetValue: "number", targetValueNumber: 10 }), style("c", { targetValue: "number", targetValueNumber: 8 })]))
            .toEqual({ targetValue: "other", targetValueNumber: 0, targetValueOther: "max(10, @condition.woundValue)" });
        // 式どうし。同じ式は1つにまとめる
        expect(deriveTargetValue([style("a", { targetValue: "other", targetValueOther: "@condition.woundValue" }),
            style("b", { targetValue: "explanation", targetValueOther: "@outfit.buy + 5" }),
            style("c", { targetValue: "other", targetValueOther: "@condition.woundValue" })]).targetValueOther)
            .toBe("max(@condition.woundValue, @outfit.buy + 5)");
    });

    it("式でない文・空の解説参照は、数字や式があれば比べない", () => {
        expect(deriveTargetValue([style("a", { targetValue: "explanation" }), style("b", { targetValue: "number", targetValueNumber: 10 })]))
            .toMatchObject({ targetValue: "number", targetValueNumber: 10 });
        expect(deriveTargetValue([style("a", { targetValue: "other", targetValueOther: "肉体ダメージ" }),
            style("b", { targetValue: "other", targetValueOther: "@condition.woundValue" })]).targetValueOther).toBe("@condition.woundValue");
        expect(deriveTargetValue([style("a", { targetValue: "other", targetValueOther: "肉体ダメージ" })]))
            .toMatchObject({ targetValue: "other", targetValueOther: "肉体ダメージ" });
    });

    it("種類の違う実値が並べば「-」", () => {
        expect(deriveTargetValue([style("a", { targetValue: "control" }), style("b", { targetValue: "achievement" })]))
            .toEqual(BLANK_PARAMETERS.targetValue);
    });

    it("「なし」は未設定と区別する・何も無ければ「-」", () => {
        expect(deriveTargetValue([style("a", { targetValue: "none" })]).targetValue).toBe("none");
        expect(deriveTargetValue([style("a")])).toEqual(BLANK_PARAMETERS.targetValue);
        expect(deriveTargetValue([general("g")])).toBeNull();
    });

    it("NPC取得は目標値を導かない(モードで確定する)", () => {
        const a = style("a", { targetValue: "number", targetValueNumber: 12 });
        expect(deriveUsageParameters(usage({ type: "npcAcquire" }), { skills: [a] }).targetValue).toBeNull();
    });
});

describe("deriveConfrontation(構成技能の対決欄の合算)", () => {
    it("タイプの既定行と参加スタイル技能の行を、手で入れた行へ合算し、自動で入れた行に印を付ける", () => {
        const a = style("a", { confrontation: [{ value: "mentalReaction", name: "" }] });
        const d = deriveConfrontation(usage({ type: "physicalAttack", confrontation: [{ value: "dodge", name: "" }] }), [a]);
        expect(d.confrontation.map(r => r.value)).toEqual(["dodge", "parry", "mentalReaction"]);
        expect(d.autoConfrontationRows).toEqual(["parry|", "mentalReaction|"]); // dodge は手の行に吸収された
    });

    it("外した技能から来た行だけ外し、手で入れた行は残す", () => {
        const a = style("a", { confrontation: [{ value: "mentalReaction", name: "" }] });
        const first = { ...usage({ confrontation: [{ value: "skillName", name: "kaihi" }] }) };
        Object.assign(first, deriveConfrontation(first, [a]));
        const after = deriveConfrontation(first, []);
        expect(after.confrontation.map(r => r.value)).toEqual(["skillName"]);
        expect(after.autoConfrontationRows).toEqual([]);
    });

    it("リアクション系は導出しない(「なし」を保つ)", () => {
        expect(deriveConfrontation(usage({ type: "reaction" }), [style("a", { confrontation: [{ value: "dodge" }] })])).toBeNull();
    });

    it("splitConfrontationRows は手の行と自動の行を分ける", () => {
        const u = usage({ confrontation: [{ value: "dodge", name: "" }, { value: "parry", name: "" }], autoConfrontationRows: ["parry|"] });
        const s = splitConfrontationRows(u);
        expect(s.manual.map(r => r.value)).toEqual(["dodge"]);
        expect(s.auto.map(r => r.value)).toEqual(["parry"]);
    });
});

describe("applyUsageParameters(上書きのフラグ)", () => {
    const derived = { timing: major, target: { target: "team", isFixedTarget: false, targetOther: "" },
        range: null, targetValue: { targetValue: "number", targetValueNumber: 14, targetValueOther: "" }, confrontation: null };

    it("フラグが偽の項目へ導出値を書き入れ、導出しない項目(null)には触れない", () => {
        const u = usage();
        expect(applyUsageParameters(u, derived)).toBe(true);
        expect(u).toMatchObject({ target: "team", targetValueNumber: 14, range: "long" });
        expect(u.timing.actionName).toBe("major");
    });

    it("フラグが真の項目は書き換えない", () => {
        const u = usage({ overrides: { target: true } });
        applyUsageParameters(u, derived);
        expect(u.target).toBe("self");
        expect(u.targetValueNumber).toBe(14);
    });

    it("同じ値なら changed は偽(冪等)", () => {
        const u = usage();
        applyUsageParameters(u, derived);
        expect(applyUsageParameters(u, derived)).toBe(false);
    });
});

describe("deriveUsageSettings(用途へ書き入れる導出)", () => {
    it("参加者(親・組み合わせ技能)から導き、元の用途は変えずに新しい用途を返す", () => {
        const parent = general("p");
        const a = style("a", { timing: [major], target: "team", targetValue: "number", targetValueNumber: 13 });
        const input = usage({ skillRefs: [{ itemId: "a" }] });
        const before = structuredClone(input);
        const result = deriveUsageSettings(input, parent, id => (id === "a" ? a : null));
        expect(result).toMatchObject({ changed: true, applies: true });
        expect(result.usage).toMatchObject({ target: "team", targetValueNumber: 13 });
        expect(result.usage.timing.actionName).toBe("major");
        expect(input).toEqual(before);
    });

    it("一意に決まらない項目は「-」を書き入れる", () => {
        const parent = general("p");
        const a = style("a", { timing: [major, reaction] });
        const result = deriveUsageSettings(usage({ skillRefs: [{ itemId: "a" }] }), parent, id => (id === "a" ? a : null));
        expect(result.usage.timing.value).toBe("blank");
        expect(result.usage.target).toBe("blank");
    });

    it("一般技能だけの用途(〈白兵〉の攻撃など)は、タイミング・対象・射程・目標値を用途の値のまま残す", () => {
        const parent = general("p");
        const own = usage({ type: "physicalAttack", timing: major, target: "single", range: "close", targetValue: "control" });
        const result = deriveUsageSettings(own, parent, () => null);
        expect(result.applies).toBe(true);
        expect(result.usage).toMatchObject({ timing: major, target: "single", range: "close", targetValue: "control" });
        expect(deriveRange(own, [general("p")])).toBeNull();
    });

    it("導く項目: スタイル技能が参加すれば5項目、一般技能だけなら対決だけ、導かない用途なら無し(用途シートが入力不可にする項目)", () => {
        const a = style("a");
        expect(derivedUsageFields(usage({ skillRefs: [{ itemId: "a" }] }), general("p"), id => (id === "a" ? a : null)))
            .toEqual([...USAGE_OVERRIDE_FIELDS]);
        expect(derivedUsageFields(usage(), general("p"))).toEqual(["confrontation"]);
        expect(derivedUsageFields(usage({ settingsVersion: 0 }), general("p"))).toEqual([]);
    });

    it("旧形式(個別移行前)・神業・固定値判定・技能の参加が無い用途は導かない", () => {
        const parent = style("p", { target: "single" });
        expect(deriveUsageSettings(usage({ settingsVersion: 0 }), parent).applies).toBe(false);
        expect(deriveUsageSettings(usage({ fixedResult: 10 }), parent).applies).toBe(false);
        expect(deriveUsageSettings(usage(), { id: "m", type: "miracle", system: {} }).applies).toBe(false);
        expect(usageDerivationApplies(usage(), { id: "o", type: "weapon", system: {} })).toBe(false);
        expect(usageDerivationApplies(usage(), parent)).toBe(true);
    });

    it("resolveUsageSettings(読む側)は導出せず保存値を読む", () => {
        const parent = style("p", { target: "single" });
        expect(resolveUsageSettings(usage({ target: "team" }), parent).effective.target).toBe("team");
    });

    it("射程「武器」の解決はアクターの文脈(options)から受け取る", () => {
        const parent = style("p", { range: "weapon" });
        const result = deriveUsageSettings(usage({ type: "physicalAttack" }), parent, () => null,
            { resolveWeaponRange: () => ({ range: "middle", rangeMax: "none" }) });
        expect(result.usage.range).toBe("middle");
    });
});

describe("planAutoConsumeTargets(消費先の設定への書き入れ)", () => {
    const limited = key => ({ key, isLimit: true });

    it("使用回数に制限のある参加技能 ×1 の行を書き入れ、記録する(親自身は空の itemId)", () => {
        const plan = planAutoConsumeTargets({ consumeTargets: [] }, [limited(""), { key: "b", isLimit: false }, limited("c")]);
        expect(plan.consumeTargets).toEqual([
            { type: "item", itemId: "", resource: "uses", amount: 1 },
            { type: "item", itemId: "c", resource: "uses", amount: 1 },
        ]);
        expect(plan.autoConsumeItemIds).toEqual(["", "c"]);
        expect(plan.changed).toBe(true);
    });

    it("組み合わせから外れた技能の自動の行だけ外し、手で足した行は残す", () => {
        const usageData = { autoConsumeItemIds: ["c"], consumeTargets: [
            { type: "actionRank", itemId: "", resource: "uses", amount: 1 },
            { type: "item", itemId: "c", resource: "uses", amount: 1 },
        ] };
        const plan = planAutoConsumeTargets(usageData, []);
        expect(plan.consumeTargets).toEqual([{ type: "actionRank", itemId: "", resource: "uses", amount: 1 }]);
        expect(plan.autoConsumeItemIds).toEqual([]);
    });

    it("手で量を変えた行は、技能が外れても残す", () => {
        const plan = planAutoConsumeTargets({ autoConsumeItemIds: ["c"],
            consumeTargets: [{ type: "item", itemId: "c", resource: "uses", amount: 2 }] }, []);
        expect(plan.consumeTargets).toHaveLength(1);
    });

    it("記録済みの技能の行を手で消しても、組み合わせを変えるたびに戻さない", () => {
        const plan = planAutoConsumeTargets({ autoConsumeItemIds: ["c"], consumeTargets: [] }, [limited("c")]);
        expect(plan.consumeTargets).toEqual([]);
        expect(plan.changed).toBe(false);
    });

    it("手で足した同じ消費先の行があれば二重に足さない", () => {
        const rows = [{ type: "item", itemId: "c", resource: "uses", amount: 3 }];
        const plan = planAutoConsumeTargets({ consumeTargets: rows }, [limited("c")]);
        expect(plan.consumeTargets).toEqual(rows);
        expect(plan.autoConsumeItemIds).toEqual(["c"]);
    });

    it("AR・報酬点の行は書き入れない(用途に手で入れる)。手で入れた行は残す", () => {
        const rows = [{ type: "actionRank", itemId: "", resource: "uses", amount: 1 }, { type: "bounty", itemId: "", resource: "uses", amount: 3 }];
        expect(planAutoConsumeTargets({ consumeTargets: [] }, [limited("")]).consumeTargets).toEqual([{ type: "item", itemId: "", resource: "uses", amount: 1 }]);
        expect(planAutoConsumeTargets({ consumeTargets: rows }, []).consumeTargets).toEqual(rows);
    });

    it("consumeParticipant: 技能から参加者を作る", () => {
        const item = { id: "x", system: { uses: { isLimit: true } } };
        expect(consumeParticipant(item, "p")).toEqual({ key: "x", isLimit: true });
        expect(consumeParticipant(item, "x").key).toBe("");
    });

    it("変化が無ければ changed は偽(冪等)", () => {
        const first = planAutoConsumeTargets({ consumeTargets: [] }, [limited("")]);
        const again = planAutoConsumeTargets(first, [limited("")]);
        expect(again.changed).toBe(false);
        expect(again.consumeTargets).toEqual(first.consumeTargets);
    });
});

describe("planAutoEffects(組み合わせた技能の効果を用途の一覧へ)", () => {
    const attack = extra => usage({ type: "physicalAttack", effects: [], damageEffects: [], ...extra });
    const rows = ids => ids.map(effectId => ({ itemId: "", effectId }));
    /** 自分の用途で効果を付ける技能(命中時・ダメージ時)。 */
    const granting = (id, effects, damageEffects = [], make = style) =>
        ({ ...make(id, { actions: [{ effects: rows(effects), damageEffects: rows(damageEffects) }] }), effects: [] });

    it("加わった技能の効果を、その技能自身の用途と同じ一覧へ入れる(手で入れた行は残す)", () => {
        const plan = planAutoEffects(attack({ effects: [{ itemId: "w", effectId: "we" }] }), [granting("a", ["ae"], ["ad"])], "p");
        expect(plan.effects).toEqual([{ itemId: "w", effectId: "we" }, { itemId: "a", effectId: "ae" }]);
        expect(plan.damageEffects).toEqual([{ itemId: "a", effectId: "ad" }]);
        expect(plan).toMatchObject({ autoEffects: ["a:ae"], autoDamageEffects: ["a:ad"], changed: true });
    });

    it("用途の無い技能は、使ったときに付ける効果と、1回だけ行う処理を、すべて入れる", () => {
        const skill = { ...style("a", { actions: [], processes: [{ _id: "p1" }] }), effects: [{ id: "ae", transfer: false }, { id: "always", transfer: true }] };
        expect(planAutoEffects(attack(), [skill], "p").effects).toEqual([{ itemId: "a", effectId: "ae" }, { itemId: "a", effectId: "p1" }]);
    });

    it("用途で外した行は、組み合わせに居る間は戻さない", () => {
        const a = granting("a", ["ae"], ["ad"]);
        const plan = planAutoEffects(attack({ autoEffects: ["a:ae"], autoDamageEffects: ["a:ad"] }), [a], "p");
        expect(plan).toMatchObject({ effects: [], damageEffects: [], changed: false });
    });

    it("組み合わせから外した技能の行だけを外し、入れ直せばまた入る", () => {
        const a = granting("a", ["ae"]);
        const before = attack({ autoEffects: ["a:ae"],
            effects: [{ itemId: "w", effectId: "we" }, { itemId: "a", effectId: "ae" }, { itemId: "", effectId: "pe" }] });
        const removed = planAutoEffects(before, [], "p");
        expect(removed.effects).toEqual([{ itemId: "w", effectId: "we" }, { itemId: "", effectId: "pe" }]);
        expect(removed.autoEffects).toEqual([]);
        expect(planAutoEffects(attack(removed), [a], "p").effects).toContainEqual({ itemId: "a", effectId: "ae" });
    });

    it("親の技能の効果は用途で決める(組み合わせを変えても足さず、外さない。前の形の記録が残っていても同じ)", () => {
        const parent = granting("p", ["pe", "pe2"]);
        const plan = planAutoEffects(attack({ effects: rows(["pe"]), autoEffects: [":pe", ":pe2"] }), [parent], "p");
        expect(plan.effects).toEqual(rows(["pe"]));
        expect(plan.autoEffects).toEqual([]);
    });

    it("用途を作るときは親の技能の効果も入れる。ほかの用途があれば、それと同じ一覧へ分ける", () => {
        const effect = (id, transfer) => ({ id, transfer });
        const fresh = { ...style("p", { actions: [] }), effects: [effect("on", true), effect("give", false)] };
        expect(planAutoEffects(attack(), [fresh], "p", { withParent: true })).toMatchObject({ effects: rows(["give"]), damageEffects: [] });
        expect(planAutoEffects(attack(), [granting("p", ["pe"], ["pd"])], "p", { withParent: true }))
            .toMatchObject({ effects: rows(["pe"]), damageEffects: rows(["pd"]) });
    });

    it("ダメージ時の効果は攻撃の用途だけに入れる。一般技能の効果も入れる。武器の効果は入れない", () => {
        const plan = planAutoEffects(usage({ type: "check" }), [granting("a", [], ["ad"]), granting("g", ["ge"], [], general),
            { ...granting("w", ["we"]), type: "outfit" }], "p");
        expect(plan).toMatchObject({ effects: [{ itemId: "g", effectId: "ge" }], damageEffects: [] });
    });

    it("用途の設定の導出は効果の行に触れない(技能を更新しても、用途で決めた一覧は変わらない)", () => {
        const result = deriveUsageSettings(usage({ effects: [] }), granting("p", ["pe"]), () => null);
        expect(result.usage.effects).toEqual([]);
    });

    it("削除した効果の行を用途から外す(参照していない用途だけなら書き換えない)", () => {
        const actions = [attack({ effects: rows(["pe"]), damageEffects: [{ itemId: "p", effectId: "pe" }] }),
            attack({ effects: [{ itemId: "a", effectId: "pe" }] })];
        const next = withoutEffectRows(actions, "p", "p", "pe");
        expect(next[0]).toMatchObject({ effects: [], damageEffects: [] });
        expect(next[1].effects).toEqual([{ itemId: "a", effectId: "pe" }]);
        expect(withoutEffectRows(next, "p", "p", "pe")).toBeNull();
    });
});
