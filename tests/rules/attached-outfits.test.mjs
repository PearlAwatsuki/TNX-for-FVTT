/**
 * @fileoverview 付属するアウトフィット(カフェバー「バーカウンターがオプションとして付属する」・阿修羅「準備した場合、自動的に
 * アームユニットを4つ準備したものとする」)のテスト。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import "../setup.mjs";
import { attachedCopySystem, attachedHostOf, followAttachedHosts, attachedSlotsUsed } from "../../scripts/rules/attached-outfits.mjs";
import { resolvePreparedOutfits } from "../../scripts/rules/option-hosts.mjs";
import { planInvalidOutfitPreparation } from "../../scripts/rules/outfit-preparation.mjs";
import { planOutfitFlagToggle } from "../../scripts/data/item/helpers.mjs";
import { autoImportAttachedOutfits } from "../../scripts/core/style-skill-acquisition.mjs";

const slot = (value, kind = "normal") => ({ kind, count: { mode: "value", value } });
const optionPart = (over = {}) => [{ kind: "option", requirement: "and", optional: false, slots: 1, hostMajor: "housing", hostMinor: "residence", ...over }];
const cafe = (over = {}) => ({ id: "cafe", type: "residence", name: "カフェバー", system: { majorCategory: "housing", minorCategory: "residence",
    isPrepared: true, isCarrying: true, slots: [slot(2)], part: [], identificationKey: "cafe_bar", ...over } });
const counter = { majorCategory: "housing", minorCategory: "housingOption", part: optionPart(), isPrepared: true, isCarrying: true, isOption: true };
const armUnit = { majorCategory: "cyberware", minorCategory: "artificialBody", part: [{ kind: "bodyPart", partKey: "shoulder", optional: true, slots: 1 }], isPrepared: true, isCarrying: true };

describe("取り込んだ写しの中身", () => {
    it("オプションは、付属先に準備した状態で置く。経験点はかからない", () => {
        const copy = attachedCopySystem(counter, cafe(), 1);
        expect(copy).toMatchObject({ isDerivedData: true, isPrepared: true, isCarrying: true, attachedTo: "cafe", parentItemId: "cafe", parentSlotKind: "normal" });
        expect(copy.part[0].slots).toBe(1);
        expect(counter.isDerivedData).toBeUndefined(); // もとのデータは変えない
    });
    it("スロットを使わずに準備しているもの(ネプチューンのヴァジュラ)は、使うスロットを 0 にする", () => {
        const vajra = { majorCategory: "weapon", minorCategory: "mounted", part: optionPart({ hostMajor: "vehicle", hostMinor: "", slots: 3 }) };
        expect(attachedCopySystem(vajra, { id: "ship", system: { slots: [slot(10)] } }, 0).part[0].slots).toBe(0);
    });
    it("住宅アクセサリはスロットを使わないので、部位の行はそのまま。スロットの無い住宅施設(ボートハウス)にも置ける", () => {
        const life = { ...counter, minorCategory: "housingAccessory" };
        const copy = attachedCopySystem(life, cafe({ slots: [{ kind: "normal", count: { mode: "none", value: 0 } }] }), 0);
        expect(copy.part).toEqual(life.part);
        expect(copy.parentSlotKind).toBe("outfitName");
    });
    it("体に準備するもの(阿修羅のアームユニット)は、装備先を持たない", () => {
        const copy = attachedCopySystem(armUnit, { id: "ashura", system: {} }, 0);
        expect(copy).toMatchObject({ isDerivedData: true, attachedTo: "ashura" });
        expect(copy.parentItemId).toBeUndefined();
    });
});

describe("携帯・準備は、付属先に合わせる", () => {
    const setup = (hostSystem = {}, over = {}) => {
        const host = { id: "ashura", type: "cyborg", name: "阿修羅", system: { majorCategory: "cyberware", minorCategory: "fullCyborg", isPrepared: true, isCarrying: true, part: [], ...hostSystem } };
        const arm = { id: "arm", type: "general", name: "アームユニット", system: { ...armUnit, attachedTo: "ashura", ...over } };
        return { host, arm, items: [host, arm] };
    };
    it("付属先を準備していなければ、付属するものも準備していない。準備し直せば戻る", () => {
        const { host, arm, items } = setup({ isPrepared: false });
        followAttachedHosts(items);
        expect(arm.system.isPrepared).toBe(false);
        expect(arm.system.isCarrying).toBe(true);
        host.system.isPrepared = true;
        followAttachedHosts(items);
        expect(arm.system.isPrepared).toBe(true);
    });
    it("付属先が無くなったもの・オプションを別のアウトフィットに装備し直したものは、ふつうのアウトフィットに戻る", () => {
        const { arm, items } = setup({ isPrepared: false });
        expect(attachedHostOf(arm, items.slice(1))).toBeNull();
        const moved = { id: "c", system: { ...counter, isOption: true, attachedTo: "cafe", parentItemId: "house" } };
        expect(attachedHostOf(moved, [cafe(), moved])).toBeNull();
        expect(attachedHostOf({ id: "c", system: { ...moved.system, parentItemId: "cafe" } }, [cafe(), moved])?.name).toBe("カフェバー");
    });
    it("付属先がオプションなら、その装備先までたどって準備しているかを見る", () => {
        const { host, arm } = setup({ isOption: true, parentItemId: "x" });
        const x = { id: "x", system: { isPrepared: false } };
        expect(resolvePreparedOutfits([x, host, arm]).get("arm")).toBe(false);
        x.system.isPrepared = true;
        expect(resolvePreparedOutfits([x, host, arm]).get("arm")).toBe(true);
    });
    it("準備の条件の見直しは、付属するものの準備を外さない(付属先が準備を外したとき、保存してある準備を書き換えない)", () => {
        const { host, arm, items } = setup({ isPrepared: false });
        arm._source = { system: { isPrepared: true } };
        host._source = { system: { isPrepared: false } };
        followAttachedHosts(items);
        expect(planInvalidOutfitPreparation({ items, system: { partSlots: [] } })).toEqual([]);
    });
    it("携帯・準備のボタンを押したら、切り替えずに理由を知らせる", () => {
        const { host, arm } = setup();
        for (const flag of ["isPrepared", "isCarrying"]) {
            const plan = planOutfitFlagToggle(arm, flag, { attachedHost: host });
            expect(plan.update).toEqual({});
            expect(plan.blocked.message).toContain("「阿修羅」に付属している");
        }
    });
    it("付属先の準備を外しても、付属するオプションの保存してある準備は変えない(付属先に合わせて決まる)", () => {
        const bar = { id: "bar", system: { ...counter, isOption: true, attachedTo: "cafe", parentItemId: "cafe" } };
        const own = { id: "own", system: { ...counter, isOption: true, parentItemId: "cafe" } };
        expect(planOutfitFlagToggle(cafe(), "isPrepared", { siblings: [bar, own] }).unprepareOptionIds).toEqual(["own"]);
    });
});

describe("付属するものが使うスロット(「ス：2（1）」)", () => {
    it("登録した「使うスロット」の合計", () => {
        expect(attachedSlotsUsed({ attachedOutfits: [{ slots: 1 }, { slots: 0 }, { slots: 1 }] })).toBe(2);
        expect(attachedSlotsUsed({})).toBe(0);
    });
});

describe("取り込み", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("登録した数だけ写しを作る。見つからないものは飛ばし、付属するものに付属するものは取り込まない", async () => {
        const source = { toObject: () => ({ _id: "src", name: "アームユニット", type: "general", system: structuredClone(armUnit) }) };
        vi.stubGlobal("fromUuid", async uuid => (uuid === "arm" ? source : null));
        const actor = { createEmbeddedDocuments: vi.fn(async () => []) };
        const host = { id: "ashura", system: { attachedOutfits: [{ uuid: "arm", slots: 0 }, { uuid: "gone", slots: 0 }, { uuid: "arm", slots: 0 }] } };
        await autoImportAttachedOutfits(actor, host);
        const [type, data] = actor.createEmbeddedDocuments.mock.calls[0];
        expect(type).toBe("Item");
        expect(data).toHaveLength(2);
        expect(data[0]).toMatchObject({ name: "アームユニット", system: { attachedTo: "ashura", isDerivedData: true } });
        expect(data[0]._id).toBeUndefined();
        await autoImportAttachedOutfits(actor, { ...host, system: { ...host.system, attachedTo: "other" } });
        expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(1);
    });
});
