import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 自分・対象の状態の条件(一覧 B-1)
const { checkContextConditionsMet, attackRecordContext, evalEffectConditions, parseEffectTargetKey, targetStateFacts,
    conditionTextMet, gatherConditionalUseBlocks, gatherContextCharacterDefence } = await import("../../scripts/data/item/helpers.mjs");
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
