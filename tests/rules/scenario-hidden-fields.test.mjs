import { describe, it, expect } from "vitest";
import { resetHandoutRow, resetSceneRow, resetDamageGrantRow } from "../../scripts/rules/scenario-hidden-fields.mjs";
import { normalizeSceneRow } from "../../scripts/rules/session.mjs";
import { newDamageGrantPreset } from "../../scripts/session/request-presets.mjs";

// アクトシートで、切り替えによって非表示になる項目を戻す(2026-12-06 ユーザー方針「例外はありません」)
describe("resetHandoutRow()", () => {
    const row = { id: "h", recommendedStyle: "@free", title: "名", actConnectionType: "pc",
        actConnection: "相手", actConnectionHandoutId: "h2", actConnectionUuid: "Item.x" };
    it("コネは選んだ指定方法の欄だけを残し、ハンドアウト名は自由記述のときだけ", () => {
        expect(resetHandoutRow(row)).toEqual({ ...row, actConnection: "", actConnectionUuid: "" });
        expect(resetHandoutRow({ ...row, recommendedStyle: "@common" }).title).toBe("");
    });
    it("指定方法が未指定・不正なら自由記述として扱う", () => {
        expect(resetHandoutRow({ actConnectionType: "", actConnection: "相手", actConnectionUuid: "Item.x" }))
            .toEqual({ actConnectionType: "", actConnection: "相手", actConnectionUuid: "" });
    });
    it("キーハンドアウトの中も同じに戻し、使わないときは中身ごと外す", () => {
        const withKey = { recommendedStyle: "s", keyHandout: { recommendedStyle: "s", title: "k", actConnectionType: "npc", actConnection: "x", actConnectionUuid: "u" } };
        expect(resetHandoutRow(withKey, { useKeyHandouts: true }).keyHandout).toMatchObject({ title: "", actConnection: "", actConnectionUuid: "u" });
        expect(resetHandoutRow(withKey, { useKeyHandouts: false })).not.toHaveProperty("keyHandout");
    });
    it("戻すものが無ければ同じ行", () => {
        const plain = { recommendedStyle: "s", title: "", actConnectionType: "free", actConnection: "a" };
        expect(resetHandoutRow(plain)).toBe(plain);
    });
});

describe("resetSceneRow()", () => {
    const initial = normalizeSceneRow({ id: "s" });
    it("戻す値は新しいシーン行の値と同じ", () => {
        const dirty = { ...initial, kind: "rotation", eventCondition: "x", playerHandoutId: "h", area: "green", appearanceMode: "none",
            appearanceValue: 9 };
        const reset = resetSceneRow(dirty);
        for (const k of ["eventCondition", "playerHandoutId", "playerUserId", "isMasterScene", "player", "area", "appearanceMode", "appearanceValue"]) {
            expect(reset[k], k).toEqual(initial[k]);
        }
    });
    it("エリアがあれば登場判定の選び方と数値、数値指定以外なら数値、登場不可なら指定技能", () => {
        expect(resetSceneRow({ kind: "normal", area: "green", appearanceMode: "fixed", appearanceValue: 8 }))
            .toMatchObject({ appearanceMode: "unset", appearanceValue: null });
        expect(resetSceneRow({ kind: "normal", area: "", appearanceMode: "unset", appearanceValue: 8 }).appearanceValue).toBeNull();
        expect(resetSceneRow({ kind: "normal", area: "", appearanceMode: "fixed", appearanceValue: 8 }).appearanceValue).toBe(8);
        expect(resetSceneRow({ kind: "normal", area: "", appearanceMode: "none", appearanceSkills: ["a"] }).appearanceSkills).toEqual([]);
        expect(resetSceneRow({ kind: "event", eventCondition: "x" }).eventCondition).toBe("x");
    });
});

describe("resetDamageGrantRow()", () => {
    const initial = newDamageGrantPreset();
    it("種別は物理のときだけ、カード×精神・社会はダメージ欄ごと戻す(戻す値は新しい行の値)", () => {
        expect(resetDamageGrantRow({ category: "mental", mode: "fixed", damageType: "S", value: 3 })).toMatchObject({ damageType: initial.damageType, value: 3 });
        expect(resetDamageGrantRow({ category: "social", mode: "card", damageType: "S", value: 3 })).toMatchObject({ damageType: initial.damageType, value: initial.value });
        const physical = { category: "physical", mode: "card", damageType: "S", value: 3 };
        expect(resetDamageGrantRow(physical)).toBe(physical);
    });
});
