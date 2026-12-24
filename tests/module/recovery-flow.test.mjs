import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from "vitest";

const targets = { list: null };
vi.mock("../../scripts/flow/target-resolution.mjs", async (original) => ({
    ...(await original()),
    currentTargetActors: () => targets.list ?? [],
    resolveTargetedOrSelf: (actor) => (targets.list?.length ? targets.list[0] : actor),
}));
vi.mock("../../scripts/flow/usage-effects.mjs", async (original) => ({
    ...(await original()),
    prepareUsageEffectPayload: async (_actor, _item, usage, { targetOverride } = {}) =>
        (usage.effects?.length ? { effects: usage.effects, targets: targetOverride } : null),
}));

const ID = "tokyo-nova-axleration";
let recovery, treatment, Socket;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    recovery = await import("../../scripts/flow/recovery-flow.mjs");
    treatment = await import("../../scripts/flow/treatment-flow.mjs");
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
});

const collection = (list) => Object.assign([...list], { get: id => list.find(e => e.id === id) });
const condition = (id, kind) => ({ id, name: kind, statuses: new Set([kind]), changes: [], flags: { [ID]: { conditions: { [kind]: {} } } } });
const outfit = (id, name, flags = {}) => ({ id, name, type: "weapon", system: { majorCategory: "weapon", minorCategory: "melee", ...flags }, update: vi.fn() });
function character(name, { effects = [], items = [], isOwner = true } = {}) {
    return { id: name, uuid: `Actor.${name}`, name, isOwner, type: "cast", system: {}, effects: collection(effects), items: collection(items),
        deleteEmbeddedDocuments: vi.fn(), createEmbeddedDocuments: vi.fn() };
}
const known = (...actors) => vi.stubGlobal("fromUuid", async uuid => actors.find(a => a.uuid === uuid) ?? null);

beforeEach(() => { targets.list = null; });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("回復できるアウトフィット", () => {
    it("［故障］と［破壊］を、アウトフィットごと・状態ごとに1行ずつ並べる", () => {
        const both = outfit("a", "両方", { isMalfunction: true, isDestroyed: true });
        const broken = outfit("b", "故障だけ", { isMalfunction: true });
        const patient = character("P", { items: [both, broken, outfit("c", "無事"), { id: "s", name: "技能", type: "styleSkill", system: { isMalfunction: true } }] });
        expect(recovery.listRecoverableOutfits(patient).map(r => [r.item.name, r.status])).toEqual([
            ["両方", "isMalfunction"], ["両方", "isDestroyed"], ["故障だけ", "isMalfunction"]]);
    });
});

describe("判定に成功した回復", () => {
    it("選んだ全員の状態を消し、［故障］［破壊］のフラグを切る。失敗では何もしない", async () => {
        const tap = outfit("t", "タップ", { isMalfunction: true });
        const car = outfit("v", "車", { isDestroyed: true });
        const a = character("A", { effects: [condition("e1", "confusion")], items: [tap] });
        const b = character("B", { effects: [condition("e2", "panic")], items: [car] });
        known(a, b);
        const context = { actorUuid: a.uuid, patients: [
            { patientUuid: a.uuid, removeIds: ["e1"], outfits: [{ id: "t", status: "isMalfunction" }], conditionLabel: "「狼狽」・「タップ」の［故障］", effectLabel: "" },
            { patientUuid: b.uuid, removeIds: ["e2"], outfits: [{ id: "v", status: "isDestroyed" }], conditionLabel: "「恐慌」・「車」の［破壊］", effectLabel: "" },
        ] };
        await recovery.resolveRecoveryFromCheck(context, { success: false });
        expect(a.deleteEmbeddedDocuments).not.toHaveBeenCalled();
        expect(tap.update).not.toHaveBeenCalled();

        await recovery.resolveRecoveryFromCheck(context, { success: true });
        expect(a.deleteEmbeddedDocuments).toHaveBeenCalledWith("ActiveEffect", ["e1"]);
        expect(b.deleteEmbeddedDocuments).toHaveBeenCalledWith("ActiveEffect", ["e2"]);
        expect(tap.update).toHaveBeenCalledWith({ "system.isMalfunction": false });
        expect(car.update).toHaveBeenCalledWith({ "system.isDestroyed": false });
    });

    it("前の形（対象がひとり）の引き継ぎも、そのまま読む", async () => {
        const a = character("A", { effects: [condition("e1", "confusion")] });
        known(a);
        await recovery.resolveRecoveryFromCheck({ patientUuid: a.uuid, removeIds: ["e1"], label: "「狼狽」" }, { success: true });
        expect(a.deleteEmbeddedDocuments).toHaveBeenCalledWith("ActiveEffect", ["e1"]);
    });

    it("持ち主でない相手は、アウトフィットのぶんも RL に頼む", async () => {
        const a = character("A", { effects: [condition("e1", "confusion")], items: [outfit("t", "タップ", { isMalfunction: true })], isOwner: false });
        known(a);
        vi.stubGlobal("game", { ...globalThis.game, users: { activeGM: { id: "gm" } }, messages: new Map() });
        const emit = vi.spyOn(Socket, "emitTreatmentApply").mockImplementation(() => {});
        await recovery.resolveRecoveryFromCheck({ actorUuid: "Actor.X", patients: [
            { patientUuid: a.uuid, removeIds: ["e1"], outfits: [{ id: "t", status: "isMalfunction" }], conditionLabel: "x", effectLabel: "" }] }, { success: true });
        expect(emit).toHaveBeenCalledWith({ patientUuid: a.uuid, removeIds: ["e1"], outfits: [{ id: "t", status: "isMalfunction" }], actorUuid: "Actor.X" });
    });
});

