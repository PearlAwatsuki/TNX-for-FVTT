import { describe, it, expect, afterEach } from "vitest";
import "../setup.mjs";

// 辞典の無効の効果を入れるために足した条件(攻撃に使った武器の絞り込み・対象・相手の判定・シーン・受けている効果の分類ほか)
const { checkContextConditionsMet, attackRecordContext, targetStateFacts, collectActorEffectBuffs, gatherCheckBonusSources,
    countPreparedOutfits, evalEffectConditions, parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs");
const { setSceneFactsProvider } = await import("../../scripts/rules/scene-facts.mjs");
const { SYSTEM_ID } = await import("../../scripts/constants.mjs");

function makeActor({ id = "a1", items = [], effects = [], bs = 0, flags = {}, system = {} } = {}) {
    const actor = {
        documentName: "Actor", id, uuid: `Actor.${id}`, effects, type: "cast",
        system: { badStatusCount: bs, physicalDamage: { value: 0 }, mentalDamage: { value: 0 }, socialDamage: { value: 0 }, ...system },
        getFlag: (scope, key) => flags[key],
    };
    for (const item of items) { item.actor = actor; item.parent = actor; }
    actor.items = Object.assign([...items], { get: (iid) => items.find(i => i.id === iid) });
    return actor;
}
const outfit = (id, system = {}, extra = {}) => ({ id, type: "general", documentName: "Item", effects: [],
    system: { isPrepared: true, outfitCategories: [], ...system }, ...extra });
const own = (bearer) => ({ identity: "x", name: "x", active: true, bearer, changes: [] });

afterEach(() => { setSceneFactsProvider(null); delete globalThis.fromUuidSync; });

describe("攻撃・パリーに使った武器の絞り込み(weapon.<絞り込み>)", () => {
    const mounted = outfit("w1", { identificationKey: "gun", minorCategory: "mounted", hack: { mode: "value", value: 18 },
        hide: { mode: "value", value: 15 }, part: [{ kind: "bodyPart", partKey: "mouth", value: "口腔" }] });
    const me = makeActor({ items: [mounted] });
    it("分類・部位・電制・隠匿値で絞る(搭載兵器・口腔の武器・電制18以上・隠匿値15以上)", () => {
        const ctx = { weaponIds: ["w1"] };
        expect(checkContextConditionsMet("damage.dealt[weapon.cat.mounted==1]", own(me), ctx)).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[weapon.part.mouth|eye-part==1]", own(me), ctx)).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[weapon.hack.18==1]", own(me), ctx)).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[weapon.hack.19==1]", own(me), ctx)).toBe(false);
        expect(checkContextConditionsMet("damage.dealt[weapon.hide.15==1]", own(me), ctx)).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[weapon.cat.melee==1]", own(me), ctx)).toBe(false);
    });
    it("“生身”の攻撃(武器のアイテムが無い)は当たらない。武器が無い文脈でも当たらない", () => {
        expect(checkContextConditionsMet("damage.dealt[weapon.cat.mounted==1]", own(me), { weaponIds: [] })).toBe(false);
        expect(checkContextConditionsMet("damage.dealt[weapon.cat.mounted==0]", own(me), { weaponIds: [] })).toBe(true);
    });
    it("受けるダメージでは、攻撃した人の武器を見る(ジェネラル＝搭載兵器による攻撃で受けるダメージ)", () => {
        const attacker = makeActor({ id: "atk", items: [mounted] });
        const defender = makeActor({ id: "def" });
        const ctx = { ...attackRecordContext({ attackWeaponIds: ["w1"] }), attacker };
        expect(checkContextConditionsMet("damage.taken[weapon.cat.mounted==1]", own(defender), ctx)).toBe(true);
    });
    it("この効果を持つアイテムに準備した武器(紅蜂)・同じものに準備した武器(特務機)", () => {
        const heli = outfit("v", { identificationKey: "crimson_wasp" });
        const option = outfit("o", { identificationKey: "special_mission_unit", parentItemId: "v" });
        const gun = outfit("g", { parentItemId: "v", minorCategory: "mounted" });
        const actor = makeActor({ items: [heli, option, gun] });
        expect(checkContextConditionsMet("damage.dealt[weapon.child==1]", own(heli), { weaponIds: ["g"] })).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[weapon.child==1]", own(option), { weaponIds: ["g"] })).toBe(false);
        expect(checkContextConditionsMet("damage.dealt[weapon.sibling==1]", own(option), { weaponIds: ["g"] })).toBe(true);
        expect(actor.items.length).toBe(3);
    });
    it("オプションを準備した武器(ウィアードショット＝特殊弾を準備した射撃武器)", () => {
        const gun = outfit("g", {});
        const ammo = outfit("a", { parentItemId: "g", minorCategory: "specialAmmo" });
        const me2 = makeActor({ items: [gun, ammo] });
        expect(checkContextConditionsMet("check.ranged[weapon.option.cat.specialAmmo==1]", own(me2), { weaponIds: ["g"] })).toBe(true);
        ammo.system.isPrepared = false;
        expect(checkContextConditionsMet("check.ranged[weapon.option.cat.specialAmmo==1]", own(me2), { weaponIds: ["g"] })).toBe(false);
    });
    it("自分に付いた効果の元の武器で攻撃した(バトルテッキー＝武器のマイナーアクションの効果中、その武器での攻撃)", () => {
        const gun = outfit("g", {});
        const fx = { id: "f", active: true, disabled: false, changes: [], flags: { [SYSTEM_ID]: { grantedFrom: "Actor.a1.Item.g.ActiveEffect.e" } } };
        const me2 = makeActor({ items: [gun], effects: [fx] });
        expect(checkContextConditionsMet("check.physicalAttack[weapon.granting==1]", own(me2), { weaponIds: ["g"] })).toBe(true);
        expect(checkContextConditionsMet("check.physicalAttack[weapon.granting==1]", own(me2), { weaponIds: ["x"] })).toBe(false);
    });
});

