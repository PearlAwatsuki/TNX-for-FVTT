/**
 * 「別の部位として準備できる」効果(レッグホルダー「部位：片腕の武器を部位：片脚として準備できる」・
 * Wアタッチメント「準備したヴィークルに部位：片手持ちの射撃武器を準備できる」)。
 * 効果は候補を出すだけで、どちらで準備するかはプレイヤーが選ぶ(system.partAltChoice)。
 */
import { describe, it, expect } from "vitest";
import { applyEnchantmentAttributes, restoreEnchantmentEditValues } from "../../scripts/rules/enchantment-attributes.mjs";
import { partAlternativesOf, offeredPartAdditions, partAlternativeChoices } from "../../scripts/rules/part-alternatives.mjs";
import { isOptionSystem } from "../../scripts/rules/outfit-hidden-fields.mjs";
import { SYSTEM_ID } from "../../scripts/constants.mjs";

const SLOTS = [{ key: "one-arm", value: "片腕", count: 2 }, { key: "one-leg", value: "片脚", count: 2 }, { key: "one-hand", value: "片手持ち", count: 2 }];
const row = (partKey, value) => ({ rowId: "base", kind: "bodyPart", partKey, value, slots: 1, requirement: "and", optional: false });

function weapon(changes, { part = [row("one-arm", "片腕")], partAltChoice = "" } = {}) {
    const system = { majorCategory: "weapon", minorCategory: "melee", additionalCategories: [], part, partRelation: "and", partOrChoice: 0, partAltChoice };
    return { documentName: "Item", type: "weapon", actor: {}, system: structuredClone(system), _source: { system: structuredClone(system) },
        effects: [{ id: "e1", name: "レッグホルダー", type: "base", transfer: false, flags: { [SYSTEM_ID]: { transferredFrom: "Actor.a.Item.b.ActiveEffect.c" } },
            system: { changes: changes.map(([key, value]) => ({ key, value, type: "add" })) } }] };
}
const LEG = ["system.equip.alternative.one-leg[part.one-arm==1]", "1"];
const VEHICLE = ["system.equip.rows", JSON.stringify({ operation: "alternative", rows: [{ kind: "option", hostMajor: "vehicle", slots: 1 }] })];

describe("別の部位として準備できる効果", () => {
    it("選ぶまでは部位を変えず、候補だけを出す", () => {
        const item = weapon([LEG]);
        applyEnchantmentAttributes(item);
        expect(item.system.part).toEqual([row("one-arm", "片腕")]);
        expect(partAlternativesOf(item)).toMatchObject([{ id: "one-leg", source: "レッグホルダー" }]);
        expect(offeredPartAdditions(item)).toMatchObject([{ key: "one-leg", relation: "or", slots: 1, source: "レッグホルダー" }]);
    });
    it("選ぶと部位がその候補に置き換わり、もとの部位は使わない", () => {
        const item = weapon([LEG], { partAltChoice: "one-leg" });
        applyEnchantmentAttributes(item);
        expect(item.system.part).toMatchObject([{ kind: "bodyPart", partKey: "one-leg", slots: 1, requirement: "and" }]);
        expect(offeredPartAdditions(item)).toEqual([]);
        const edit = structuredClone(item.system);
        restoreEnchantmentEditValues(item, edit);
        expect(edit.part).toEqual([row("one-arm", "片腕")]);
    });
    it("条件に合わないアイテムには候補を出さず、選んであっても元の部位のまま", () => {
        const item = weapon([LEG], { part: [row("one-hand", "片手持ち")], partAltChoice: "one-leg" });
        applyEnchantmentAttributes(item);
        expect(partAlternativesOf(item)).toEqual([]);
        expect(item.system.part[0].partKey).toBe("one-hand");
    });
    it("効果が無くなれば、選んであっても元の部位に戻る", () => {
        const item = weapon([LEG], { partAltChoice: "one-leg" });
        applyEnchantmentAttributes(item);
        item.effects = [];
        applyEnchantmentAttributes(item);
        expect(item.system.part[0].partKey).toBe("one-arm");
        expect(partAlternativesOf(item)).toEqual([]);
    });
    it("部位の値に「or:消費数」と書いた行も同じに働き、「and」の行は候補にしない", () => {
        const item = weapon([["system.part.one-leg", "or:2"], ["system.part.one-hand", "and"]], { partAltChoice: "one-leg" });
        applyEnchantmentAttributes(item);
        expect(partAlternativesOf(item).map(a => a.id)).toEqual(["one-leg"]);
        expect(item.system.part).toMatchObject([{ partKey: "one-leg", slots: 2 }]);
    });
    it("準備先のアウトフィットに付ける候補も出せる(Wアタッチメント)。選ぶとオプションになる", () => {
        const item = weapon([VEHICLE]);
        applyEnchantmentAttributes(item);
        expect(isOptionSystem(item.system)).toBe(false);
        const [{ id }] = partAlternativesOf(item);
        for (const s of [item.system, item._source.system]) s.partAltChoice = id;
        applyEnchantmentAttributes(item);
        expect(item.system.part).toMatchObject([{ kind: "option", hostMajor: "vehicle", slots: 1, requirement: "and" }]);
        expect(isOptionSystem(item.system)).toBe(true);
    });
    it("シートの選択肢: 通常の部位と、効果の名前を添えた候補", () => {
        const item = weapon([LEG, VEHICLE], { partAltChoice: "one-leg" });
        applyEnchantmentAttributes(item);
        const choices = partAlternativeChoices(item, SLOTS);
        expect(choices[""]).toBe("通常の部位（片腕）");
        expect(choices["one-leg"]).toBe("片脚（レッグホルダー）");
        expect(Object.keys(choices)).toHaveLength(3);
        expect(partAlternativeChoices(weapon([]), SLOTS)).toBeNull();
    });
});
