import { describe, it, expect } from "vitest";
import {
  readChoiceDefs, substituteChoiceChanges, choiceEffectUpdates, choiceOptions, pendingChoices, choiceCount, choiceSystemUpdates,
  targetChoiceDef, applyTargetChoice,
} from "../../scripts/rules/item-choices.mjs";
import { buildFormulaData, evaluateBonusRows } from "../../scripts/rules/tnx-formula.mjs";

const SYS = "tokyo-nova-axleration";
const withChoices = (choices, effects = [], system = {}) => ({ flags: { [SYS]: { choices } }, effects, system });

describe("選択の欄を読む", () => {
  it("欄の定義を整え、値は配列にする", () => {
    const item = withChoices([{ key: "a", label: "能力値", kind: "ability", timing: "use", value: "life" }]);
    expect(readChoiceDefs(item)).toEqual([
      { key: "a", label: "能力値", kind: "ability", filter: "", options: [], timing: "use", count: 1, optional: false, value: ["life"] },
    ]);
  });

  it("欄の無いアイテムは空", () => {
    expect(readChoiceDefs({ flags: {} })).toEqual([]);
    expect(readChoiceDefs(null)).toEqual([]);
  });

  it("選ぶ数は数か「level+N」(〈調停者〉＝［レベル＋1］個)", () => {
    expect(choiceCount({ count: 2 }, { system: {} })).toBe(2);
    expect(choiceCount({ count: "level+1" }, { system: { level: 3 } })).toBe(4);
    expect(choiceCount({}, { system: {} })).toBe(1);
  });
  it("選ぶ数に、ほかの技能のレベルを足せる(秘密兵器＝［1＋〈リーサルウェポン〉のレベル］)", () => {
    const actor = { items: [{ type: "styleSkill", system: { identificationKey: "lethal_weapon", level: 2, levelTotal: 3 } }] };
    expect(choiceCount({ count: "1+skill.lethal_weapon" }, { system: { level: 1 }, actor })).toBe(4);
    expect(choiceCount({ count: "level+skill.lethal_weapon" }, { system: { level: 2 }, actor })).toBe(5);
    // 持っていなければ0として数える
    expect(choiceCount({ count: "1+skill.none" }, { system: {}, actor })).toBe(1);
  });

  it("まだ選んでいない欄を、選ぶ時で絞って返す", () => {
    const item = withChoices([
      { key: "a", kind: "ability", timing: "acquire" },
      { key: "b", kind: "skill", timing: "use" },
      { key: "c", kind: "skill", timing: "preact", value: ["melee"] },
    ]);
    expect(pendingChoices(item, ["acquire", "preact"]).map(d => d.key)).toEqual(["a"]);
    expect(pendingChoices(item, ["use"]).map(d => d.key)).toEqual(["b"]);
  });
});

describe("ひな形の行に、選んだ値を入れる", () => {
  it("キーと値の {choice.<欄>} を選んだ値に置き換える", () => {
    const tpl = [{ key: "system.abilities.{choice.a}.value", mode: 2, value: "1" }];
    expect(substituteChoiceChanges(tpl, { a: ["life"] })).toEqual([{ key: "system.abilities.life.value", mode: 2, value: "1" }]);
  });

  it("選んでいない欄を使う行は入れない(ほかの行はそのまま)", () => {
    const tpl = [
      { key: "system.check.{choice.a}", mode: 2, value: "1" },
      { key: "system.bounty.preact", mode: 2, value: "2" },
    ];
    expect(substituteChoiceChanges(tpl, {})).toEqual([{ key: "system.bounty.preact", mode: 2, value: "2" }]);
  });

  it("いくつも選んだら、選んだ数だけ行を作る", () => {
    const tpl = [{ key: "system.check.{choice.a}", mode: 2, value: "1" }];
    expect(substituteChoiceChanges(tpl, { a: ["melee", "ranged"] }).map(c => c.key))
      .toEqual(["system.check.melee", "system.check.ranged"]);
  });

  it("効果のひな形(flags.choiceTemplate)を持つ効果だけ、書き換えた行を返す", () => {
    const item = withChoices([{ key: "a", kind: "ability", value: ["passion"] }], [
      { id: "e1", flags: { [SYS]: { choiceTemplate: [{ key: "system.check.withAbility.{choice.a}", mode: 2, value: "1" }] } } },
      { id: "e2", flags: {} },
    ]);
    expect(choiceEffectUpdates(item, { a: ["passion"] })).toEqual([
      { _id: "e1", changes: [{ key: "system.check.withAbility.passion", mode: 2, value: "1" }] },
    ]);
  });
});

