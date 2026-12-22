import { describe, it, expect } from "vitest";
import { conditionSuggestions, conditionContextOf } from "../../scripts/rules/ae-condition-suggestions.mjs";
import { parseEffectTargetKey } from "../../scripts/data/item/helpers.mjs";

const values = (input, catalog) => conditionSuggestions(input, catalog).map(o => o.value);

describe("キーの条件の候補", () => {
  it("[ を打つまでは出さない", () => {
    expect(conditionSuggestions("system.check.all")).toEqual([]);
  });

  it("判定の修正には、判定・攻撃の条件を出す(当てはまる・当てはまらない)", () => {
    const v = values("system.check.physicalAttack[");
    expect(v).toContain("system.check.physicalAttack[weapon.self==1]");
    expect(v).toContain("system.check.physicalAttack[weapon.self==0]");
    expect(v).toContain("system.check.physicalAttack[bounty.used==1]");
    expect(v).toContain("system.check.physicalAttack[timing.major==1]");
    expect(v).toContain("system.check.physicalAttack[attack.vehicleCrew==0]");
    expect(v).toContain("system.check.physicalAttack[bs.self>=1]");
    // ダメージの対象の条件は判定には出さない
    expect(v.some(x => x.includes("target."))).toBe(false);
    expect(v.some(x => x.includes("covering."))).toBe(false);
  });

  it("与えるダメージには対象の条件、受けるダメージにはカバーの条件を出す", () => {
    expect(values("system.damage.dealt[")).toContain("system.damage.dealt[target.troop==1]");
    expect(values("system.damage.dealt[")).not.toContain("system.damage.dealt[covering.self==1]");
    expect(values("system.damage.taken.physical[")).toContain("system.damage.taken.physical[covering.self==1]");
    expect(values("system.damage.taken.physical[")).toContain("system.damage.taken.physical[attack.single==0]");
    expect(values("system.damage.vsStyle.ayakashi[")).toContain("system.damage.vsStyle.ayakashi[weapon.flesh==1]");
  });

  it("書き終えた条件のあとに ; で続ける", () => {
    const v = values("system.check.physicalAttack[weapon.self==1;");
    expect(v).toContain("system.check.physicalAttack[weapon.self==1;attack.vehicleCrew==0]");
    expect(v).toContain("system.check.physicalAttack[weapon.self==1;attack.area==1]");
    expect(v).toContain("system.check.physicalAttack[weapon.self==1;attack.fullAuto==1]");
  });

  it("打ちかけの条件は置き換える(残すのは ; までの書き終えた条件)", () => {
    const v = values("system.check.physicalAttack[weapon.self==1;att");
    expect(v).toContain("system.check.physicalAttack[weapon.self==1;attack.vehicleCrew==0]");
    expect(v.every(x => x.startsWith("system.check.physicalAttack[weapon.self==1;"))).toBe(true);
  });

  it("識別キーで指す条件は、まず入口だけを出し、打ち始めたら識別キーの候補を出す", () => {
    const catalog = {
      skills: [{ key: "stealth", name: "〈隠密〉" }],
      styles: [{ key: "kage", name: "カゲ" }],
      effectSources: [{ key: "aiming", name: "〈エイミング〉" }],
    };
    const first = values("system.check.all[", catalog);
    expect(first).toContain("system.check.all[combined.");
    expect(first).not.toContain("system.check.all[combined.stealth==1]");
    const v = values("system.check.all[combined.", catalog);
    expect(v).toContain("system.check.all[combined.stealth==1]");
    expect(v).toContain("system.check.all[combined.stealth==0]");
    expect(values("system.check.all[style.", catalog)).toContain("system.check.all[style.kage==1]");
    expect(values("system.check.all[effect.", catalog)).toContain("system.check.all[effect.aiming==1]");
    const label = conditionSuggestions("system.check.all[combined.", catalog).find(o => o.value.endsWith("stealth==1]")).label;
    expect(label).toContain("〈隠密〉");
  });

  it("判定・攻撃の条件を見ないキーには、アイテム自身の値の条件を出す", () => {
    const v = values("system.ignore.bs.doped-major.reaction[");
    expect(v).toContain("system.ignore.bs.doped-major.reaction[level>=1]");
    expect(v.some(x => x.includes("weapon."))).toBe(false);
    expect(values("system.attack[")).toContain("system.attack[hack>=1]");
  });

  it("自分の状態の条件は、どのキーにも出す", () => {
    for (const base of ["system.check.physicalAttack", "system.damage.taken.physical", "system.attack.value"]) {
      const v = values(`${base}[`);
      expect(v, base).toContain(`${base}[self.wet==1]`);
      expect(v, base).toContain(`${base}[self.damage.physical|mental>=1]`);
      expect(v, base).toContain(`${base}[self.damage.social>=1]`);
      expect(v, base).toContain(`${base}[cut.active==0]`);
      expect(v, base).toContain(`${base}[self.skill.`);
    }
    expect(values("system.check.all[self.skill.", { skills: [{ key: "bloodline_divine", name: "〈血脈⑬：神族〉" }] }))
      .toContain("system.check.all[self.skill.bloodline_divine>=1]");
  });

  it("ダメージを与える対象の状態・攻撃した側の条件", () => {
    const dealt = values("system.damage.dealt[");
    expect(dealt).toContain("system.damage.dealt[target.damage.social>=1]");
    expect(dealt).toContain("system.damage.dealt[target.effectBySelf.");
    expect(values("system.damage.dealt[target.effectBySelf.", { effectSources: [{ key: "marking", name: "〈マーキング〉" }] }))
      .toContain("system.damage.dealt[target.effectBySelf.marking==1]");
    const taken = values("system.damage.taken.physical[");
    expect(taken).toContain("system.damage.taken.physical[attacker.granter==1]");
    expect(taken).toContain("system.damage.taken.physical[weapon.hack==1]");
    expect(taken.some(x => x.includes("target."))).toBe(false);
  });

  it("キャラクターの防御力は、受ける攻撃の条件を出す", () => {
    expect(values("system.characterDefence.S[")).toContain("system.characterDefence.S[weapon.hack==1]");
  });

  it("準備しているアイテム・取得している技能・部位の数の条件を、どのキーにも出す(一覧 B-2)", () => {
    for (const key of ["system.check.all[", "system.guard.value[", "system.controlAgainst.physical["]) {
      const all = values(key);
      expect(all, key).toContain(`${key}self.prepared.key.`);
      expect(all, key).toContain(`${key}self.prepared.cat.`);
      expect(all, key).toContain(`${key}self.skills.style.`);
      expect(all, key).toContain(`${key}cut.others.prepared.key.`);
      expect(all.some(v => v.includes("self.prepared.melee.guard.2>=2")), key).toBe(true);
      expect(all.some(v => v.includes("self.partSlot.one-arm>=1")), key).toBe(true);
    }
    const outfits = [{ key: "rock_palm", name: "岩掌" }];
    expect(values("system.guard.value[self.prepared.key.", { outfits })).toContain("system.guard.value[self.prepared.key.rock_palm>=1]");
    expect(values("system.check.all[cut.others.prepared.key.", { outfits })).toContain("system.check.all[cut.others.prepared.key.rock_palm>=1]");
    expect(values("system.check.all[self.prepared.cat.")).toContain("system.check.all[self.prepared.cat.fashion>=1]");
    expect(values("system.check.all[self.skills.style.", { styles: [{ key: "fate", name: "フェイト" }] }))
      .toContain("system.check.all[self.skills.style.fate>=1]");
  });

  it("攻撃を受けるときの制御値には、アイテム自身の値の条件を出さない", () => {
    const all = values("system.controlAgainst.physical[");
    expect(all.some(v => v.includes("[level>="))).toBe(false);
    expect(all).toContain("system.controlAgainst.physical[bs.self>=1]");
  });

  it("出した候補は、そのまま条件として読める", () => {
    const catalog = { skills: [{ key: "stealth", name: "〈隠密〉" }], styles: [], effectSources: [] };
    for (const value of [
      ...values("system.check.physicalAttack[weapon.self==1;"),
      ...values("system.check.all[combined.", catalog),
      ...values("system.ignore.bs.doped-major.reaction["),
      ...values("system.damage.dealt["),
      ...values("system.damage.taken["),
      ...values("system.characterDefence.S["),
      ...values("system.controlAgainst.physical["),
      ...values("system.check.all[self.prepared.cat."),
    ]) {
      if (value.endsWith(".")) continue; // 入口(識別キーを続けて打つ)
      const parsed = parseEffectTargetKey(value);
      expect(parsed, value).not.toBeNull();
      expect(parsed.conditions.length, value).toBeGreaterThan(0);
    }
  });
});

