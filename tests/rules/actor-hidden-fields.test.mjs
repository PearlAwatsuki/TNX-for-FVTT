import { describe, it, expect } from "vitest";
import { hiddenActorFields, hasKagemushaStyle } from "../../scripts/rules/actor-hidden-fields.mjs";

// アクターで、切り替えによって非表示になる項目を戻す(2026-12-06 ユーザー方針「例外はありません」)
const paths = (type, system, env) => hiddenActorFields(type, system, env).map(f => f.path);

describe("hiddenActorFields()", () => {
    it("トループ: 「ワークスを設定」はトループのときだけ、人数とトループレベルは分身では出ない", () => {
        expect(paths("troop", { troopMode: "troop" })).toEqual([]);
        expect(paths("troop", { troopMode: "enigma" })).toEqual(["hasWorks"]);
        expect(paths("troop", { troopMode: "bunshin" })).toEqual(["hasWorks", "heads.value", "heads.max", "troopLevel"]);
        expect(paths("cast", { troopMode: "bunshin" })).toEqual([]);
    });
    it("宿主はカゲムシャのスタイルを持つときだけ", () => {
        expect(paths("cast", { host: { uuid: "a" } })).toEqual(["host"]);
        expect(paths("cast", { host: { uuid: "a" } }, { hasKagemusha: true })).toEqual([]);
    });
});

describe("hasKagemushaStyle()", () => {
    it("識別キー kagemusha のスタイルがあるか", () => {
        expect(hasKagemushaStyle([{ type: "style", system: { identificationKey: "kagemusha" } }])).toBe(true);
        expect(hasKagemushaStyle([{ type: "styleSkill", system: { identificationKey: "kagemusha" } }])).toBe(false);
        expect(hasKagemushaStyle([])).toBe(false);
    });
});
