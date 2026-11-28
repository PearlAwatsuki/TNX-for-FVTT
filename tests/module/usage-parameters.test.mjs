/**
 * 用途の設定の導出と上書き(2026-11-28 ユーザー裁定・正本 llm-wiki Usage_System「用途設定の導出と上書き」)。
 * 期待値の根拠:
 * - 項目ごとの上書きのフラグ: 偽=組み合わせた技能から導いた値・真=用途に保存した値(「項目ごとにおいてください」)
 * - フラグを持つのはタイミング・対象・射程・目標値・対決だけ(加算で決まる項目は持たない)
 * - 既存の用途はフラグ偽で始まり、保存値は消さない(「既存の用途は全てオフで問題無いです」)
 * - 消費は導出結果を消費先の設定へ書き入れ、実行時は保存された行だけが消費を担保する
 * - 優先度そのもの(対象: 自身>単体※>…、射程: 至近※>武器>…、目標値: 数値の最大)は
 *   Check_Rules「組み合わせ後の対象」「組み合わせ後の射程」(usage-autofill.mjs のテストが正本)
 */
import { describe, it, expect } from "vitest";
import { deriveUsageParameters, applyUsageParameters, planAutoConsumeTargets, USAGE_OVERRIDE_FIELDS }
    from "../../scripts/rules/usage-parameters.mjs";
import { resolveUsageSettings } from "../../scripts/rules/usage-skill-sync.mjs";

const skill = (id, system = {}, type = "styleSkill") => ({ id, name: id, type, system: {
    identificationKey: id, timing: [{ value: "action", actionName: "major" }],
    target: "single", isFixedTarget: false, range: "close", isFixedRange: false,
    targetValue: "blank", confrontation: [], ...system,
} });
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

describe("deriveUsageParameters(参加技能からの導出)", () => {
    it("参加技能の優先度で対象・射程・目標値を、ベース技能でタイミングを導く", () => {
        const a = skill("a", { target: "single", isFixedTarget: true, range: "short",
            targetValue: "number", targetValueNumber: 12, timing: [{ value: "action", actionName: "major" }] });
        const b = skill("b", { target: "team", range: "close", isFixedRange: true,
            targetValue: "number", targetValueNumber: 14 });
        const d = deriveUsageParameters(usage(), { skills: [a, b], baseId: "a" });
        expect(d.target).toEqual({ target: "single", isFixedTarget: true, targetOther: "" }); // 単体※ > チーム
        expect(d.range).toMatchObject({ range: "close", isFixedRange: true, rangeMax: "none" }); // 至近※が最優先
        expect(d.targetValue).toMatchObject({ targetValue: "number", targetValueNumber: 14 }); // 数値の最大
        expect(d.timing).toMatchObject({ value: "action", actionName: "major" }); // ベース技能のタイミング
    });

    it("参加技能が値を持たない項目は導かない(null)", () => {
        const d = deriveUsageParameters(usage(), { skills: [skill("a", { target: "blank", range: "blank", timing: [] })], baseId: "a" });
        expect(d).toMatchObject({ target: null, range: null, targetValue: null, timing: null });
    });

    it("技能でない参加者(アウトフィット等)からは導かない", () => {
        const weapon = { id: "w", type: "weapon", system: { target: "self", range: "long" } };
        expect(deriveUsageParameters(usage(), { skills: [weapon], baseId: "w" })).toMatchObject({ target: null, range: null });
    });

    it("射程「武器」は使用武器の実射程へ解決する(解決手段が無ければ「武器」のまま)", () => {
        const a = skill("a", { range: "weapon" });
        expect(deriveUsageParameters(usage({ type: "physicalAttack" }), { skills: [a], baseId: "a" }).range.range).toBe("weapon");
        const d = deriveUsageParameters(usage({ type: "physicalAttack" }), { skills: [a], baseId: "a",
            resolveWeaponRange: () => ({ range: "short", rangeMax: "long" }) });
        expect(d.range).toMatchObject({ range: "short", rangeMax: "long" });
    });

    it("精神攻撃・社会攻撃は「射程：武器」を候補から除く(武器を持たない)", () => {
        const a = skill("a", { range: "weapon" }), b = skill("b", { range: "middle" });
        expect(deriveUsageParameters(usage({ type: "mentalAttack" }), { skills: [a, b], baseId: "a" }).range.range).toBe("middle");
    });

    it("NPC取得は目標値を導かない(モードで確定する)", () => {
        const a = skill("a", { targetValue: "number", targetValueNumber: 12 });
        expect(deriveUsageParameters(usage({ npcAcquire: true }), { skills: [a], baseId: "a" }).targetValue).toBeNull();
    });

    it("対決はタイプの既定行と参加スタイル技能の行を用途の行に合算し、リアクション系は合算しない", () => {
        const a = skill("a", { confrontation: [{ value: "mentalReaction", name: "" }] });
        const d = deriveUsageParameters(usage({ type: "physicalAttack", confrontation: [{ value: "dodge", name: "" }] }),
            { skills: [a], baseId: "a" });
        expect(d.confrontation.map(r => r.value)).toEqual(["dodge", "parry", "mentalReaction"]);
        expect(deriveUsageParameters(usage({ type: "reaction" }), { skills: [a], baseId: "a" }).confrontation).toBeNull();
    });
});

