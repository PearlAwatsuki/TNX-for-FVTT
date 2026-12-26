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

describe("アウトフィットの効果の「この条件のとき使えない」", () => {
    const setup = (wet) => {
        vi.stubGlobal("game", { system: { id: "tokyo-nova-axleration" }, messages: new Map(), actors: new Map() });
        const notice = vi.spyOn(Flow, "noticeBlocked").mockResolvedValue();
        // 妖精の手袋「ウェットのみ使用可能」＝ウェットでないとき使えない
        const effect = { name: "妖精の手袋（ウェットのみ）", disabled: false, flags: { "tokyo-nova-axleration": { unusableWhen: "self.wet==0" } } };
        const item = { id: "g", type: "general", name: "妖精の手袋", effects: [effect], system: { identificationKey: "fairy_gloves", actions: [] } };
        const actor = { id: "a", type: "cast", items: Object.assign([item], { get: () => item }), effects: [],
            system: { isWet: wet }, getFlag: () => undefined };
        item.actor = actor;
        return { notice, item, actor };
    };

    it("当てはまる間は、理由のダイアログを出して止める（黙って止めない）", async () => {
        const { notice, item, actor } = setup(false);
        const result = await activate(actor, item);
        expect(notice).toHaveBeenCalledWith("「妖精の手袋（ウェットのみ）」により、このアイテムは使用できません。");
        expect(result).toBe(false);
    });
});

describe("深化しているときだけ使える用途", () => {
    const setup = (actions) => {
        vi.stubGlobal("game", { system: { id: "tokyo-nova-axleration" }, messages: new Map(), actors: new Map() });
        const notice = vi.spyOn(Flow, "noticeBlocked").mockResolvedValue();
        const item = { id: "s", type: "weapon", name: "死蜂", effects: [], system: { isShiki: true, actions }, postDescriptionCard: vi.fn() };
        const actor = { id: "a", type: "cast", items: Object.assign([item], { get: () => item }), effects: [], system: {}, getFlag: () => undefined };
        item.actor = actor;
        return { notice, item, actor };
    };
    const deep = { _id: "u", name: "重圧", type: "declaration", deepeningOnly: true };
    const reason = "「死蜂」は深化していないため、この用途は使用できません。";

    it("その用途しか無ければ、解説のカードを出さずに、理由のダイアログを出して止める", async () => {
        const { notice, item, actor } = setup([deep]);
        expect(await activate(actor, item)).toBe(false);
        expect(notice).toHaveBeenCalledWith(reason);
        expect(item.postDescriptionCard).not.toHaveBeenCalled();
    });
    it("用途を指定して使っても、同じダイアログで止める", async () => {
        const { notice, item, actor } = setup([deep, { _id: "v", name: "ふつうの用途", type: "declaration" }]);
        expect(await activate(actor, item, { usageId: "u" })).toBe(false);
        expect(notice).toHaveBeenCalledWith(reason);
    });
    it("用途が1つも無いアイテムは、これまでどおり解説のカードを出す", async () => {
        const { notice, item, actor } = setup([]);
        await activate(actor, item);
        expect(notice).not.toHaveBeenCalled();
        expect(item.postDescriptionCard).toHaveBeenCalled();
    });
});
