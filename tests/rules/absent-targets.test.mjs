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

describe("選べる人数の上限(技能の targetAbsentMax。〈差し入れ〉「［レベル］以下のあなたが〈コネ〉またはアドレスを取得しているキャラクターを対象として選択する」)", () => {
    it("上限の式を計算して一覧の画面に渡し、何人まで選べるかを書く。上限が無ければ何人でも", async () => {
        const { ArithmeticRoll } = await import("../helpers/arithmetic-roll.mjs");
        const { resolveUsageTargetRefs } = await import("../../scripts/flow/target-resolution.mjs");
        const { ListSelectionDialog } = await import("../../scripts/ui/tnx-dialog.mjs");
        const skill = { id: "s", type: "styleSkill", system: { identificationKey: "care_package", level: 1, levelTotal: 3 } };
        const actor = { id: "me", uuid: "Actor.me", type: "cast", name: "自分", items: Object.assign([skill], { get: () => null }), effects: [], system: {}, getFlag: () => undefined };
        vi.stubGlobal("Roll", ArithmeticRoll);
        vi.stubGlobal("game", { user: { targets: new Set() }, actors: [actor, { uuid: "Actor.b", name: "ビル", type: "guest" }] });
        const prompt = vi.spyOn(ListSelectionDialog, "prompt").mockResolvedValue(["Actor.b"]);
        const pick = async max => { await resolveUsageTargetRefs(actor, { target: "other", targetAbsent: true, targetAbsentMax: max }); return prompt.mock.lastCall[0]; };
        expect(await pick("@skill.care_package.level")).toMatchObject({ multi: true, min: 1, max: 3, note: expect.stringContaining("3人まで") });
        const free = await pick("");
        expect(free.max).toBe(0);
        expect(free.note).not.toContain("人まで");
        // 計算できない式で、だれも選べなくしない
        expect((await pick("@skill.nothing.level")).max).toBe(0);
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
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