describe("選べるもの", () => {
  const skill = (key, extra = {}) => ({ id: key, name: key, type: "generalSkill", system: { identificationKey: key, ...extra } });
  const actor = {
    items: [
      skill("melee"), skill("evasion"), skill("contact_rl", { onomasticType: "contact" }),
      skill("society_street", { onomasticType: "society", societyClass: "city" }),
      skill("society_media", { onomasticType: "society", societyClass: "industry" }),
      { id: "ss1", name: "白兵技", type: "styleSkill", system: { identificationKey: "katana_x", style: "katana" } },
      { id: "st1", name: "カタナ", type: "style", system: { identificationKey: "katana", isPersona: true } },
      { id: "st2", name: "コモン", type: "style", system: { identificationKey: "common" } },
      { id: "v1", name: "バイク", type: "vehicle", system: { identificationKey: "bike", majorCategory: "vehicle", minorCategory: "groundVehicle", isPrepared: true } },
      { id: "w1", name: "ナイフ", type: "weapon", system: { identificationKey: "knife", majorCategory: "weapon", minorCategory: "melee", isMeleeWeapon: true, isConsumption: true } },
    ],
  };

  it("能力値は、除いたものを外して並べる", () => {
    expect(choiceOptions({ kind: "ability", filter: "!mundane" }, actor).map(o => o.value)).toEqual(["reason", "passion", "life"]);
  });

  it("技能は、取得している技能を絞り込みで並べる(〈コネ〉〈社会〉を除く・業界社会だけ・スタイル技能のスタイル)", () => {
    expect(choiceOptions({ kind: "skill", filter: "general;!contact;!society" }, actor).map(o => o.value)).toEqual(["melee", "evasion"]);
    expect(choiceOptions({ kind: "skill", filter: "society.industry" }, actor).map(o => o.value)).toEqual(["society_media"]);
    expect(choiceOptions({ kind: "skill", filter: "style.katana" }, actor).map(o => o.value)).toEqual(["katana_x"]);
  });

  it("スタイル技能の種類で絞る(上帝「エトランゼの特技」＝category.special・サイバーアデプト「奥義以外」＝!category.mystery。秘技は secret)", () => {
    const sk = (key, cat) => ({ id: key, name: key, type: "styleSkill", system: { identificationKey: key, style: "etranger", styleSkillCategory: cat } });
    const me = { items: [sk("a", "special"), sk("b", "mystery"), sk("c", "secret"), { id: "g", name: "g", type: "generalSkill", system: { identificationKey: "melee" } }] };
    expect(choiceOptions({ kind: "skill", filter: "style.etranger;category.special" }, me).map(o => o.value)).toEqual(["a"]);
    expect(choiceOptions({ kind: "skill", filter: "style;!category.mystery" }, me).map(o => o.value)).toEqual(["a", "c"]);
  });

  it("タイミング(timing.<値>。アクション・プロセスの名前でもよい)と、［ダメージ軽減技能］などの種類(unique.<値>)で絞る", () => {
    const sk = (key, timing, unique = "none") => ({ id: key, name: key, type: "styleSkill", system: { identificationKey: key, style: "tatara", timing, unique } });
    const me = { items: [sk("a", [{ value: "explanation" }]), sk("b", [{ value: "action", actionName: "major" }, { value: "process", processName: "setup" }]), sk("c", [{ value: "preDamage" }], "damageReduction"),
      { id: "g", name: "g", type: "generalSkill", system: { identificationKey: "melee" } }] };
    const pick = filter => choiceOptions({ kind: "skill", filter }, me).map(o => o.value);
    expect([pick("timing.explanation"), pick("timing.major"), pick("timing.setup|preDamage"), pick("style;!timing.major"), pick("unique.damageReduction")])
      .toEqual([["a"], ["b"], ["b", "c"], ["a", "c"], ["c"]]);
  });

  it("アイテムは、持っているアウトフィットを絞り込みで並べ、値は id", () => {
    expect(choiceOptions({ kind: "item", filter: "cat.vehicle" }, actor)).toEqual([{ value: "v1", label: "バイク" }]);
    expect(choiceOptions({ kind: "item", filter: "melee;!consumption" }, actor)).toEqual([]);
  });

  it("スタイルは持っているスタイル(コモンを除ける)、スート・決まった選択肢も並べる", () => {
    expect(choiceOptions({ kind: "style", filter: "!common" }, actor).map(o => o.value)).toEqual(["katana"]);
    expect(choiceOptions({ kind: "suit" }, actor).map(o => o.value)).toEqual(["spade", "club", "heart", "diamond"]);
    expect(choiceOptions({ kind: "option", options: [{ value: "melee", label: "〈白兵〉" }] }, actor)).toEqual([{ value: "melee", label: "〈白兵〉" }]);
  });
});

