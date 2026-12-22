import { beforeAll, afterEach, describe, it, expect, vi } from "vitest";

// 故障・破壊したアウトフィットを使おうとしたら、黙って止めず、理由を警告のダイアログで知らせる
let activate, Flow;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.applications.sheets = { ...foundry.applications.sheets, ItemSheetV2: class {} };
    ({ activateItemCheck: activate } = await import("../../scripts/flow/item-activation.mjs"));
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("故障・破壊したアウトフィットを使う", () => {
    it.each([["isMalfunction", "故障"], ["isDestroyed", "破壊"]])("%s なら理由のダイアログを出して止める", async (flag, word) => {
        vi.stubGlobal("game", { system: { id: "tokyo-nova-axleration" }, messages: new Map(), actors: new Map() });
        const notice = vi.spyOn(Flow, "noticeBlocked").mockResolvedValue();
        const open = vi.spyOn(Flow, "open").mockResolvedValue(undefined);
        const item = { id: "w", type: "weapon", name: "ナイフ", system: { [flag]: true, actions: [] } };
        const actor = { id: "a", items: Object.assign([item], { get: () => item }), system: {}, type: "cast" };
        await activate(actor, item);
        expect(notice).toHaveBeenCalledWith(`「ナイフ」は${word}しているため使用できません。`);
        expect(open).not.toHaveBeenCalled();
    });
});
