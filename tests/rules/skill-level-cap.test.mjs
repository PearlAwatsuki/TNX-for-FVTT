import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 技能の「上限」の実効値(B-7。〈二刀流Ⅱ〉「〈二刀流〉の「上限」に＋［レベル］する」ほか)
const { baseMaxLevel, skillCapState, styleLevelOf, overCapMessage } = await import("../../scripts/rules/skill-level-cap.mjs");
const { resolveItemTotalPath, checkContextConditionsMet } = await import("../../scripts/data/item/helpers.mjs");

const style = (key, level) => ({ type: "style", system: { identificationKey: key, level } });

describe("上限の素の値", () => {
    it("「数字」はその数", () => {
        expect(baseMaxLevel({ maxLevel: "number", maxLevelNumber: 4 }, () => null)).toBe(4);
    });
    it("「SL」はその技能のスタイルのレベル。スタイルを持っていなければ分からない", () => {
        const slOf = (k) => (k === "katana" ? 3 : null);
        expect(baseMaxLevel({ maxLevel: "sl", style: "katana" }, slOf)).toBe(3);
        expect(baseMaxLevel({ maxLevel: "sl", style: "kage" }, slOf)).toBeNull();
    });
    it("「その他」の「SL＋1」は SL に足す(ジーンリッチ「上限：SL＋1」)。数だけなら数", () => {
        const slOf = () => 2;
        expect(baseMaxLevel({ maxLevel: "other", maxLevelOther: "SL＋1", style: "x" }, slOf)).toBe(3);
        expect(baseMaxLevel({ maxLevel: "other", maxLevelOther: "SL+2", style: "x" }, slOf)).toBe(4);
        expect(baseMaxLevel({ maxLevel: "other", maxLevelOther: "5", style: "x" }, slOf)).toBe(5);
    });
    it("「-」「解説参照」と読めない「その他」は分からない", () => {
        expect(baseMaxLevel({ maxLevel: "blank" }, () => 1)).toBeNull();
        expect(baseMaxLevel({ maxLevel: "explanation" }, () => 1)).toBeNull();
        expect(baseMaxLevel({ maxLevel: "other", maxLevelOther: "選択した技能と同じ" }, () => 1)).toBeNull();
    });
    it("キャラクターのスタイルのレベルを識別キーで引く", () => {
        const actor = { items: [style("katana", 3), { type: "styleSkill", system: { identificationKey: "katana" } }] };
        expect(styleLevelOf(actor, "katana")).toBe(3);
        expect(styleLevelOf(actor, "kage")).toBeNull();
    });
});

describe("上限との比べ方", () => {
    it("素のレベルが上限を越えていれば over、上限と同じか越えていれば atMax。上限が分からなければどちらでもない", () => {
        expect(skillCapState({ level: 5, maxLevelKnown: true, maxLevelTotal: 4 })).toEqual({ known: true, cap: 4, over: true, atMax: true });
        expect(skillCapState({ level: 4, maxLevelKnown: true, maxLevelTotal: 4 })).toEqual({ known: true, cap: 4, over: false, atMax: true });
        expect(skillCapState({ level: 3, maxLevelKnown: true, maxLevelTotal: 4 }).atMax).toBe(false);
        expect(skillCapState({ level: 9, maxLevelKnown: false, maxLevelTotal: 0 })).toEqual({ known: false, cap: null, over: false, atMax: false });
    });
    it("効果で上げたレベル(levelTotal)は比べない(〈超テク〉「「上限」を超えてよい」)", () => {
        expect(skillCapState({ level: 3, levelTotal: 6, maxLevelKnown: true, maxLevelTotal: 4 }).over).toBe(false);
    });
});

describe("上限を変えるキー", () => {
    it("system.skill.<識別キー>.maxLevel は実効の上限(maxLevelTotal)に当てる", () => {
        expect(resolveItemTotalPath("maxLevel", {})).toBe("maxLevelTotal");
        expect(resolveItemTotalPath("maxLevelTotal", {})).toBe("maxLevelTotal");
    });
});

