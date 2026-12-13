import { describe, it, expect } from "vitest";
import "../../setup.mjs";

// 自分がパリーしたときの受け値への加算(2026-12-13 計画 タスク9: スパイクダム・アイアンホース・精霊の盾)
const { parseEffectTargetKey, gatherParryGuardSources } = await import("../../../scripts/data/item/helpers.mjs");

describe("system.guard.parry", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.guard.parry")).toMatchObject({ scope: "parryGuard" });
    });
    it("品自身の受け値のキー system.guard.value は今までどおり品自身を指す", () => {
        expect(parseEffectTargetKey("system.guard.value")).toMatchObject({ scope: "self" });
    });
    it("受け手の効果から受け値への加算を集める", () => {
        const effects = [
            { identity: "a", name: "試験の盾", active: true, changes: [{ key: "system.guard.parry", value: "2" }] },
            { identity: "b", name: "関係ない効果", active: true, changes: [{ key: "system.check.all", value: "5" }] },
            { identity: "c", name: "止まっている効果", active: false, changes: [{ key: "system.guard.parry", value: "9" }] },
        ];
        expect(gatherParryGuardSources(effects)).toEqual([{ name: "試験の盾", value: 2 }]);
    });
});
