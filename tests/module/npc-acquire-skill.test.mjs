import { describe, it, expect, vi } from "vitest";
import "../setup.mjs";
import { ArithmeticRoll } from "../helpers/arithmetic-roll.mjs";

// NPC取得の取得先は技能から導く。
// 行動は NPC取得タイプで使う側が選び、技能・組み合わせの取得先だけ技能から導く
const { npcAcquireProviders, isExtraOutfit, migrateAcquireCount } = await import("../../scripts/rules/npc-acquisition.mjs");
const { resolveUsageSettings } = await import("../../scripts/rules/usage-skill-sync.mjs");
const { deriveUsageParameters } = await import("../../scripts/rules/usage-parameters.mjs");
const { hiddenStyleSkillFields } = await import("../../scripts/rules/skill-hidden-fields.mjs");
const { enumerateRequestComboCandidates } = await import("../../scripts/flow/usage-check-context.mjs");
const { npcAcquireUsageDefaults, executionFormOf } = await import("../../scripts/rules/usage-types.mjs");

const all = { spade: true, club: true, heart: true, diamond: true };
const acquirer = (id, npcAcquisition, extra = {}) => ({ id, name: `取得${id}`, type: "styleSkill", system: {
    identificationKey: `acq_${id}`, unique: "troopAcquire", suits: all, level: 3, npcAcquisition, ...extra } });
const troopRef = { uuid: "Actor.t1", name: "カブトのトループ" };
const base = { id: "base", name: "社会：企業", type: "generalSkill", system: { identificationKey: "society_company", suits: all } };
const combo = (refs, extra = {}) => ({ _id: "u1", settingsVersion: 1, type: "npcAcquire", executionForm: "check",
    baseSkillRef: { itemId: "base" }, skillRefs: refs.map(itemId => ({ itemId })), ...extra });
const getter = items => id => items.find(i => i.id === id) ?? null;
const errors = res => res.diagnostics.filter(d => d.error).map(d => d.code);

describe("npcAcquireProviders()・isExtraOutfit()", () => {
    it("参加技能のうちトループ取得技能を返す", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 });
        const b = acquirer("b", { mode: "enigma", actorRef: troopRef, count: 1 });
        expect(npcAcquireProviders([base, a])).toEqual([a]);
        expect(npcAcquireProviders([base])).toEqual([]);
        expect(npcAcquireProviders([a, b])).toEqual([a, b]);
        expect(npcAcquireProviders([{ ...a, system: { ...a.system, unique: "none" } }])).toEqual([]);
    });
    it("小分類「エキストラ」のアウトフィットだけを真にする", () => {
        expect(isExtraOutfit({ type: "general", system: { minorCategory: "extra" } })).toBe(true);
        expect(isExtraOutfit({ type: "general", system: { minorCategory: "service" } })).toBe(false);
        expect(isExtraOutfit({ type: "weapon", system: { minorCategory: "extra" } })).toBe(false);
    });
});

describe("NPC取得タイプの作成時の既定値", () => {
    it("アウトフィットはエキストラ(宣言)、技能・組み合わせは判定", () => {
        expect(npcAcquireUsageDefaults("general")).toEqual({ acquireMode: "extra", executionForm: "declaration" });
        expect(npcAcquireUsageDefaults("styleSkill")).toEqual({ executionForm: "check" });
        expect(npcAcquireUsageDefaults("cast")).toEqual({ executionForm: "check" });
        expect(executionFormOf({ type: "npcAcquire", ...npcAcquireUsageDefaults("general") })).toBe("declaration");
    });
});

