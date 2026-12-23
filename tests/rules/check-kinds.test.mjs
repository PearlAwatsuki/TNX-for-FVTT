import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 判定の種類(正体を看破する判定・正体を隠す判定・住宅オプションを解除する判定・運命を占う判定 ほか)と、
// 購入判定で買うものの分類を、修正の行の条件で読む(一覧 B-5)
const { checkContextConditionsMet, parseEffectTargetKey, gatherControlAgainstSources, gatherCheckTargetValueSources } =
    await import("../../scripts/data/item/helpers.mjs");
const { CHECK_KINDS, SELECTABLE_CHECK_KINDS, checkKindOf, controlTargetForKind, identityDetectTargetValue } =
    await import("../../scripts/rules/check-kinds.mjs");

const eff = (name, key, value, extra = {}) => ({ identity: name, name, active: true, stackable: false, bearer: null,
    changes: [{ key, value: String(value), ...extra }] });

describe("判定の種類の条件 kind.<種類>", () => {
    it("この判定の種類が合うときだけ乗る", () => {
        const e = eff("フーダニット", "", 0);
        expect(checkContextConditionsMet("system.check.stealth[kind.identityHide==1]", e, { checkKind: "identityHide" })).toBe(true);
        expect(checkContextConditionsMet("system.check.stealth[kind.identityHide==1]", e, { checkKind: "" })).toBe(false);
        expect(checkContextConditionsMet("system.check.stealth[kind.identityHide==1]", e, null)).toBe(false);
    });
    it("| で区切ると、どれか(モナハン＝変装を見破る・隠匿しているものを見つける)", () => {
        const e = eff("モナハン", "", 0);
        const key = "system.check.perception[kind.identityDetect|concealedDetect==1]";
        expect(checkContextConditionsMet(key, e, { checkKind: "concealedDetect" })).toBe(true);
        expect(checkContextConditionsMet(key, e, { checkKind: "identityDetect" })).toBe(true);
        expect(checkContextConditionsMet(key, e, { checkKind: "fortune" })).toBe(false);
    });
});

describe("購入判定で買うものの分類 purchase.cat.<分類>", () => {
    const e = eff("ファクトリーセル", "", 0);
    const key = "system.check.purchase[purchase.cat.drug==1]";
    it("買うものの小分類・大分類・副分類で読む", () => {
        expect(checkContextConditionsMet(key, e, { purchaseItem: { majorCategory: "item", minorCategory: "drug", additionalCategories: [] } })).toBe(true);
        expect(checkContextConditionsMet(key, e, { purchaseItem: { majorCategory: "item", minorCategory: "food", additionalCategories: [] } })).toBe(false);
        expect(checkContextConditionsMet(key, e, { purchaseItem: { majorCategory: "item", minorCategory: "tool", additionalCategories: [{ major: "item", minor: "drug" }] } })).toBe(true);
    });
    it("購入判定でなければ乗らない", () => {
        expect(checkContextConditionsMet(key, e, { purchaseItem: null })).toBe(false);
    });
});

describe("判定の種類を決める", () => {
    it("選んだ種類が先。選んでいなければ、登場判定・情報収集判定・購入判定の入口から決まる", () => {
        expect(checkKindOf({ checkKind: "fortune" })).toBe("fortune");
        expect(checkKindOf({ appearance: { area: "" } })).toBe("appearance");
        expect(checkKindOf({ infoGathering: { title: "x" } })).toBe("information");
        expect(checkKindOf({ purchase: { uuid: "x" } })).toBe("purchase");
        expect(checkKindOf({ usageType: "purchase" })).toBe("purchase");
        expect(checkKindOf({})).toBe("");
    });
    it("判定ダイアログで選べる種類は、入口で決まるもの(登場・情報収集・購入)を除いたもの", () => {
        expect(SELECTABLE_CHECK_KINDS.map(k => k.key)).toEqual(["identityDetect", "identityHide", "concealedDetect", "housingOptionDisable", "fortune",
            "personSearch", "objectSearch", "housingSecurityDisable", "securityDisable", "intrusion", "dangerSense", "hideSelf",
            "tracking", "trackingResist", "visual", "request"]);
        expect(CHECK_KINDS.identityDetect).toBe("正体・変装を看破する判定");
    });
});

describe("正体を看破する判定の目標値", () => {
    it("対象が1体なら、その対象の制御値を目標値にする(自分は対象に数えない)", () => {
        const t = { uuid: "Actor.b", name: "B" };
        expect(controlTargetForKind("identityDetect", [t], "Actor.a")).toEqual(t);
        expect(controlTargetForKind("identityDetect", [{ uuid: "Actor.a", name: "A" }, t], "Actor.a")).toEqual(t);
        expect(controlTargetForKind("identityDetect", [t, { uuid: "Actor.c", name: "C" }], "Actor.a")).toBe(null);
        expect(controlTargetForKind("identityHide", [t], "Actor.a")).toBe(null);
    });
    it("対象の制御値に、対象の効果の system.controlAgainst.identityDetect を足す(偽装技能・ミメティック)", () => {
        const effects = [eff("人化", "system.controlAgainst.identityDetect", 8), eff("ミメティック", "system.controlAgainst.identityDetect", 2),
            eff("護部", "system.controlAgainst.physical", 3)];
        const rows = gatherControlAgainstSources(effects, "identityDetect", Number, null, { settle: false });
        expect(rows.map(r => r.value)).toEqual([8, 2]);
        expect(identityDetectTargetValue(7, rows)).toBe(17);
    });
    it("上書きは、制御値に修正を足した後の目標値に効く(スタンフォード＝目標値はこのアウトフィットの隠匿値)", () => {
        const effects = [eff("人化", "system.controlAgainst.identityDetect", 8),
            eff("スタンフォード", "system.controlAgainst.identityDetect", 14, { type: "override" })];
        const rows = gatherControlAgainstSources(effects, "identityDetect", Number, null, { settle: false });
        expect(identityDetectTargetValue(7, rows)).toBe(14);
    });
    it("キーを読む", () => {
        expect(parseEffectTargetKey("system.controlAgainst.identityDetect")).toMatchObject({ scope: "controlAgainst", selector: "identityDetect" });
        expect(parseEffectTargetKey("system.controlAgainst.fortune")).toBe(null);
    });
});

describe("判定の目標値への修正 system.check.targetValue(大盛り・特盛り)", () => {
    it("キーを読む", () => {
        expect(parseEffectTargetKey("system.check.targetValue[purchase.cat.food==1]")).toMatchObject({ scope: "checkTargetValue" });
    });
    it("条件に合う行だけ集める", () => {
        const effects = [eff("大盛り", "system.check.targetValue[purchase.cat.food==1]", 5), eff("x", "system.check.all", 2)];
        const food = { checkKind: "purchase", purchaseItem: { majorCategory: "item", minorCategory: "food", additionalCategories: [] } };
        expect(gatherCheckTargetValueSources(effects, Number, food).map(r => [r.name, r.value])).toEqual([["大盛り", 5]]);
        expect(gatherCheckTargetValueSources(effects, Number, { checkKind: "purchase", purchaseItem: { minorCategory: "drug" } })).toEqual([]);
    });
});