describe("攻撃の対象のこと(target.style / target.prepared / target.bs)", () => {
    const ayakashi = { id: "st", type: "style", system: { identificationKey: "ayakashi", level: 1 } };
    const police = { id: "wk", type: "styleSkill", system: { identificationKey: "ngpd_skill", special: { works: { organization: "ngpd" } } } };
    const target = makeActor({ id: "t", items: [ayakashi, police, outfit("v", { minorCategory: "drone" })], bs: 2 });
    it("与えるダメージ: 対象のスタイル・準備しているもの・バッドステータスの数", () => {
        const ctx = { target: targetStateFacts(target, null) };
        expect(checkContextConditionsMet("damage.dealt[target.style.ayakashi==1]", own(null), ctx)).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[target.style.hiruko==1]", own(null), ctx)).toBe(false);
        expect(checkContextConditionsMet("damage.dealt[target.works.ngpd==1]", own(null), ctx)).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[target.works.shingetsu==0]", own(null), ctx)).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[target.prepared.cat.vehicle>=1]", own(null), ctx)).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[target.bs>=1]", own(null), ctx)).toBe(true);
    });
    it("判定: 対象が何体かいれば、全員に当てはまるときだけ(最小の値)", () => {
        const plain = makeActor({ id: "p" });
        const both = { targets: [targetStateFacts(target, null), targetStateFacts(plain, null)] };
        expect(checkContextConditionsMet("check.physicalAttack[target.bs>=1]", own(null), both)).toBe(false);
        expect(checkContextConditionsMet("check.physicalAttack[target.bs>=1]", own(null), { targets: [targetStateFacts(target, null)] })).toBe(true);
        // 「持たないキャラクターへの攻撃」(藤の代紋): ひとりでも持たなければ当てはまる
        expect(checkContextConditionsMet("check.physicalAttack[target.style.ayakashi==0]", own(null), both)).toBe(true);
        expect(checkContextConditionsMet("check.physicalAttack[target.bs>=1]", own(null), {})).toBe(false);
    });
});

describe("リアクションで、相手の判定に組み合わせた技能・スタイル(against.*)", () => {
    it("〈電脳〉を組み合わせた判定へのリアクション(ヘクセンハウス)・バサラのスタイル技能へのリアクション(霊視鏡)", () => {
        const ctx = { againstSkillKeys: ["cybertech"], againstSkillStyles: ["vasara"] };
        expect(checkContextConditionsMet("check.reaction[against.combined.cybertech==1]", own(null), ctx)).toBe(true);
        expect(checkContextConditionsMet("check.reaction[against.combined.art_*==1]", own(null), ctx)).toBe(false);
        expect(checkContextConditionsMet("check.reaction[against.style.vasara|mayakashi==1]", own(null), ctx)).toBe(true);
        expect(checkContextConditionsMet("check.reaction[against.style.vasara==1]", own(null), {})).toBe(false);
    });
});