describe("目標値の式に渡す値", () => {
    it("選んだ状態の強度とダメージの値の最大に、バッドステータスの種類ごとの強度を添える", () => {
        const wound = condition("w", "phys-10");
        const poison = condition("p", "poison"); poison.flags[ID].conditions.poison = { magnitude: 5 };
        const jam = condition("j", "interference"); jam.flags[ID].conditions.interference = { magnitude: 15 };
        const doped = condition("d", "doped-major");
        const values = (...picked) => recovery.recoveryFormulaValues([{ patient: character("P", { effects: picked }), effects: picked }]);
        expect(values(poison)).toMatchObject({ magnitude: 5, woundValue: 0, poison: { magnitude: 5 }, interference: { magnitude: 0 } });
        expect(values(jam)).toMatchObject({ magnitude: 15, poison: { magnitude: 0 }, interference: { magnitude: 15 } });
        // 酩酊の強度は固定なので、種類で見ないと 5 と読まれる
        expect(values(doped)).toMatchObject({ magnitude: 5, poison: { magnitude: 0 }, interference: { magnitude: 0 } });
        expect(values(wound)).toMatchObject({ woundValue: 10, poison: { magnitude: 0 } });
    });
});

describe("RL が代わりに行う回復", () => {
    it("状態を消し、［故障］［破壊］のフラグを切る。状態が無くアウトフィットだけでも働く", async () => {
        const tap = outfit("t", "タップ", { isMalfunction: true });
        const a = character("A", { effects: [condition("e1", "confusion")], items: [tap] });
        known(a);
        await treatment.applyTreatmentDelegated({ patientUuid: a.uuid, removeIds: [], outfits: [{ id: "t", status: "isMalfunction" }] });
        expect(tap.update).toHaveBeenCalledWith({ "system.isMalfunction": false });
        expect(a.deleteEmbeddedDocuments).not.toHaveBeenCalled();
    });
    it("［故障］［破壊］のほかの欄は書き換えない", async () => {
        const tap = outfit("t", "タップ", { isMalfunction: true });
        const a = character("A", { items: [tap] });
        known(a);
        await treatment.applyTreatmentDelegated({ patientUuid: a.uuid, removeIds: [], outfits: [{ id: "t", status: "isPrepared" }] });
        expect(tap.update).not.toHaveBeenCalled();
    });
});