describe("キーが判定・攻撃の条件を見るか", () => {
  it.each([
    ["system.check.all", "check"],
    ["system.check.style.kage", "check"],
    ["system.damage.dealt.physical", "dealt"],
    ["system.damage.vsWorks.x", "dealt"],
    ["system.damage.dealtReplaceEntry.physical.9", "dealt"],
    ["system.damage.taken", "taken"],
    ["system.damage.fromStyle.kage", "taken"],
    ["system.guard.parry", "parry"],
    ["system.opposingControl", "opposing"],
    ["system.characterDefence.P", "taken"],
    ["system.controlAgainst.physical", "control"],
    ["uses.free.kasumi", "usesFree"],
    ["system.ignore.bs.doped-major", null],
    ["system.attack", null],
  ])("%s → %s", (key, kind) => {
    expect(conditionContextOf(key)).toBe(kind);
  });
});

describe("乗せる先のアイテムの条件の候補(分類などで乗せる効果)", () => {
    const values = (input, catalog) => conditionSuggestions(input, catalog).map(s => s.value);
    it("準備している・携帯している・白兵/射撃・企業名の例を出す", () => {
        const v = values("system.category.weapon.appearancePenalty[");
        for (const c of ["prepared==1", "prepared==0", "carried==1", "melee==1", "ranged==1"]) {
            expect(v).toContain(`system.category.weapon.appearancePenalty[${c}]`);
        }
        expect(v.some(x => x.includes("[company."))).toBe(true);
    });
    it("source(このアイテム自身か)は、分類・識別キーで乗せるキーのときだけ出す", () => {
        expect(values("system.category.cyberware.hack[")).toContain("system.category.cyberware.hack[source==0]");
        expect(values("system.hack[")).not.toContain("system.hack[source==0]");
        // コンバインの相手(マイティシルエット)
        expect(values("system.category.outfit.controlMod[")).toContain("system.category.outfit.controlMod[combine==1]");
        expect(values("system.controlMod[")).not.toContain("system.controlMod[combine==1]");
    });
    it("分類と部位は、入口を出し、打ち始めたら一覧から出す", () => {
        expect(values("system.category.armor.defence.S[")).toContain("system.category.armor.defence.S[cat.");
        expect(values("system.category.armor.defence.S[part.", { parts: [{ key: "suit", name: "スーツ" }] }))
            .toContain("system.category.armor.defence.S[part.suit==1]");
        expect(values("system.category.armor.defence.S[cat.")).toContain("system.category.armor.defence.S[cat.cyberware==0]");
    });
    it("判定・攻撃の条件を見るキーには出さない", () => {
        expect(values("check.melee[")).not.toContain("check.melee[prepared==1]");
    });
});
