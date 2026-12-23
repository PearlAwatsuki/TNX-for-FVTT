import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 自分・対象の状態の条件(一覧 B-1)
const { checkContextConditionsMet, attackRecordContext, evalEffectConditions, parseEffectTargetKey, targetStateFacts,
    conditionTextMet, gatherConditionalUseBlocks, gatherContextCharacterDefence, gatherSkillStandIns } = await import("../../scripts/data/item/helpers.mjs");
const helpersAll = await import("../../scripts/data/item/helpers.mjs");
const { countEffectBadStatuses } = await import("../../scripts/rules/conditions.mjs");
const { targetConditionApplies, targetConditionNote, TARGET_CONDITION_KINDS } = await import("../../scripts/rules/target-condition.mjs");
const { SYSTEM_ID } = await import("../../scripts/constants.mjs");

/** ダメージ・アイテムを持つキャラクター。items は get も持つ */
function makeActor({ id = "a1", damage = {}, items = [], effects = [], bs = 0 } = {}) {
    const actor = {
        documentName: "Actor", id, uuid: `Actor.${id}`, effects,
        system: {
            badStatusCount: bs,
            physicalDamage: { value: damage.physical ?? 0 },
            mentalDamage: { value: damage.mental ?? 0 },
            socialDamage: { value: damage.social ?? 0 },
        },
    };
    for (const item of items) item.actor = actor;
    actor.items = Object.assign([...items], { get: (iid) => items.find(i => i.id === iid) });
    return actor;
}
const wetItem = () => ({ id: "wet", type: "background", effects: [], system: { identificationKey: "wet", isPrepared: true } });
const own = (actor) => ({ identity: "x", name: "x", active: true, bearer: actor, changes: [] });

describe("自分の状態", () => {
    it("ウェットか(蛇盾)", () => {
        expect(checkContextConditionsMet("check.physicalAttack[self.wet==1]", own(makeActor({ items: [wetItem()] })), {})).toBe(true);
        expect(checkContextConditionsMet("check.physicalAttack[self.wet==1]", own(makeActor()), {})).toBe(false);
    });
    it("受けているダメージ。| で区切ると合計(降魔刀・浄土)", () => {
        const key = "damage.dealt[self.damage.physical|mental>=1]";
        expect(checkContextConditionsMet(key, own(makeActor({ damage: { mental: 3 } })), null)).toBe(true);
        expect(checkContextConditionsMet(key, own(makeActor({ damage: { social: 3 } })), null)).toBe(false);
        expect(checkContextConditionsMet("damage.taken[self.damage.social>=1]", own(makeActor({ damage: { social: 1 } })), {})).toBe(true);
    });
    it("取得している技能のレベル(マクアフティル)", () => {
        const kin = { id: "k", type: "styleSkill", effects: [], system: { identificationKey: "bloodline_divine", level: 1, levelTotal: 1 } };
        expect(checkContextConditionsMet("damage.dealt[self.skill.bloodline_divine>=1]", own(makeActor({ items: [kin] })), {})).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[self.skill.bloodline_divine>=1]", own(makeActor()), {})).toBe(false);
    });
    it("カット進行中か(ファイアアックス)。戦闘が無ければ 0", () => {
        expect(checkContextConditionsMet("check.melee[cut.active==0]", own(makeActor()), {})).toBe(true);
        expect(checkContextConditionsMet("check.melee[cut.active==1]", own(makeActor()), {})).toBe(false);
    });
    it("アイテムの効果は持ち主を見る。アイテムの値を書き換えるキーでも読む", () => {
        const blade = { id: "b", type: "weapon", effects: [], system: { attack: { value: 10 } } };
        const actor = makeActor({ damage: { physical: 2 }, items: [blade] });
        blade.system.parent = blade;
        const conds = parseEffectTargetKey("system.attack.value[self.damage.physical|mental>=1]").conditions;
        expect(evalEffectConditions(blade.system, conds)).toBe(true);
        actor.system.physicalDamage.value = 0;
        expect(evalEffectConditions(blade.system, conds)).toBe(false);
    });
});

