import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 付けるときに山札から1枚引く効果(ニンギョウ焼き): 引いたカードで行を決める
const { applyDrawnCard, drawsOnGrant } = await import("../../scripts/rules/drawn-card.mjs");
const SYS = "tokyo-nova-axleration";
const row = (key, value = "2") => ({ key, type: "add", value, phase: "initial", priority: null });
const ningyo = () => ({ name: "ニンギョウ焼き", flags: { [SYS]: { drawOnGrant: true, tnxDuration: "act" } }, system: { changes: [
    row("system.control.reason[draw.suit.spade==1]"), row("system.control.passion[draw.suit.club==1]"),
    row("system.control.life[draw.suit.heart==1]"), row("system.control.mundane[draw.suit.diamond==1]")] } });

describe("引いたカードで決まる効果", () => {
    it("付けるときに引く効果か", () => {
        expect(drawsOnGrant(ningyo())).toBe(true);
        expect(drawsOnGrant({ flags: {} })).toBe(false);
    });
    it("引いたスートの行だけを残し、カードの条件は外す", () => {
        const out = applyDrawnCard(ningyo(), { suit: "heart", value: 7 });
        expect(out.system.changes.map(c => c.key)).toEqual(["system.control.life"]);
        expect(out.flags[SYS].drawnCard).toEqual({ suit: "heart", value: 7 });
        expect(out.flags[SYS].drawOnGrant).toBeUndefined();
    });
    it("ほかの条件は残す・「|」で並べたスート", () => {
        const data = { flags: { [SYS]: { drawOnGrant: true } }, system: { changes: [
            row("check.all[draw.suit.spade|club==1;self.ghost==1]"), row("check.all[draw.suit.heart==1]")] } };
        expect(applyDrawnCard(data, { suit: "club", value: 3 }).system.changes.map(c => c.key)).toEqual(["check.all[self.ghost==1]"]);
    });
    it("カードの条件の無い行は残す・@draw.value は引いた数字", () => {
        const data = { flags: { [SYS]: { drawOnGrant: true } }, changes: [row("check.all", "@draw.value"), row("check.all[draw.suit.heart==0]", "1")] };
        const out = applyDrawnCard(data, { suit: "spade", value: 11 });
        expect(out.changes).toEqual([expect.objectContaining({ key: "check.all", value: "11" }), expect.objectContaining({ key: "check.all", value: "1" })]);
    });
    it("元のデータは書き換えない", () => {
        const data = ningyo();
        applyDrawnCard(data, { suit: "heart", value: 7 });
        expect(data.system.changes).toHaveLength(4);
    });
});
