import { describe, it, expect } from "vitest";
import "../../../setup.mjs";

// アウトフィットの制・CS 修正・危険値を変える効果(マイティシルエット・メンテナンスピット・社支給武器など)を、
// キャラクターの制御値修正・CS・危険値の合計に入れる。合計は効果を当てる前に一度数えるので、当てたあとで数え直す
const { CharacterBaseDataModel } = await import("../../../../scripts/data/actor/common/character-base.mjs");

const armor = (control, appearance, extra = {}) => ({ type: "armor", system: {
    isPrepared: true, isCarrying: true,
    controlMod: { mode: "value", value: control.value, total: control.total },
    appearancePenalty: { mode: "value", value: appearance.value, total: appearance.total },
    ...extra,
} });

function fakeSystem(items) {
    const sys = Object.assign(Object.create(CharacterBaseDataModel.prototype), {
        parent: { items },
        outfitMod: {}, appearanceModifier: 0,
        reason: {}, passion: {}, life: {}, mundane: {},
        combatSpeed: { base: 10, freeMod: 0 },
    });
    sys._prepareOutfitAggregates();
    for (const key of ["reason", "passion", "life", "mundane"]) sys[key].totalControl = 5 + sys.outfitMod.control;
    sys.combatSpeed.baseTotal = 10 + sys.outfitMod.combatSpeed;
    return sys;
}

describe("効果を当てたあとで、アウトフィットの合計を数え直す", () => {
    it("効果で上がった防具の制を、制御値修正の合計と能力値の制御値に入れる", () => {
        const item = armor({ value: -3, total: -3 }, { value: -2, total: -2 });
        const sys = fakeSystem([item]);
        expect(sys.outfitMod.control).toBe(-3);
        expect(sys.reason.totalControl).toBe(2);
        // 効果を当てる段で、防具の制が -2 になった
        item.system.controlMod.total = -2;
        CharacterBaseDataModel.prototype._settleOutfitAggregates.call(sys);
        expect(sys.outfitMod.control).toBe(-2);
        expect(sys.reason.totalControl).toBe(3);
        expect(sys.mundane.totalControl).toBe(3);
    });
    it("効果で変わった危険値・CS 修正も合計に入れる", () => {
        const item = armor({ value: 0, total: 0 }, { value: -2, total: -2 }, { combatSpeedMod: { mode: "value", value: -1, total: -1 } });
        const sys = fakeSystem([item]);
        expect(sys.combatSpeed.baseTotal).toBe(9);
        item.system.appearancePenalty.total = -1;
        item.system.combatSpeedMod.total = 0;
        CharacterBaseDataModel.prototype._settleOutfitAggregates.call(sys);
        expect(sys.appearanceModifier).toBe(-1);
        expect(sys.outfitMod.combatSpeed).toBe(0);
        expect(sys.combatSpeed.baseTotal).toBe(10);
    });
    it("効果が無ければ何も変えない", () => {
        const sys = fakeSystem([armor({ value: -1, total: -1 }, { value: 0, total: 0 })]);
        CharacterBaseDataModel.prototype._settleOutfitAggregates.call(sys);
        expect(sys.outfitMod.control).toBe(-1);
        expect(sys.life.totalControl).toBe(4);
    });
});
