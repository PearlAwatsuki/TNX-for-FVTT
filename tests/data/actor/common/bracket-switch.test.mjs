import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import "../../../setup.mjs";
import { ArithmeticRoll } from "../../../helpers/arithmetic-roll.mjs";

// 括弧内の値への切り替え(効果のキー system.bracket.<項目>[条件])を、適用エンジン(_applyEffectBuffs)を実コードのまま走らせて確かめる。
const at = (obj, path) => path.split(".").reduce((o, k) => o?.[k], obj);
foundry.utils.getProperty ??= at;
foundry.utils.setProperty ??= (obj, path, value) => {
    const keys = path.split("."), leaf = keys.pop();
    keys.reduce((o, k) => (o[k] ??= {}), obj)[leaf] = value;
    return true;
};
beforeAll(() => vi.stubGlobal("Roll", ArithmeticRoll));
afterAll(() => vi.unstubAllGlobals());

const { CharacterBaseDataModel } = await import("../../../../scripts/data/actor/common/character-base.mjs");
const { rewriteGrantChangesForItem, analyzeGrantLanding, itemGrantCandidates, buildTransferredEffectData, evalEffectConditions } =
    await import("../../../../scripts/data/item/helpers.mjs");
const SYS = "tokyo-nova-axleration";

/** 実 ActiveEffect の、追加・上書きだけを写したもの */
const effect = (changes, over = {}) => ({
    id: over.id ?? "e1", name: "切り替え", active: true, disabled: false, transfer: true, type: "base", flags: {},
    changes: changes.map(([key, value, type = "add"]) => ({ key, value: String(value), type })),
    apply(doc, c) { foundry.utils.setProperty(doc, c.key, c.type === "override" ? Number(c.value) : Number(at(doc, c.key) ?? 0) + Number(c.value)); },
    ...over,
});
/** 雷牙「攻：S+2（6）」 */
const weapon = (effects, over = {}) => ({
    id: "w1", documentName: "Item", type: "weapon", name: "雷牙", effects,
    system: { identificationKey: "raiga", attack: { damageType: "S", value: 2, total: 2 }, isPrepared: true, bracketOn: {},
        appearancePenalty: { mode: "value", value: -1, total: -1 },
        brackets: [{ param: "attack", value: 6 }, { param: "appearancePenalty", value: 0 }], ...over },
});
const skill = (key, level, effects = []) => ({ id: key, documentName: "Item", type: "generalSkill", name: key, effects,
    system: { identificationKey: key, level, levelTotal: level } });

function run(items, actorEffects = []) {
    const actor = { documentName: "Actor", effects: actorEffects, system: {}, items: Object.assign(items, { get: id => items.find(i => i.id === id) }) };
    for (const item of items) {
        Object.assign(item, { parent: actor, actor });
        Object.defineProperty(item.system, "parent", { value: item, configurable: true });
        for (const e of item.effects) e.parent = item;
    }
    for (const e of actorEffects) e.parent = actor;
    const model = Object.create(CharacterBaseDataModel.prototype);
    model.parent = actor;
    model._applyEffectBuffs();
    return items[0].system;
}

describe("括弧内の値への切り替え(常時の効果)", () => {
    it("条件に合うあいだ、括弧内の値になる。書いてある値は変えない", () => {
        const s = run([weapon([effect([["system.bracket.attack[self.skill.stealth>=4]", true]])]), skill("stealth", 4)]);
        expect(s.attack).toMatchObject({ value: 2, total: 6 });
        expect(s.bracketOn.attack).toBe(true);
        const off = run([weapon([effect([["system.bracket.attack[self.skill.stealth>=4]", true]])]), skill("stealth", 3)]);
        expect(off.attack.total).toBe(2);
        expect(off.bracketOn.attack).toBeUndefined();
    });
    it("数を足す効果は、括弧内の値にも乗る。上書きは切り替えのあとに働く", () => {
        const plus = effect([["system.attack.value", 1]], { id: "e2" });
        expect(run([weapon([plus, effect([["system.bracket.attack", true]])])]).attack.total).toBe(7);
        const over = effect([["system.attack.value", 3, "override"]], { id: "e3" });
        expect(run([weapon([effect([["system.bracket.attack", true]]), over])]).attack.total).toBe(3);
    });
    it("条件は、技能のレベルを上げる効果を当てたあとの状態で見る", () => {
        const up = effect([["system.skill.stealth.level", 1]], { id: "e2" });
        const s = run([weapon([effect([["system.bracket.attack[self.skill.stealth>=4]", true]])]), skill("stealth", 3)], [up]);
        expect(s.attack.total).toBe(6);
    });
    it("値は、オン・オフのほか、0 以外で切り替わる式も書ける", () => {
        expect(run([weapon([effect([["system.bracket.attack", "オフ"]])])]).attack.total).toBe(2);
        expect(run([weapon([effect([["system.bracket.attack", "2 - 1"]])])]).attack.total).toBe(6);
        expect(run([weapon([effect([["system.bracket.attack", "1 - 1"]])])]).attack.total).toBe(2);
    });
    it("準備していないアウトフィットの効果は働かないが、「準備していない場合」の行(プルートー「危険値：-1（0）」)は働く", () => {
        const rows = [["system.bracket.attack", true], ["system.bracket.appearancePenalty[prepared==0]", true]];
        const off = run([weapon([effect(rows)], { isPrepared: false })]);
        expect(off.attack.total).toBe(2);
        expect(off.appearancePenalty.total).toBe(0);
        const on = run([weapon([effect(rows)])]);
        expect(on.attack.total).toBe(6);
        expect(on.appearancePenalty.total).toBe(-1);
    });
});

