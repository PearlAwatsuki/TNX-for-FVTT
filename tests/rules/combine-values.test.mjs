import { describe, it, expect } from "vitest";
import "../setup.mjs";

// コンバインした2つのアウトフィットを、計算では1つのアウトフィットとして数える
const { pickCombineSource, activeCombines, combinedValueItems, planCombinePreparationSync } = await import("../../scripts/rules/combine-values.mjs");
const { computeOutfitAggregates } = await import("../../scripts/data/helpers.mjs");
const { aggregateDefence } = await import("../../scripts/rules/damage.mjs");
const { preparedOutfitDescriptors } = await import("../../scripts/rules/conditions.mjs");

const mv = (value) => ({ mode: "value", value });
const none = () => ({ mode: "none", value: 0 });
const def = (S, P, I) => ({ mode: "value", S_defence: S, P_defence: P, I_defence: I });
const item = (id, type, system) => ({ id, uuid: `Actor.a.Item.${id}`, type, name: id, system: { isPrepared: true, isCarrying: true, ...system } });
const combiner = (params = {}, appearance = "1", s1 = "armor", s2 = "fashion") => item("tipper", "combiner", {
    isCombineActive: true, isPrepared: false, appearancePenalty: none(),
    combine: { source1: `Actor.a.Item.${s1}`, source2: `Actor.a.Item.${s2}`, appearance, params } });

describe("pickCombineSource", () => {
    it("両方に欄があれば選んだ方(既定は元1)", () => {
        expect(pickCombineSource({ controlMod: mv(-1) }, { controlMod: mv(-2) }, "controlMod", undefined)).toBe("1");
        expect(pickCombineSource({ controlMod: mv(-1) }, { controlMod: mv(-2) }, "controlMod", "2")).toBe("2");
    });
    it("片方にしか欄が無ければ、選択に関わらずある方", () => {
        expect(pickCombineSource({ controlMod: mv(-1) }, {}, "controlMod", "2")).toBe("1");
        expect(pickCombineSource({}, { controlMod: mv(-1) }, "controlMod", "1")).toBe("2");
        expect(pickCombineSource({}, {}, "controlMod", "1")).toBeNull();
    });
});

describe("activeCombines", () => {
    it("コンバインしているコンバイナーと、見た目の元・もう一方を返す", () => {
        const items = [item("armor", "armor", {}), item("fashion", "armor", {}), combiner({}, "2")];
        const [c] = activeCombines(items);
        expect([c.appearance.id, c.other.id]).toEqual(["fashion", "armor"]);
    });
    it("コンバインしていない・元が見つからないものは返さない", () => {
        expect(activeCombines([item("armor", "armor", {}), { ...combiner(), system: { ...combiner().system, isCombineActive: false } }])).toEqual([]);
        expect(activeCombines([item("armor", "armor", {}), combiner()])).toEqual([]);
    });
});

