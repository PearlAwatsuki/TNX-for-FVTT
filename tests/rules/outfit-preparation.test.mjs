import { describe, it, expect } from "vitest";
import { planInvalidOutfitPreparation } from "../../scripts/rules/outfit-preparation.mjs";
import { car, cannon, weaponOption, specialAmmo, weaponizer, weaponized } from "../helpers/outfit-hosts.mjs";
const host = (system = {}) => ({ id: "host", type: "weapon", system: { isPrepared: true, majorCategory: "weapon", minorCategory: "melee", part: [], slots: [{ kind: "normal", count: { mode: "value", value: 2 } }], ...system } });
const option = (id = "option", system = {}) => ({ id, type: "general", system: { isPrepared: true, isOption: true, parentItemId: "host", parentSlotKind: "normal", part: [{ kind: "option", hostMajor: "weapon", hostMinor: "melee", slots: 1 }], ...system } });
const plan = (items, partSlots = []) => planInvalidOutfitPreparation({ items, system: { partSlots } }).map(row => row.id);
describe("実効属性変更による個別準備解除", () => {
    it("ホストの小分類が条件から外れたオプションを解除する", () => {
        expect(plan([host({ minorCategory: "ranged" }), option()])).toEqual(["option"]);
        expect(plan([host(), option()])).toEqual([]);
    });
    it("副分類に条件が残っていれば解除しない", () => {
        expect(plan([host({ minorCategory: "ranged", additionalCategories: [{ major: "weapon", minor: "melee" }] }), option()])).toEqual([]);
    });
    it("ホスト未準備・スロット消失・単体の容量超過を解除する", () => {
        expect(plan([host({ isPrepared: false }), option()])).toEqual(["option"]);
        expect(plan([host({ slots: [] }), option()])).toEqual(["option"]);
        expect(plan([host({ slots: [{ kind: "normal", count: { mode: "value", value: 2, total: 0 } }] }), option()])).toEqual(["option"]);
    });
    it("スロットを持たないホストの名前指定枠を維持する", () => {
        expect(plan([host({ slots: [] }), option("option", { parentSlotKind: "outfitName" })])).toEqual([]);
    });
    it("身体部位の単体超過は解除するが、未掲載の非カウント部位は維持する", () => {
        const weapon = host({ part: [{ kind: "bodyPart", partKey: "hand", slots: 2 }] });
        expect(plan([weapon], [{ key: "hand", value: "片手", count: 1 }])).toEqual(["host"]);
        expect(plan([weapon])).toEqual([]);
    });
    it("ホストを解除すると配下の準備も解除する", () => {
        const weapon = host({ part: [{ kind: "bodyPart", partKey: "hand", slots: 2 }] });
        expect(plan([weapon, option()], [{ key: "hand", value: "片手", count: 1 }])).toEqual(["host", "option"]);
    });
    it("複数装備の合計超過では選別方法が決まっていないため勝手に解除しない", () => {
        expect(plan([host({ slots: [{ kind: "normal", count: { mode: "value", value: 1 } }] }), option("a"), option("b")])).toEqual([]);
    });
});

describe("装備先が、それ自身もほかのアウトフィットに装備するもの", () => {
    const planAll = (...items) => planInvalidOutfitPreparation({ items, system: { partSlots: [] } });
    const ids = (...items) => planAll(...items).map(row => row.id);

    it("スロットを持つ搭載兵器には、ヴィークルに準備したままでも、武器オプションと特殊弾を準備できる", () => {
        expect(ids(car(), cannon(), weaponOption("照準器", { parentItemId: "砲" }))).toEqual([]);
        expect(ids(car(), cannon(), specialAmmo("粘着弾", { parentItemId: "砲" }))).toEqual([]);
    });
    it("スロットの無いオプションには準備できない", () => {
        expect(ids(car(), cannon({ slots: [] }), weaponOption("照準器", { parentItemId: "砲" }))).toEqual(["照準器"]);
    });
    it("ヴィークルの準備が外れると、搭載兵器も、その搭載兵器に準備した特殊弾も外れる", () => {
        expect(ids(car({ isPrepared: false }), cannon(), specialAmmo("粘着弾", { parentItemId: "砲" }))).toEqual(["砲", "粘着弾"]);
    });
    it("兵器化: 武器を搭載兵器に変えると武器の準備は外れ、理由を知らせる。兵器化の準備は残る", () => {
        expect(planAll(weaponized(), weaponizer())).toEqual([{ id: "銃", reason: "準備先を選んでいないため" }]);
    });
    it("兵器化: ヴィークルを選んで準備し直すまでの間も、準備してからも、兵器化の準備は残る", () => {
        expect(ids(weaponized({ isPrepared: false }), weaponizer())).toEqual([]);
        expect(ids(car(), weaponized({ parentItemId: "車" }), weaponizer())).toEqual([]);
    });
    it("兵器化: 選んであるヴィークルを準備していなければ、武器の準備だけが外れ、理由を知らせる", () => {
        expect(planAll(car({ isPrepared: false }), weaponized({ parentItemId: "車" }), weaponizer())).toEqual([{ id: "銃", reason: "準備先を準備していないため" }]);
    });
    it("兵器化: スロットの無い武器(名前指定の枠に準備)でも、搭載兵器に変えたあとに兵器化の準備が残る", () => {
        const slotless = (system = {}) => weaponized({ slots: [], ...system });
        const byName = weaponizer({ parentSlotKind: "outfitName" });
        expect(planAll(slotless(), byName)).toEqual([{ id: "銃", reason: "準備先を選んでいないため" }]);
        expect(ids(car(), slotless({ parentItemId: "車" }), byName)).toEqual([]);
        // ほかの武器オプションは、スロットの無い搭載兵器になった武器には準備できない
        expect(ids(car(), slotless({ parentItemId: "車" }), byName, weaponOption("照準器", { parentItemId: "銃", parentSlotKind: "outfitName" }))).toEqual(["照準器"]);
    });
    it("兵器化: もともと搭載兵器のものには準備できない", () => {
        expect(planAll(car(), cannon(), weaponizer({ parentItemId: "砲" }))).toEqual([{ id: "兵器化", reason: "準備先の分類・特徴が、装備する条件に合わないため" }]);
    });
});