describe("使って付ける切り替え(「マイナーアクションで使用することで、1シーンの間…」)", () => {
    const row = { key: "system.bracket.attack", value: "true", type: "override" };
    it("武器自身に付いた効果で切り替わる(付与の効果でも)", () => {
        const granted = effect([["system.bracket.attack", true]], { type: "enchantment", transfer: false,
            flags: { [SYS]: { applyToSelf: true, grantedFrom: "Item.w1.ActiveEffect.e" } } });
        expect(run([weapon([granted])]).attack.total).toBe(6);
    });
    it("付けるとき、行はそのまま残る。付ける先は、その項目の括弧内の値を持つアウトフィット", () => {
        expect(rewriteGrantChangesForItem([row]).map(c => c.key)).toEqual(["system.bracket.attack"]);
        expect(analyzeGrantLanding([row])).toBe("item");
        const w = weapon([]), other = { ...weapon([]), id: "w2", system: { attack: { value: 3 }, brackets: [] } };
        expect(itemGrantCandidates([w, other], [row]).map(i => i.id)).toEqual(["w1"]);
    });
    it("準備先に適用する効果(オプション)でも、準備先の行として写る", () => {
        const e = effect([["system.bracket.attack[self.skill.melee>=3]", true]], { uuid: "Item.o.ActiveEffect.e", flags: { [SYS]: { applyToParent: true } } });
        const data = buildTransferredEffectData(e, { id: "w1", system: {} }, { documentName: "Item", type: "weapon", name: "オプション", system: { parentItemId: "w1", isPrepared: true } });
        expect((data.system?.changes ?? data.changes).map(c => c.key)).toEqual(["system.bracket.attack[self.skill.melee>=3]"]);
    });
});

describe("準備したものを数える条件(ヴァイパー「準備した搭載兵器の「電制」がすべて17以上の場合」)", () => {
    const mounted = (id, hack, over = {}) => ({ id, type: "weapon", effects: [], system: { majorCategory: "weapon", minorCategory: "mounted", isPrepared: true,
        parentItemId: "v", hack: { mode: "value", value: hack }, ...over } });
    const cond = [{ path: "child.cat.mounted", op: ">=", value: 1 }, { path: "child.cat.mounted.not.hack.17", op: "==", value: 0 }];
    const met = (...items) => {
        const vehicle = { id: "v", type: "vehicle", documentName: "Item", system: {} };
        const all = [vehicle, ...items];
        vehicle.actor = { documentName: "Actor", items: all };
        Object.defineProperty(vehicle.system, "parent", { value: vehicle });
        return evalEffectConditions(vehicle.system, cond);
    };
    it("このヴィークルに準備した搭載兵器だけを数え、絞り込みの前に not を付けると、合わないものを数える", () => {
        expect(met(mounted("a", 17), mounted("b", 18))).toBe(true);
        expect(met(mounted("a", 17), mounted("b", 16))).toBe(false);
        expect(met(mounted("a", 17), { ...mounted("b", 0), system: { ...mounted("b", 0).system, hack: { mode: "none", value: 0 } } })).toBe(false);
        expect(met()).toBe(false);
        expect(met(mounted("a", 17), mounted("b", 5, { parentItemId: "house" }))).toBe(true);
        expect(met(mounted("a", 17), mounted("b", 5, { isPrepared: false }))).toBe(true);
    });
});