describe("宣言の治療", () => {
    const usage = (extra = {}) => ({ _id: "u", type: "treatment", executionForm: "declaration", consumeTargets: [], effects: [], ...extra });
    function item(actor) { return { id: "i", name: "薬", type: "general", actor, system: {}, postDescriptionCard: vi.fn() }; }
    function dialog(pick) {
        const wait = vi.fn(async (config) => { wait.content = config.content; wait.title = config.window.title; return pick; });
        foundry.applications.api.DialogV2 = { wait };
        return wait;
    }
    beforeEach(() => {
        vi.stubGlobal("ui", { notifications: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } });
        vi.stubGlobal("game", { ...globalThis.game, user: { id: "u", targets: new Set() }, users: { activeGM: { id: "gm" } }, messages: new Map(), journal: new Map(), settings: { get: () => ({}) } });
    });

    it("対象にしている全員の状態を並べ、選んだものをまとめて回復する", async () => {
        const me = character("使う人");
        const a = character("甲", { effects: [condition("e1", "fear")] });
        const b = character("乙", { effects: [condition("e2", "fear")] });
        targets.list = [a, b];
        const wait = dialog({ picks: [{ patient: 0, effects: ["e1"], outfits: [] }, { patient: 1, effects: ["e2"], outfits: [] }] });
        const it = item(me);
        await recovery.useRecovery(it, usage());
        expect(wait.content).toContain("甲");
        expect(wait.content).toContain("乙");
        expect(a.deleteEmbeddedDocuments).toHaveBeenCalledWith("ActiveEffect", ["e1"]);
        expect(b.deleteEmbeddedDocuments).toHaveBeenCalledWith("ActiveEffect", ["e2"]);
        const { outcome } = it.postDescriptionCard.mock.calls[0][0];
        expect(outcome.text).toContain("甲の");
        expect(outcome.text).toContain("乙の");
    });

    it("ふつうは回復しない状態には、いつまで回復しないかを添える。選ぶことはできる(ブラックプレート「スタイル技能で解除できるまで」)", async () => {
        const kept = condition("e1", "pressure"); kept.flags[ID].conditions.pressure = { durationNote: "効果の終了まで" };
        const me = character("使う人", { effects: [kept, condition("e2", "panic")] });
        const wait = dialog({ picks: [{ patient: 0, effects: ["e1"], outfits: [] }] });
        await recovery.useRecovery(item(me), usage());
        expect(wait.content.match(/この効果が終わるまで回復しない/g)).toHaveLength(1);
        expect(wait.content).toMatch(/重圧[^<]*（この効果が終わるまで回復しない）/);
        expect(me.deleteEmbeddedDocuments).toHaveBeenCalledWith("ActiveEffect", ["e1"]);
    });

    it("［故障］しているアウトフィットも選択に並び、選ぶと［故障］が消える", async () => {
        const tap = outfit("t", "タップ", { isMalfunction: true });
        const me = character("使う人", { items: [tap] });
        const wait = dialog({ picks: [{ patient: 0, effects: [], outfits: ["t:isMalfunction"] }] });
        const it = item(me);
        await recovery.useRecovery(it, usage());
        expect(wait.content).toContain("タップ");
        expect(wait.content).toContain("［故障］");
        expect(tap.update).toHaveBeenCalledWith({ "system.isMalfunction": false });
        expect(it.postDescriptionCard.mock.calls[0][0].outcome.text).toContain("「タップ」の［故障］");
    });

    it("「適用される効果」を持つ用途は、カードに効果を載せる", async () => {
        const me = character("使う人", { effects: [condition("e1", "faint")] });
        dialog({ picks: [{ patient: 0, effects: ["e1"], outfits: [] }] });
        const it = item(me);
        await recovery.useRecovery(it, usage({ effects: [{ itemId: "", effectId: "x" }] }));
        expect(it.postDescriptionCard.mock.calls[0][0].usageEffects).toEqual({
            effects: [{ itemId: "", effectId: "x" }], targets: [{ uuid: me.uuid, name: "使う人" }] });
    });

    it("神業で［仮死］［昏睡］を治しても「行動不可」は付かない。神業でなければ付く", async () => {
        for (const [type, rests] of [["miracle", 0], ["general", 1]]) {
            const me = character("使う人", { effects: [condition("e1", "coma")] });
            dialog({ picks: [{ patient: 0, effects: ["e1"], outfits: [] }] });
            const it = { ...item(me), type };
            await recovery.useRecovery(it, usage()).catch(() => {}); // 神業のカードの投稿はここでは見ない
            expect(me.deleteEmbeddedDocuments).toHaveBeenCalledWith("ActiveEffect", ["e1"]);
            expect(me.createEmbeddedDocuments.mock.calls.length).toBe(rests);
        }
    });

    it("誰にも回復できるものが無ければ、知らせて終わる", async () => {
        const wait = dialog(null);
        const it = item(character("使う人"));
        await recovery.useRecovery(it, usage());
        expect(wait).not.toHaveBeenCalled();
        expect(ui.notifications.warn).toHaveBeenCalled();
        expect(it.postDescriptionCard).not.toHaveBeenCalled();
    });
});