describe("NPC取得タイプの用途に、参加したトループ取得技能の取得先を導く", () => {
    it("組み合わせ(親がベース技能)でも、技能の取得類型・取得するアクター・取得技能を実効値にする", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 });
        const res = resolveUsageSettings(combo(["a"]), base, getter([a]));
        expect(res.effective).toMatchObject({ type: "npcAcquire", executionForm: "check", acquireMode: "troop",
            acquireActorRef: troopRef, acquireItemRefs: [], acquireCount: 1, acquireSourceId: "a" });
        expect(errors(res)).toEqual([]);
    });
    it("分身は取得するアクターを持たず、召喚数を持つ", () => {
        const a = acquirer("a", { mode: "bunshin", actorRef: { uuid: "", name: "" }, count: 3 });
        const eff = resolveUsageSettings({ ...combo([]), baseSkillRef: { itemId: "a" } }, a, getter([a])).effective;
        expect(eff).toMatchObject({ acquireMode: "bunshin", acquireCount: 3, acquireSourceId: "a" });
    });
    it("召喚数は式でも書ける(〈分身〉「［レベル］体」)。持ち主の値で計算し、1体より少なくはならない", () => {
        vi.stubGlobal("Roll", ArithmeticRoll);
        const count = (value, level = 3) => {
            const a = acquirer("a", { mode: "bunshin", actorRef: { uuid: "", name: "" }, count: value }, { level, levelTotal: level });
            a.actor = { system: {}, items: [a] };
            return resolveUsageSettings({ ...combo([]), baseSkillRef: { itemId: "a" } }, a, getter([a])).effective.acquireCount;
        };
        expect(count("@skill.acq_a.level")).toBe(3);
        expect(count("2")).toBe(2);
        expect(count("@skill.acq_a.level", 0)).toBe(1);
        expect(count("")).toBe(1);
        vi.unstubAllGlobals();
    });
    it("数で保存されている召喚数は、文字に直して読む", () => {
        const source = { npcAcquisition: { mode: "bunshin", count: 2 } };
        migrateAcquireCount(source);
        expect(source.npcAcquisition.count).toBe("2");
        expect(migrateAcquireCount({})).toBeUndefined();
    });
    it("アクターの組み合わせ(親がアクター)でも導く", () => {
        const a = acquirer("a", { mode: "enigma", actorRef: troopRef, count: 1 });
        const actor = { id: "actor", type: "cast" };
        const eff = resolveUsageSettings(combo(["a"]), actor, getter([base, a])).effective;
        expect(eff).toMatchObject({ acquireMode: "enigma", acquireSourceId: "a" });
    });
    it("取得技能が無い・2つ以上なら、取得先が決まらない設定の誤りにする", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 });
        const b = acquirer("b", { mode: "troop", actorRef: troopRef, count: 1 });
        const none = resolveUsageSettings(combo([]), base, getter([]));
        const two = resolveUsageSettings(combo(["a", "b"]), base, getter([a, b]));
        expect(errors(none)).toEqual(["npc-acquire-source"]);
        expect(errors(two)).toEqual(["npc-acquire-source"]);
        expect(none.effective.acquireSourceId).toBeUndefined();
    });
    it("行動は参加技能から導かない: 判定・宣言の用途はトループ取得技能が参加しても NPC取得にならない", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 });
        for (const type of ["check", "declaration"]) {
            const eff = resolveUsageSettings(combo(["a"], { type }), base, getter([a])).effective;
            expect(eff.type).toBe(type);
            expect(eff.acquireSourceId).toBeUndefined();
        }
    });
    it("アウトフィットの NPC取得は用途の取得先のまま(技能から導かない)", () => {
        const outfit = { id: "o", type: "general", system: { minorCategory: "extra" } };
        const usage = { _id: "u", settingsVersion: 1, type: "npcAcquire", executionForm: "declaration",
            acquireMode: "extra", acquireItemRefs: [], skillRefs: [] };
        const res = resolveUsageSettings(usage, outfit, () => null);
        expect(res.effective).toMatchObject({ acquireMode: "extra", executionForm: "declaration" });
        expect(res.effective.acquireSourceId).toBeUndefined();
        expect(errors(res)).toEqual([]);
    });
    it("NPC取得タイプは目標値を導かない(モードで決まる)", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 }, { targetValue: "number", targetValueNumber: 12 });
        expect(deriveUsageParameters(combo(["a"]), { skills: [base, a] }).targetValue).toBeNull();
    });
    it("判定要求への応答候補に出さない(判定タイプではない)", () => {
        const a = acquirer("a", { mode: "troop", actorRef: troopRef, count: 1 });
        const holder = { id: "h", type: "generalSkill", system: { identificationKey: "holder", suits: all,
            actions: [combo(["a"])] } };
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