describe("ダメージを与える対象の状態", () => {
    const attacker = makeActor({ id: "atk" });
    it("対象の受けているダメージ(〈強制執行〉・オメガブレイド)", () => {
        const facts = targetStateFacts(makeActor({ id: "t", damage: { social: 17 } }), attacker);
        expect(checkContextConditionsMet("damage.dealt[target.damage.social>=17]", own(attacker), { target: facts })).toBe(true);
        expect(checkContextConditionsMet("damage.dealt[target.damage.social>=18]", own(attacker), { target: facts })).toBe(false);
    });
    it("攻撃する人が付けた効果を対象が受けている(〈ハンターズクオリ〉＝〈マーキング〉)", () => {
        const marking = { id: "m", documentName: "Item", type: "styleSkill", effects: [], system: { identificationKey: "marking" } };
        const me = makeActor({ id: "me", items: [marking] });
        const someone = makeActor({ id: "other", items: [{ ...marking, id: "m2" }] });
        globalThis.fromUuidSync = (uuid) => {
            const m = /^Actor\.([^.]+)\.Item\.([^.]+)\.ActiveEffect\./.exec(uuid);
            const owner = [me, someone].find(a => a.id === m?.[1]);
            return owner ? { parent: owner.items.get(m[2]) } : null;
        };
        const copy = (from) => ({ id: "c", name: "マーキング", active: true, changes: [], flags: { [SYSTEM_ID]: { grantedFrom: from } } });
        const marked = makeActor({ id: "t", effects: [copy("Actor.me.Item.m.ActiveEffect.e")] });
        expect(conditionTextMet("target.effectBySelf.marking==1", own(me), { target: targetStateFacts(marked, me) })).toBe(true);
        const byOther = makeActor({ id: "t2", effects: [copy("Actor.other.Item.m2.ActiveEffect.e")] });
        expect(conditionTextMet("target.effectBySelf.marking==1", own(me), { target: targetStateFacts(byOther, me) })).toBe(false);
        // target.effect は、だれが付けたかを見ない(魔骨弾「対象が〈魔性〉の効果中の場合」)
        for (const t of [marked, byOther]) {
            expect(conditionTextMet("target.effect.mark*==1", own(me), { target: targetStateFacts(t, me) })).toBe(true);
        }
        expect(conditionTextMet("target.effect.marking==1", own(me), { target: targetStateFacts(makeActor({ id: "t3" }), me) })).toBe(false);
        delete globalThis.fromUuidSync;
    });
    it("対象が決まっていなければ乗らない", () => {
        expect(conditionTextMet("target.damage.social>=1", own(attacker), {})).toBe(false);
    });
});

describe("攻撃した側", () => {
    it("この効果を付けたキャラクターの攻撃か(〈マーキング〉)", () => {
        const me = makeActor({ id: "me", items: [{ id: "m", documentName: "Item", type: "styleSkill", effects: [], system: { identificationKey: "marking" } }] });
        globalThis.fromUuidSync = (uuid) => (uuid.startsWith("Actor.me.Item.m.") ? { parent: me.items.get("m") } : null);
        const target = makeActor({ id: "t" });
        const copy = { identity: "c", name: "マーキング", active: true, bearer: target, changes: [], grantedFrom: "Actor.me.Item.m.ActiveEffect.e" };
        const key = "damage.taken.physical[attacker.granter==1]";
        expect(checkContextConditionsMet(key, copy, { attacker: me })).toBe(true);
        expect(checkContextConditionsMet(key, copy, { attacker: makeActor({ id: "someone" }) })).toBe(false);
        expect(checkContextConditionsMet(key, copy, {})).toBe(false);
        delete globalThis.fromUuidSync;
    });
    it("攻撃に使った武器に電制がある(バーチャルアーマー)", () => {
        expect(checkContextConditionsMet("damage.taken[weapon.hack==1]", own(makeActor()), attackRecordContext({ attackWeaponHack: true }))).toBe(true);
        expect(checkContextConditionsMet("damage.taken[weapon.hack==1]", own(makeActor()), attackRecordContext({}))).toBe(false);
    });
});

