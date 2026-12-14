import { describe, it, expect, vi, afterEach } from "vitest";
import "../setup.mjs";
import { resolveConsumeRows, promptConsumption } from "../../scripts/flow/usage-consumption.mjs";
import { AmountInputDialog, ListSelectionDialog } from "../../scripts/ui/tnx-dialog.mjs";

// 任意の点数(@any)を負の量の式(-@any)で書いた行=報酬点などを得る行。点数を尋ねる画面は「得る」と書く(タスク18)
const evaluate = (f) => { try { return Function(`return (${f});`)(); } catch { return null; } };
const parentItem = { id: "p1", type: "general", name: "レンタルハウス", system: {} };
const labelsFor = async (amount, type = "bounty") => {
    const rows = resolveConsumeRows([{ type, amount }], { parentItem, getItem: () => null, bounty: { available: 5 }, evaluateAmount: evaluate });
    const seen = [];
    vi.spyOn(AmountInputDialog, "prompt").mockImplementation(async (o) => { seen.push(o.label); return 2; });
    vi.spyOn(ListSelectionDialog, "prompt").mockImplementation(async () => null);
    await promptConsumption({ id: "A" }, rows, { name: "レンタルハウス" });
    return seen;
};
afterEach(() => vi.restoreAllMocks());

describe("任意の点数を尋ねる画面の文言", () => {
    it("-@any の報酬点は「獲得する報酬点」", async () => {
        expect(await labelsFor("-@any")).toEqual(["獲得する報酬点"]);
    });
    it("@any の報酬点は「消費する報酬点」のまま", async () => {
        expect(await labelsFor("@any")).toEqual(["消費する報酬点"]);
    });
});
