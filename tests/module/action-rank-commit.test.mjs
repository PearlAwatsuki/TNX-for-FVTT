/**
 * AR の消費。
 * - 基本原則: AR を0未満になるように消費することはできない。行えない場合はダイアログを出して止める。
 * - AR を消費するのは、メジャーアクションを行ったときと、メインプロセスを行ったとき(プロセス終了時に
 *   AR−1・CSカレント0。メインプロセス中にメジャーを行っても一度)。
 * - メインプロセスの行動者は、その手番中は AR をコストにする用途を使えない。
 * - 用途のコストとしての AR は行動時に減る。
 * - 何らかの理由で AR が減ったら、そのプロセスの終了時には必ず CSカレント0。
 */
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import {
    arConsumersAtProcessEnd, arConsumersAtInterruptEnd, arFloorAllows, csZeroOnlyAtProcessEnd, buildCsZeroUpdate,
    pushInterruptFrame, popInterruptFrame,
} from "../../scripts/rules/combat-progression.mjs";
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
    const setup = async (actionRank, options) => {
        const { promptConsumption, resolveConsumeRows } = await import("../../scripts/flow/usage-consumption.mjs");
        const { ListSelectionDialog } = await import("../../scripts/ui/tnx-dialog.mjs");
        foundry.applications.api.DialogV2.prompt ??= async () => true; // テスト用モックには prompt が無い
        const notice = vi.spyOn(foundry.applications.api.DialogV2, "prompt").mockResolvedValue(true);
        const list = vi.spyOn(ListSelectionDialog, "prompt");
        const rows = resolveConsumeRows([{ type: "actionRank", amount: 1 }], { parentItem: null, getItem: () => null, actionRank });
        return { result: await promptConsumption({ id: "A" }, rows, options), notice, list };
    };
    it("組み合わせれば【AR】を消費しない技能を持っていれば、断るダイアログで加え方を案内する(〈挑発Ⅲ〉)", async () => {
        const { notice } = await setup({ value: 0, maxTotal: 2, inCombat: true, asMain: false, pending: 0 }, { freeArSkills: ["挑発Ⅲ"] });
        expect(notice.mock.calls[0][0].content).toContain("「組み合わせ技能」に〈挑発Ⅲ〉を加えておくと、【AR】を消費せずに使用できます");
        const { freeArSkillNames } = await import("../../scripts/flow/usage-check-context.mjs");
        const items = new Map([["t", { id: "t", name: "挑発", system: { identificationKey: "taunt" } }],
            ["t3", { id: "t3", name: "挑発Ⅲ", system: { combinedRules: [{ kind: "freeAr" }], comboSkill: [{ value: "skillName", name: "taunt" }] } }]]);
        expect(freeArSkillNames({ items }, ["t"])).toEqual(["挑発Ⅲ"]);
        expect(freeArSkillNames({ items }, ["t", "t3"])).toEqual([]);
    });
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