describe("自分とシーンの状態", () => {
    it("ゴーストで登場している(登場していなければ当たらない)", () => {
        const ghost = makeActor({ system: { isGhost: true }, flags: { appearing: true } });
        expect(checkContextConditionsMet("check.cybertech[self.ghost==1]", own(ghost), {})).toBe(true);
        const notAppearing = makeActor({ system: { isGhost: true }, flags: {} });
        expect(checkContextConditionsMet("check.cybertech[self.ghost==1]", own(notAppearing), {})).toBe(false);
    });
    it("フェイズ・エリア・舞台裏", () => {
        const me = makeActor({ id: "me" });
        setSceneFactsProvider(() => ({ phase: "climax", area: "green", stage: "", backstage: { open: true, spotActorId: "me" }, appearing: [] }));
        expect(checkContextConditionsMet("check.cybertech[scene.phase.climax==1]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.cybertech[scene.area.white|green==1]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.cybertech[scene.area.white==1]", own(me), {})).toBe(false);
        expect(checkContextConditionsMet("check.all[scene.backstage==1]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.all[scene.backstage==1]", own(makeActor({ id: "x" })), {})).toBe(false);
    });
    it("舞台が自分の住宅施設・この効果を持つオプションの準備先の住宅施設", () => {
        const house = outfit("h", { minorCategory: "residence" }, { type: "residence" });
        const opt = outfit("o", { parentItemId: "h" });
        const me = makeActor({ id: "me", items: [house, opt] });
        setSceneFactsProvider(() => ({ stage: "me:h", appearing: [] }));
        expect(checkContextConditionsMet("check.all[scene.stage.own==1]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.all[scene.stage.parent==1]", own(opt), {})).toBe(true);
        setSceneFactsProvider(() => ({ stage: "other:h", appearing: [] }));
        expect(checkContextConditionsMet("check.all[scene.stage.own==1]", own(me), {})).toBe(false);
    });
    it("登場しているほかのキャラクター(人数・準備しているもの・スタイル)", () => {
        const me = makeActor({ id: "me" });
        const clan = makeActor({ id: "c", items: [outfit("cs", { identificationKey: "clan_symbol" })] });
        const mage = makeActor({ id: "m", items: [{ id: "s", type: "style", system: { identificationKey: "vasara", level: 1 } }] });
        setSceneFactsProvider(() => ({ appearing: [me, clan, mage] }));
        expect(checkContextConditionsMet("check.all[scene.others==2]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.all[scene.others.prepared.key.clan_symbol>=1]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.all[scene.others.style.vasara|mayakashi>=1]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.all[scene.others.style.ayakashi>=1]", own(me), {})).toBe(false);
    });
    it("エキストラのアウトフィットのエキストラが登場している(self.extras.<絞り込み>)", () => {
        const extraActor = makeActor({ id: "ex", flags: { appearing: true } });
        globalThis.fromUuidSync = (uuid) => (uuid === "Actor.ex" ? extraActor : null);
        const sp = outfit("sp", { identificationKey: "skilled_bodyguard", minorCategory: "extra", extraActorRef: { uuid: "Actor.ex" } });
        const me = makeActor({ items: [sp] });
        expect(checkContextConditionsMet("check.melee[self.extras.key.skilled_bodyguard>=1]", own(sp), {})).toBe(true);
        extraActor.getFlag = () => false;
        expect(checkContextConditionsMet("check.melee[self.extras.key.skilled_bodyguard>=1]", own(sp), {})).toBe(false);
        expect(me.items.length).toBe(1);
    });
});