describe("条件のときに技能を使えない(〈八卦〉〈信念の剣〉)", () => {
    const skill = (key, unusableWhen) => ({ id: key, type: "styleSkill", system: { identificationKey: key },
        effects: [{ name: `${key}の使用条件`, disabled: false, active: true, flags: { [SYSTEM_ID]: { unusableWhen } } }] });
    it("条件に当てはまると、その技能を使えない", () => {
        const notWet = makeActor({ items: [skill("bagua", "self.wet==0")] });
        expect(gatherConditionalUseBlocks(notWet)).toEqual([{ name: "baguaの使用条件", skills: ["bagua"], bounty: false }]);
        const wet = makeActor({ items: [skill("bagua", "self.wet==0"), wetItem()] });
        expect(gatherConditionalUseBlocks(wet)).toEqual([]);
    });
    it("バッドステータスを受けている間", () => {
        expect(gatherConditionalUseBlocks(makeActor({ bs: 1, items: [skill("sword_of_conviction", "bs.self>=1")] })).map(b => b.skills))
            .toEqual([["sword_of_conviction"]]);
        expect(gatherConditionalUseBlocks(makeActor({ bs: 0, items: [skill("sword_of_conviction", "bs.self>=1")] }))).toEqual([]);
    });
});

describe("バッドステータスとして数える効果(破砕剣)", () => {
    it("重ねた数だけ数える。無効にしたものは数えない", () => {
        const e = (over = {}) => ({ disabled: false, flags: { [SYSTEM_ID]: { countsAsBadStatus: true } }, ...over });
        expect(countEffectBadStatuses({ effects: [e(), e(), e({ disabled: true }), { disabled: false, flags: {} }] })).toBe(2);
        expect(countEffectBadStatuses(null)).toBe(0);
    });
});

describe("ダメージ修正の対象条件に条件を書く", () => {
    const cond = { kind: "condition", mode: "only", key: "target.damage.social>=1" };
    it("種類に「条件」がある", () => {
        expect(TARGET_CONDITION_KINDS).toContain("condition");
    });
    it("条件に合う対象にだけ乗る", () => {
        expect(targetConditionApplies(cond, { conditionMet: (text) => text === "target.damage.social>=1" })).toBe(true);
        expect(targetConditionApplies(cond, { conditionMet: () => false })).toBe(false);
        expect(targetConditionNote(cond)).toBe("条件に合う対象のみ・対象外");
    });
    it("条件を書いていなければ条件なし", () => {
        expect(targetConditionApplies({ kind: "condition", mode: "only", key: "" }, { conditionMet: () => false })).toBe(true);
    });
});

describe("攻撃によって足す防御力(バーチャルアーマー: 電制のある武器による攻撃にだけ)", () => {
    const armor = (key) => ({ identity: "va", name: "バーチャルアーマー", active: true, bearer: null,
        changes: ["S", "P", "I"].map(t => ({ key: `system.characterDefence.${t}${key}`, value: "2" })) });
    it("攻撃の条件に合うときだけ足す", () => {
        expect(gatherContextCharacterDefence([armor("[weapon.hack==1]")], { weaponHack: true }, Number)).toEqual({ S: 2, P: 2, I: 2 });
        expect(gatherContextCharacterDefence([armor("[weapon.hack==1]")], { weaponHack: false }, Number)).toEqual({ S: 0, P: 0, I: 0 });
    });
    it("攻撃の条件を持たないもの(いつもの防御力)は足さない。シートの値に入っている", () => {
        expect(gatherContextCharacterDefence([armor("")], { weaponHack: true }, Number)).toEqual({ S: 0, P: 0, I: 0 });
        expect(gatherContextCharacterDefence([armor("[self.wet==1]")], { weaponHack: true }, Number)).toEqual({ S: 0, P: 0, I: 0 });
    });
});

