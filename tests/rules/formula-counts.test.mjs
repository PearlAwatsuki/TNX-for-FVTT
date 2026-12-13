import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 数を数える・値を読む式の参照(2026-12-13 計画 タスク31)
const { buildFormulaData } = await import("../../scripts/rules/tnx-formula.mjs");
const { woundFormulaData } = await import("../../scripts/rules/formula-counts.mjs");

const SYS = "tokyo-nova-axleration";
const outfit = (key, extra = {}) => ({ type: "general", system: { identificationKey: key, isPrepared: true, majorCategory: "cyberware", minorCategory: "cosmetic", ...extra } });
const actorWith = (items, system = {}, effects = []) => ({ getRollData: () => ({ system }), system, items, effects });
const wound = (category, value, scene = null) => ({ statuses: [], flags: { [SYS]: { conditionKind: `${{ physical: "phys", mental: "ment", social: "soc" }[category]}-${Math.min(value, 21)}`, woundValue: value, woundCategory: category, receivedScene: scene } } });

describe("@prepared.key.<識別キー>", () => {
    it("準備している同じ識別キーのアウトフィットの数。準備していない・［破壊］されたアウトフィットは数えない", () => {
        const two = buildFormulaData(actorWith([outfit("renkei"), outfit("renkei"), outfit("renkei", { isPrepared: false })]));
        expect(two.prepared.key.renkei).toBe(2);
        const one = buildFormulaData(actorWith([outfit("renkei"), outfit("renkei", { isDestroyed: true })]));
        expect(one.prepared.key.renkei).toBe(1);
    });
    it("無い識別キーは0", () => {
        expect(buildFormulaData(actorWith([])).prepared.key.renkei).toBe(0);
        expect("renkei" in buildFormulaData(actorWith([])).prepared.key).toBe(true);
    });
});

describe("@prepared.category.<分類>", () => {
    it("小分類と大分類ごとの準備しているアウトフィットの数", () => {
        const d = buildFormulaData(actorWith([outfit("a"), outfit("b"), outfit("c", { majorCategory: "armor", minorCategory: "fashion" })]));
        expect(d.prepared.category.cosmetic).toBe(2);
        expect(d.prepared.category.fashion).toBe(1);
        expect(d.prepared.category.armor).toBe(1);
        expect(d.prepared.category.bodyArmor).toBe(0);
    });
});

describe("@part.<部位キー>", () => {
    it("部位の数(実効)。無い部位は0", () => {
        const d = buildFormulaData(actorWith([], { partSlotsEffective: [{ key: "one-arm", count: 2 }, { key: "two-arms", count: 1, occupiesOther: true }] }));
        expect(d.part["one-arm"]).toBe(2);
        expect(d.part.leg).toBe(0);
        const more = buildFormulaData(actorWith([], { partSlotsEffective: [{ key: "one-arm", count: 4 }] }));
        expect(more.part["one-arm"]).toBe(4);
    });
});

describe("@styleSkills.<スタイル識別キー>", () => {
    it("そのスタイルのスタイル技能の数", () => {
        const skill = (style) => ({ type: "styleSkill", system: { identificationKey: `s_${style}_${Math.random()}`, style } });
        const d = buildFormulaData(actorWith([skill("fate"), skill("fate"), skill("kabuki")]));
        expect(d.styleSkills.fate).toBe(2);
        expect(d.styleSkills.kabuki).toBe(1);
        expect(d.styleSkills.tatara).toBe(0);
    });
});

describe("@wound.<系統>.max", () => {
    it("受けているもっとも高いダメージ。系統ごと", () => {
        const w = woundFormulaData([wound("physical", 6), wound("physical", 11), wound("social", 17)]);
        expect(w.physical.max).toBe(11);
        expect(w.social.max).toBe(17);
        expect(w.mental.max).toBe(0);
    });
    it("自分の負傷は @wound、対象の負傷は @target.wound", () => {
        const me = actorWith([], {}, [wound("physical", 8)]);
        const target = actorWith([], {}, [wound("social", 15)]);
        const d = buildFormulaData(me, null, null, target);
        expect(d.wound.physical.max).toBe(8);
        expect(d.target.wound.social.max).toBe(15);
    });
});
