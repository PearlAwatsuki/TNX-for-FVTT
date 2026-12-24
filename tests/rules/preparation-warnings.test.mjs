import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 準備したときの警告(準備は止めない)と、使えなくするアイテムの指し方
const { preparationWarnings, weaponUseBlockNames } = await import("../../scripts/data/item/helpers.mjs");
const SYS = "tokyo-nova-axleration";

const outfit = (id, name, { type = "general", key = "", major = "", minor = "", prepared = true, flags = null, effectName = name } = {}) => ({
    id, name, type, documentName: "Item",
    system: { identificationKey: key, majorCategory: major, minorCategory: minor, isPrepared: prepared, part: [] },
    effects: flags ? [{ id: `${id}-e`, name: effectName, active: true, disabled: false, transfer: true, flags: { [SYS]: flags }, changes: [] }] : [],
});
const actorOf = (...items) => {
    const a = { id: "A", documentName: "Actor", type: "cast", system: {}, effects: [], items: [...items] };
    a.items.get = (id) => items.find(i => i.id === id);
    for (const it of items) { it.parent = a; it.actor = a; for (const e of it.effects) e.parent = it; }
    return a;
};

describe("同時に準備できないアウトフィット(戦鬼「ATスレイヤーと同時に準備できない」)", () => {
    const demon = (prepared = true) => outfit("d", "戦鬼", { type: "tap", key: "war_demon", prepared, effectName: "戦鬼（ATスレイヤーと同時に準備できない）", flags: { unpreparableWhen: "self.prepared.key.at_slayer>=1" } });
    const said = "「戦鬼（ATスレイヤーと同時に準備できない）」により、「戦鬼」は準備できません。";
    const slayer = (prepared = true) => outfit("s", "ATスレイヤー", { type: "tap", key: "at_slayer", prepared });

    it("戦鬼を後から準備したとき、効果の名前で理由を知らせる(条件の書き方は出さない)", () => {
        const d = demon();
        actorOf(d, slayer());
        expect(preparationWarnings(d)).toEqual([said]);
    });

    it("相手のほうを後から準備したときも、知らせる", () => {
        const s = slayer();
        actorOf(demon(), s);
        expect(preparationWarnings(s)).toEqual([said]);
    });

    it("戦鬼を準備していなければ、知らせない", () => {
        const s = slayer();
        actorOf(demon(false), s);
        expect(preparationWarnings(s)).toEqual([]);
    });

    it("ほかのアウトフィットの準備に関わらない条件は、そのアイテムを準備したときだけ知らせる(蟻心＝self.troop==0)", () => {
        const ant = outfit("a", "蟻心", { flags: { unpreparableWhen: "self.troop==0" } });
        const s = slayer();
        actorOf(ant, s);
        expect(preparationWarnings(ant)).toHaveLength(1);
        expect(preparationWarnings(s)).toEqual([]);
    });
});

describe("使えなくするアイテム(blockedItems)", () => {
    const giant = (flags = { blockedItems: "cat.armor,cat.vehicle" }) => ({
        id: "g", name: "血脈⑧：巨人の一族（魔性）", type: "styleSkill", documentName: "Item", system: { identificationKey: "bloodline_giant_demonic" },
        effects: [{ id: "ge", name: "魔性（常に発現）", active: true, disabled: false, transfer: true, flags: { [SYS]: flags }, changes: [] }],
    });
    const armor = () => outfit("ar", "戦闘服", { type: "armor", major: "armor", minor: "bodyArmor" });
    const weapon = () => outfit("w", "剣", { type: "weapon", major: "weapon", minor: "melee" });

    it("分類で指せる。当たるアイテムを準備したら知らせる(〈血脈⑧：巨人の一族（魔性）〉「あなたは防具を準備できない。またヴィークルも準備できない」)", () => {
        const [a, w] = [armor(), weapon()];
        actorOf(giant(), a, w);
        expect(preparationWarnings(a)).toEqual(["「戦闘服」は、「魔性（常に発現）」の間は使えません。"]);
        expect(preparationWarnings(w)).toEqual([]);
    });

    it("使うときの警告にも、分類で当たる", () => {
        const actor = actorOf(giant(), armor(), weapon());
        expect(weaponUseBlockNames(actor, ["ar"])).toEqual(["魔性（常に発現）"]);
        expect(weaponUseBlockNames(actor, ["w"])).toEqual([]);
    });

    it("分類で指したとき、効果を持つアイテム自身には当たらない(ほかの防具だけを使えなくする防具)", () => {
        const own = outfit("own", "全身鎧", { type: "armor", major: "armor", minor: "bodyArmor", flags: { blockedItems: "cat.armor" } });
        const other = armor();
        const actor = actorOf(own, other);
        expect(preparationWarnings(own)).toEqual([]);
        expect(preparationWarnings(other)).toEqual(["「戦闘服」は、「全身鎧」の間は使えません。"]);
        expect(weaponUseBlockNames(actor, ["own"])).toEqual([]);
    });

    it("id でも指せる。条件(unusableWhen)があれば、当てはまる間だけ(ロングチューニング・レンタルハウス)", () => {
        const [a, w] = [armor(), weapon()];
        const actor = actorOf(giant({ blockedItems: "w", unusableWhen: "self.troop==1" }), a, w);
        expect(preparationWarnings(w)).toEqual([]);
        actor.type = "troop"; actor.system.troopMode = "troop";
        expect(preparationWarnings(w)).toEqual(["「剣」は、「魔性（常に発現）」の間は使えません。"]);
        expect(preparationWarnings(a)).toEqual([]);
    });
});
