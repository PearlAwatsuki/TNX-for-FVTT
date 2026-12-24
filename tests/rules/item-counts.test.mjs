import { describe, it, expect, afterEach } from "vitest";
import "../setup.mjs";

// 準備しているアイテム・取得している技能を数えて、式や条件で読む(一覧 B-2)
const { countPreparedOutfits, countSkills, partSlotCount, countOthersInCut, checkContextConditionsMet, evalEffectConditions,
    parseEffectTargetKey, gatherControlAgainstSources, gatherConditionalUseBlocks, weaponUseBlockNames } = await import("../../scripts/data/item/helpers.mjs");
const { SYSTEM_ID } = await import("../../scripts/constants.mjs");
const { buildFormulaData } = await import("../../scripts/rules/tnx-formula.mjs");

let nextId = 0;
/** 準備しているアウトフィット。part は部位キーの配列 */
function outfit({ key = "", type = "general", major = "", minor = "", parts = [], prepared = true, extra = {}, add = [] } = {}) {
    return {
        id: `o${++nextId}`, type, effects: [],
        system: {
            identificationKey: key, majorCategory: major, minorCategory: minor, isPrepared: prepared,
            additionalCategories: add,
            part: parts.map(p => ({ kind: "bodyPart", partKey: p, value: "" })),
            ...extra,
        },
    };
}
const skill = (key, style = "", type = "styleSkill") => ({ id: `s${++nextId}`, type, effects: [], system: { identificationKey: key, style, level: 1 } });

function makeActor({ id = "a1", items = [], partSlots = null } = {}) {
    const actor = { documentName: "Actor", id, uuid: `Actor.${id}`, effects: [], system: {} };
    if (partSlots) actor.system.partSlotsEffective = partSlots;
    for (const item of items) item.actor = actor;
    actor.items = Object.assign([...items], { get: (iid) => items.find(i => i.id === iid) });
    return actor;
}
const own = (actor) => ({ identity: "x", name: "x", active: true, bearer: actor, changes: [] });

/** Foundry の getProperty と同じ歩き方(`in` で確かめてから読む)。式の @ 参照の値は文字列にして使われる */
function readRef(data, path) {
    let target = data;
    for (const p of path.split(".")) {
        if (!target || !(p in target)) return undefined;
        target = target[p];
    }
    return String(target);
}

