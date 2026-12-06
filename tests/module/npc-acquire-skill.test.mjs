import { describe, it, expect } from "vitest";
import "../setup.mjs";

// NPC取得の取得先を技能へ(2026-12-06・4-1。ユーザー裁定「Aで良い」)
const { npcAcquireProvider } = await import("../../scripts/rules/npc-acquisition.mjs");
const { resolveUsageSettings } = await import("../../scripts/rules/usage-skill-sync.mjs");
const { deriveUsageParameters } = await import("../../scripts/rules/usage-parameters.mjs");
const { hiddenStyleSkillFields } = await import("../../scripts/rules/skill-hidden-fields.mjs");
const { enumerateRequestComboCandidates } = await import("../../scripts/flow/usage-check-context.mjs");

const all = { spade: true, club: true, heart: true, diamond: true };
const acquirer = (id, npcAcquisition, extra = {}) => ({ id, name: `取得${id}`, type: "styleSkill", system: {
    identificationKey: `acq_${id}`, unique: "troopAcquire", suits: all, level: 3, npcAcquisition, ...extra } });
const troopRef = { uuid: "Actor.t1", name: "カブトのトループ" };
const base = { id: "base", name: "社会：企業", type: "generalSkill", system: { identificationKey: "society_company", suits: all } };
const combo = (refs, extra = {}) => ({ _id: "u1", settingsVersion: 1, type: "check",
    baseSkillRef: { itemId: "base" }, skillRefs: refs.map(itemId => ({ itemId })), ...extra });
const getter = items => id => items.find(i => i.id === id) ?? null;

describe("npcAcquireProvider()", () => {
    it("トループ取得技能がちょうど1つのときだけ返す", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 });
        const b = acquirer("b", { mode: "enigma", actorRef: troopRef, count: 1 });
        expect(npcAcquireProvider([base, a])).toBe(a);
        expect(npcAcquireProvider([base])).toBeNull();
        expect(npcAcquireProvider([a, b])).toBeNull();
        expect(npcAcquireProvider([{ ...a, system: { ...a.system, unique: "none" } }])).toBeNull();
    });
});

describe("参加したトループ取得技能から NPC取得を導く", () => {
    it("組み合わせ(親がベース技能)でも、技能の取得類型・取得するアクター・取得技能を実効値にする", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 });
        const eff = resolveUsageSettings(combo(["a"]), base, getter([a])).effective;
        expect(eff).toMatchObject({ npcAcquire: true, acquireMode: "troop", acquireActorRef: troopRef,
            acquireItemRefs: [], acquireCount: 1, acquireSourceId: "a" });
    });
    it("分身は取得するアクターを持たず、召喚数を持つ", () => {
        const a = acquirer("a", { mode: "bunshin", actorRef: { uuid: "", name: "" }, count: 3 });
        const eff = resolveUsageSettings({ ...combo([]), baseSkillRef: { itemId: "a" } }, a, getter([a])).effective;
        expect(eff).toMatchObject({ npcAcquire: true, acquireMode: "bunshin", acquireCount: 3, acquireSourceId: "a" });
    });
    it("技能の用途(親が取得技能そのもの)でも導く", () => {
        const a = acquirer("a", { mode: "enigma", actorRef: troopRef, count: 1 });
        const eff = resolveUsageSettings({ _id: "u", settingsVersion: 1, type: "declaration", skillRefs: [] }, a, () => null).effective;
        expect(eff).toMatchObject({ npcAcquire: true, acquireMode: "enigma", acquireSourceId: "a" });
    });
    it("取得技能が2つ以上・判定と宣言以外のタイプ・固定値判定では導かない", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 });
        const b = acquirer("b", { mode: "troop", actorRef: troopRef, count: 1 });
        expect(resolveUsageSettings(combo(["a", "b"]), base, getter([a, b])).effective.npcAcquire).not.toBe(true);
        expect(resolveUsageSettings(combo(["a"], { type: "reaction" }), base, getter([a])).effective.npcAcquire).not.toBe(true);
        expect(resolveUsageSettings(combo(["a"], { fixedResult: 12 }), base, getter([a])).effective.npcAcquire).not.toBe(true);
    });
    it("技能から NPC取得になる用途は、目標値を導かない(モードで決まる)", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 }, { targetValue: "number", targetValueNumber: 12 });
        expect(deriveUsageParameters(combo(["a"]), { skills: [base, a] }).targetValue).toBeNull();
    });
    it("判定要求への応答候補に出さない(要求カードに結果を返せない)", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 });
        const holder = { id: "h", type: "generalSkill", system: { identificationKey: "holder", suits: all,
            actions: [{ ...combo(["a"]), baseSkillRef: { itemId: "base" } }] } };
        const map = new Map([base, a, holder].map(i => [i.id, i]));
        const actor = { items: { get: id => map.get(id), has: id => map.has(id), [Symbol.iterator]: () => map.values() } };
        expect(enumerateRequestComboCandidates(actor, "society_company", { excludeItemId: "base" })).toEqual([]);
    });
});

describe("技能シートの NPC取得の欄(非表示になる項目を戻す)", () => {
    const paths = system => hiddenStyleSkillFields(system).map(f => f.path);
    it("トループ取得技能でなければ NPC取得をまとめて戻す", () => {
        expect(paths({ unique: "none", npcAcquisition: { mode: "troop" } })).toContain("npcAcquisition");
        expect(paths({ unique: "troopAcquire", npcAcquisition: { mode: "troop" } })).not.toContain("npcAcquisition");
    });
    it("分身では取得するアクター、それ以外では召喚数を戻す", () => {
        expect(paths({ unique: "troopAcquire", npcAcquisition: { mode: "bunshin" } })).toEqual(expect.arrayContaining(["npcAcquisition.actorRef"]));
        expect(paths({ unique: "troopAcquire", npcAcquisition: { mode: "bunshin" } })).not.toContain("npcAcquisition.count");
        expect(paths({ unique: "troopAcquire", npcAcquisition: { mode: "enigma" } })).toContain("npcAcquisition.count");
    });
});