describe("受けている効果の分類(effect.cat.<分類>)・識別キーの * は途中にも書ける", () => {
    it("ドラッグの効果を受けている数(酔猿拳・薬師走りⅡ)", () => {
        const drugA = outfit("d1", { identificationKey: "logos", minorCategory: "drug" });
        const drugB = outfit("d2", { identificationKey: "demon_blood_drug", minorCategory: "drug" });
        const fx = (item) => ({ id: `f${item}`, active: true, disabled: false, changes: [],
            flags: { [SYSTEM_ID]: { grantedFrom: `Actor.a1.Item.${item}.ActiveEffect.e` } } });
        const me = makeActor({ items: [drugA, drugB], effects: [fx("d1"), fx("d2")] });
        expect(checkContextConditionsMet("check.meleeAttack[effect.cat.drug>=1]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.meleeAttack[effect.cat.drug>=2]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.meleeAttack[effect.cat.drug>=3]", own(me), {})).toBe(false);
    });
    it("〈血脈〉の魔性の効果中＝effect.bloodline_*_demonic", () => {
        const skill = { id: "b", type: "styleSkill", documentName: "Item", effects: [], system: { identificationKey: "bloodline_night_demonic" } };
        const fx = { id: "f", active: true, disabled: false, changes: [], flags: { [SYSTEM_ID]: { grantedFrom: "Actor.a1.Item.b.ActiveEffect.e" } } };
        const me = makeActor({ items: [skill], effects: [fx] });
        expect(checkContextConditionsMet("damage.dealt[effect.bloodline_*_demonic==1]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[effect.bloodline_*_angel==1]", own(me), {})).toBe(false);
    });
});

describe("判定の対象が自分か(target.self)", () => {
    it("他人に使う判定だけ(アデュタント)。対象がいなければ当たらない", () => {
        const me = makeActor({ id: "me" });
        const other = makeActor({ id: "o" });
        const key = "check.*.reaction[target.self==0]";
        expect(checkContextConditionsMet(key, own(me), { targets: [targetStateFacts(other)] })).toBe(true);
        expect(checkContextConditionsMet(key, own(me), { targets: [targetStateFacts(me)] })).toBe(false);
        expect(checkContextConditionsMet(key, own(me), { targets: [] })).toBe(false);
    });
});

describe("常時の技能の、常に乗る効果も「効果を受けている」に数える", () => {
    it("〈血脈：巨人の一族（魔性）〉は常に魔性を発現している(黒王石・血脈Ⅱ⑧の「魔性の効果中」)", () => {
        const giant = { id: "g", type: "styleSkill", documentName: "Item",
            effects: [{ id: "m", active: true, disabled: false, transfer: true, changes: [], flags: {} }],
            system: { identificationKey: "bloodline_giant_demonic", timing: [{ value: "always" }] } };
        const me = makeActor({ items: [giant] });
        expect(checkContextConditionsMet("damage.dealt[effect.bloodline_*_demonic==1]", own(me), {})).toBe(true);
        giant.system.timing = [{ value: "action", actionName: "minor" }];
        expect(checkContextConditionsMet("damage.dealt[effect.bloodline_*_demonic==1]", own(me), {})).toBe(false);
        giant.system.timing = [{ value: "always" }];
        giant.effects[0].disabled = true;
        expect(checkContextConditionsMet("damage.dealt[effect.bloodline_*_demonic==1]", own(me), {})).toBe(false);
    });
});

describe("能力値・制御値などのキーにも、受けている効果・BS の条件を書ける", () => {
    it("鬼血の効果中だけ、すべての制御値に－2(ブルーオウガ)・BS を受けていれば(effect.*・effect.cat.*・bs.self)", () => {
        const drug = outfit("d1", { identificationKey: "demon_blood_drug", minorCategory: "drug" });
        const app = outfit("o1", { identificationKey: "blue_ogre" });
        const fx = { id: "f", active: true, disabled: false, changes: [], flags: { [SYSTEM_ID]: { grantedFrom: "Actor.a1.Item.d1.ActiveEffect.e" } } };
        const me = makeActor({ items: [drug, app], effects: [fx] });
        app.system.parent = app;
        const conds = (k) => parseEffectTargetKey(k).conditions;
        expect(evalEffectConditions(app.system, conds("system.abilities.reason.control[effect.demon_blood_drug==1]"))).toBe(true);
        expect(evalEffectConditions(app.system, conds("system.abilities.reason.control[effect.logos==1]"))).toBe(false);
        expect(evalEffectConditions(app.system, conds("system.cs.value[effect.cat.drug>=1]"))).toBe(true);
        expect(evalEffectConditions(app.system, conds("system.cs.value[bs.self>=1]"))).toBe(false);
        me.system.badStatusCount = 1;
        expect(evalEffectConditions(app.system, conds("system.cs.value[bs.self>=1]"))).toBe(true);
    });
});

