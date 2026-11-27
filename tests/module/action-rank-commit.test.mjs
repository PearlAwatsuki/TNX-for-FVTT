/**
 * AR の消費(2026-11-27 ユーザー確定)。
 * - 基本原則: AR を0未満になるように消費することはできない。行えない場合はダイアログを出して止める。
 * - AR を消費するのは、メジャーアクションを行ったときと、メインプロセスを行ったとき(プロセス終了時に
 *   AR−1・CSカレント0。メインプロセス中にメジャーを行っても一度)。
 * - メインプロセスの行動者は、その手番中は AR をコストにする用途を使えない。
 * - 用途のコストとしての AR は行動時に減る。
 */
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { arConsumersAtProcessEnd, arConsumersAtInterruptEnd, arFloorAllows } from "../../scripts/rules/combat-progression.mjs";
import { TnxSocketHandler } from "../../scripts/core/tnx-socket-handler.mjs";

let TnxCombat;
beforeAll(async () => {
    vi.stubGlobal("Combat", class {});
    ({ TnxCombat } = await import("../../scripts/combat/tnx-combat.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("プロセス終了時に AR を減らす者", () => {
    it("メインプロセスの行動者は、メジャーアクションを行っていなくても減る", () => {
        expect(arConsumersAtProcessEnd({ arCommitted: [], phase: "main", mainCombatantId: "a" })).toEqual(["a"]);
    });
    it("メインプロセス中にメジャーアクションを行っても一度だけ", () => {
        expect(arConsumersAtProcessEnd({ arCommitted: ["a"], phase: "main", mainCombatantId: "a" })).toEqual(["a"]);
    });
    it("メインプロセス以外でメジャーアクションを行った者(支援判定など)も減る", () => {
        expect(arConsumersAtProcessEnd({ arCommitted: ["s"], phase: "initiative", mainCombatantId: null })).toEqual(["s"]);
    });
    it("AR を消費する割り込みの行動者は終了時に一度、消費しない割り込み(追加行動)の行動者は無償", () => {
        expect(arConsumersAtInterruptEnd({ arCommitted: [], consumesAr: true, mainCombatantId: "x" })).toEqual(["x"]);
        expect(arConsumersAtInterruptEnd({ arCommitted: ["x"], consumesAr: true, mainCombatantId: "x" })).toEqual(["x"]);
        expect(arConsumersAtInterruptEnd({ arCommitted: [], consumesAr: false, mainCombatantId: "x" })).toEqual([]);
    });
});

describe("AR を0未満になるように消費することはできない", () => {
    it("今の AR から、終了時に決まっている分と、これから増える分を引いて0以上なら行える", () => {
        expect(arFloorAllows({ current: 1, pending: 0, extra: 1 })).toBe(true);
        expect(arFloorAllows({ current: 1, pending: 1, extra: 1 })).toBe(false);
        expect(arFloorAllows({ current: 2, pending: 1, extra: 1 })).toBe(true);
        expect(arFloorAllows({ current: 0, pending: 0, extra: 1 })).toBe(false);
    });
});

/** フラグだけを持つ戦闘(getter は本物の TnxCombat のものを使う)。 */
function combatWith(flags, { isGM = true } = {}) {
    const combat = Object.create(TnxCombat.prototype);
    const store = { ...flags };
    const actors = { A: { id: "A", system: { actionRank: { value: 1 } } }, D: { id: "D", system: { actionRank: { value: 1 } } } };
    const combatants = new Map([["a", { id: "a", actor: actors.A }], ["d", { id: "d", actor: actors.D }]]);
    combatants.find = fn => [...combatants.values()].find(fn);
    Object.defineProperties(combat, {
        id: { value: "combat" },
        started: { value: true },
        combatants: { value: combatants },
    });
    combat.getFlag = (_scope, key) => store[key];
    combat.setFlag = vi.fn(async (_scope, key, value) => { store[key] = value; });
    vi.stubGlobal("game", { user: { isGM }, combat });
    return { combat, store, actors };
}

describe("AR の状態とメジャーアクションの可否", () => {
    it("メインプロセスの行動者は、その手番の消費が決まっている(AR を消費しない割り込みの行動者は除く)", () => {
        const main = combatWith({ phase: "main", mainCombatantId: "a" });
        expect(main.combat.actorArState(main.actors.A)).toEqual({ asMain: true, pending: 1 });
        const free = combatWith({ phase: "main", mainCombatantId: "a", interruptStack: [{}], interruptConsumesAr: false });
        expect(free.combat.actorArState(free.actors.A)).toEqual({ asMain: false, pending: 0 });
    });
    it("メジャーアクションを行った者は終了時の消費が決まっている。旧フラグ名(majorActed)も読む", () => {
        const now = combatWith({ phase: "initiative", arCommitted: ["d"] });
        expect(now.combat.actorArState(now.actors.D)).toEqual({ asMain: false, pending: 1 });
        const old = combatWith({ phase: "initiative", majorActed: ["d"] });
        expect(old.combat.actorArState(old.actors.D).pending).toBe(1);
    });
    it("先に用途のコストで AR を払う場合、AR が2以上なければメジャーアクションは行えない", () => {
        const { actors } = combatWith({ phase: "initiative", arCommitted: [] });
        actors.D.system.actionRank.value = 1;
        expect(TnxCombat.canPerformMajorAction(actors.D, { arCost: 1 })).toBe(false);
        actors.D.system.actionRank.value = 2;
        expect(TnxCombat.canPerformMajorAction(actors.D, { arCost: 1 })).toBe(true);
    });
    it("AR が残っていなければメジャーアクションは行えない。メインプロセスの行動者は手番の分に含まれる", () => {
        const { actors } = combatWith({ phase: "main", mainCombatantId: "a", arCommitted: [] });
        actors.D.system.actionRank.value = 0;
        expect(TnxCombat.canPerformMajorAction(actors.D)).toBe(false);
        actors.A.system.actionRank.value = 1;
        expect(TnxCombat.canPerformMajorAction(actors.A)).toBe(true);
    });
});

describe("AR をコストにする用途の使用", () => {
    const setup = async (actionRank) => {
        const { promptConsumption, resolveConsumeRows } = await import("../../scripts/flow/usage-consumption.mjs");
        const { ListSelectionDialog } = await import("../../scripts/ui/tnx-dialog.mjs");
        foundry.applications.api.DialogV2.prompt ??= async () => true; // テスト用モックには prompt が無い
        const notice = vi.spyOn(foundry.applications.api.DialogV2, "prompt").mockResolvedValue(true);
        const list = vi.spyOn(ListSelectionDialog, "prompt");
        const rows = resolveConsumeRows([{ type: "actionRank", amount: 1 }], { parentItem: null, getItem: () => null, actionRank });
        return { result: await promptConsumption({ id: "A" }, rows), notice, list };
    };
    it("メインプロセスの行動者は、ダイアログを出して止める(消費の確認には進まない)", async () => {
        const { result, notice, list } = await setup({ value: 2, maxTotal: 2, inCombat: true, asMain: true, pending: 1 });
        expect(result).toBeNull();
        expect(list).not.toHaveBeenCalled();
        expect(notice.mock.calls[0][0].content).toContain("メインプロセス中");
    });
    it("終了時に決まっている分と合わせて AR が0未満になるなら、ダイアログを出して止める", async () => {
        const { result, notice, list } = await setup({ value: 1, maxTotal: 2, inCombat: true, asMain: false, pending: 1 });
        expect(result).toBeNull();
        expect(list).not.toHaveBeenCalled();
        expect(notice.mock.calls[0][0].content).toContain("AR が足りない");
    });
});

describe("メジャーアクションの AR の消費の記録", () => {
    it("重ねて記録しない。メインプロセスの行動者は記録しない", async () => {
        const { combat, store } = combatWith({ phase: "main", mainCombatantId: "a", arCommitted: [] });
        await combat.commitActionRank("a");
        await combat.commitActionRank("d");
        await combat.commitActionRank("d");
        expect(store.arCommitted).toEqual(["d"]);
    });
    it("プレイヤーは RL へ委譲する", async () => {
        const { combat } = combatWith({ phase: "initiative", arCommitted: [] }, { isGM: false });
        const emit = vi.spyOn(TnxSocketHandler, "emitCommitActionRank").mockImplementation(() => {});
        await combat.commitActionRank("d");
        expect(emit).toHaveBeenCalledWith({ combatId: "combat", combatantId: "d" });
        expect(combat.setFlag).not.toHaveBeenCalled();
    });
    it("AR を消費しない割り込みの行動者のメジャーアクションは記録しない(無償)", async () => {
        const { combat, store } = combatWith({ phase: "main", mainCombatantId: "a", interruptStack: [{}], interruptConsumesAr: false, arCommitted: [] });
        await TnxCombat.markMajorAction(combat.combatants.get("a").actor);
        expect(store.arCommitted).toEqual([]);
    });
});
