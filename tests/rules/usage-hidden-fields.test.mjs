import { describe, it, expect } from "vitest";
import { MockArrayField, MockSchemaField } from "../setup.mjs";

// 用途で、切り替えによって非表示になる項目を戻す(2026-12-06 ユーザー方針「例外はありません」)
const { hiddenUsageFields, withUsageHiddenResets, usageEnvOf } = await import("../../scripts/rules/usage-hidden-fields.mjs");
const { UsageTemplate } = await import("../../scripts/data/item/common/usage.mjs");

const entryFields = UsageTemplate.defineSchema().actions.element.fields;
const fieldAt = path => path.split(".").reduce((f, k) => f?.fields?.[k] ?? (f?.[k]), entryFields);
const initialOf = field => {
    if (field instanceof MockSchemaField) return Object.fromEntries(Object.entries(field.fields).map(([k, f]) => [k, initialOf(f)]));
    const init = field?.options?.initial;
    if (typeof init === "function") return init();
    if (init !== undefined) return init;
    if (field instanceof MockArrayField) return [];
    return undefined;
};
const paths = (usage, env) => hiddenUsageFields(usage, env).map(f => f.path);
const outfit = { parentType: "general", isExtraOutfit: false };

describe("戻す値はスキーマの初期値", () => {
    it("規則に出てくるすべての項目で、戻す値とスキーマの初期値が一致する", () => {
        const states = [
            [{ type: "treatment", executionForm: "declaration" }, {}],
            [{ type: "npcAcquire", acquireMode: "troop" }, outfit],
            [{ type: "npcAcquire", acquireMode: "extra" }, { parentType: "styleSkill" }],
            [{ type: "physicalAttack", damageBonusSelfCondition: { kind: "none" } }, {}],
            [{ type: "miracleDefence", defenceAction: "cure" }, {}],
            [{ type: "check" }, { noCombo: true }],
        ];
        const seen = new Set();
        for (const [usage, env] of states) {
            for (const { path, value } of hiddenUsageFields(usage, env)) {
                seen.add(path);
                const field = fieldAt(path);
                expect(field, path).toBeDefined();
                const initial = initialOf(field);
                if (initial !== undefined) expect(value, path).toEqual(initial);
            }
        }
        expect(seen.size).toBeGreaterThan(20);
    });
});