describe("AR を獲得する用途の使用(負の量)", () => {
    const setup = async (actionRank, amount = -1) => {
        const { promptConsumption, resolveConsumeRows } = await import("../../scripts/flow/usage-consumption.mjs");
        const { ListSelectionDialog } = await import("../../scripts/ui/tnx-dialog.mjs");
        foundry.applications.api.DialogV2.prompt ??= async () => true;
        const notice = vi.spyOn(foundry.applications.api.DialogV2, "prompt").mockResolvedValue(true);
        const list = vi.spyOn(ListSelectionDialog, "prompt").mockResolvedValue(["@ar"]);
        const rows = resolveConsumeRows([{ type: "actionRank", amount }], { parentItem: null, getItem: () => null, actionRank });
        return { result: await promptConsumption({ id: "A" }, rows), notice, list };
    };
    it("確認には「AR を獲得×n」と出し、メインプロセスの行動者でも止めない", async () => {
        const { result, notice, list } = await setup({ value: 0, maxTotal: 2, inCombat: true, asMain: true, pending: 1 }, -2);
        expect(notice).not.toHaveBeenCalled();
        expect(list.mock.calls[0][0].options[0]).toMatchObject({ label: "AR を獲得×2", trailing: "現在 0/2" });
        expect(list.mock.calls[0][0].note).toBe("チェックを外した行は行わずに実行します。");
        expect(result.map(r => [r.kind, r.amount])).toEqual([["ar", -2]]);
    });
    it("カット進行外は獲得しない旨を出す", async () => {
        const { list } = await setup({ value: 0, maxTotal: 2, inCombat: false });
        expect(list.mock.calls[0][0].options[0]).toMatchObject({ label: "AR を獲得×1", trailing: "カット進行外（獲得しない）" });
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

describe("何らかの理由で AR が減ったら、そのプロセスの終了時に CSカレント0", () => {
    // テスト用モックの foundry.utils に無いものだけを足す
    beforeAll(() => {
        foundry.utils.getProperty ??= (obj, key) => key.split(".").reduce((o, k) => o?.[k], obj);
        foundry.utils.isEmpty ??= (obj) => !obj || Object.keys(obj).length === 0;
    });
    it("終了時に AR−1＋CSカレント0 を受ける者を除いた者だけが CSカレント0 だけを受ける", () => {
        expect(csZeroOnlyAtProcessEnd(["a"], ["a", "d", "d"])).toEqual(["d"]);
        expect(csZeroOnlyAtProcessEnd([], [])).toEqual([]);
        expect(buildCsZeroUpdate({ combatSpeed: { current: 7 } })).toEqual({ "system.combatSpeed.current": 0 });
        expect(buildCsZeroUpdate({})).toEqual({});
    });

    it("割り込みに入るとき退避し、抜けるとき戻す", () => {
        const { frame, next } = pushInterruptFrame(
            { phase: "main", mainCombatantId: "a", spotCombatantId: null, arCommitted: [], arReduced: ["d"] },
            "x", true);
        expect(next.arReduced).toEqual([]);
        expect(popInterruptFrame([frame]).restore.arReduced).toEqual(["d"]);
    });

    /** Hooks を捕まえ、登録された preUpdateActor / updateActor を返す。 */
    const captureHooks = () => {
        const hooks = {};
        vi.stubGlobal("Hooks", { on: (name, fn) => { hooks[name] = fn; } });
        TnxCombat.registerArReductionTracking();
        return hooks;
    };

    it("AR が減る更新だけに印を付ける。カット進行の記帳は数えない", () => {
        const hooks = captureHooks();
        const actor = { system: { actionRank: { value: 2 } } };
        const opt = (changes, extra = {}) => { const o = { ...extra }; hooks.preUpdateActor(actor, changes, o); return o; };
        expect(opt({ system: { actionRank: { value: 1 } } }).tnxArReduced).toBe(true);
        expect(opt({ system: { actionRank: { value: 3 } } }).tnxArReduced).toBeUndefined();
        expect(opt({ system: { combatSpeed: { current: 0 } } }).tnxArReduced).toBeUndefined();
        expect(opt({ system: { actionRank: { value: 1 } } }, { tnxCombatBookkeeping: true }).tnxArReduced).toBeUndefined();
    });

    it("印の付いた更新は、RL が現プロセスの記録に加える(重ねない)", async () => {
        const hooks = captureHooks();
        const { combat, store, actors } = combatWith({ phase: "initiative", arReduced: [] });
        game.user.id = "gm";
        game.users = { activeGM: { id: "gm" } };
        hooks.updateActor(actors.D, {}, { tnxArReduced: true });
        await Promise.resolve();
        hooks.updateActor(actors.D, {}, { tnxArReduced: true });
        await Promise.resolve();
        expect(store.arReduced).toEqual(["d"]);
        hooks.updateActor(actors.A, {}, {});
        await Promise.resolve();
        expect(store.arReduced).toEqual(["d"]);
        expect(combat.setFlag).toHaveBeenCalledTimes(1);
    });

    it("アクティブな RL 以外のクライアントは記録しない", () => {
        const hooks = captureHooks();
        const { combat, actors } = combatWith({ phase: "initiative", arReduced: [] });
        game.user.id = "gm2";
        game.users = { activeGM: { id: "gm" } };
        hooks.updateActor(actors.D, {}, { tnxArReduced: true });
        expect(combat.setFlag).not.toHaveBeenCalled();
    });

    it("プロセス終了時、消費する者は AR−1＋CS0、AR が減っただけの者は CSカレント0 だけ(どちらも記帳の印付き)", async () => {
        const { combat, actors } = combatWith({ phase: "initiative", arReduced: ["d", "a"] });
        actors.A.system.combatSpeed = { current: 5 };
        actors.D.system.combatSpeed = { current: 9 };
        actors.A.update = vi.fn(async () => {});
        actors.D.update = vi.fn(async () => {});
        combat.actorOf = id => combat.combatants.get(id)?.actor;
        await combat._applyArConsumption(["a"]);
        expect(actors.A.update).toHaveBeenCalledTimes(1);
        expect(actors.A.update.mock.calls[0][0]["system.actionRank.value"]).toBe(0);
        expect(actors.D.update).toHaveBeenCalledWith({ "system.combatSpeed.current": 0 }, { tnxCombatBookkeeping: true });
        expect(actors.A.update.mock.calls[0][1]).toEqual({ tnxCombatBookkeeping: true });
    });
});

describe("消費の確認ダイアログの題", () => {
    const rowsOf = async (targets, opts = {}) => {
        const { resolveConsumeRows } = await import("../../scripts/flow/usage-consumption.mjs");
        return resolveConsumeRows(targets, { parentItem: null, getItem: () => null, ...opts });
    };
    it("行う行の資源と、消費・回復・獲得の別から組み立てる", async () => {
        const { consumptionTitle } = await import("../../scripts/flow/usage-consumption.mjs");
        const gun = { id: "g", name: "銃", type: "weapon", system: { ammo: { isLimit: true, max: 2, spent: 0 }, uses: {} } };
        const ammo = await rowsOf([{ type: "item", itemId: "g", resource: "ammo", amount: 1 }], { getItem: () => gun });
        expect(consumptionTitle(ammo)).toBe("残弾の消費");
        const reload = await rowsOf([{ type: "item", itemId: "g", resource: "ammo", amount: -2 }], { getItem: () => gun });
        expect(consumptionTitle(reload)).toBe("残弾の回復");
        const skill = { id: "s", name: "技", type: "styleSkill", system: { uses: { isLimit: true, max: 1, value: 1 } } };
        const mixed = await rowsOf([{ type: "item", itemId: "s", resource: "uses", amount: 1 }, { type: "actionRank", amount: 1 },
            { type: "bounty", amount: -1 }], { getItem: () => skill, actionRank: { value: 2, maxTotal: 2, inCombat: true }, bounty: { value: 0 } });
        expect(consumptionTitle(mixed)).toBe("使用回数・AR の消費・報酬点の獲得");
    });
    it("確認ダイアログの題に名前を添える", async () => {
        const { promptConsumption, resolveConsumeRows } = await import("../../scripts/flow/usage-consumption.mjs");
        const { ListSelectionDialog } = await import("../../scripts/ui/tnx-dialog.mjs");
        const list = vi.spyOn(ListSelectionDialog, "prompt").mockResolvedValue(null);
        const gun = { id: "g", name: "銃", type: "weapon", system: { ammo: { isLimit: true, max: 2, spent: 2 }, uses: {} } };
        const rows = resolveConsumeRows([{ type: "item", itemId: "g", resource: "ammo", amount: -2 }], { parentItem: null, getItem: () => gun });
        await promptConsumption({ id: "A" }, rows, { name: "リロード" });
        expect(list.mock.calls.at(-1)[0].title).toBe("残弾の回復: リロード");
    });
});