describe("ダメージの文脈(covering.any・attacker.any・attack.damageType・reduction.self)", () => {
    it("カバーで受けたダメージ(ブレイブレスキュー)", () => {
        expect(checkContextConditionsMet("damage.taken.physical[covering.any==1]", own(null), { covered: true })).toBe(true);
        expect(checkContextConditionsMet("damage.taken.physical[covering.any==1]", own(null), { covered: false })).toBe(false);
    });
    it("攻撃以外から受けるダメージ(臥烟)", () => {
        expect(checkContextConditionsMet("damage.taken.physical[attacker.any==0]", own(null), { attacker: null })).toBe(true);
        expect(checkContextConditionsMet("damage.taken.physical[attacker.any==0]", own(null), { attacker: makeActor() })).toBe(false);
    });
    it("トループから受けるダメージ(ソーナナ)。トループ級のアクターでもトループでなければ当たらない", () => {
        const troop = { ...makeActor({ id: "t1" }), type: "troop" };
        troop.system.troopMode = "troop";
        const enigma = { ...makeActor({ id: "t2" }), type: "troop" };
        enigma.system.troopMode = "enigma";
        expect(checkContextConditionsMet("damage.taken[attacker.troop==1]", own(null), { attacker: troop })).toBe(true);
        expect(checkContextConditionsMet("damage.taken[attacker.troop==1]", own(null), { attacker: enigma })).toBe(false);
        expect(checkContextConditionsMet("damage.taken[attacker.troop==1]", own(null), { attacker: makeActor() })).toBe(false);
        expect(checkContextConditionsMet("damage.taken[attacker.troop==1]", own(null), { attacker: null })).toBe(false);
    });
    it("武器を投射した攻撃(貫威)。攻撃の記録の attackThrown", () => {
        expect(checkContextConditionsMet("damage.dealt.physical[attack.thrown==1]", own(null), attackRecordContext({ attackThrown: true }))).toBe(true);
        expect(checkContextConditionsMet("damage.dealt.physical[attack.thrown==1]", own(null), attackRecordContext({}))).toBe(false);
    });
    it("ダメージ種別(バックドラフト)", () => {
        const ctx = attackRecordContext({ damageType: "I" });
        expect(checkContextConditionsMet("damage.dealt[attack.damageType.I==1]", own(null), ctx)).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[attack.damageType.S|P==1]", own(null), ctx)).toBe(false);
    });
    it("［ダメージ軽減技能］を自分に使う(覚悟)", () => {
        expect(checkContextConditionsMet("damage.reductionSkill[reduction.self==1]", own(null), { reductionSelf: true })).toBe(true);
        expect(checkContextConditionsMet("damage.reductionSkill[reduction.self==1]", own(null), { reductionSelf: false })).toBe(false);
    });
    it("山札から行なった判定(スーパークール)", () => {
        expect(checkContextConditionsMet("check.all[card.fromDeck==1]", own(null), { fromDeck: true })).toBe(true);
        expect(checkContextConditionsMet("check.all[card.fromDeck==1]", own(null), {})).toBe(false);
    });
});

describe("数える絞り込みを足す(サイクル・SF・式神のタイプ・識別キーの *)", () => {
    it("サ が3以上のタップ・SF が3以上のヴィークル・タイプ：操縦の式神装備・「指定～」の識別キー", () => {
        const tap = outfit("t", { minorCategory: "tap", cycle: { mode: "value", value: 3 } });
        const car = outfit("c", { minorCategory: "groundVehicle", speedFactor: { mode: "value", value: 3 } });
        const shiki = outfit("s", { shikiType: "drive", isShiki: true });
        const uni = outfit("u1", { identificationKey: "designated_uniform" });
        const uni2 = outfit("u2", { identificationKey: "school_designated_workwear" });
        const me = makeActor({ items: [tap, car, shiki, uni, uni2] });
        expect(countPreparedOutfits(me, ["cat", "tap", "cycle", "3"])).toBe(1);
        expect(countPreparedOutfits(me, ["cat", "tap", "cycle", "4"])).toBe(0);
        expect(countPreparedOutfits(me, ["sf", "3"])).toBe(1);
        expect(countPreparedOutfits(me, ["shikiType", "drive"])).toBe(1);
        expect(countPreparedOutfits(me, ["key", "designated_*|school_designated_*"])).toBe(2);
    });
});