describe("hiddenUsageFields()", () => {
    it("発動: 選んだ値で出ない入力", () => {
        const p = paths({ type: "check", timing: { value: "action" }, target: "self", range: "close", targetValue: "number" });
        expect(p).toEqual(expect.arrayContaining(["timing.processName", "timing.timingOther", "targetOther", "rangeOther", "targetValueOther"]));
        expect(p).not.toContain("timing.actionName");
        expect(p).not.toContain("targetValueNumber");
        expect(p).not.toContain("rangeMax"); // 至近は幅を持てる
    });
    it("治療・NPC取得の宣言形は、参加技能と「判定」の欄を戻す(判定形・宣言タイプでは戻さない)", () => {
        const decl = paths({ type: "treatment", executionForm: "declaration" });
        expect(decl).toEqual(expect.arrayContaining(["baseSkillRef", "skillRefs", "ignoreComboSkills", "checkBonusSelf", "checkBonuses", "requiresVehicle", "checkKind"]));
        expect(paths({ type: "treatment", executionForm: "check", requiresVehicle: true })).not.toContain("skillRefs");
        // 宣言タイプは作成時から参加技能の欄を持たない(切り替えで隠れる項目ではない)
        expect(paths({ type: "declaration", executionForm: "check" })).not.toContain("checkBonusSelf");
    });
    it("使用ヴィークルは「ヴィークル準備時」がオフなら戻す", () => {
        expect(paths({ type: "check", requiresVehicle: false })).toContain("vehicleRef");
        expect(paths({ type: "check", requiresVehicle: true })).not.toContain("vehicleRef");
    });
    it("組み合わせ不可の技能の用途は、組み合わせ技能・無視する指定技能を戻す(ベース技能は残す)", () => {
        const p = paths({ type: "check" }, { noCombo: true });
        expect(p).toEqual(expect.arrayContaining(["skillRefs", "ignoreComboSkills", "autoRequiredSkillIds"]));
        expect(p).not.toContain("baseSkillRef");
    });
    it("NPC取得: 技能・組み合わせは取得先を持たない。アウトフィットは取得類型ごと", () => {
        expect(paths({ type: "npcAcquire" }, { parentType: "styleSkill" }))
            .toEqual(expect.arrayContaining(["acquireMode", "acquireItemRefs", "acquireActorRef", "acquireCount"]));
        expect(paths({ type: "npcAcquire", acquireMode: "extra" }, outfit)).toEqual(expect.arrayContaining(["acquireActorRef", "acquireCount"]));
        expect(paths({ type: "npcAcquire", acquireMode: "extra" }, outfit)).not.toContain("acquireItemRefs");
        expect(paths({ type: "npcAcquire", acquireMode: "extra" }, { ...outfit, isExtraOutfit: true })).toContain("acquireItemRefs");
        expect(paths({ type: "npcAcquire", acquireMode: "troop" }, outfit)).toEqual(expect.arrayContaining(["acquireItemRefs", "acquireCount"]));
        expect(paths({ type: "npcAcquire", acquireMode: "bunshin" }, outfit)).toEqual(expect.arrayContaining(["acquireItemRefs", "acquireActorRef"]));
        expect(paths({ type: "npcAcquire", acquireMode: "bunshin" }, outfit)).not.toContain("acquireCount");
    });
    it("攻撃のダメージ修正値の対象条件と、神業の防御の動作", () => {
        expect(paths({ type: "mentalAttack", damageBonusSelfCondition: { kind: "wet" } })).toContain("damageBonusSelfCondition.key");
        expect(paths({ type: "mentalAttack", damageBonusSelfCondition: { kind: "wet" } })).not.toContain("damageBonusSelfCondition.mode");
        expect(paths({ type: "miracleDefence", defenceAction: "negate" })).toEqual(expect.arrayContaining(["defenceScope", "defenceCategories"]));
        expect(paths({ type: "miracleDefence", defenceAction: "prevent" })).toContain("negateMiracle");
    });
});

describe("withUsageHiddenResets()", () => {
    it("戻すものが無ければ同じオブジェクトを返す", () => {
        const usage = { type: "check", timing: { value: "blank", actionName: "blank", processName: "blank", timingOther: "" },
            target: "blank", targetOther: "", range: "blank", rangeMax: "none", rangeOther: "", targetValue: "blank",
            targetValueNumber: 0, targetValueOther: "", requiresVehicle: false, vehicleRef: { itemId: "" } };
        expect(withUsageHiddenResets(usage)).toBe(usage);
    });
    it("隠れた項目と行の中の出し分けを戻し、元の用途は変えない", () => {
        const usage = { type: "treatment", executionForm: "declaration", baseSkillRef: { itemId: "a" }, skillRefs: [{ itemId: "b" }],
            target: "self", targetOther: "残骸", requiresVehicle: true, vehicleRef: { itemId: "v" },
            consumeTargets: [{ type: "actionRank", itemId: "x", resource: "ammo", amount: 1 }],
            confrontation: [{ value: "dodge", name: "回避", skillDict: "d", skillGroup: "", skillSub: "" }] };
        const next = withUsageHiddenResets(usage);
        expect(next).toMatchObject({ baseSkillRef: { itemId: "" }, skillRefs: [], targetOther: "", requiresVehicle: false,
            vehicleRef: { itemId: "" }, consumeTargets: [{ type: "actionRank", itemId: "", resource: "uses", amount: 1 }],
            confrontation: [{ value: "dodge", name: "", skillDict: "", skillGroup: "", skillSub: "" }] });
        expect(usage.skillRefs).toEqual([{ itemId: "b" }]);
    });
    it("技能名の対決の行と、攻撃のダメージ修正の行の対象条件", () => {
        const usage = { type: "physicalAttack",
            confrontation: [{ value: "skillName", name: "回避", skillDict: "d", skillGroup: "g", skillSub: "" }],
            damageBonuses: [{ formula: "2", targetCondition: { kind: "none", mode: "include", key: "x" } }] };
        const next = withUsageHiddenResets(usage);
        expect(next.confrontation).toBe(usage.confrontation);
        expect(next.damageBonuses[0].targetCondition).toEqual({ kind: "none", mode: "exclude", key: "" });
    });
});

