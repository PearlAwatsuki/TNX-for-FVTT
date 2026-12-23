import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 効果で書けるのは、続いている間だけ働くこと。1回で終わり、結果だけが残ることは書けない
const { isOneTimeChange } = await import("../../scripts/data/item/helpers.mjs");

describe("効果では書けない行", () => {
    it.each([["isMalfunction", "true"], ["isDestroyed", "オン"], ["isMalfunctionTotal", "1"], ["actionRank.value", "-1"], ["bounty", "20"],
        ["ammo.spent", "-1"], ["uses.spent", "1"], ["quantity.value", "-1"], ["heads.value", "-2"]])("%s を %s にする", (path, value) => {
        expect(isOneTimeChange(path, value)).toBe(true);
    });
    it("「［故障］しない」と、上限・実効値を変える行は書ける", () => {
        expect(isOneTimeChange("isMalfunction", "false")).toBe(false);
        for (const path of ["combatSpeed.current", "ar.max", "ammo.max", "uses.max", "attack.value"]) expect(isOneTimeChange(path, "1")).toBe(false);
    });
});
