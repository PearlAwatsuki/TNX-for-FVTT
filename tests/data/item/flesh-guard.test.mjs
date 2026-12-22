import { describe, it, expect } from "vitest";
import "../../setup.mjs";

// “生身”の受け値への加算(バンブーボーン・マッスルカーテン)
const { parseEffectTargetKey } = await import("../../../scripts/data/item/helpers.mjs");
const { CharacterBaseDataModel } = await import("../../../scripts/data/actor/common/character-base.mjs");
const { effectiveUnarmedGuardValue } = await import("../../../scripts/rules/parry-weapons.mjs");
const { buildFormulaData } = await import("../../../scripts/rules/tnx-formula.mjs");

describe("system.fleshGuard", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.fleshGuard")).toMatchObject({ scope: "fleshGuard" });
        expect(parseEffectTargetKey("system.fleshGuard.x")).toBeNull();
    });
    it("アイテム自身の受け値のキー system.guard.value は今までどおりアイテム自身を指す", () => {
        expect(parseEffectTargetKey("system.guard.value")).toMatchObject({ scope: "self", path: "guardValue" });
    });
    it("着地先はアクターの fleshGuard", () => {
        const actor = { documentName: "Actor", items: [] };
        const self = Object.create(CharacterBaseDataModel.prototype);
        self.parent = actor;
        expect(self._resolveBuffApplications(parseEffectTargetKey("system.fleshGuard"), actor))
            .toEqual([{ doc: actor, totalPath: "fleshGuard" }]);
    });
    it("生身のパリーの受け値と、式の生身の受け値に足す", () => {
        const actor = { system: { baseGuard: { value: 2, mod: 1 }, fleshGuard: 3 }, items: [] };
        expect(effectiveUnarmedGuardValue(actor)).toBe(6);
        expect(buildFormulaData(actor)["weapon-parry"].guard.value).toBe(6);
    });
    it("加算が無ければ基礎値＋修正値のまま", () => {
        expect(effectiveUnarmedGuardValue({ system: { baseGuard: { value: 2, mod: 1 } } })).toBe(3);
    });
});
