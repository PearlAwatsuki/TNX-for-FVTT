/**
 * ダメージのカードから足した修正の、計算に入れる順(Damage_Rules「算出の適用順序」):
 * 3 ダメージを上昇させる特技 → 4 防御側の修正 → スタン・説得の10点の上限 → 5 ダメージを軽減させる特技。
 */
import { describe, it, expect } from "vitest";
import { computeDamage, splitDamageMods } from "../../scripts/rules/damage.mjs";
import { buildDamageModifyRows } from "../../scripts/rules/damage-skill-use-logic.mjs";

const rows = (...values) => buildDamageModifyRows({ sources: values.map((value, i) => ({ name: `技能${i}`, value })) });
const total = (mods, { attack, mitigation = 0, stun = false }) => {
    const { increase, after } = splitDamageMods(mods);
    return computeDamage({ damageCard: attack, modifier: increase, mitigation, postModifier: after, stun }).final;
};

describe("ダメージのカードから足した修正の順", () => {
    it("増加は防御力を引く前に足す(攻撃側5・増加8・防御10なら 3)", () => {
        expect(total(rows(8), { attack: 5, mitigation: 10 })).toBe(3);
    });

    it("増加はスタン・説得の10点の上限の前に足す", () => {
        expect(total(rows(5), { attack: 12, mitigation: 3, stun: true })).toBe(10);
    });

    it("軽減は上限の後に引く", () => {
        expect(total(rows(-5), { attack: 18, mitigation: 3, stun: true })).toBe(5);
    });

    it("手で直した数字(技能・アイテムの行でないもの)は、増やすときも最後に足す", () => {
        expect(total([{ label: "手動修正", value: 2 }], { attack: 18, stun: true })).toBe(12);
    });
});