describe("選べるものの絞り込みを足す", () => {
  const actor = { items: [
    { id: "w1", name: "刀", type: "weapon", system: { identificationKey: "katana", majorCategory: "weapon", minorCategory: "melee", isMeleeWeapon: true, attack: { damageType: "S" } } },
    { id: "w2", name: "棍", type: "weapon", system: { identificationKey: "staff", majorCategory: "weapon", minorCategory: "melee", isMeleeWeapon: true, attack: { damageType: "I" } } },
    { id: "g1", name: "白兵", type: "generalSkill", system: { identificationKey: "melee" } },
    { id: "g2", name: "製作：銃", type: "generalSkill", system: { identificationKey: "craft_gun", onomasticType: "craft" } },
    { id: "g3", name: "コネ：RL", type: "generalSkill", system: { identificationKey: "contact_rl" } },
  ] };
  it("アイテムをダメージ種別で絞る(刃研石＝ダメージ種別がSの白兵武器)", () => {
    expect(choiceOptions({ kind: "item", filter: "melee;damageType.S" }, actor).map(o => o.value)).toEqual(["w1"]);
  });
  it("準備していないアイテムに絞る(即時換装＝ヴィークルに準備していない搭載兵器)", () => {
    const a = { items: [
      { id: "m1", name: "砲A", type: "weapon", system: { identificationKey: "", majorCategory: "weapon", minorCategory: "mounted", isPrepared: true } },
      { id: "m2", name: "砲B", type: "weapon", system: { identificationKey: "", majorCategory: "weapon", minorCategory: "mounted", isPrepared: false } },
    ] };
    expect(choiceOptions({ kind: "item", filter: "cat.mounted;!prepared" }, a).map(o => o.value)).toEqual(["m2"]);
  });
  it("固有名詞技能を除く(エヴォルヴコア)", () => {
    expect(choiceOptions({ kind: "skill", filter: "general;!onomastic" }, actor).map(o => o.value)).toEqual(["melee"]);
  });
});

describe("ひな形の書き方を足す", () => {
  it("{choice.<欄>=<値>} はその値を選んだときだけ行を入れる(継承武器＝攻撃力か受け値)", () => {
    const tpl = [
      { key: "system.attack.value{choice.a=attack}", type: "add", value: "2" },
      { key: "system.guard.value{choice.a=guard}", type: "add", value: "2" },
    ];
    expect(substituteChoiceChanges(tpl, { a: ["guard"] })).toEqual([{ key: "system.guard.value", type: "add", value: "2" }]);
    expect(substituteChoiceChanges(tpl, {})).toEqual([]);
  });
  it("入れ子のフラグのひな形も置き換える(スクールデイズ＝選んだ〈コネ〉で、選んだ業界社会の指定に応じる)", () => {
    const item = withChoices([], [
      { id: "e1", flags: { [SYS]: { choiceTemplate: [], choiceFlags: { skillStandIn: { skill: "{choice.b}", as: "{choice.a}" } } } } },
    ]);
    expect(choiceEffectUpdates(item, { a: ["contact_friend"], b: ["society_media"] }))
      .toEqual([{ _id: "e1", changes: [], flags: { skillStandIn: { skill: "society_media", as: "contact_friend" } } }]);
    expect(choiceEffectUpdates(item, { a: ["contact_friend"], b: [] })[0].flags).toEqual({ skillStandIn: { skill: "", as: "contact_friend" } });
  });

  it("効果のフラグのひな形(choiceFlags)も置き換える(禁固術式＝選んだ技能を使えなくする)", () => {
    const item = { flags: { [SYS]: { choices: [{ key: "a", kind: "skill", value: ["kaen"] }] } }, effects: [
      { id: "e1", flags: { [SYS]: { choiceTemplate: [], choiceFlags: { blockedSkills: "{choice.a}" } } } },
    ] };
    expect(choiceEffectUpdates(item)).toEqual([{ _id: "e1", changes: [], flags: { blockedSkills: "kaen" } }]);
  });
  it("フラグのひな形で複数選んだ値は「,」でつなぐ(上帝＝選んだ特技をまとめて使えなくする)", () => {
    const item = { flags: { [SYS]: { choices: [{ key: "a", kind: "skill", value: ["x", "y"] }] } }, effects: [
      { id: "e1", flags: { [SYS]: { choiceTemplate: [], choiceFlags: { blockedSkills: "{choice.a}" } } } },
    ] };
    expect(choiceEffectUpdates(item)[0].flags).toEqual({ blockedSkills: "x,y" });
  });
  it("効果の状態のひな形(choiceStatuses)は、選んだバッドステータスを効果の状態にする(麻酔針)", () => {
    const item = (value) => ({ flags: { [SYS]: { choices: [{ key: "a", kind: "option", value }] } }, effects: [
      { id: "e1", flags: { [SYS]: { choiceTemplate: [], choiceStatuses: "{choice.a}" } } },
    ] });
    expect(choiceEffectUpdates(item(["doped-minor"]))).toEqual([{ _id: "e1", changes: [], statuses: ["doped-minor"] }]);
    expect(choiceEffectUpdates(item([]))).toEqual([{ _id: "e1", changes: [], statuses: [] }]);
  });
  it("選ばなくてもよい欄(optional)は、まだ選んでいない欄に数えない", () => {
    const item = { flags: { [SYS]: { choices: [{ key: "b", kind: "suit", timing: "use", optional: true }] } } };
    expect(readChoiceDefs(item)[0].optional).toBe(true);
  });
});

