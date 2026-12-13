import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 修正の行の条件に、この判定・この攻撃のことを書けるようにする(案9・2026-12-14)
const { checkContextConditionsMet, gatherCheckBonusSources, gatherDamageDealtSources, gatherDamageTakenSources,
    gatherParryGuardSources } = await import("../../scripts/data/item/helpers.mjs");

const weapon = { id: "w1", type: "weapon" };
const eff = (name, key, value, bearer = null) => ({ identity: name, name, active: true, stackable: false, bearer, changes: [{ key, value: String(value) }] });

describe("checkContextConditionsMet", () => {
    it("条件の無いキー・この判定に関わらない条件は今までどおり通す", () => {
        expect(checkContextConditionsMet("check.all", eff("x", "", 0), null)).toBe(true);
        expect(checkContextConditionsMet("check.all[level>=1]", eff("x", "", 0), null)).toBe(true);
    });
    it("組み合わせた技能", () => {
        const e = eff("ヴォーパル", "", 0);
        expect(checkContextConditionsMet("damage.dealt[combined.stealth==1]", e, { skillKeys: ["shoot", "stealth"] })).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[combined.stealth==1]", e, { skillKeys: ["shoot"] })).toBe(false);
        expect(checkContextConditionsMet("damage.dealt[combined.talkie_*==1]", e, { skillKeys: ["talkie_live"] })).toBe(true);
    });
    it("判定の文脈が無いときは、文脈の条件を持つ行は乗らない", () => {
        expect(checkContextConditionsMet("damage.dealt[combined.stealth==1]", eff("x", "", 0), null)).toBe(false);
    });
    it("この武器自身・レーザー武器・生身", () => {
        const e = eff("ヴォーパル", "", 0, weapon);
        expect(checkContextConditionsMet("damage.dealt[weapon.self==1]", e, { weaponIds: ["w1"] })).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[weapon.self==1]", e, { weaponIds: ["w2"] })).toBe(false);
        expect(checkContextConditionsMet("guard.parry[weapon.laser==1]", e, { weaponLaser: true })).toBe(true);
        expect(checkContextConditionsMet("damage.dealt.physical[weapon.flesh==0]", e, { weaponFlesh: true })).toBe(false);
        expect(checkContextConditionsMet("damage.dealt.physical[weapon.flesh==0]", e, { weaponFlesh: false })).toBe(true);
    });
    it("タイミング・報酬点", () => {
        const e = eff("x", "", 0);
        const major = { timing: { value: "action", actionName: "major" } };
        expect(checkContextConditionsMet("check.all[timing.major==0;timing.reaction==0]", e, major)).toBe(false);
        expect(checkContextConditionsMet("check.all[timing.major==0;timing.reaction==0]", e, { timing: { value: "action", actionName: "minor" } })).toBe(true);
        expect(checkContextConditionsMet("check.all[timing.major==1]", e, { timing: { value: "initiativeMajor" } })).toBe(true);
        expect(checkContextConditionsMet("check.all[bounty.used==1]", e, { bountyUsed: true })).toBe(true);
        expect(checkContextConditionsMet("check.all[bounty.used==1]", e, { bountyUsed: false })).toBe(false);
    });
});

describe("修正の集計が条件を見る", () => {
    it("判定の修正(組み合わせた技能)", () => {
        const effects = [eff("試験", "check.all[combined.stealth==1]", 2)];
        const criteria = { type: "skill", skills: [] };
        expect(gatherCheckBonusSources(effects, criteria, Number, { skillKeys: ["stealth"] }).map(s => s.value)).toEqual([2]);
        expect(gatherCheckBonusSources(effects, criteria, Number, { skillKeys: [] })).toEqual([]);
    });
    it("与えるダメージ(この武器自身を使った攻撃で〈隠密〉を組み合わせた)", () => {
        const effects = [eff("ヴォーパル", "damage.dealt[weapon.self==1;combined.stealth==1]", 3, weapon)];
        expect(gatherDamageDealtSources(effects, "physical", Number, null, { weaponIds: ["w1"], skillKeys: ["stealth"] }).map(s => s.value)).toEqual([3]);
        expect(gatherDamageDealtSources(effects, "physical", Number, null, { weaponIds: ["w2"], skillKeys: ["stealth"] })).toEqual([]);
    });
    it("受けるダメージ(〈電脳〉を組み合わせた攻撃)", () => {
        const effects = [eff("ノイザーコート", "damage.taken[combined.cyber==1]", -2)];
        expect(gatherDamageTakenSources(effects, { category: "physical" }, Number, { skillKeys: ["cyber"] }).map(s => s.value)).toEqual([-2]);
        expect(gatherDamageTakenSources(effects, { category: "physical" }, Number, { skillKeys: [] })).toEqual([]);
    });
    it("パリーの受け値(レーザー武器による攻撃)", () => {
        const effects = [eff("クリスタルコート", "system.guard.parry[weapon.laser==1]", 20)];
        expect(gatherParryGuardSources(effects, Number, { weaponLaser: true }).map(s => s.value)).toEqual([20]);
        expect(gatherParryGuardSources(effects, Number, { weaponLaser: false })).toEqual([]);
    });
});

describe("カバーで受けるダメージ(〈女神の慈愛〉)", () => {
    const goddess = { id: "s1", type: "styleSkill" };
    const e = eff("女神の慈愛", "damage.taken[covering.self==1]", -5, goddess);
    it("カバーの判定にこの技能を組み合わせて代わりに受けるダメージだけ", () => {
        expect(checkContextConditionsMet("damage.taken[covering.self==1]", e, { coverItemIds: ["s0", "s1"] })).toBe(true);
        expect(checkContextConditionsMet("damage.taken[covering.self==1]", e, { coverItemIds: ["s0"] })).toBe(false);
        expect(checkContextConditionsMet("damage.taken[covering.self==1]", e, { coverItemIds: null })).toBe(false);
    });
    it("カバーの印に組み合わせた技能を残し、ダメージの対象の行へ運ぶ", async () => {
        const { buildDamageTargets } = await import("../../scripts/flow/damage-flow.mjs");
        const rows = buildDamageTargets([{ uuid: "A", name: "守られる人", coveredBy: { uuid: "B", name: "カバーした人", skillIds: ["s0", "s1"] } }]);
        expect(rows).toEqual([expect.objectContaining({ uuid: "B", coveringFor: "守られる人", coverSkillIds: ["s0", "s1"] })]);
    });
});
