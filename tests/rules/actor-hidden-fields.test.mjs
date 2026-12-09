import { describe, it, expect } from "vitest";
import { hiddenActorFields, hasKagemushaStyle, hiddenActorItems } from "../../scripts/rules/actor-hidden-fields.mjs";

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

describe("hiddenActorItems()（隠れた埋め込みアイテム・2026-12-10）", () => {
    const style = (id, system = {}) => ({ id, type: "style", system: { level: 1, isPersona: false, isKey: false, ...system } });
    const org = id => ({ id, type: "organization", system: {} });
    it("分身以外: 2つ目以降のスタイルを削除し、残る1つはレベル1・役割オフに戻す", () => {
        const items = [style("a", { level: 3, isPersona: true, isKey: true }), style("b"), style("c")];
        expect(hiddenActorItems("troop", { troopMode: "troop", hasWorks: true }, items)).toEqual({
            deleteIds: ["b", "c"], updates: [{ _id: "a", "system.level": 1, "system.isPersona": false, "system.isKey": false }],
        });
    });
    it("分身はスタイルを3枠・役割つきで出すので戻さない", () => {
        const items = [style("a", { level: 2, isPersona: true }), style("b", { isKey: true })];
        expect(hiddenActorItems("troop", { troopMode: "bunshin", hasWorks: true }, items)).toEqual({ deleteIds: [], updates: [] });
    });
    it("「ワークスを設定」オフなら所属の組織を削除する", () => {
        const items = [style("a"), org("o1"), org("o2")];
        expect(hiddenActorItems("troop", { troopMode: "troop", hasWorks: false }, items)).toEqual({ deleteIds: ["o1", "o2"], updates: [] });
        expect(hiddenActorItems("troop", { troopMode: "troop", hasWorks: true }, items)).toEqual({ deleteIds: [], updates: [] });
    });
    it("トループ以外は扱わない", () => {
        expect(hiddenActorItems("cast", { troopMode: "troop" }, [style("a"), style("b"), org("o")])).toEqual({ deleteIds: [], updates: [] });
    });
});