describe("選んだ部位をアイテムの部位の欄に書く(setsPart。テンタクルウィップ「部位は取得時に片腕、片脚、口腔、頭髪からひとつ選択」)", () => {
  const options = [{ value: "one-arm", label: "片腕" }, { value: "mouth", label: "口腔" }];
  const item = (value) => ({ system: { part: [{ kind: "reference", refSubKind: "none", partKey: "", value: "", slots: 1, rowId: "r1" }] },
    flags: { [SYS]: { choices: [{ key: "a", kind: "option", options, setsPart: true, value }] } } });
  it("部位の欄の1行目を、選んだ部位にする(ほかの値は残す)", () => {
    expect(choiceSystemUpdates(item(["mouth"]))).toEqual({ "system.part": [
      { kind: "bodyPart", refSubKind: "none", partKey: "mouth", value: "口腔", slots: 1, rowId: "r1" }] });
  });
  it("選んでいなければ何もしない", () => {
    expect(choiceSystemUpdates(item([]))).toEqual({});
  });
});

describe("ダメージ修正の欄で、選択項目を読む", () => {
  const skill = (key, kind, value) => ({ id: key, name: key, type: "styleSkill", effects: [], system: { identificationKey: key },
    flags: { [SYS]: { choices: [{ key: "a", kind, value }] } } });
  const actorOf = (...items) => { items.get = id => items.find(i => i.id === id); return { id: "A", uuid: "Actor.A", type: "cast", system: {}, effects: [], items }; };
  it("能力値の選択項目は @chosen.<欄>.value(離れ業)", () => {
    const host = skill("stunt", "ability", ["life"]);
    const actor = { system: { life: { total: 7, value: 7 } }, items: [host] };
    expect(buildFormulaData(actor, null, host).chosen.a.value).toBe(buildFormulaData(actor).abilities.life.value);
  });
  it("決めた中から選ぶ欄の数は @chosen.<欄>.value(〈伝命〉「対象に選択したものと同じダメージを与える」)", () => {
    const value = (picked) => { const host = skill("life_force", "option", picked); return buildFormulaData({ system: {}, items: [host] }, null, host).chosen.a.value; };
    expect(value(["12"])).toBe(12);
    // 選んでいない・数でないときは0
    expect([value([]), value(["mental"])]).toEqual([0, 0]);
  });
  it("対象条件の文の {choice.<欄>} と、攻撃の系統(ハンター・伝説の一族)", async () => {
    const row = (id, key) => ({ formula: "6", origin: { itemId: id }, targetCondition: { kind: "condition", mode: "only", key } });
    const target = { type: "cast", system: {}, effects: [], items: [{ type: "style", system: { identificationKey: "kabuki" } }] };
    const total = async (actor, r, context = null) => (await evaluateBonusRows([r], actor, null, {}, target, null, { context })).total;
    const hunter = value => actorOf(skill("hunter", "style", value));
    const h = row("hunter", "target.style.{choice.a}==1");
    expect(await total(hunter(["kabuki"]), h)).toBe(6);
    expect(await total(hunter(["kaze"]), h)).toBe(0);
    expect(await total(hunter([]), h)).toBe(0);
    const legend = actorOf(skill("legend", "option", ["mental"]));
    const l = row("legend", "attack.category.{choice.a}==1");
    expect(await total(legend, l, { attackCategory: "mental" })).toBe(6);
    expect(await total(legend, l, { attackCategory: "physical" })).toBe(0);
  });
});