describe("レベルを上限まで取得しているスタイル技能を組み合わせた(combined.atMax)", () => {
    const skill = (id, key, level, cap, timing) => ({ id, type: "styleSkill", system: { identificationKey: key, level,
        maxLevelKnown: true, maxLevelTotal: cap, timing } });
    const major = [{ value: "action", actionName: "major" }];
    const minor = [{ value: "action", actionName: "minor" }];
    const actor = { documentName: "Actor", id: "a1", effects: [] };
    actor.items = [skill("s1", "full", 3, 3, major), skill("s2", "half", 2, 3, major), skill("s3", "fullMinor", 5, 5, minor)];
    for (const i of actor.items) i.actor = actor;
    const own = { identity: "x", name: "x", active: true, bearer: actor, changes: [] };
    it("〈タイミング：メジャー〉のものに絞れる(ニューロストーン)", () => {
        const key = "damage.dealt[combined.atMax.major==1]";
        expect(checkContextConditionsMet(key, own, { skillKeys: ["full"] })).toBe(true);
        expect(checkContextConditionsMet(key, own, { skillKeys: ["half"] })).toBe(false);
        expect(checkContextConditionsMet(key, own, { skillKeys: ["fullMinor"] })).toBe(false);
        expect(checkContextConditionsMet("damage.dealt[combined.atMax==1]", own, { skillKeys: ["fullMinor"] })).toBe(true);
    });
    it("イニシアチブ（メジャー）もメジャーとして数える", () => {
        actor.items.push(skill("s4", "init", 2, 2, [{ value: "initiativeMajor" }]));
        expect(checkContextConditionsMet("damage.dealt[combined.atMax.major==1]", own, { skillKeys: ["init"] })).toBe(true);
    });
});

describe("上限を越えたときの知らせ", () => {
    const item = (level, cap) => ({ type: "styleSkill", name: "二刀流", actor: {}, system: { level, maxLevelKnown: true, maxLevelTotal: cap } });
    it("レベルを変えて上限を越えたら、技能の名前・レベル・上限を知らせる", () => {
        expect(overCapMessage(item(5, 4), { system: { level: 5 } })).toBe("〈二刀流〉のレベル（5）が上限（4）を越えています。");
    });
    it("越えていない・レベルを変えていない・キャラクターが持たない技能では知らせない", () => {
        expect(overCapMessage(item(4, 4), { system: { level: 4 } })).toBeNull();
        expect(overCapMessage(item(5, 4), { name: "x" })).toBeNull();
        expect(overCapMessage({ ...item(5, 4), actor: null }, { system: { level: 5 } })).toBeNull();
    });
});

describe("〈血脈〉〈元力〉すべての上限(識別キーの前方一致)", () => {
    it("system.skill.bloodline_*.maxLevel は bloodline_ で始まる技能に当たり、条件で〈血脈Ⅱ〉を除ける", async () => {
        const { parseEffectTargetKey, itemChangeTargets, evalEffectConditions } = await import("../../scripts/data/item/helpers.mjs");
        const { toRuntimeEffectKey } = await import("../../scripts/rules/ae-public-keys.mjs");
        const parsed = parseEffectTargetKey(toRuntimeEffectKey("system.skill.bloodline_*.maxLevel[key.bloodline_*_2==0]"));
        const skill = (key) => ({ type: "styleSkill", system: { identificationKey: key } });
        expect(resolveItemTotalPath(parsed.path, {})).toBe("maxLevelTotal");
        expect(itemChangeTargets(parsed, skill("bloodline_beast"))).toBe(true);
        expect(itemChangeTargets(parsed, skill("human_form"))).toBe(false);
        expect(evalEffectConditions(skill("bloodline_beast").system, parsed.conditions)).toBe(true);
        expect(evalEffectConditions(skill("bloodline_beast_2").system, parsed.conditions)).toBe(false);
    });
});
