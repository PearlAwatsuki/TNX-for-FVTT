import { describe, it, expect, vi } from "vitest";
import "../setup.mjs";

// 〈非合法セクション〉「［対象の数×5］点の報酬点を消費する。あなたがアドレスを知っている任意の数のキャラクターを対象にできる」
const { planUsageTargets, absentTargetOptions } = await import("../../scripts/rules/usage-target-plan.mjs");

describe("シーンにいないキャラクターも対象に選べる技能(targetAbsent)", () => {
    it("対象の値やターゲットにかかわらず、一覧から選ぶ", () => {
        expect(planUsageTargets({ target: "explanation", absent: true })).toEqual({ mode: "pickActors" });
        expect(planUsageTargets({ target: "explanation", absent: true, targetedOthers: true })).toEqual({ mode: "pickActors" });
        expect(planUsageTargets({ target: "explanation" })).toEqual({ mode: "none" });
    });
    it("一覧: 自分とヴィークルを除いたキャラクター。ターゲット中の人にはチェックを入れる", () => {
        const actors = [
            { uuid: "Actor.me", name: "自分", type: "cast" },
            { uuid: "Actor.b", name: "ビル", type: "guest" },
            { uuid: "Actor.a", name: "アン", type: "cast" },
            { uuid: "Actor.v", name: "車", type: "vehicle" },
            { uuid: "Actor.t", name: "部隊", type: "troop" },
        ];
        expect(absentTargetOptions(actors, "Actor.me", ["Actor.b"])).toEqual([
            { value: "Actor.b", label: "ビル", checked: true },
            { value: "Actor.a", label: "アン", checked: false },
            { value: "Actor.t", label: "部隊", checked: false },
        ]);
    });
});

describe("消費の式で対象の数を読む(@targets)", () => {
    it("対象の数×5", async () => {
        // 式の計算(Foundry の Roll の代わり。@ の値を入れて掛け算・足し算だけ)
        vi.stubGlobal("Roll", class {
            constructor(f, data) { this.isDeterministic = true; this.f = f.replace(/@([a-z.0-9_]+)/gi, (_, p) => String(p.split(".").reduce((o, k) => o?.[k], data))); }
            evaluateSync() { this.total = this.f.split("+").reduce((s, t) => s + t.split("*").reduce((m, v) => m * Number(v.trim()), 1), 0); return this; }
        });
        const { resolveConsumeRowsForActor } = await import("../../scripts/flow/usage-consumption.mjs");
        const actor = { id: "a", uuid: "Actor.a", documentName: "Actor", items: Object.assign([], { get: () => null }), effects: [], system: { bounty: 30 } };
        const rows = resolveConsumeRowsForActor(actor, null, [{ type: "bounty", amount: "@targets * 5" }], { targetCount: 3 });
        expect(rows[0].amount).toBe(15);
        vi.unstubAllGlobals();
    });
});
