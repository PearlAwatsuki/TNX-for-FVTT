import { describe, it, expect } from "vitest";
import "../setup.mjs";

const { parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs");
const { applyMovementStageBonus, movementStageBonusesOf } = await import("../../scripts/rules/vehicle-move.mjs");

describe("移動の距離に段階を足す(Bウィドウ「直後に行なう移動の距離に＋1段階する（最大で3段階分の移動まで）」)", () => {
    it("キー system.movement.stagesUpTo.<上限> を読む", () => {
        expect(parseEffectTargetKey("system.movement.stagesUpTo.3")).toMatchObject({ scope: "movementStages", max: 3 });
        expect(parseEffectTargetKey("system.movement.stagesUpTo.x")).toBeNull();
    });
    it("効果から、足す段階と上限を集める", () => {
        const buffs = [{ name: "Bウィドウ", active: true, changes: [{ key: "system.movement.stagesUpTo.3", value: "1" }] },
            { name: "止めた効果", active: false, changes: [{ key: "system.movement.stagesUpTo.3", value: "1" }] }];
        expect(movementStageBonusesOf(buffs)).toEqual([{ name: "Bウィドウ", value: 1, max: 3 }]);
    });
    it("上限までしか足さない。もとから上限以上なら足さない。0段階(移動失敗)には足さない", () => {
        const b = [{ name: "Bウィドウ", value: 1, max: 3 }];
        expect(applyMovementStageBonus(1, b)).toBe(2);
        expect(applyMovementStageBonus(2, b)).toBe(3);
        expect(applyMovementStageBonus(3, b)).toBe(3);
        expect(applyMovementStageBonus(4, b)).toBe(4);
        expect(applyMovementStageBonus(0, b)).toBe(0);
        expect(applyMovementStageBonus(2, [])).toBe(2);
    });
});
