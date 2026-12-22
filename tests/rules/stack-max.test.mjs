import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 重ねたときの上限(電心聖歌・ウォーレイジ・〈エアトリック〉・破砕剣)
const { collectActorEffectBuffs, gatherDamageDealtSources, gatherCheckBonusSources, checkContextConditionsMet } = await import("../../scripts/data/item/helpers.mjs");
const { SYSTEM_ID } = await import("../../scripts/constants.mjs");

const copy = (id, key, value, flags = {}) => ({
    id, uuid: `Actor.a1.ActiveEffect.${id}`, name: "電心聖歌", active: true,
    changes: [{ key, value: String(value) }],
    flags: { [SYSTEM_ID]: { effectId: "denshin", stackable: true, ...flags } },
});
const total = (rows) => rows.reduce((s, r) => s + r.value, 0);

describe("重ねたときの上限", () => {
    it("同じ効果を重ねても、合計は上限まで(電心聖歌 +2 を4回、最大+6)", () => {
        const actor = { effects: [1, 2, 3, 4].map(i => copy(`d${i}`, "system.damage.dealt.physical", 2, { stackMax: "6" })), items: [] };
        expect(total(gatherDamageDealtSources(collectActorEffectBuffs(actor), "physical"))).toBe(6);
    });
    it("上限に届かなければそのまま足す", () => {
        const actor = { effects: [1, 2].map(i => copy(`d${i}`, "system.damage.dealt.physical", 2, { stackMax: "6" })), items: [] };
        expect(total(gatherDamageDealtSources(collectActorEffectBuffs(actor), "physical"))).toBe(4);
    });
    it("マイナスの修正は大きさで止める(破砕剣 -2 を4回、［レベル］=3回まで)", () => {
        const actor = { effects: [1, 2, 3, 4].map(i => copy(`h${i}`, "system.check.all", -2, { effectId: "hasai", stackMax: "6" })), items: [] };
        expect(total(gatherCheckBonusSources(collectActorEffectBuffs(actor), { type: "skill", skillKeys: ["x"] }))).toBe(-6);
    });
    it("上限は効果ごと。ほかの効果の分は数えない", () => {
        const actor = { effects: [
            ...[1, 2, 3, 4].map(i => copy(`d${i}`, "system.damage.dealt.physical", 2, { stackMax: "6" })),
            copy("o1", "system.damage.dealt.physical", 3, { effectId: "other", stackable: false }),
        ], items: [] };
        expect(total(gatherDamageDealtSources(collectActorEffectBuffs(actor), "physical"))).toBe(9);
    });
    it("同じアウトフィットを複数準備したときも上限まで(ウォーレイジ +1、最大+5)", () => {
        const actor = { effects: [], items: [] };
        actor.items = [1, 2, 3, 4, 5, 6].map(i => ({ id: `w${i}`, type: "option", actor,
            system: { isPrepared: true, isPreparedEffective: true },
            effects: [{ id: "war", uuid: `Actor.a1.Item.w${i}.ActiveEffect.war`, name: "ウォーレイジ", active: true, transfer: true,
                changes: [{ key: "system.damage.dealt.physical", value: "1" }],
                flags: { [SYSTEM_ID]: { stackable: true, stackMax: "5" } } }] }));
        expect(total(gatherDamageDealtSources(collectActorEffectBuffs(actor), "physical"))).toBe(5);
    });
});

describe("スタイルのどれか(電心聖歌: バサラ、マヤカシのスタイル技能を組み合わせた)", () => {
    const e = { identity: "x", name: "x", active: true, changes: [] };
    const key = "system.damage.dealt.physical[style.vasara|mayakashi==1]";
    it("どれかを組み合わせていれば当てはまる", () => {
        expect(checkContextConditionsMet(key, e, { skillStyles: ["mayakashi"] })).toBe(true);
        expect(checkContextConditionsMet(key, e, { skillStyles: ["vasara", "mayakashi"] })).toBe(true);
        expect(checkContextConditionsMet(key, e, { skillStyles: ["kage"] })).toBe(false);
    });
});