describe("applyUsageParameters(上書きのフラグ)", () => {
    const derived = { timing: { value: "action", actionName: "major", processName: "blank", timingOther: "" },
        target: { target: "team", isFixedTarget: false, targetOther: "" }, range: null,
        targetValue: { targetValue: "number", targetValueNumber: 14, targetValueOther: "" }, confrontation: null };

    it("フラグが偽の項目は導出値を使い、導けない項目は保存値のまま", () => {
        const local = usage(), effective = structuredClone(local);
        const applied = applyUsageParameters(effective, local, derived);
        expect(effective).toMatchObject({ target: "team", targetValueNumber: 14, range: "long" });
        expect(effective.timing.actionName).toBe("major");
        expect(applied).toEqual({ timing: true, target: true, range: false, targetValue: true, confrontation: false });
    });

    it("フラグが真の項目だけ用途に保存した値を使う", () => {
        const local = usage({ overrides: { target: true } }), effective = structuredClone(local);
        applyUsageParameters(effective, local, derived);
        expect(effective.target).toBe("self");
        expect(effective.targetValueNumber).toBe(14);
    });
});

describe("resolveUsageSettings への組み込み", () => {
    it("親技能と組み合わせ技能から導き、保存値は書き換えない", () => {
        const parent = skill("p", { target: "single", targetValue: "number", targetValueNumber: 10 });
        const b = skill("b", { target: "self", targetValue: "number", targetValueNumber: 13 });
        const input = usage({ skillRefs: [{ itemId: "b" }], target: "team" });
        const before = structuredClone(input);
        const result = resolveUsageSettings(input, parent, id => (id === "b" ? b : null));
        expect(result.effective).toMatchObject({ target: "self", targetValueNumber: 13 });
        expect(result.applied.target).toBe(true);
        expect(input).toEqual(before);
        expect(result.local.target).toBe("team");
    });

    it("上書きのフラグを立てた項目は保存値を使う(既存の用途はフラグが無い=偽から始まる)", () => {
        const parent = skill("p", { target: "single" });
        expect(resolveUsageSettings(usage({ target: "team" }), parent).effective.target).toBe("single");
        expect(resolveUsageSettings(usage({ target: "team", overrides: { target: true } }), parent).effective.target).toBe("team");
    });

    it("実効値を入れ直しても結果は変わらない(冪等)", () => {
        const parent = skill("p", { target: "single" });
        const first = resolveUsageSettings(usage(), parent);
        expect(resolveUsageSettings(first.effective, parent)).toEqual(first);
    });

    it("旧形式の用途(個別移行前)は導出せず保存値のまま", () => {
        const parent = skill("p", { target: "single" });
        const result = resolveUsageSettings(usage({ settingsVersion: 0, target: "team" }), parent);
        expect(result.effective.target).toBe("team");
        expect(result.applied.target).toBe(false);
    });

    it("射程「武器」の解決はアクターの文脈(options)から受け取る", () => {
        const parent = skill("p", { range: "weapon" });
        const result = resolveUsageSettings(usage({ type: "physicalAttack" }), parent, () => null,
            { resolveWeaponRange: () => ({ range: "middle", rangeMax: "none" }) });
        expect(result.effective.range).toBe("middle");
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

    it("変化が無ければ changed は偽(冪等)", () => {
        const first = planAutoConsumeTargets({ consumeTargets: [] }, [limited("")]);
        const again = planAutoConsumeTargets(first, [limited("")]);
        expect(again.changed).toBe(false);
        expect(again.consumeTargets).toEqual(first.consumeTargets);
    });
});