describe("自分の能力値(self.ability.<能力値>)", () => {
    it("【生命】が10以上の時に使用可能(イワト盛り)＝実効値を見る", () => {
        const me = makeActor();
        me.system.life = { value: 8, total: 10 };
        expect(conditionTextMet("self.ability.life>=10", own(me), {})).toBe(true);
        me.system.life.total = 9;
        expect(conditionTextMet("self.ability.life>=10", own(me), {})).toBe(false);
        // アイテム(イワト盛り)の効果の「この条件のとき使えない」は、アイテムを持ち主として確かめる
        const item = { documentName: "Item", type: "general", actor: me, parent: me, system: {} };
        expect(conditionTextMet("self.ability.life<10", { bearer: item }, null)).toBe(true);
    });
    it("知らない能力値は読めない(当てはまらない)", () => {
        const me = makeActor();
        expect(conditionTextMet("self.ability.charm>=0", own(me), {})).toBe(false);
    });
});

describe("自分のスタイル(self.style.<スタイル>)", () => {
    it("コモンが準備した場合(コモンセンスⅡ)＝そのスタイルのレベル。持っていなければ 0", () => {
        const common = { id: "st", type: "style", effects: [], system: { identificationKey: "common", level: 2 } };
        const me = makeActor({ items: [common] });
        expect(conditionTextMet("self.style.common>=1", own(me), {})).toBe(true);
        expect(conditionTextMet("self.style.kabuki>=1", own(me), {})).toBe(false);
        expect(conditionTextMet("self.style.kabuki==0", own(me), {})).toBe(true);
    });
});

describe("アイテムの効果で足す、指定技能への応じ方(flags.skillStandIn)", () => {
    const fx = (extra = {}) => ({ name: "ミステリアスNo.1", transfer: true, disabled: false, parent: { documentName: "Item" },
        flags: { [SYSTEM_ID]: { skillStandIn: { kinds: ["identityHide"], skill: "stealth", as: "cybertech" } } }, ...extra });
    const outfit = (prepared, effects) => ({ id: "m", type: "general", effects, system: { identificationKey: "mysterious_no_1", isPrepared: prepared } });
    it("準備しているアウトフィットの効果から集める", () => {
        const me = makeActor({ items: [outfit(true, [fx()])] });
        expect(gatherSkillStandIns(me)).toEqual([{ kinds: ["identityHide"], skill: "stealth", as: "cybertech", name: "ミステリアスNo.1" }]);
    });
    it("準備していない・無効の効果からは集めない", () => {
        expect(gatherSkillStandIns(makeActor({ items: [outfit(false, [fx()])] }))).toEqual([]);
        expect(gatherSkillStandIns(makeActor({ items: [outfit(true, [fx({ disabled: true })])] }))).toEqual([]);
    });
});