describe("重複しない群(flags.stackGroup)", () => {
    it("同じ群の効果は、違う効果でも1回の判定で最も大きい1つだけ(クロームアイ・ノクトナチュラル)", () => {
        const eye = (id, value) => ({ id, type: "general", documentName: "Item", system: { isPrepared: true },
            effects: [{ id: `e${id}`, name: id, active: true, disabled: false, transfer: true,
                changes: [{ key: "system.check.perception", value: String(value), type: "add" }],
                flags: { [SYSTEM_ID]: { stackGroup: "visualCyber" } } }] });
        const me = makeActor({ items: [eye("a", 1), eye("b", 2)] });
        const sources = gatherCheckBonusSources(collectActorEffectBuffs(me), { skills: [{ key: "perception" }], type: "skill" });
        expect(sources.map(s => s.value)).toEqual([2]);
    });
});

describe("このダメージを受ける人のリアクションに組み合わせた技能(reaction.combined.*)", () => {
    it("物理攻撃へのリアクションに〈運動〉を組み合わせた場合(スタントスタッフ)", async () => {
        const { resolveTargetDefense } = await import("../../scripts/rules/reaction.mjs");
        const defense = resolveTargetDefense(10, { selfDecision: "reacted", reactions: [
            { isSelf: true, mode: "dodge", achievement: 8, established: true, skillKeys: ["athletics"] },
            { isSelf: false, mode: "dodge", achievement: 5, established: true, skillKeys: ["evasion"] },
        ] });
        expect(defense.reactionSkillKeys).toEqual(["athletics"]);
        const key = "damage.taken.physical[reaction.combined.athletics==1]";
        expect(checkContextConditionsMet(key, own(null), { reactionSkillKeys: defense.reactionSkillKeys })).toBe(true);
        expect(checkContextConditionsMet(key, own(null), { reactionSkillKeys: [] })).toBe(false);
    });
});

describe("アイテムの効果で、ほかの技能を条件つきで使えなくする(blockedSkills と unusableWhen)", () => {
    it("クライマックスフェイズ以外は〈電脳〉判定が行なえない(カストラート)。準備していなければ効かない", async () => {
        const { gatherConditionalUseBlocks } = await import("../../scripts/data/item/helpers.mjs");
        const castrato = outfit("c", { identificationKey: "castrato", minorCategory: "background" }, {
            effects: [{ name: "カストラート", disabled: false, active: true, transfer: true, parent: { documentName: "Item" },
                flags: { [SYSTEM_ID]: { blockedSkills: ["cybertech"], unusableWhen: "scene.phase.climax==0" } } }] });
        const me = makeActor({ items: [castrato] });
        setSceneFactsProvider(() => ({ phase: "research" }));
        expect(gatherConditionalUseBlocks(me)).toEqual([{ name: "カストラート", skills: ["cybertech"], bounty: false }]);
        setSceneFactsProvider(() => ({ phase: "climax" }));
        expect(gatherConditionalUseBlocks(me)).toEqual([]);
        setSceneFactsProvider(() => ({ phase: "research" }));
        castrato.system.isPrepared = false;
        expect(gatherConditionalUseBlocks(me)).toEqual([]);
    });
});

describe("選択の欄で選んだものを読む(B-6)", () => {
    it("舞台が選んだ住居(〈秘密基地〉「指定した住居に登場して行なう判定」＝scene.stage.item.<id>)", () => {
        const me = makeActor({ id: "me" });
        setSceneFactsProvider(() => ({ stage: "me:h1", appearing: [] }));
        expect(checkContextConditionsMet("check.all[scene.stage.item.h1==1]", own(me), {})).toBe(true);
        expect(checkContextConditionsMet("check.all[scene.stage.item.h2==1]", own(me), {})).toBe(false);
    });
    it("攻撃に使った武器を id で絞る(刃研石「選んだ白兵武器による攻撃」＝weapon.id.<id>)", () => {
        const knife = outfit("w9", { identificationKey: "knife", minorCategory: "melee" });
        const me = makeActor({ items: [knife] });
        expect(checkContextConditionsMet("damage.dealt[weapon.id.w9==1]", own(me), { weaponIds: ["w9"] })).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[weapon.id.w8==1]", own(me), { weaponIds: ["w9"] })).toBe(false);
    });
    it("攻撃に使った武器が、ほかの技能で選んだ武器か(暗器Ⅱ「〈暗器〉で選択した武器を使用した物理攻撃」＝weapon.chosenBy.<識別キー>)", () => {
        const knife = outfit("w9", { identificationKey: "knife", minorCategory: "melee" });
        const hidden = { id: "s1", type: "styleSkill", effects: [], system: { identificationKey: "hidden_weapon" },
            flags: { [SYSTEM_ID]: { choices: [{ key: "a", kind: "item", value: ["w9", "w7"] }] } } };
        const me = makeActor({ items: [knife, hidden] });
        expect(checkContextConditionsMet("check.physicalAttack[weapon.chosenBy.hidden_weapon==1]", own(me), { weaponIds: ["w9"] })).toBe(true);
        expect(checkContextConditionsMet("check.physicalAttack[weapon.chosenBy.hidden_weapon==1]", own(me), { weaponIds: ["w8"] })).toBe(false);
        expect(checkContextConditionsMet("check.physicalAttack[weapon.chosenBy.other==1]", own(me), { weaponIds: ["w9"] })).toBe(false);
    });
});

