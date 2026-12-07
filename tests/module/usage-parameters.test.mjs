/**
 * 用途の設定の導出と上書き(rules/usage-parameters.mjs・rules/usage-skill-sync.mjs deriveUsageSettings)。
 * 期待値の根拠:
 * - 優先度: Check_Rules「組み合わせ後の対象」(自身>単体※>チーム>シーン(選択)>シーン>範囲(選択)>範囲>単体)・
 *   「組み合わせ後の射程」(至近※>武器>超遠>遠>中>近>至近・※が複数ならその中で最も短い)・
 *   「スタイル技能が目標値を内包する場合」(最も高い目標値)。解説参照/その他は最下位で「その他」へ(KI-033)
 * - タイミング: Check_Rules「組み合わせの条件」(組み合わせる全技能のタイミングが一致)・
 *   「タイミング「-」はどのタイミングとも組み合わせ可能」・一般技能はタイミングを持たず縛らない
 * - 2026-11-29 ユーザー裁定: 「タイミングが複数設定されている時点で自動導出はしない」
 *   「自動導出は、そのパラメータが一意に決まる時にのみ行われます。そうでない場合は「-」をひとまず入力」
 *   (タイミングに限らず全パラメータ)
 * - 対決: Check_Rules「組み合わせ判定の対決欄＝構成技能の対決欄の合算(和集合・重複は吸収)」・リアクション系は「なし」
 * - 上書きのフラグ(2026-11-28 ユーザー裁定「項目ごとにおいてください」): 立てた項目は導出で書き換えない
 * - 消費(2026-11-28 ユーザー裁定): 導出結果を消費先の設定へ書き入れ、実行時は保存された行だけが消費を担保する
 * - 適用される効果(ロードマップ 4-2・2026-12-05): 技能の側に一覧を持たせ、自動で入れた印を付けて用途へ導く
 *   (対決の行の autoConfrontationRows と同じ形)。タイミングは一覧の所属で決まる(AE には持たせない・2026-07-18)
 */
