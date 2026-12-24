import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 修正の行の条件に、この判定・この攻撃のことを書けるようにする
const { checkContextConditionsMet, attackRecordContext, gatherCheckBonusSources, gatherDamageDealtSources, gatherDamageTakenSources,
    gatherParryGuardSources, collectActorEffectBuffs, gatherDamageVsSources, grantConditionsMet } = await import("../../scripts/data/item/helpers.mjs");
const { SYSTEM_ID } = await import("../../scripts/constants.mjs");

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
    it("この効果を持つオプションの準備先の武器(クリスタルコート)", () => {
        const coat = eff("クリスタルコート", "", 0, { id: "opt1", type: "weapon", system: { parentItemId: "w1" } });
        const key = "system.guard.parry[weapon.parent==1;weapon.laser==1]";
        expect(checkContextConditionsMet(key, coat, { weaponIds: ["w1"], weaponLaser: true })).toBe(true);
        expect(checkContextConditionsMet(key, coat, { weaponIds: ["w2"], weaponLaser: true })).toBe(false);
        expect(checkContextConditionsMet(key, coat, { weaponIds: ["w1"], weaponLaser: false })).toBe(false);
        // 準備先の無い効果(キャラクター自身・準備先の無いアイテム)では当てはまらない
        expect(checkContextConditionsMet(key, eff("x", "", 0, { id: "a", system: { parentItemId: "" } }), { weaponIds: [""], weaponLaser: true })).toBe(false);
    });
    it("攻撃の対象が単体(〈ファイアファイター〉＝単体の攻撃には適用しない)", () => {
        const e = eff("ファイアファイター", "", 0);
        const key = "system.damage.taken.physical[attack.single==0]";
        expect(checkContextConditionsMet(key, e, attackRecordContext({ attackTarget: "single" }))).toBe(false);
        expect(checkContextConditionsMet(key, e, attackRecordContext({ attackTarget: "area" }))).toBe(true);
        expect(checkContextConditionsMet(key, e, attackRecordContext({ attackTarget: "areaSelect" }))).toBe(true);
    });
    it("攻撃の対象が「範囲」か「範囲（選択）」(マズルフィンガー)", () => {
        const e = eff("マズルフィンガー", "", 0, weapon);
        const key = "system.check.physicalAttack[weapon.self==1;attack.area==1]";
        expect(checkContextConditionsMet(key, e, { ...attackRecordContext({ attackTarget: "area" }), weaponIds: ["w1"] })).toBe(true);
        expect(checkContextConditionsMet(key, e, { ...attackRecordContext({ attackTarget: "areaSelect" }), weaponIds: ["w1"] })).toBe(true);
        expect(checkContextConditionsMet(key, e, { ...attackRecordContext({ attackTarget: "scene" }), weaponIds: ["w1"] })).toBe(false);
        expect(checkContextConditionsMet(key, e, { ...attackRecordContext({ attackTarget: "single" }), weaponIds: ["w1"] })).toBe(false);
    });
    it("フルオート射撃の攻撃(ラトルスネーク)。攻撃の記録の attackFullAuto から読む", () => {
        const e = eff("ラトルスネーク", "", 0, weapon);
        const key = "system.check.physicalAttack[weapon.self==1;attack.fullAuto==1]";
        expect(checkContextConditionsMet(key, e, { ...attackRecordContext({ attackFullAuto: true }), weaponIds: ["w1"] })).toBe(true);
        expect(checkContextConditionsMet(key, e, { ...attackRecordContext({ attackFullAuto: false }), weaponIds: ["w1"] })).toBe(false);
    });
    it("スタン攻撃の宣言はダメージカードの記録(stun)からも読む", () => {
        const e = eff("x", "", 0);
        expect(checkContextConditionsMet("system.damage.taken[stun.declared==1]", e, attackRecordContext({ stun: true }))).toBe(true);
        expect(checkContextConditionsMet("system.damage.taken[stun.declared==1]", e, attackRecordContext({ stun: false }))).toBe(false);
    });
    it("組み合わせたスタイル技能のスタイル(鬼羽・スピードリーダー)", () => {
        const kiba = eff("鬼羽", "", 0, weapon);
        const dealt = "system.damage.dealt[weapon.self==1;style.kage==1]";
        expect(checkContextConditionsMet(dealt, kiba, attackRecordContext({ attackWeaponIds: ["w1"], attackSkillStyles: ["kage"] }))).toBe(true);
        expect(checkContextConditionsMet(dealt, kiba, attackRecordContext({ attackWeaponIds: ["w1"], attackSkillStyles: ["kabuto"] }))).toBe(false);
        expect(checkContextConditionsMet(dealt, kiba, attackRecordContext({ attackWeaponIds: ["w1"] }))).toBe(false);
        const reader = eff("スピードリーダー", "", 0);
        const check = "system.check.all[style.vasara==0;style.mayakashi==0;style.ayakashi==0]";
        expect(checkContextConditionsMet(check, reader, { skillStyles: [] })).toBe(true);
        expect(checkContextConditionsMet(check, reader, { skillStyles: ["kabuto"] })).toBe(true);
        expect(checkContextConditionsMet(check, reader, { skillStyles: ["mayakashi"] })).toBe(false);
        expect(checkContextConditionsMet(check, reader, { skillStyles: ["kabuto", "ayakashi"] })).toBe(false);
    });
    it("スタン攻撃の宣言(攻撃カード・ダメージカードの記録から)", () => {
        const e = eff("線冷", "", 0, weapon);
        const key = "damage.dealt[weapon.self==1;stun.declared==1]";
        expect(checkContextConditionsMet(key, e, attackRecordContext({ attackWeaponIds: ["w1"], stunDeclared: true }))).toBe(true);
        expect(checkContextConditionsMet(key, e, attackRecordContext({ attackWeaponIds: ["w1"], stunDeclared: false }))).toBe(false);
        expect(checkContextConditionsMet(key, e, attackRecordContext({ attackWeaponIds: ["w2"], stunDeclared: true }))).toBe(false);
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

describe("効果を付けた武器での攻撃(デモンサイズ・ドラゴンブラスト・黒同)", () => {
    // 武器の宣言で自分に付けたコピー。キャラクターに付き、元の効果を grantedFrom に持つ
    const grantedCopy = (grantedFrom, key = "system.damage.dealt.physical[weapon.origin==1]") => ({
        id: "copy", uuid: "Actor.a1.ActiveEffect.copy", name: "デモンサイズ", active: true,
        changes: [{ key, value: "3" }], flags: { [SYSTEM_ID]: { grantedFrom, stackable: true } },
    });
    const actorWith = (...effects) => ({ effects, items: [] });

    it("集めた効果は、付けた元の効果を持つ", () => {
        const [e] = collectActorEffectBuffs(actorWith(grantedCopy("Actor.a1.Item.w1.ActiveEffect.e1")));
        expect(e.grantedFrom).toBe("Actor.a1.Item.w1.ActiveEffect.e1");
    });
    it("付けた武器での攻撃のときだけ当てはまる", () => {
        const [e] = collectActorEffectBuffs(actorWith(grantedCopy("Actor.a1.Item.w1.ActiveEffect.e1")));
        const key = "system.damage.dealt.physical[weapon.origin==1]";
        expect(checkContextConditionsMet(key, e, { weaponIds: ["w1"] })).toBe(true);
        expect(checkContextConditionsMet(key, e, { weaponIds: ["w2"] })).toBe(false);
    });
    it("トークンのキャラクターでも、元の武器を指せる", () => {
        const [e] = collectActorEffectBuffs(actorWith(grantedCopy("Scene.s1.Token.t1.Actor.a1.Item.w1.ActiveEffect.e1")));
        expect(checkContextConditionsMet("damage.dealt[weapon.origin==1]", e, { weaponIds: ["w1"] })).toBe(true);
    });
    it("付けられたのでない効果・アイテムから付けたのでない効果では当てはまらない", () => {
        const [plain] = collectActorEffectBuffs(actorWith(grantedCopy(undefined)));
        expect(checkContextConditionsMet("damage.dealt[weapon.origin==1]", plain, { weaponIds: ["w1"] })).toBe(false);
        const [fromActor] = collectActorEffectBuffs(actorWith(grantedCopy("Actor.a1.ActiveEffect.e1")));
        expect(checkContextConditionsMet("damage.dealt[weapon.origin==1]", fromActor, { weaponIds: ["w1"] })).toBe(false);
    });
    it("武器オプションの用途で付けた効果では、weapon.parent がオプションの準備先(ヒートブレイド「準備した武器によるダメージ」)", () => {
        const option = { id: "o1", system: { parentItemId: "w1" } };
        const key = "system.damage.dealt[weapon.parent==1]";
        const actor = { documentName: "Actor", effects: [grantedCopy("Actor.a1.Item.o1.ActiveEffect.e1", key)],
            items: Object.assign([option], { get: id => (id === "o1" ? option : undefined) }) };
        const [e] = collectActorEffectBuffs(actor);
        expect(checkContextConditionsMet(key, e, { weaponIds: ["w1"] })).toBe(true);
        expect(checkContextConditionsMet(key, e, { weaponIds: ["w2"] })).toBe(false);
        // オプションを外した後は、どの武器にも当てはまらない
        option.system.parentItemId = "";
        expect(checkContextConditionsMet(key, e, { weaponIds: ["w1"] })).toBe(false);
    });
    it("与えるダメージの集計で、ほかの武器の攻撃には乗らない", () => {
        const effects = collectActorEffectBuffs(actorWith(grantedCopy("Actor.a1.Item.w1.ActiveEffect.e1")));
        expect(gatherDamageDealtSources(effects, "physical", Number, null, { weaponIds: ["w1"] }).map(s => s.value)).toEqual([3]);
        expect(gatherDamageDealtSources(effects, "physical", Number, null, { weaponIds: ["w2"] })).toEqual([]);
    });
});

describe("技能の効果を受けている間(SR09ロングゲイズ・SRAメドゥーサ)", () => {
    // 〈エイミング〉の用途で自分に付けたコピー。キャラクターに付き、元の効果を grantedFrom に持つ
    const aimingCopy = (over = {}) => ({
        id: "aim", uuid: "Actor.a1.ActiveEffect.aim", name: "エイミング", active: true,
        changes: [{ key: "system.check.physicalAttack", value: "2" }],
        flags: { [SYSTEM_ID]: { grantedFrom: "Actor.a1.Item.sk1.ActiveEffect.e1" } }, ...over,
    });
    const aimingSkill = { id: "sk1", type: "styleSkill", system: { identificationKey: "aiming" } };
    // ロングゲイズ・メドゥーサの効果。武器に付き、準備していればキャラクターの判定に乗る
    const gunEffect = { id: "g", uuid: "Actor.a1.Item.gun.ActiveEffect.g", name: "SRAメドゥーサ", active: true,
        changes: [{ key: "system.check.physicalAttack[weapon.self==1;effect.aiming==1]", value: "2" }] };
    const makeActor = (effects) => {
        const actor = { documentName: "Actor", effects, items: null };
        const gun = { id: "gun", type: "weapon", actor, effects: [gunEffect],
            system: { isPrepared: true, isPreparedEffective: true } };
        const items = [aimingSkill, gun];
        actor.items = Object.assign(items, { get: (id) => items.find(i => i.id === id) });
        return actor;
    };
    const key = "system.check.physicalAttack[weapon.self==1;effect.aiming==1]";
    const gunOf = (actor) => collectActorEffectBuffs(actor).find(e => e.name === "SRAメドゥーサ");

    it("その技能で付けた効果を受けているときだけ当てはまる", () => {
        expect(checkContextConditionsMet(key, gunOf(makeActor([aimingCopy()])), { weaponIds: ["gun"] })).toBe(true);
        expect(checkContextConditionsMet(key, gunOf(makeActor([])), { weaponIds: ["gun"] })).toBe(false);
    });
    it("無効にした効果・ほかの技能で付けた効果では当てはまらない", () => {
        expect(checkContextConditionsMet(key, gunOf(makeActor([aimingCopy({ active: false })])), { weaponIds: ["gun"] })).toBe(false);
        const other = aimingCopy({ flags: { [SYSTEM_ID]: { grantedFrom: "Actor.a1.Item.gun.ActiveEffect.g" } } });
        expect(checkContextConditionsMet(key, gunOf(makeActor([other])), { weaponIds: ["gun"] })).toBe(false);
    });
    it("キャラクター自身が持つ効果(この技能の効果を受けている)にも書ける", () => {
        const actor = makeActor([aimingCopy()]);
        const own = { identity: "x", name: "x", active: true, bearer: actor, changes: [] };
        expect(checkContextConditionsMet("check.all[effect.aiming==1]", own, {})).toBe(true);
        expect(checkContextConditionsMet("check.all[effect.sniping_stance==1]", own, {})).toBe(false);
    });
});

describe("自分がバッドステータスを受けている(邪鬼の面・烈火の鱗・Mxスティール・エイミング)", () => {
    const actorWithBs = (n) => ({ documentName: "Actor", system: { badStatusCount: n }, effects: [], items: [] });
    it("キャラクターに付いた効果は、そのキャラクターの数を見る", () => {
        const own = (n) => ({ identity: "x", name: "x", active: true, bearer: actorWithBs(n), changes: [] });
        expect(checkContextConditionsMet("check.physicalAttack[bs.self==0]", own(0), {})).toBe(true);
        expect(checkContextConditionsMet("check.physicalAttack[bs.self==0]", own(2), {})).toBe(false);
        expect(checkContextConditionsMet("damage.dealt.physical[bs.self>=1]", own(1), {})).toBe(true);
    });
    it("アイテムの効果は、持ち主のキャラクターの数を見る", () => {
        const mask = { identity: "m", name: "邪鬼の面", active: true, bearer: { id: "m", type: "armor", actor: actorWithBs(1) }, changes: [] };
        expect(checkContextConditionsMet("damage.taken.physical[bs.self>=1]", mask, {})).toBe(true);
    });
    it("判定・攻撃の文脈が無いところでも、キャラクターの状態の条件は見る", () => {
        const own = { identity: "x", name: "x", active: true, bearer: actorWithBs(1), changes: [] };
        expect(checkContextConditionsMet("damage.taken.physical[bs.self>=1]", own, null)).toBe(true);
        expect(checkContextConditionsMet("damage.taken.physical[bs.self>=1;weapon.self==1]", own, null)).toBe(false);
    });
});

describe("対象のスタイルへのダメージにも攻撃の条件を書ける(浄血: “生身”でアヤカシに与える肉体ダメージ)", () => {
    const effects = [eff("浄血", "system.damage.vsStyle.ayakashi[weapon.flesh==1]", 3)];
    const criteria = { styles: ["ayakashi"], works: [] };
    it("“生身”の攻撃でアヤカシにだけ乗る", () => {
        expect(gatherDamageVsSources(effects, criteria, Number, { weaponFlesh: true }).map(r => r.value)).toEqual([3]);
        expect(gatherDamageVsSources(effects, criteria, Number, { weaponFlesh: false })).toEqual([]);
        expect(gatherDamageVsSources(effects, { styles: ["kage"], works: [] }, Number, { weaponFlesh: true })).toEqual([]);
    });
});

describe("ダメージを与える対象(ロンサムショット: 対象がトループ)", () => {
    const gun = { id: "g1", type: "weapon" };
    const effects = [eff("ロンサムショット", "system.damage.dealt[weapon.self==1;target.troop==1]", 5, gun)];
    it("この武器での攻撃の対象がトループのときだけ乗る", () => {
        expect(gatherDamageDealtSources(effects, "physical", Number, null, { weaponIds: ["g1"], target: { troop: true, troopClass: true, isWet: false } }).map(r => r.value)).toEqual([5]);
        expect(gatherDamageDealtSources(effects, "physical", Number, null, { weaponIds: ["g1"], target: { troop: false, troopClass: false, isWet: false } })).toEqual([]);
    });
    it("エニグマ・分身(トループ級キャラクター)はトループに入れない。troopClass はどれも", () => {
        const enigma = { target: { troop: false, troopClass: true, isWet: false } };
        expect(checkContextConditionsMet("damage.dealt[target.troop==1]", eff("x", "", 0), enigma)).toBe(false);
        expect(checkContextConditionsMet("damage.dealt[target.troopClass==1]", eff("x", "", 0), enigma)).toBe(true);
    });
    it("対象が決まっていないときは乗らない", () => {
        expect(gatherDamageDealtSources(effects, "physical", Number, null, { weaponIds: ["g1"] })).toEqual([]);
    });
    it("対象がウェットか", () => {
        const e = eff("x", "", 0);
        expect(checkContextConditionsMet("damage.dealt[target.wet==1]", e, { target: { troop: false, troopClass: false, isWet: true } })).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[target.wet==1]", e, { target: { troop: false, troopClass: false, isWet: false } })).toBe(false);
    });
});

describe("対象にヴィークルの操縦者も同乗者もいない攻撃(ガーンデーヴァ)", () => {
    const missile = { id: "m1", type: "vehicle" };
    const effects = [eff("ガーンデーヴァ", "system.check.physicalAttack[weapon.self==1;attack.vehicleCrew==0]", -5, missile)];
    const criteria = { type: "skill", skills: [{ key: "shoot" }], usageType: "physicalAttack", usageKind: "attack" };
    it("この武器での攻撃で、対象にヴィークルの乗員が一人もいなければ乗る", () => {
        expect(gatherCheckBonusSources(effects, criteria, Number, { weaponIds: ["m1"], vehicleCrew: false }).map(r => r.value)).toEqual([-5]);
        expect(gatherCheckBonusSources(effects, criteria, Number, { weaponIds: ["m1"], vehicleCrew: true })).toEqual([]);
        expect(gatherCheckBonusSources(effects, criteria, Number, { weaponIds: ["w9"], vehicleCrew: false })).toEqual([]);
    });
});

describe("効果を付ける条件(〈雷電〉: “生身”を使用した攻撃でだけ［BS：電子妨害］)", () => {
    const data = (cond) => ({ name: "電子妨害", flags: { [SYSTEM_ID]: cond === undefined ? {} : { grantConditions: cond } } });
    it("条件が無ければ付ける", () => {
        expect(grantConditionsMet(data(undefined), null)).toBe(true);
        expect(grantConditionsMet(data(""), { weaponFlesh: false })).toBe(true);
    });
    it("攻撃の記録で条件を見る", () => {
        expect(grantConditionsMet(data("weapon.flesh==1"), { weaponFlesh: true })).toBe(true);
        expect(grantConditionsMet(data("weapon.flesh==1"), { weaponFlesh: false })).toBe(false);
        expect(grantConditionsMet(data("weapon.flesh==1;stun.declared==0"), { weaponFlesh: true, stunDeclared: true })).toBe(false);
    });
    it("攻撃の記録が無いところでは、攻撃の条件を持つ効果は付けない", () => {
        expect(grantConditionsMet(data("weapon.flesh==1"), null)).toBe(false);
    });
    it("「||」で区切った条件は、どれかに当てはまれば付ける(核酸毒＝“生身”か生体装備による攻撃)", () => {
        const cond = "weapon.flesh==1 || weapon.cat.biotech==1";
        expect(grantConditionsMet(data(cond), { weaponFlesh: true })).toBe(true);
        expect(grantConditionsMet(data(cond), { weaponFlesh: false, weaponIds: [] })).toBe(false);
    });
    it("self.* は攻撃した人の状態を見る(〈亜空間殺法〉「〈フロム：アウタースペース〉を取得していない場合」)", () => {
        const attacker = (...keys) => ({ documentName: "Actor", system: {}, effects: [], items: keys.map((k, i) => ({ id: `s${i}`, type: "styleSkill", system: { identificationKey: k, level: 1, levelTotal: 1 } })) });
        const cond = data("self.skill.from_outer_space==0");
        expect(grantConditionsMet(cond, { attacker: attacker("hyperspace_killing_art") })).toBe(true);
        expect(grantConditionsMet(cond, { attacker: attacker("hyperspace_killing_art", "from_outer_space") })).toBe(false);
    });
});
