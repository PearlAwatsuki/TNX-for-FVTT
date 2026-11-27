/**
 * AR の消費(2026-11-27 ユーザー確定)。
 * - AR を消費するのは「メジャーアクションを行ったとき」と「メインプロセスを行ったとき」。
 * - 1プロセスに消費できる AR は1人1まで。メジャー・メインプロセスの分は終了時に減る。用途のコストの AR は
 *   行動時に減り(ユーザー確定)、払った者には終了時の AR を重ねない。
 * - すでに消費が決まっている者は、それ以上 AR を払えない(メインプロセス中に AR をコストにする用途は使えない)。
 */
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { arConsumersAtProcessEnd, arConsumersAtInterruptEnd, splitArConsumers } from "../../scripts/rules/combat-progression.mjs";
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
    it("用途のコストで AR を払った者(パリー等)は行動時に払い済みなので、終了時に AR を重ねない", () => {
        const consumers = arConsumersAtProcessEnd({ arCommitted: [], phase: "main", mainCombatantId: "a" });
        expect(splitArConsumers(consumers, ["d"])).toEqual({ decrement: ["a"], csOnly: [] });
    });
    it("コストで AR を払った後に同じプロセスでメジャーアクションも行った者は、AR を重ねず CSカレント0 だけ", () => {
        const consumers = arConsumersAtProcessEnd({ arCommitted: ["s"], phase: "initiative", mainCombatantId: null });
        expect(splitArConsumers(consumers, ["s"])).toEqual({ decrement: [], csOnly: ["s"] });
    });
    it("AR を消費する割り込みの行動者は終了時に一度だけ減り、消費しない割り込み(追加行動)の行動者は無償", () => {
        expect(arConsumersAtInterruptEnd({ arCommitted: [], consumesAr: true, mainCombatantId: "x" })).toEqual(["x"]);
        expect(arConsumersAtInterruptEnd({ arCommitted: ["x"], consumesAr: true, mainCombatantId: "x" })).toEqual(["x"]);
        expect(arConsumersAtInterruptEnd({ arCommitted: [], consumesAr: false, mainCombatantId: "x" })).toEqual([]);
        expect(arConsumersAtInterruptEnd({ arCommitted: ["d"], consumesAr: false, mainCombatantId: "x" })).toEqual(["d"]);
    });
});

/** フラグだけを持つ戦闘(getter は本物の TnxCombat のものを使う)。 */
function combatWith(flags, { isGM = true } = {}) {
    vi.stubGlobal("game", { user: { isGM } });
    const combat = Object.create(TnxCombat.prototype);
    const store = { ...flags };
    const combatants = new Map([["a", { id: "a", actor: { id: "A" } }], ["d", { id: "d", actor: { id: "D" } }]]);
    combatants.find = fn => [...combatants.values()].find(fn);
    Object.defineProperties(combat, {
        id: { value: "combat" },
        started: { value: true },
        combatants: { value: combatants },
    });
    combat.getFlag = (_scope, key) => store[key];
    combat.setFlag = vi.fn(async (_scope, key, value) => { store[key] = value; });
    return { combat, store };
}

describe("このプロセスで AR の消費が決まっているか", () => {
    it("メインプロセスの行動者は手番に入った時点で決まっている", () => {
        const { combat } = combatWith({ phase: "main", mainCombatantId: "a" });
        expect(combat.isArCommitted("a")).toBe(true);
        expect(combat.isArCommitted("d")).toBe(false);
    });
    it("AR を消費しない割り込み(追加行動・《不可知》)の行動者は決まっていない", () => {
        const { combat } = combatWith({ phase: "main", mainCombatantId: "a", interruptStack: [{}], interruptConsumesAr: false });
        expect(combat.isArCommitted("a")).toBe(false);
    });
    it("このプロセスで用途のコストとして AR を払った者は決まっている", () => {
        expect(combatWith({ phase: "main", mainCombatantId: "a", arSpent: ["d"] }).combat.isArCommitted("d")).toBe(true);
    });
    it("記録された者は決まっている。旧フラグ名(majorActed)も読む", () => {
        expect(combatWith({ phase: "initiative", arCommitted: ["d"] }).combat.isArCommitted("d")).toBe(true);
        expect(combatWith({ phase: "initiative", majorActed: ["d"] }).combat.isArCommitted("d")).toBe(true);
    });
});

describe("AR をコストにする用途の使用", () => {
    it("このプロセスで AR の消費が決まっている者は、確認ダイアログを出さずに止める(チェックを外しても使えない)", async () => {
        const { promptConsumption, resolveConsumeRows } = await import("../../scripts/flow/usage-consumption.mjs");
        const { ListSelectionDialog } = await import("../../scripts/ui/tnx-dialog.mjs");
        const warn = vi.fn();
        vi.stubGlobal("ui", { notifications: { warn } });
        const dialog = vi.spyOn(ListSelectionDialog, "prompt");
        const rows = resolveConsumeRows([{ type: "actionRank", amount: 1 }],
            { parentItem: null, getItem: () => null, actionRank: { value: 2, maxTotal: 2, inCombat: true, committed: true } });
        expect(await promptConsumption({ id: "A" }, rows)).toBeNull();
        expect(dialog).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("1プロセスに消費できる AR は1まで"));
    });
});

describe("AR の消費を決める", () => {
    it("重ねて記録しない(メインプロセスの行動者も記録しない)。コストで払った者のメジャーは記録する", async () => {
        const { combat, store } = combatWith({ phase: "main", mainCombatantId: "a", arCommitted: [] });
        await combat.commitActionRank("a");
        await combat.commitActionRank("d", { spent: true });
        await combat.commitActionRank("d", { spent: true });
        await combat.commitActionRank("d");
        await combat.commitActionRank("d");
        expect(store.arSpent).toEqual(["d"]);
        expect(store.arCommitted).toEqual(["d"]);
    });
    it("プレイヤーは RL へ委譲する", async () => {
        const { combat } = combatWith({ phase: "initiative", arCommitted: [] }, { isGM: false });
        const emit = vi.spyOn(TnxSocketHandler, "emitCommitActionRank").mockImplementation(() => {});
        await combat.commitActionRank("d");
        expect(emit).toHaveBeenCalledWith({ combatId: "combat", combatantId: "d", spent: false });
        expect(combat.setFlag).not.toHaveBeenCalled();
    });
    it("AR を消費しない割り込みの行動者のメジャーアクションは記録しない(無償)", async () => {
        const { combat, store } = combatWith({ phase: "main", mainCombatantId: "a", interruptStack: [{}], interruptConsumesAr: false, arCommitted: [] });
        game.combat = combat;
        await TnxCombat.markMajorAction(combat.combatants.get("a").actor);
        expect(store.arCommitted).toEqual([]);
    });
});