describe("選択の欄で選んだものを読む条件・キー(B-6)", () => {
    const { itemChangeTargets } = helpersAll;
    it("ペルソナのスタイル(高給取り「ペルソナが選択したスタイルの間」＝self.persona.<スタイル>)", () => {
        const katana = { id: "s1", type: "style", effects: [], system: { identificationKey: "katana", isPersona: true } };
        const kage = { id: "s2", type: "style", effects: [], system: { identificationKey: "kage", isPersona: false } };
        const me = makeActor({ items: [katana, kage] });
        expect(conditionTextMet("self.persona.katana==1", own(me), {})).toBe(true);
        expect(conditionTextMet("self.persona.kage==1", own(me), {})).toBe(false);
        expect(conditionTextMet("self.persona.kage|katana==1", own(me), {})).toBe(true);
    });
    it("準備しているアウトフィットを id で絞る(ホープカラット「選択したアウトフィットを準備している間」＝self.prepared.id.<id>)", () => {
        const a = { id: "f1", type: "general", effects: [], system: { identificationKey: "suit_a", isPrepared: true } };
        const b = { id: "f2", type: "general", effects: [], system: { identificationKey: "suit_a", isPrepared: false } };
        const me = makeActor({ items: [a, b] });
        expect(conditionTextMet("self.prepared.id.f1>=1", own(me), {})).toBe(true);
        expect(conditionTextMet("self.prepared.id.f2>=1", own(me), {})).toBe(false);
    });
    it("持っているアウトフィットを数える(夜の住処「選択した住居をあなたが所持している間に使用可能」＝self.owned.<絞り込み>)", () => {
        const home = { id: "h1", type: "residence", effects: [], system: { identificationKey: "house", isPrepared: false, isDestroyed: true } };
        const me = makeActor({ items: [home] });
        // 準備していなくても、破壊されていても、持っていれば数える
        expect(conditionTextMet("self.owned.id.h1>=1", own(me), {})).toBe(true);
        expect(conditionTextMet("self.owned.id.h2>=1", own(me), {})).toBe(false);
    });
    it("故障・破壊していない持っているアウトフィットを数える(ダミーオフィス「その住宅が［故障］［破壊］されるまでの間に有効」＝self.intact.<絞り込み>)", () => {
        const ok = { id: "h1", type: "residence", effects: [], system: { identificationKey: "house", isPrepared: false } };
        const broken = { id: "h2", type: "residence", effects: [], system: { identificationKey: "house", isMalfunction: true } };
        const gone = { id: "h3", type: "residence", effects: [], system: { identificationKey: "house", isDestroyed: true } };
        const me = makeActor({ items: [ok, broken, gone] });
        expect(conditionTextMet("self.intact.id.h1>=1", own(me), {})).toBe(true);
        expect(conditionTextMet("self.intact.id.h2>=1", own(me), {})).toBe(false);
        expect(conditionTextMet("self.intact.id.h3>=1", own(me), {})).toBe(false);
    });
    it("選んだ技能だけ、状態をあるものとして扱う(サイバーアデプト「ウェットであるかのように」・スマグラー「ヴィークルを準備していなくても」)", () => {
        const hakke = { id: "k1", type: "styleSkill", system: { identificationKey: "hakke" },
            effects: [{ id: "u1", name: "八卦（ウェットのみ使用可）", active: true, changes: [], flags: { [SYSTEM_ID]: { unusableWhen: "self.wet==0" } } }] };
        const kenpo = { id: "k2", type: "styleSkill", system: { identificationKey: "kenpo" }, effects: [] };
        const adept = (keys) => ({ id: "k3", type: "styleSkill", system: { identificationKey: "cyber_adept" },
            effects: [{ id: "u2", name: "サイバーアデプト", active: true, changes: [], flags: { [SYSTEM_ID]: { assumeSkills: keys, assumeFacts: "self.wet=1" } } }] });
        // 選んでいなければ、ウェットでないので八卦は使えない
        expect(gatherConditionalUseBlocks(makeActor({ items: [hakke, kenpo, adept("")] })).map(b => b.skills)).toEqual([["hakke"]]);
        // 八卦を選べば使える
        expect(gatherConditionalUseBlocks(makeActor({ items: [hakke, kenpo, adept("hakke,kenpo")] }))).toEqual([]);
        // 拳法の効果の条件(self.wet==1)も、拳法を選んでいれば当てはまる。選んでいない技能の効果はそのまま
        const me = makeActor({ items: [hakke, kenpo, adept("kenpo")] });
        expect(conditionTextMet("self.wet==1", { bearer: kenpo }, {})).toBe(true);
        expect(conditionTextMet("self.wet==1", { bearer: hakke }, {})).toBe(false);
        expect(me.items.length).toBe(3);
    });
    it("自分に付いた効果で、その技能ではバッドステータスを受けていないものとして扱う(〈逆境の灯〉「〈信念の剣〉を使用できる」)", () => {
        const sword = { id: "k1", type: "styleSkill", system: { identificationKey: "sword_of_faith" },
            effects: [{ id: "u1", name: "信念の剣（BSを受けていないとき）", active: true, changes: [], flags: { [SYSTEM_ID]: { unusableWhen: "bs.self>=1" } } }] };
        const other = { id: "k2", type: "styleSkill", system: { identificationKey: "other" },
            effects: [{ id: "u2", name: "ほかの技能", active: true, changes: [], flags: { [SYSTEM_ID]: { unusableWhen: "bs.self>=1" } } }] };
        const light = { id: "n1", name: "逆境の灯", active: true, disabled: false, changes: [],
            flags: { [SYSTEM_ID]: { assumeSkills: "sword_of_faith", assumeFacts: "bs.self=0" } } };
        const me = (effects) => makeActor({ items: [sword, other], effects, bs: 2 });
        expect(gatherConditionalUseBlocks(me([])).map(b => b.skills)).toEqual([["sword_of_faith"], ["other"]]);
        expect(gatherConditionalUseBlocks(me([light])).map(b => b.skills)).toEqual([["other"]]);
    });
    it("自分に付いた効果で、すべてのスタイル技能では対象がBSを受けているものとして扱う(ナイトロード)", () => {
        const kenpo = { id: "k2", type: "styleSkill", system: { identificationKey: "kenpo" }, effects: [] };
        const general = { id: "g1", type: "generalSkill", system: { identificationKey: "melee" }, effects: [] };
        const nightlord = { id: "n1", name: "ナイトロード", active: true, disabled: false, changes: [],
            flags: { [SYSTEM_ID]: { assumeSkills: "@styleSkill", assumeFacts: "target.bs=1" } } };
        const me = makeActor({ items: [kenpo, general], effects: [nightlord] });
        const clean = { target: { bs: 0 } };
        // スタイル技能の効果なら、対象がBSを受けていなくても、対象がいなくても当てはまる
        expect(conditionTextMet("target.bs>=1", { bearer: kenpo }, clean)).toBe(true);
        expect(conditionTextMet("target.bs>=1", { bearer: kenpo }, {})).toBe(true);
        // 実際の数が多ければそちら
        expect(conditionTextMet("target.bs>=2", { bearer: kenpo }, { target: { bs: 2 } })).toBe(true);
        // スタイル技能でない技能の効果はそのまま
        expect(conditionTextMet("target.bs>=1", { bearer: general }, clean)).toBe(false);
        // 効果が無ければそのまま
        const plain = { id: "k4", type: "styleSkill", system: { identificationKey: "kenpo2" }, effects: [] };
        makeActor({ items: [plain] });
        expect(conditionTextMet("target.bs>=1", { bearer: plain }, clean)).toBe(false);
        // 技能に置いた、宣言で付ける元の効果(常には乗らない)では扱わない
        const source = { id: "n2", type: "styleSkill", system: { identificationKey: "nightlord" },
            effects: [{ ...nightlord, id: "n3", transfer: false }] };
        const kenpo3 = { id: "k5", type: "styleSkill", system: { identificationKey: "kenpo3" }, effects: [] };
        makeActor({ items: [kenpo3, source] });
        expect(conditionTextMet("target.bs>=1", { bearer: kenpo3 }, clean)).toBe(false);
        expect(me.items.length).toBe(2);
    });
    it("キー item.#<id>.system.<欄> は、その id のアイテムだけを指す(愛車「選択したヴィークルの制」)", () => {
        const parsed = parseEffectTargetKey("item.#v1.system.controlMod");
        expect(parsed).toMatchObject({ scope: "skill", path: "controlMod" });
        expect(itemChangeTargets(parsed, { id: "v1", type: "vehicle", system: { identificationKey: "bike" } })).toBe(true);
        expect(itemChangeTargets(parsed, { id: "v2", type: "vehicle", system: { identificationKey: "bike" } })).toBe(false);
    });
});

describe("その技能の使用で消費する報酬点への修正(uses.bountyCost.<識別キー>・〈調停者〉)", () => {
    const { gatherBountyCostRows, bountyCostAfter } = helpersAll;
    it("キーを読み、技能ごとに行を集める", () => {
        expect(parseEffectTargetKey("uses.bountyCost.dark_deal")).toMatchObject({ scope: "bountyCost", selector: "dark_deal" });
        const effects = [{ identity: "m", name: "調停者", active: true, bearer: null, changes: [
            { key: "uses.bountyCost.dark_deal", type: "add", value: "-1" },
            { key: "uses.bountyCost.dark_deal", type: "upgrade", value: "1" },
            { key: "uses.bountyCost.other", type: "add", value: "-1" },
        ] }];
        const rows = gatherBountyCostRows(effects, "dark_deal");
        expect(rows.length).toBe(2);
        expect(bountyCostAfter(3, rows)).toBe(2);
        expect(bountyCostAfter(1, rows)).toBe(1); // 最低1
        expect(bountyCostAfter(3, gatherBountyCostRows(effects, "none"))).toBe(3);
    });
});