describe("効果を付けるときに、付ける相手の技能・アイテムから選ぶ(結縁・ツールアシスト・アジャスト)", () => {
  const data = (extra = {}) => ({ name: "アジャスト", system: { changes: [
    { key: "system.check.physicalAttack[weapon.id.{choice.t}==1]", type: "add", value: "1" },
    { key: "system.check.all", type: "add", value: "0" },
  ] }, flags: { [SYS]: { targetChoice: { label: "武器", kind: "item", filter: "cat.weapon" }, stackable: true, ...extra } } });
  it("付ける相手から選ぶ欄を読む(欄の名前は t)", () => {
    expect(targetChoiceDef(data())).toMatchObject({ key: "t", label: "武器", kind: "item", filter: "cat.weapon" });
    expect(targetChoiceDef({ flags: {} })).toBeNull();
  });
  it("選んだもので行を置き換え、選ぶ欄の設定は付けるコピーに残さない", () => {
    const out = applyTargetChoice(data(), ["w5"]);
    expect(out.system.changes.map(c => c.key)).toEqual(["system.check.physicalAttack[weapon.id.w5==1]", "system.check.all"]);
    expect(out.flags[SYS].targetChoice).toBeUndefined();
    expect(out.flags[SYS].stackable).toBe(true);
  });
  it("使えなくするアイテムの設定にも、付ける相手から選んだものを書ける(サイバーシール「取りつけることで、それを使用不能にする」)", () => {
    const flags = { choiceTemplate: [], choiceFlags: { blockedItems: "{choice.t}" }, targetChoice: { label: "アウトフィット", kind: "item" } };
    const [update] = choiceEffectUpdates({ flags: { [SYS]: { choices: [] } }, effects: [{ id: "e1", flags: { [SYS]: flags } }] });
    // 使ったときには、まだ選んでいないのでそのまま残す
    expect(update.flags.blockedItems).toBe("{choice.t}");
    const out = applyTargetChoice({ changes: [], flags: { [SYS]: { ...flags, ...update.flags } } }, ["i7"]);
    expect(out.flags[SYS].blockedItems).toBe("i7");
    // 用途を通さずに付けても、選んだものが入る
    expect(applyTargetChoice({ changes: [], flags: { [SYS]: flags } }, ["i7"]).flags[SYS].blockedItems).toBe("i7");
  });
  it("自分の選択項目と、付ける相手から選ぶ欄を、同じ行に書ける(〈グリーンランプ〉「対象が所持しているアウトフィットひとつと一般技能ひとつを指定する」)", () => {
    const choiceTemplate = [{ key: "system.check.{choice.a}[weapon.id.{choice.t}==1]", type: "add", value: "2" }];
    const item = { flags: { [SYS]: { choices: [{ key: "a", kind: "skill", value: ["melee"] }] } }, effects: [
      { id: "e1", flags: { [SYS]: { choiceTemplate, targetChoice: { label: "アウトフィット", kind: "item" } } } },
      { id: "e2", flags: { [SYS]: { choiceTemplate } } },
    ] };
    const [{ changes }, other] = choiceEffectUpdates(item);
    expect(changes.map(c => c.key)).toEqual(["system.check.melee[weapon.id.{choice.t}==1]"]);
    expect(applyTargetChoice({ changes, flags: {} }, ["w5"]).changes.map(c => c.key)).toEqual(["system.check.melee[weapon.id.w5==1]"]);
    // 付ける相手から選ぶ欄の無い効果では、選んでいない欄を使う行は入れない
    expect(other.changes).toEqual([]);
  });
});