describe("シーンに登場している他のキャラクターにも適用する効果(flags.sharedToScene)", () => {
    const base = (id, shared) => ({ id, type: "styleSkill", documentName: "Item", system: { identificationKey: id, level: 3 },
        effects: [{ id: `e${id}`, name: id, active: true, disabled: false, transfer: true,
            changes: [{ key: "system.check.all[scene.stage.item.h1==1]", value: "@item.self.system.level", type: "add" }],
            flags: { [SYSTEM_ID]: { sharedToScene: shared } } }] });
    it("同じシーンに登場していれば、他のキャラクターの効果も集める(〈秘密基地〉)", () => {
        const owner = makeActor({ id: "owner", items: [base("secret_base", true)] });
        const guest = makeActor({ id: "guest" });
        setSceneFactsProvider(() => ({ stage: "owner:h1", appearing: [owner, guest] }));
        const got = collectActorEffectBuffs(guest);
        expect(got.map(e => e.name)).toEqual(["secret_base"]);
        expect(got[0].bearer.id).toBe("secret_base");
        // 持ち主自身には1回だけ
        expect(collectActorEffectBuffs(owner).map(e => e.name)).toEqual(["secret_base"]);
    });
    it("登場していないキャラクター・印の無い効果は集めない", () => {
        const owner = makeActor({ id: "owner", items: [base("secret_base", true), base("other", false)] });
        const guest = makeActor({ id: "guest" });
        setSceneFactsProvider(() => ({ appearing: [owner] }));
        expect(collectActorEffectBuffs(guest)).toEqual([]);
        setSceneFactsProvider(() => ({ appearing: [owner, guest] }));
        expect(collectActorEffectBuffs(guest).map(e => e.name)).toEqual(["secret_base"]);
    });
});

describe("ダメージを決めるときに出したカードのスート(card.suit.<スート>。活法衣)", () => {
    it("出したカードのどれかがそのスートなら当てはまる", () => {
        const me = makeActor({ id: "me" });
        expect(checkContextConditionsMet("damage.dealt[card.suit.heart==1]", own(me), { damageCardSuits: ["heart"] })).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[card.suit.heart|spade==1]", own(me), { damageCardSuits: ["spade"] })).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[card.suit.heart==1]", own(me), { damageCardSuits: ["club"] })).toBe(false);
        // カードを出す前(スートが分からない)は当てはまらない
        expect(checkContextConditionsMet("damage.dealt[card.suit.heart==1]", own(me), {})).toBe(false);
    });
});

describe("判定が成立するスートを足す(check.extraSuit。エクシードジーン)", () => {
    it("条件に合う効果の値のスートを集める(ヒルコのスタイル技能を組み合わせた判定だけ)", async () => {
        const { gatherExtraValidSuits } = await import("../../scripts/data/item/helpers.mjs");
        expect(parseEffectTargetKey("system.check.extraSuit[style.hiruko==1]")).toMatchObject({ scope: "extraSuit" });
        const eff = { identity: "x", name: "エクシードジーン", active: true, bearer: null,
            changes: [{ key: "system.check.extraSuit[style.hiruko==1]", value: "heart", type: "add" }] };
        expect(gatherExtraValidSuits([eff], { skillStyles: ["hiruko"] })).toEqual(["heart"]);
        expect(gatherExtraValidSuits([eff], { skillStyles: ["kage"] })).toEqual([]);
        expect(gatherExtraValidSuits([{ ...eff, active: false }], { skillStyles: ["hiruko"] })).toEqual([]);
    });
});
