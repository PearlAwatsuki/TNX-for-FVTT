import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 相手の判定への修正に条件を付ける(一覧 B-8)
const { parseEffectTargetKey, gatherReactionAgainstSources, gatherControlAgainstSources } = await import("../../scripts/data/item/helpers.mjs");
const { reactionOriginUuid } = await import("../../scripts/rules/opposing-mods.mjs");

const eff = (name, key, value) => ({ identity: name, name, active: true, stackable: false, bearer: null,
    changes: [{ key, value: String(value) }] });

describe("この効果を持つキャラクターの判定へのリアクションの達成値 system.check.reactionAgainst(メンタリスト)", () => {
    it("キーを読む", () => {
        expect(parseEffectTargetKey("system.check.reactionAgainst[combined.stealth==1]")).toMatchObject({ scope: "reactionAgainst" });
    });
    it("条件はリアクションの文脈で読む(リアクションに〈隠密〉を組み合わせたとき－3)", () => {
        const effects = [eff("メンタリスト", "system.check.reactionAgainst[combined.stealth==1]", -3), eff("x", "system.check.all", 2)];
        expect(gatherReactionAgainstSources(effects, Number, { skillKeys: ["stealth"] }).map(r => [r.name, r.value])).toEqual([["メンタリスト", -3]]);
        expect(gatherReactionAgainstSources(effects, Number, { skillKeys: ["evasion"] })).toEqual([]);
    });
    it("リアクションした判定をしたキャラクターを、判定のカードから引く(攻撃なら攻撃した人、ほかは判定した人)", () => {
        const msg = (flags) => ({ getFlag: (_s, k) => flags[k] ?? null });
        expect(reactionOriginUuid(msg({ attackCheck: { attackerUuid: "Actor.a" }, checkResult: { actorId: "b" } }))).toBe("Actor.a");
        expect(reactionOriginUuid(msg({ checkResult: { actorId: "b" } }))).toBe("Actor.b");
        expect(reactionOriginUuid(null)).toBeNull();
    });
});

describe("攻撃される側の制御値の修正を、攻撃した側の技能で絞る(ブラックリボルバー)", () => {
    it("against.combined・against.style は攻撃の文脈があれば読める", () => {
        const effects = [eff("ブラックリボルバー", "system.controlAgainst.physical[against.combined.hacking==1]", 2)];
        expect(gatherControlAgainstSources(effects, "physical", Number, { againstSkillKeys: ["hacking"] }).map(r => r.value)).toEqual([2]);
        expect(gatherControlAgainstSources(effects, "physical", Number, { againstSkillKeys: ["melee"] })).toEqual([]);
    });
});
