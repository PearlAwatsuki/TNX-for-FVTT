import { describe, it, expect } from "vitest";
import "../setup.mjs";

const { parseEffectTargetKey, checkChangeMatches } = await import("../../scripts/data/item/helpers.mjs");
const { controlAutoSuccessSources } = await import("../../scripts/rules/control-auto-success.mjs");
const SYS = "tokyo-nova-axleration";
const buff = (name, key, flags = {}) => ({ name, active: true, bearer: null, flags: { [SYS]: flags }, changes: [{ key, value: "1" }] });

describe("制御判定に自動成功する効果(system.controlCheck.autoSuccess.<能力値>)", () => {
    it("キーを読む", () => {
        expect(parseEffectTargetKey("system.controlCheck.autoSuccess.passion")).toMatchObject({ scope: "controlAutoSuccess", ability: "passion" });
        expect(parseEffectTargetKey("system.controlCheck.autoSuccess.nothing")).toBeNull();
    });
    it("その能力値の制御判定にだけ合う(次の判定まで効く効果を、その制御判定で消すため)", () => {
        const key = "system.controlCheck.autoSuccess.life";
        expect(checkChangeMatches(key, { type: "control", ability: "life" })).toBe(true);
        expect(checkChangeMatches(key, { type: "control", ability: "passion" })).toBe(false);
        expect(checkChangeMatches(key, { type: "ability", ability: "life" })).toBe(false);
    });
    it("自動成功の出どころと、そのたびに受ける BS(ブラックシープ＝［BS：衰弱］)", () => {
        const buffs = [buff("ブラックシープ", "system.controlCheck.autoSuccess.passion", { autoSuccessStatus: "weakness" }),
            buff("スタミナシード", "system.controlCheck.autoSuccess.life")];
        expect(controlAutoSuccessSources(buffs, "passion", {})).toEqual([{ name: "ブラックシープ", status: "weakness" }]);
        expect(controlAutoSuccessSources(buffs, "life", {})).toEqual([{ name: "スタミナシード", status: "" }]);
        expect(controlAutoSuccessSources(buffs, "reason", {})).toEqual([]);
    });
    it("条件 control.fromDamage: 肉体・精神ダメージで受けた状態を消すための制御判定(ギガントバトル)", () => {
        const buffs = [buff("ギガントバトル", "system.controlCheck.autoSuccess.life[control.fromDamage==1]")];
        expect(controlAutoSuccessSources(buffs, "life", { controlFromDamage: true })).toHaveLength(1);
        expect(controlAutoSuccessSources(buffs, "life", { controlFromDamage: false })).toEqual([]);
    });
    it("止めてある効果は数えない", () => {
        const b = buff("ブラックシープ", "system.controlCheck.autoSuccess.passion");
        b.active = false;
        expect(controlAutoSuccessSources([b], "passion", {})).toEqual([]);
    });
});