describe("準備しているアイテムを数える", () => {
    it("同じアイテムを識別キーで数える。準備していないものは数えない(連慶)", () => {
        const actor = makeActor({ items: [
            outfit({ key: "linked_blessing" }), outfit({ key: "linked_blessing" }),
            outfit({ key: "linked_blessing", prepared: false }), outfit({ key: "other" }),
        ] });
        expect(countPreparedOutfits(actor, ["key", "linked_blessing"])).toBe(2);
    });
    it("準備の要らないアイテムは数え、壊れたアイテムは数えない", () => {
        const actor = makeActor({ items: [
            outfit({ key: "k", prepared: false, extra: { noPrepareRequired: true } }),
            outfit({ key: "k", extra: { isDestroyed: true } }),
        ] });
        expect(countPreparedOutfits(actor, ["key", "k"])).toBe(1);
    });
    it("分類で数える。副分類でも当たり、| で区切るとどれか(勝負眼・ファッションリーダー)", () => {
        const actor = makeActor({ items: [
            outfit({ major: "armor", minor: "fashion" }),
            outfit({ major: "tron", minor: "software", add: [{ major: "armor", minor: "fashion" }] }),
            outfit({ major: "cyberware", minor: "cosmetic" }),
            outfit({ type: "armor", major: "armor", minor: "bodyArmor" }),
        ] });
        expect(countPreparedOutfits(actor, ["cat", "fashion"])).toBe(2);
        expect(countPreparedOutfits(actor, ["cat", "fashion|cosmetic"])).toBe(3);
        expect(countPreparedOutfits(actor, ["cat", "bodyArmor|armorGear"])).toBe(1);
    });
    it("部位と、防御力を持つものを合わせて数える(ステイマッスル)", () => {
        const actor = makeActor({ items: [
            outfit({ type: "armor", major: "armor", minor: "bodyArmor", parts: ["skin"], extra: { defence: { mode: "value", S_defence: 1 } } }),
            outfit({ type: "armor", major: "item", minor: "biotech", parts: ["skin"], extra: { defence: { mode: "value", S_defence: 6 } } }),
            outfit({ major: "cyberware", minor: "cosmetic", parts: ["skin"] }),
        ] });
        expect(countPreparedOutfits(actor, ["defence", "part", "skin"])).toBe(2);
        expect(countPreparedOutfits(actor, ["cat", "bodyArmor|armorGear", "part", "skin"])).toBe(1);
        expect(countPreparedOutfits(actor, ["part", "skin"])).toBe(3);
    });
    it("値の下限でしぼる。受・隠匿値・常備化経験点。「ー」の値は当たらない(五針・フォースピストル・天の衣)", () => {
        const actor = makeActor({ items: [
            outfit({ type: "weapon", parts: ["one-hand"], extra: { isMeleeWeapon: true, attack: { value: 1 }, guardValue: { mode: "value", value: 2 }, hide: { mode: "value", value: 12 } } }),
            outfit({ type: "weapon", parts: ["one-hand"], extra: { isMeleeWeapon: true, attack: { value: 1 }, guardValue: { mode: "value", value: 1, total: 3 }, hide: { mode: "none", value: 20 } } }),
            outfit({ type: "weapon", parts: ["one-hand"], extra: { isRangedWeapon: true, attack: { value: 1 }, guardValue: { mode: "value", value: 4 } } }),
            outfit({ parts: ["suit"], extra: { preserveExp: { mode: "value", value: 10 } } }),
            outfit({ parts: ["coat"], extra: { preserveExp: { mode: "value", value: 9 } } }),
        ] });
        expect(countPreparedOutfits(actor, ["melee", "guard", "2"])).toBe(2);
        expect(countPreparedOutfits(actor, ["melee", "part", "one-hand", "hide", "12"])).toBe(1);
        expect(countPreparedOutfits(actor, ["ranged"])).toBe(1);
        expect(countPreparedOutfits(actor, ["part", "suit", "exp", "10"])).toBe(1);
        expect(countPreparedOutfits(actor, ["part", "coat", "exp", "10"])).toBe(0);
    });
    it("読めない絞り込みは NaN", () => {
        const actor = makeActor({ items: [outfit({ key: "k" })] });
        expect(countPreparedOutfits(actor, ["nosuch", "k"])).toBeNaN();
        expect(countPreparedOutfits(actor, ["key"])).toBeNaN();
        expect(countPreparedOutfits(actor, ["guard", "x"])).toBeNaN();
    });
    it("絞り込みが無ければ、準備しているアウトフィットの数", () => {
        const actor = makeActor({ items: [outfit(), outfit({ prepared: false }), skill("s")] });
        expect(countPreparedOutfits(actor, [])).toBe(1);
    });
});

describe("取得している技能を数える", () => {
    it("スタイルで数える(〈信念の剣〉＝フェイトのスタイル技能の数)", () => {
        const actor = makeActor({ items: [skill("a", "fate"), skill("b", "fate"), skill("c", "kabuki"), skill("d", "", "generalSkill")] });
        expect(countSkills(actor, ["style", "fate"])).toBe(2);
        expect(countSkills(actor, ["key", "d"])).toBe(1);
        expect(countSkills(actor, [])).toBe(4);
    });
});

describe("部位の数", () => {
    it("実効の部位の数(〈アタックアーム〉＝片腕の数)。無い部位は 0", () => {
        const actor = makeActor({ partSlots: [{ key: "one-arm", value: "片腕", count: 3 }] });
        expect(partSlotCount(actor, "one-arm")).toBe(3);
        expect(partSlotCount(actor, "片腕")).toBe(3);
        expect(partSlotCount(actor, "tail")).toBe(0);
    });
});

describe("カット進行に参加する、ほかのキャラクターを数える(護部)", () => {
    afterEach(() => { delete globalThis.game; });
    it("自分以外で、絞り込みに合うアイテムを準備している人数", () => {
        const me = makeActor({ id: "me", items: [outfit({ key: "guardian_unit" })] });
        const ally = makeActor({ id: "ally", items: [outfit({ key: "guardian_unit" }), outfit({ key: "guardian_unit" })] });
        const other = makeActor({ id: "other", items: [outfit({ key: "guardian_unit", prepared: false })] });
        const combatants = [me, ally, other].map(actor => ({ actor }));
        globalThis.game = { combat: { started: true, combatants, getCombatantsByActor: (a) => combatants.filter(c => c.actor === a) } };
        expect(countOthersInCut(me, ["key", "guardian_unit"])).toBe(1);
        expect(countOthersInCut(other, ["key", "guardian_unit"])).toBe(2);
    });
    it("カット進行に参加していなければ 0", () => {
        const me = makeActor({ id: "me" });
        globalThis.game = { combat: { started: false, combatants: [], getCombatantsByActor: () => [] } };
        expect(countOthersInCut(me, ["key", "guardian_unit"])).toBe(0);
    });
});

