import { describe, it, expect } from "vitest";
import "../../setup.mjs";

// キャラクターの防御力への加算(2026-12-13 計画 タスク9: 〈ハードロック〉・邪血紋・パリングエッジ 等)
const { parseEffectTargetKey } = await import("../../../scripts/data/item/helpers.mjs");
const { CharacterBaseDataModel } = await import("../../../scripts/data/actor/common/character-base.mjs");
const { addCharacterDefence, defenceForType } = await import("../../../scripts/rules/damage.mjs");

describe("system.characterDefence.<S|P|I>", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.characterDefence.S")).toMatchObject({ scope: "characterDefence", selector: "S" });
        expect(parseEffectTargetKey("system.characterDefence.X")).toBeNull();
    });
    it("品自身の防御力のキー system.defence.S は今までどおり品自身を指す", () => {
        expect(parseEffectTargetKey("system.defence.S")).toMatchObject({ scope: "self", path: "defence.S" });
    });
    it("着地先はアクターの characterDefence", () => {
        const actor = { documentName: "Actor", items: [] };
        const self = Object.create(CharacterBaseDataModel.prototype);
        self.parent = actor;
        expect(self._resolveBuffApplications(parseEffectTargetKey("system.characterDefence.P"), actor))
            .toEqual([{ doc: actor, totalPath: "characterDefence.P" }]);
    });
    it("S の防御力に＋2 があると、S のダメージで防御力が2増え、P では増えない", () => {
        const total = addCharacterDefence({ S: 3, P: 1, I: 0 }, { S: 2, P: 0, I: 0 });
        expect(defenceForType(total, "S")).toBe(5);
        expect(defenceForType(total, "P")).toBe(1);
    });
    it("加算が無ければ防具の合計のまま", () => {
        expect(addCharacterDefence({ S: 3, P: 1, I: 0 }, undefined)).toEqual({ S: 3, P: 1, I: 0 });
    });
});