describe("消費先「使用武器」の行(2026-12-09)", () => {
    it("物理攻撃では資源を残弾に揃える", () => {
        const usage = { type: "physicalAttack", consumeTargets: [
            { type: "item", itemId: "@weapons", resource: "uses", amount: 1 },
            { type: "item", itemId: "@weaponsFA", resource: "ammo", amount: 1 }] };
        expect(withUsageHiddenResets(usage).consumeTargets).toEqual([
            { type: "item", itemId: "@weapons", resource: "ammo", amount: 1 },
            { type: "item", itemId: "@weaponsFA", resource: "ammo", amount: 1 }]);
    });
    it("使用武器（個数）の資源は個数に揃える(2026-12-13)", () => {
        const usage = { type: "physicalAttack", consumeTargets: [{ type: "item", itemId: "@weaponsQty", resource: "ammo", amount: 1 }] };
        expect(withUsageHiddenResets(usage).consumeTargets).toEqual([{ type: "item", itemId: "@weaponsQty", resource: "quantity", amount: 1 }]);
    });
    it("物理攻撃でなければ選べないので、このアイテム自身の使用回数に戻す", () => {
        const usage = { type: "check", consumeTargets: [{ type: "item", itemId: "@weapons", resource: "ammo", amount: 2 }] };
        expect(withUsageHiddenResets(usage).consumeTargets).toEqual([{ type: "item", itemId: "", resource: "uses", amount: 2 }]);
    });
});

describe("消費行の解決前／解決後(2026-12-13)", () => {
    it("判定を行わない用途では解決前に戻す", () => {
        const usage = { type: "declaration", consumeTargets: [{ type: "bounty", itemId: "", resource: "uses", amount: "1", timing: "after" }] };
        expect(withUsageHiddenResets(usage).consumeTargets[0].timing).toBe("before");
    });
    it("判定を行う用途では残す", () => {
        const usage = { type: "check", consumeTargets: [{ type: "bounty", itemId: "", resource: "uses", amount: "1", timing: "after" }] };
        expect(withUsageHiddenResets(usage).consumeTargets[0].timing).toBe("after");
    });
});

describe("【AR】・【CSカレント】の増減の行", () => {
    const row = { resource: "actionRank", recipient: "self", mode: "add", amount: "-1", when: "damage" };
    it("攻撃では「誰の」を出さないので対象に戻す。「いつ」は残す", () => {
        const r = withUsageHiddenResets({ type: "physicalAttack", resourceChanges: [row] }).resourceChanges[0];
        expect(r.recipient).toBe("target");
        expect(r.when).toBe("damage");
    });
    it("攻撃でなければ「いつ」を出さないので「命中したとき」に戻す。「誰の」は残す", () => {
        const r = withUsageHiddenResets({ type: "check", resourceChanges: [row] }).resourceChanges[0];
        expect(r.when).toBe("hit");
        expect(r.recipient).toBe("self");
    });
});

describe("usageEnvOf()", () => {
    it("親の型・小分類エキストラ・組み合わせ不可", () => {
        expect(usageEnvOf({ documentName: "Item", type: "general", system: { minorCategory: "extra" } }))
            .toEqual({ parentType: "general", isExtraOutfit: true, noCombo: false });
        expect(usageEnvOf({ documentName: "Item", type: "styleSkill", system: { noCombo: true } }).noCombo).toBe(true);
        expect(usageEnvOf({ documentName: "Actor", type: "cast", system: {} }).noCombo).toBe(false);
    });
});