describe("条件で読む", () => {
    it("self.prepared.* は効果を持つキャラクターのアイテムを数える(判定・攻撃の条件)", () => {
        const actor = makeActor({ items: [outfit({ key: "rock_palm" }), outfit({ key: "rock_palm" })] });
        expect(checkContextConditionsMet("check.all[self.prepared.key.rock_palm>=2]", own(actor), {})).toBe(true);
        expect(checkContextConditionsMet("check.all[self.prepared.key.rock_palm>=3]", own(actor), {})).toBe(false);
        expect(checkContextConditionsMet("check.all[self.skills.style.fate>=1]", own(actor), {})).toBe(false);
    });
    it("アイテムの値を書き換えるキーでも、持ち主のアイテムを数える(岩掌の受け値)", () => {
        const palm = outfit({ key: "rock_palm", type: "weapon" });
        const actor = makeActor({ items: [palm] });
        palm.system.parent = palm;
        const conds = parseEffectTargetKey("system.guard.value[self.prepared.key.rock_palm>=2]").conditions;
        expect(evalEffectConditions(palm.system, conds)).toBe(false);
        actor.items.push(outfit({ key: "rock_palm", type: "weapon" }));
        expect(evalEffectConditions(palm.system, conds)).toBe(true);
    });
    it("self.partSlot.* は部位の数", () => {
        const actor = makeActor({ partSlots: [{ key: "one-arm", value: "片腕", count: 2 }] });
        expect(checkContextConditionsMet("check.all[self.partSlot.one-arm==2]", own(actor), {})).toBe(true);
    });
});

describe("式で読む", () => {
    afterEach(() => { delete globalThis.game; });
    it("@prepared.* ・@skills.* ・@partSlot.* ・@cut.others.prepared.*", () => {
        const actor = makeActor({
            items: [outfit({ key: "joint_shield" }), outfit({ key: "joint_shield" }), outfit({ major: "armor", minor: "fashion" }), skill("x", "fate")],
            partSlots: [{ key: "one-arm", value: "片腕", count: 2 }],
        });
        const data = buildFormulaData(actor);
        expect(readRef(data, "prepared.key.joint_shield")).toBe("2");
        expect(readRef(data, "prepared.cat.fashion")).toBe("1");
        expect(readRef(data, "skills.style.fate")).toBe("1");
        expect(readRef(data, "partSlot.one-arm")).toBe("2");
        expect(readRef(data, "cut.others.prepared.key.joint_shield")).toBe("0");
    });
    it("読めない絞り込みは 0(式が評価できなくならないように)", () => {
        const data = buildFormulaData(makeActor());
        expect(readRef(data, "prepared.nosuch.x")).toBe("0");
    });
});

describe("物理攻撃などを受けるときの制御値への修正(system.controlAgainst.<系統>)", () => {
    it("キーを読む", () => {
        expect(parseEffectTargetKey("system.controlAgainst.physical")).toMatchObject({ scope: "controlAgainst", selector: "physical" });
        expect(parseEffectTargetKey("system.controlAgainst.nosuch")).toBeNull();
    });
    it("攻撃の系統に合う行を集める", () => {
        const eff = (name, key, value) => ({ identity: name, name, active: true, stackable: false, changes: [{ key, value }] });
        const buffs = [eff("護部", "system.controlAgainst.physical", "3"), eff("別", "system.controlAgainst.mental", "5")];
        expect(gatherControlAgainstSources(buffs, "physical", Number)).toEqual([expect.objectContaining({ name: "護部", value: 3 })]);
        expect(gatherControlAgainstSources(buffs, "social", Number)).toEqual([]);
    });
});

