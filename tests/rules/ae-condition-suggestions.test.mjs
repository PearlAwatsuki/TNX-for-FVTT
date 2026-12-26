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
    expect(v).toContain("system.check.physicalAttack[bs.self.panic==1]");
    // ダメージを与える対象だけの条件(トループ・受けているダメージ)は判定には出さない。
    // 攻撃の対象のスタイル・バッドステータスは判定にも出す(判定では対象の全員を見る)
    expect(v.some(x => x.includes("target.troop") || x.includes("target.damage."))).toBe(false);
    expect(v).toContain("system.check.physicalAttack[target.bs>=1]");
    expect(v).toContain("system.check.physicalAttack[target.style.");
    expect(v.some(x => x.includes("covering."))).toBe(false);
  });

  it("与えるダメージには対象の条件、受けるダメージにはカバーの条件を出す", () => {
    expect(values("system.damage.dealt[")).toContain("system.damage.dealt[target.troop==1]");
    expect(values("system.damage.dealt[")).not.toContain("system.damage.dealt[covering.any==1]");
    expect(values("system.damage.taken.physical[")).toContain("system.damage.taken.physical[covering.any==1]");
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
    const v = values("system.attack[");
    expect(v).toContain("system.attack[hack>=1]");
    expect(v.some(x => x.includes("weapon."))).toBe(false);
  });

  it("そのアイテムに準備したものの数の条件を、分類から選べる。合わないものを数える not の書き方も出す(ヴァイパー)", () => {
    const at = text => conditionSuggestions(text).map(s => s.value);
    expect(at("system.bracket.controlMod[")).toContain("system.bracket.controlMod[child.cat.");
    expect(at("system.bracket.controlMod[child.cat.")).toEqual(expect.arrayContaining(["system.bracket.controlMod[child.cat.mounted>=1]", "system.bracket.controlMod[child.cat.mounted==0]"]));
    expect(at("system.bracket.controlMod[child.cat.mounted>=1;")).toContain("system.bracket.controlMod[child.cat.mounted>=1;child.cat.mounted.not.hack.17==0]");
    expect(at("system.check.all[").some(v => v.includes("child.cat"))).toBe(false);
    for (const v of at("system.bracket.controlMod[child.cat.mounted>=1;").filter(v => v.endsWith("]"))) expect(parseEffectTargetKey(v), v).toBeTruthy();
  });
  it("状態の効果を無視するキーには、アイテム自身の値の条件と、この判定についての条件の両方を出す", () => {
    const v = values("system.ignore.bs[");
    expect(v).toContain("system.ignore.bs[level>=1]");
    expect(v).toContain("system.ignore.bs[timing.major==1]");
    expect(v).toContain("system.ignore.bs[combined.");
    expect(v.some(x => x.includes("weapon.laser"))).toBe(false);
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
    expect(values("system.damage.dealt[target.effect.", { effectSources: [{ key: "marking", name: "〈マーキング〉" }] }))
      .toContain("system.damage.dealt[target.effect.marking==1]");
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
      expect(all.some(v => v.includes("self.owned.cat.residence>=1")), key).toBe(true);
      expect(all.some(v => v.includes("self.intact.cat.residence>=1")), key).toBe(true);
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

  it("式の値に足す効果には、スタイル技能の式かと判定の条件を出す(ロックンロール)", () => {
    const all = values("system.formula.card[");
    expect(all).toContain("system.formula.card[formula.styleSkill==1]");
    expect(all).toContain("system.formula.card[combined.");
    expect(all.some(v => v.includes("[level>="))).toBe(false);
  });

  it("付けるときに引いたカードのスートの条件を出す(ニンギョウ焼き)", () => {
    expect(values("system.control.life[")).toContain("system.control.life[draw.suit.");
    expect(values("system.control.life[draw.suit.")).toContain("system.control.life[draw.suit.heart==1]");
  });

  it("与えるBSの強度には、付けた元の効果と攻撃の武器の条件を出す(Lポイズン)", () => {
    const all = values("system.condition.dealt.poison[");
    expect(all).toContain("system.condition.dealt.poison[grant.styleSkill==1]");
    expect(all).toContain("system.condition.dealt.poison[weapon.flesh==1]");
    expect(all).toContain("system.condition.dealt.poison[weapon.cat.");
    expect(all.some(v => v.includes("[level>="))).toBe(false);
  });

  it("攻撃を受けるときの制御値には、攻撃してきた相手の技能・スタイルの条件を出す(ブラックリボルバー)", () => {
    const all = values("system.controlAgainst.physical[");
    expect(all).toContain("system.controlAgainst.physical[against.combined.");
    expect(all).toContain("system.controlAgainst.physical[against.style.");
    const v = values("system.controlAgainst.mental[against.combined.", { skills: [{ key: "cybertech", name: "〈電脳〉" }] });
    expect(v).toContain("system.controlAgainst.mental[against.combined.cybertech==1]");
    // 〈継承式〉「メジャーアクション以外の判定に対する制御値」
    expect(values("system.controlAgainst.all[")).toEqual(expect.arrayContaining(["system.controlAgainst.all[against.timing.major==0]", "system.controlAgainst.all[against.timing.major==1]"]));
    expect(values("system.check.reaction[")).toContain("system.check.reaction[against.timing.major==1]");
    expect(values("system.controlAgainst.all[")).not.toContain("system.controlAgainst.all[timing.major==1]");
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
    ["system.condition.dealt.poison", "grant"],
    ["system.formula.card", "formula"],
    ["system.condition.taken.poison", "grant"],
    ["uses.free.kasumi", "usesFree"],
    ["system.ignore.bs.doped-major", "ignore"],
    ["system.ignore.check.minus", "ignore"],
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
    it("技能の上限の条件(capKnown・capSL)と、上限まで取得した技能を組み合わせた条件(combined.atMax)を出す", () => {
        const v = values("system.skill.dual_wield.maxLevel[");
        expect(v).toContain("system.skill.dual_wield.maxLevel[capKnown==1]");
        expect(v).toContain("system.skill.dual_wield.maxLevel[capSL==1]");
        expect(values("system.damage.dealt[")).toContain("system.damage.dealt[combined.atMax.major==1]");
    });
    it("source(このアイテム自身か)は、分類・識別キーで乗せるキーのときだけ出す", () => {
        expect(values("system.category.cyberware.hack[")).toContain("system.category.cyberware.hack[source==0]");
        expect(values("system.hack[")).not.toContain("system.hack[source==0]");
        // コンバインの相手(マイティシルエット)
        expect(values("system.category.outfit.controlMod[")).toContain("system.category.outfit.controlMod[combine==1]");
        expect(values("system.controlMod[")).not.toContain("system.controlMod[combine==1]");
        // 付けるときに決まる条件: この攻撃に使った武器・元のオプションの準備先
        expect(values("system.category.weapon.attack[")).toContain("system.category.weapon.attack[used==1]");
        expect(values("system.category.weapon.attack[")).toContain("system.category.weapon.attack[parent==1]");
        expect(values("system.controlMod[")).not.toContain("system.controlMod[used==1]");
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

describe("判定の種類・買うもの・能力値の条件の候補(B-5)", () => {
  it("判定の修正には、判定の種類の条件を出す", () => {
    const v = values("system.check.stealth[");
    expect(v).toContain("system.check.stealth[kind.identityHide==1]");
    expect(v).toContain("system.check.stealth[kind.purchase==1]");
    expect(values("system.damage.dealt[").some(x => x.includes("kind."))).toBe(false);
  });
  it("購入判定で買うものの分類は、分類キーを続けて入れる", () => {
    expect(values("system.check.targetValue[purchase.cat.", { categories: [{ key: "food", name: "小分類：フーズ" }] }))
      .toContain("system.check.targetValue[purchase.cat.food==1]");
  });
  it("能力値の条件はどのキーにも出す", () => {
    expect(values("system.check.all[")).toContain("system.check.all[self.ability.life>=10]");
  });
  it("候補はそのまま読めるキーになる", () => {
    for (const key of ["system.check.stealth[kind.identityHide==1]", "system.check.targetValue[purchase.cat.food==1]",
      "system.check.all[self.ability.life>=10]"]) expect(parseEffectTargetKey(key), key).toBeTruthy();
  });
});

describe("自分のスタイルの条件の候補", () => {
  it("スタイルの識別キーを続けて入れる", () => {
    const v = values("system.check.stealth[self.style.", { styles: [{ key: "common", name: "コモン" }] });
    expect(v).toContain("system.check.stealth[self.style.common>=1]");
    expect(v).toContain("system.check.stealth[self.style.common==0]");
  });
});

describe("本文にあるのに辞典に入っていなかった効果を書くために足した条件の候補", () => {
  it("“生身”でのパリー・攻撃の系統・住宅施設そのものが舞台・今の【AR】", () => {
    const parry = values("system.guard.parry[");
    expect(parry).toContain("system.guard.parry[parry.flesh==1]");
    expect(values("system.check.parry[")).toContain("system.check.parry[parry.flesh==0]");
    expect(values("system.damage.dealt[").some(v => v.includes("parry.flesh"))).toBe(false);
    for (const key of ["system.check.reaction", "system.damage.dealt", "system.damage.keepReductionSkill"])
      expect(values(`${key}[`)).toContain(`${key}[attack.category.physical==1]`);
    const state = values("system.appearancePenalty.value[");
    for (const text of ["scene.stage.self==1", "self.ar==0", "self.ar>=1"]) expect(state).toContain(`system.appearancePenalty.value[${text}]`);
  });
  it("［ダメージ軽減技能］が無効にされない・別の種別の防御力を使うキーは、受けるダメージの条件を見る", () => {
    expect([conditionContextOf("system.damage.keepReductionSkill"), conditionContextOf("system.damage.takenType.X")]).toEqual(["taken", "taken"]);
  });
});

describe("だれがシーンにいるかの条件の候補", () => {
  it("自分が登場している・自分のトループが登場している・自分の効果を受けている人が登場している", () => {
    const check = values("system.check.all.appearance[");
    for (const text of ["self.appearing==1", "self.appearing==0", "self.troops>=1", "self.troops==0", "scene.others.effectBySelf."])
      expect(check).toContain(`system.check.all.appearance[${text}${text.endsWith(".") ? "" : "]"}`);
  });
});

describe("辞典の無効の効果を入れるために足した条件の候補", () => {
  it("武器の絞り込み・相手の判定・シーン・受けている効果の分類", () => {
    const check = values("system.check.reaction[");
    expect(check).toContain("system.check.reaction[against.combined.");
    expect(check).toContain("system.check.reaction[scene.phase.climax==1]");
    expect(check).toContain("system.check.reaction[self.ghost==1]");
    expect(check).toContain("system.check.reaction[effect.cat.");
    expect(values("system.damage.dealt[")).toContain("system.damage.dealt[weapon.cat.");
    expect(values("system.damage.dealt[")).toContain("system.damage.dealt[attack.damageType.I==1]");
    expect(values("system.damage.taken[")).toContain("system.damage.taken[covering.any==1]");
    expect(values("system.damage.taken[")).toContain("system.damage.taken[attacker.any==0]");
    expect(values("system.damage.reductionSkill[")).toContain("system.damage.reductionSkill[reduction.self==1]");
  });
});