describe("コンバインした防具を1つとして集計する(アーマーティパー)", () => {
    // ボディアーマー(防御力 3/3/3・制御値修正 -2・危険値 0)とファッション(防御力なし・制御値修正 -1・危険値 -1)
    const armor = item("armor", "armor", { defence: def(3, 3, 3), controlMod: mv(-2), appearancePenalty: mv(0), combatSpeedMod: mv(-1) });
    const fashion = item("fashion", "armor", { defence: { mode: "none" }, controlMod: mv(-1), appearancePenalty: mv(-1), combatSpeedMod: none() });

    it("制御値修正・CS修正・危険値は選んだ方を1つ分だけ足す", () => {
        const items = [armor, fashion, combiner({ controlMod: "2", appearancePenalty: "2", combatSpeedMod: "1" })];
        expect(computeOutfitAggregates(items)).toMatchObject({ control: -1, combatSpeed: -1, appearance: -1 });
        // コンバインしていなければ両方を足す
        expect(computeOutfitAggregates([armor, fashion])).toMatchObject({ control: -3, appearance: -1 });
    });
    it("防御力は選んだ方を1つ分だけ足す", () => {
        expect(aggregateDefence(combinedValueItems([armor, fashion, combiner({ defence: "1" })]))).toEqual({ S: 3, P: 3, I: 3 });
        expect(aggregateDefence(combinedValueItems([armor, fashion, combiner({ defence: "2" })]))).toEqual({ S: 0, P: 0, I: 0 });
        expect(aggregateDefence([armor, fashion, combiner({ defence: "1" })])).toEqual({ S: 3, P: 3, I: 3 });
    });
    it("準備・携帯は見た目の元に合わせる(もう一方の準備の状態は数えない)", () => {
        const unprepared = { ...fashion, system: { ...fashion.system, isPrepared: false } };
        // 見た目の元(元2=ファッション)を準備していない: 防具の値も数えない
        expect(computeOutfitAggregates([armor, unprepared, combiner({}, "2")])).toMatchObject({ control: 0 });
        expect(aggregateDefence(combinedValueItems([armor, unprepared, combiner({}, "2")]))).toEqual({ S: 0, P: 0, I: 0 });
        // 見た目の元(元1=防具)を準備していれば、もう一方を準備していなくても数える
        expect(computeOutfitAggregates([armor, unprepared, combiner({}, "1")])).toMatchObject({ control: -2 });
    });
    it("元のアイテムのデータは書き換えない", () => {
        combinedValueItems([armor, fashion, combiner({ controlMod: "2" })]);
        expect(armor.system.controlMod).toEqual(mv(-2));
    });
});

describe("電子妨害で数えるアウトフィット(フォンバイナー)", () => {
    const pocketron = item("pocketron", "general", { majorCategory: "item", minorCategory: "pocketron", hack: mv(8) });
    const tap = item("tap", "general", { majorCategory: "item", minorCategory: "tap", hack: mv(12), identificationKey: "tap1" });
    const phone = item("phone", "combiner", { isCombineActive: true, isPrepared: false,
        combine: { source1: "Actor.a.Item.pocketron", source2: "Actor.a.Item.tap", appearance: "1", params: {} } });
    it("コンバインした2つは1つとして数え、電制は高い方・分類は両方", () => {
        const list = preparedOutfitDescriptors([pocketron, tap, phone]);
        expect(list).toHaveLength(1);
        expect(list[0].hack).toBe(12);
        expect([list[0].minorCategory, ...list[0].additionalCategories.map(c => c.minor)]).toEqual(["pocketron", "tap"]);
    });
    it("コンバインしていなければ2つ", () => {
        expect(preparedOutfitDescriptors([pocketron, tap])).toHaveLength(2);
    });
});

describe("planCombinePreparationSync(コンバイン元の準備・携帯をそろえる)", () => {
    const a = item("armor", "armor", { isPrepared: true, isCarrying: true });
    const f = item("fashion", "armor", { isPrepared: false, isCarrying: true });
    const c = combiner({}, "1");
    it("準備・携帯を変えたコンバイン元に、もう一方を合わせる", () => {
        expect(planCombinePreparationSync([a, f, c], a)).toEqual([{ _id: "fashion", "system.isPrepared": true }]);
        expect(planCombinePreparationSync([a, f, c], f)).toEqual([{ _id: "armor", "system.isPrepared": false }]);
    });
    it("コンバイナーを変えたら(コンバインした・見た目を変えた)、もう一方を見た目の元に合わせる", () => {
        expect(planCombinePreparationSync([a, f, c], c)).toEqual([{ _id: "fashion", "system.isPrepared": true }]);
        expect(planCombinePreparationSync([a, f, combiner({}, "2")], combiner({}, "2"))).toEqual([{ _id: "armor", "system.isPrepared": false }]);
    });
    it("そろっていれば何もしない・コンバインしていないアイテムは何もしない", () => {
        expect(planCombinePreparationSync([a, { ...f, system: { ...f.system, isPrepared: true } }, c], a)).toEqual([]);
        expect(planCombinePreparationSync([a, f], a)).toEqual([]);
    });
});