import { describe, it, expect } from "vitest";
import {
    deriveUsageParameters, applyUsageParameters, planAutoConsumeTargets, USAGE_OVERRIDE_FIELDS, BLANK_PARAMETERS,
    consumeParticipant, AUTO_AR_MARK, AUTO_BOUNTY_MARK,
    deriveTiming, deriveTarget, deriveRange, deriveTargetValue, deriveConfrontation, splitConfrontationRows,
    deriveGrantEffects,
} from "../../scripts/rules/usage-parameters.mjs";
import { deriveUsageSettings, resolveUsageSettings, usageDerivationApplies } from "../../scripts/rules/usage-skill-sync.mjs";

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

    it("一般技能だけの組み合わせは導くものが無いので「-」", () => {
        expect(deriveTiming([general("g")])).toEqual(BLANK_PARAMETERS.timing);
    });

    it("解説参照は「その他」へ(KI-033)・「その他」は自由記入を写す・選んだ種別と無関係な副欄は落とす", () => {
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

    it("値が無ければ「-」・技能でない参加者は数えない", () => {
        expect(deriveTarget([general("g")])).toEqual(BLANK_PARAMETERS.target);
        expect(deriveUsageParameters(usage(), { skills: [{ id: "w", type: "weapon", system: { target: "self" } }] }).target)
            .toEqual(BLANK_PARAMETERS.target);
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
    });

    it("種類の違う実値が並べば「-」", () => {
        expect(deriveTargetValue([style("a", { targetValue: "control" }), style("b", { targetValue: "achievement" })]))
            .toEqual(BLANK_PARAMETERS.targetValue);
    });

    it("「なし」は未設定と区別する・何も無ければ「-」", () => {
        expect(deriveTargetValue([style("a", { targetValue: "none" })]).targetValue).toBe("none");
        expect(deriveTargetValue([general("g")])).toEqual(BLANK_PARAMETERS.targetValue);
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

    const ar = { type: "actionRank", itemId: "", resource: "uses", amount: 1 };
    const bounty = amount => ({ type: "bounty", itemId: "", resource: "uses", amount });

    it("AR を消費する参加技能があれば AR 1 の行を1つだけ書き入れる(2026-12-06)", () => {
        const plan = planAutoConsumeTargets({ consumeTargets: [] }, [{ key: "", consumesAr: true }, { key: "b", consumesAr: true }]);
        expect(plan.consumeTargets).toEqual([ar]);
        expect(plan.autoConsumeItemIds).toEqual([AUTO_AR_MARK]);
        expect(planAutoConsumeTargets(plan, [{ key: "", consumesAr: true }]).changed).toBe(false);
    });

    it("AR の消費を無くす参加技能があれば AR の行を書き入れず、後から加われば自動の行を外す", () => {
        expect(planAutoConsumeTargets({ consumeTargets: [] }, [{ key: "", consumesAr: true }, { key: "w", waivesAr: true }]).consumeTargets).toEqual([]);
        const first = planAutoConsumeTargets({ consumeTargets: [] }, [{ key: "", consumesAr: true }]);
        const waived = planAutoConsumeTargets(first, [{ key: "", consumesAr: true }, { key: "w", waivesAr: true }]);
        expect(waived.consumeTargets).toEqual([]);
        expect(waived.autoConsumeItemIds).toEqual([]);
    });

    it("手で入れた AR の行(パリーの代償など)は、自動の記録が無ければ外さず、二重にも足さない", () => {
        const manual = { consumeTargets: [ar] };
        expect(planAutoConsumeTargets(manual, [{ key: "", consumesAr: true }])).toMatchObject({ consumeTargets: [ar], autoConsumeItemIds: [] });
        expect(planAutoConsumeTargets(manual, [{ key: "w", waivesAr: true }]).consumeTargets).toEqual([ar]);
    });

    it("報酬点は参加技能の量の合計を1行にし、組み合わせに合わせて量を直す・外す", () => {
        const first = planAutoConsumeTargets({ consumeTargets: [] }, [{ key: "", bountyCost: 3 }, { key: "b", bountyCost: 2 }]);
        expect(first.consumeTargets).toEqual([bounty(5)]);
        expect(first.autoConsumeItemIds).toEqual([`${AUTO_BOUNTY_MARK}5`]);
        const fewer = planAutoConsumeTargets(first, [{ key: "", bountyCost: 3 }]);
        expect(fewer.consumeTargets).toEqual([bounty(3)]);
        expect(fewer.autoConsumeItemIds).toEqual([`${AUTO_BOUNTY_MARK}3`]);
        expect(planAutoConsumeTargets(fewer, []).consumeTargets).toEqual([]);
    });

    it("手で量を変えた報酬点の行は直さず、手で入れた行があれば足さない", () => {
        const edited = planAutoConsumeTargets({ consumeTargets: [bounty(7)], autoConsumeItemIds: [`${AUTO_BOUNTY_MARK}5`] }, [{ key: "", bountyCost: 3 }]);
        expect(edited.consumeTargets).toEqual([bounty(7)]);
        expect(planAutoConsumeTargets({ consumeTargets: [bounty(7)] }, [{ key: "", bountyCost: 3 }]).consumeTargets).toEqual([bounty(7)]);
    });

    it("使用回数の行と AR・報酬点の行は別々に記録する", () => {
        const plan = planAutoConsumeTargets({ consumeTargets: [] }, [{ key: "", isLimit: true, consumesAr: true, bountyCost: 1 }]);
        expect(plan.consumeTargets).toEqual([{ type: "item", itemId: "", resource: "uses", amount: 1 }, ar, bounty(1)]);
        expect(plan.autoConsumeItemIds).toEqual(["", AUTO_AR_MARK, `${AUTO_BOUNTY_MARK}1`]);
        const without = planAutoConsumeTargets(plan, [{ key: "" }]);
        expect(without.consumeTargets).toEqual([]);
    });

    it("consumeParticipant: 技能の記載から参加者を作る", () => {
        const item = { id: "x", system: { uses: { isLimit: true }, consumesAr: true, bountyCost: 2.7 } };
        expect(consumeParticipant(item, "p")).toEqual({ key: "x", isLimit: true, consumesAr: true, waivesAr: false, bountyCost: 2 });
        expect(consumeParticipant(item, "x").key).toBe("");
    });

    it("変化が無ければ changed は偽(冪等)", () => {
        const first = planAutoConsumeTargets({ consumeTargets: [] }, [limited("")]);
        const again = planAutoConsumeTargets(first, [limited("")]);
        expect(again.changed).toBe(false);
        expect(again.consumeTargets).toEqual(first.consumeTargets);
    });
});

describe("deriveGrantEffects(技能の適用される効果を用途の一覧へ)", () => {
    const attack = extra => usage({ type: "physicalAttack", effects: [], damageEffects: [], ...extra });

    it("参加スタイル技能の一覧を、自動の印を付けて入れる(親の効果は itemId 空)", () => {
        const parent = style("p", { grantEffects: ["pe"] });
        const a = style("a", { grantEffects: ["ae", ""], grantDamageEffects: ["ad"] });
        const out = deriveGrantEffects(attack(), [parent, a], "p");
        expect(out.effects).toEqual([{ itemId: "", effectId: "pe" }, { itemId: "a", effectId: "ae" }]);
        expect(out.autoEffects).toEqual([":pe", "a:ae"]);
        expect(out.damageEffects).toEqual([{ itemId: "a", effectId: "ad" }]);
        expect(out.autoDamageEffects).toEqual(["a:ad"]);
    });

    it("手で入れた行は残し、同じ効果を二重に入れない(手で入れた行は自動の印を持たない)", () => {
        const a = style("a", { grantEffects: ["ae"] });
        const manual = [{ itemId: "w", effectId: "we" }, { itemId: "a", effectId: "ae" }];
        const out = deriveGrantEffects(attack({ effects: manual }), [a], "p");
        expect(out.effects).toEqual(manual);
        expect(out.autoEffects).toEqual([]);
    });

    it("外した技能の自動の行だけを外す", () => {
        const a = style("a", { grantEffects: ["ae"] });
        const before = attack({
            effects: [{ itemId: "w", effectId: "we" }, { itemId: "a", effectId: "ae" }, { itemId: "b", effectId: "be" }],
            autoEffects: ["a:ae", "b:be"],
        });
        const out = deriveGrantEffects(before, [a], "p");
        expect(out.effects).toEqual([{ itemId: "w", effectId: "we" }, { itemId: "a", effectId: "ae" }]);
        expect(out.autoEffects).toEqual(["a:ae"]);
    });

    it("ダメージ時の一覧は攻撃の用途だけに入れる。一般技能は一覧を持たない", () => {
        const a = style("a", { grantEffects: ["ae"], grantDamageEffects: ["ad"] });
        const g = general("g", { grantEffects: ["ge"] });
        const out = deriveGrantEffects(usage({ type: "check" }), [a, g], "p");
        expect(out.effects).toEqual([{ itemId: "a", effectId: "ae" }]);
        expect(out.damageEffects).toEqual([]);
    });

    it("用途へ書き入れる(deriveUsageSettings)。変わらなければ書き換えない", () => {
        const parent = style("p", { grantEffects: ["pe"] });
        const first = deriveUsageSettings(usage({ effects: [] }), parent, () => null);
        expect(first.changed).toBe(true);
        expect(first.usage.effects).toEqual([{ itemId: "", effectId: "pe" }]);
        expect(first.usage.autoEffects).toEqual([":pe"]);
        expect(deriveUsageSettings(first.usage, parent, () => null).changed).toBe(false);
    });

    it("親の効果の印はアクターへ取り込んで親の ID が変わっても保たれる(親の ID で入っていても同じ効果)", () => {
        const parent = style("p2", { grantEffects: ["pe"] });
        const out = deriveGrantEffects(usage({ effects: [{ itemId: "p2", effectId: "pe" }] }), [parent], "p2");
        expect(out.effects).toEqual([{ itemId: "p2", effectId: "pe" }]);
        expect(out.autoEffects).toEqual([]);
    });
});