describe("ヴィークルを準備している間のみ使用できる技能(〈ヘヴィファイト〉など)", () => {
    const heavyFight = () => ({ ...skill("heavy_fight"), effects: [{ name: "ヘヴィファイト（ヴィークルを準備している間のみ使用可）",
        disabled: false, active: true, flags: { [SYSTEM_ID]: { unusableWhen: "self.prepared.cat.vehicle==0" } } }] });
    it("ヴィークルを準備していなければ使えない", () => {
        const blocks = gatherConditionalUseBlocks(makeActor({ items: [heavyFight()] }));
        expect(blocks.map(b => b.skills)).toEqual([["heavy_fight"]]);
    });
    it("ヴィークルを準備していれば使える。準備していないヴィークルは数えない", () => {
        expect(gatherConditionalUseBlocks(makeActor({ items: [heavyFight(), outfit({ type: "vehicle", major: "vehicle" })] }))).toEqual([]);
        expect(gatherConditionalUseBlocks(makeActor({ items: [heavyFight(), outfit({ type: "vehicle", major: "vehicle", prepared: false })] })))
            .toHaveLength(1);
    });
});

describe("「部位：片腕」のサイバーウェアを準備していない限り使用できない武器(タイガーハウル)", () => {
    const tigerHowl = () => ({ ...outfit({ key: "tiger_howl", type: "weapon", major: "weapon", minor: "ranged" }),
        effects: [{ name: "タイガーハウル（「部位：片腕」のサイバーウェアを準備していない限り使用できない）",
            disabled: false, active: true, flags: { [SYSTEM_ID]: { unusableWhen: "self.prepared.cat.cyberware.part.one-arm==0" } } }] });
    it("使う武器の名前と理由を返す", () => {
        const th = tigerHowl();
        expect(weaponUseBlockNames(makeActor({ items: [th] }), [th.id])).toEqual([th.effects[0].name]);
    });
    it("片腕のサイバーウェアを準備していれば使える。両腕・準備していないものは数えない", () => {
        const th = tigerHowl();
        expect(weaponUseBlockNames(makeActor({ items: [th, outfit({ major: "cyberware", parts: ["one-arm"] })] }), [th.id])).toEqual([]);
        expect(weaponUseBlockNames(makeActor({ items: [th, outfit({ major: "cyberware", parts: ["two-arms"] })] }), [th.id])).toHaveLength(1);
        expect(weaponUseBlockNames(makeActor({ items: [th, outfit({ major: "cyberware", parts: ["one-arm"], prepared: false })] }), [th.id])).toHaveLength(1);
    });
    it("weapon.self==1 を書くと、攻撃・パリーに使うときだけ止める(アーチェリーHC「マイナーで矢をつがえることでそのメインプロセスの間使用可能になる」。矢をつがえる操作は止めない)", () => {
        const bow = { ...outfit({ key: "archery_hc", type: "weapon", major: "weapon", minor: "ranged" }),
            effects: [{ name: "矢をつがえていない", disabled: false, active: true, flags: { [SYSTEM_ID]: { unusableWhen: "weapon.self==1;effect.archery_hc==0" } } }] };
        const actor = makeActor({ items: [bow] });
        expect(weaponUseBlockNames(actor, [bow.id], { weaponIds: [bow.id] })).toEqual(["矢をつがえていない"]);
        expect(weaponUseBlockNames(actor, [bow.id])).toEqual([]);
    });
    it("武器に準備しているオプションの条件に weapon.parent==1 を書くと、装備先の武器を攻撃・パリーに使うときに見る(封印指定「準備した武器はクライマックスフェイズのみ使用可能」)", () => {
        const sword = outfit({ key: "sword", type: "weapon", major: "weapon", minor: "melee" });
        const other = outfit({ key: "other", type: "weapon", major: "weapon", minor: "melee" });
        const sealed = (cond, extra = {}) => ({ ...outfit({ key: "sealed_designation", type: "weapon", major: "weapon", minor: "weaponOption", extra: { parentItemId: sword.id, isOption: true }, ...extra }),
            effects: [{ name: "封印指定", disabled: false, active: true, flags: { [SYSTEM_ID]: { unusableWhen: cond } } }] });
        const names = (option, ids = [sword.id], context = { weaponIds: ids }) => weaponUseBlockNames(makeActor({ items: [sword, other, option] }), ids, context);
        expect(names(sealed("weapon.parent==1;cut.active==0"))).toEqual(["封印指定"]);
        expect(names(sealed("weapon.parent==1;cut.active==1"))).toEqual([]);
        expect(names(sealed("weapon.parent==1;cut.active==0"), [other.id])).toEqual([]); // ほかの武器
        expect(names(sealed("weapon.parent==1;cut.active==0", { prepared: false }))).toEqual([]); // オプションを準備していない
        expect(names(sealed("cut.active==0"))).toEqual([]); // オプション自身の「使えない条件」は、装備先の武器を止めない
        expect(names(sealed("weapon.parent==1;cut.active==0"), [sword.id], null)).toEqual([]); // 武器の宣言の用途は止めない
    });
    it("ほかのアイテムの効果で、選んだアイテムを使えなくする(ロングチューニング「クライマックスフェイズまで、選択した武器は使用できなくなる」＝blockedItems)", () => {
        const sword = outfit({ key: "sword", type: "weapon", major: "weapon", minor: "melee" });
        const tuning = (cond, extra = {}) => ({ ...outfit({ key: "long_tuning" }), effects: [{ name: "ロングチューニング（クライマックスフェイズまで使用できない）",
            disabled: false, active: true, flags: { [SYSTEM_ID]: { blockedItems: sword.id, unusableWhen: cond } }, ...extra }] });
        expect(weaponUseBlockNames(makeActor({ items: [sword, tuning("")] }), [sword.id])).toEqual(["ロングチューニング（クライマックスフェイズまで使用できない）"]);
        // 条件に当てはまらない間は使える
        expect(weaponUseBlockNames(makeActor({ items: [sword, tuning("cut.active==1")] }), [sword.id])).toEqual([]);
        // 無効の効果は見ない
        expect(weaponUseBlockNames(makeActor({ items: [sword, tuning("", { disabled: true })] }), [sword.id])).toEqual([]);
        // 使って付ける前の効果(アイテムに乗っていて、キャラクターには乗らない)は見ない。付けたコピー(キャラクターの効果)は見る
        expect(weaponUseBlockNames(makeActor({ items: [sword, tuning("", { transfer: false })] }), [sword.id])).toEqual([]);
        const me = makeActor({ items: [sword] });
        me.effects = [{ name: "ロングチューニング（コピー）", disabled: false, active: true, flags: { [SYSTEM_ID]: { blockedItems: sword.id, unusableWhen: "" } } }];
        expect(weaponUseBlockNames(me, [sword.id])).toEqual(["ロングチューニング（コピー）"]);
        // ほかのアイテムを使えなくする効果は、持っているアイテム自身は使えなくしない(クライマックスフェイズの前でもロングチューニングを使える)
        const lt = tuning("scene.phase.climax==0", { transfer: false });
        expect(weaponUseBlockNames(makeActor({ items: [sword, lt] }), [lt.id])).toEqual([]);
        expect(gatherConditionalUseBlocks(makeActor({ items: [sword, { ...lt, system: { ...lt.system, identificationKey: "long_tuning" } }] }))).toEqual([]);
        // 選ぶ前の「選んだ技能を使えなくする」効果(上帝・禁固術式)も、持っている技能自身は使えなくしない
        const overmaster = { ...outfit({ key: "overmaster" }), type: "styleSkill", effects: [{ name: "上帝（クライマックスフェイズのみ）", disabled: false, active: true,
            flags: { [SYSTEM_ID]: { blockedSkills: "", unusableWhen: "cut.active==0", choiceFlags: { blockedSkills: "{choice.a}" } } } }] };
        expect(gatherConditionalUseBlocks(makeActor({ items: [overmaster] }))).toEqual([]);
        const pending = { ...outfit({ key: "long_tuning" }), effects: [{ name: "ロングチューニング", disabled: false, active: true, transfer: false,
            flags: { [SYSTEM_ID]: { blockedItems: "", unusableWhen: "cut.active==0", choiceFlags: { blockedItems: "{choice.a}" } } } }] };
        expect(weaponUseBlockNames(makeActor({ items: [pending] }), [pending.id])).toEqual([]);
    });
    it("使わない武器の条件は見ない", () => {
        expect(weaponUseBlockNames(makeActor({ items: [tigerHowl()] }), [])).toEqual([]);
    });
});

describe("電制と式神装備で絞って数える(テクノマスター)", () => {
    it("電制が15以上の式神装備を数える", () => {
        const shiki = (hack) => outfit({ key: `s${hack}`, extra: { isShiki: true, hack: { mode: "value", value: hack } } });
        const actor = makeActor({ items: [shiki(15), shiki(14), outfit({ extra: { hack: { mode: "value", value: 20 } } })] });
        expect(countPreparedOutfits(actor, ["shiki", "hack", "15"])).toBe(1);
        expect(countPreparedOutfits(actor, ["hack", "15"])).toBe(2);
    });
});
