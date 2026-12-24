import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../setup.mjs";

// 判定で受けない修正: system.ignore.check.minus(〈不屈の盾〉)・system.ignore.check.styleSkill(〈ウルトラリラックス〉)・
// system.ignore.check.bs(〈悪辣〉「バッドステータスによる判定への修正を受けない」)
const SYS = "tokyo-nova-axleration";
let Flow, parseEffectTargetKey, gatherIgnoredCheckMods, ignoredCheckModNote, evaluateBonusRows;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.utils.deepClone = structuredClone;
    ({ TnxCheckFlow: Flow } = await import("../../scripts/flow/tnx-check-flow.mjs"));
    ({ parseEffectTargetKey, gatherIgnoredCheckMods, ignoredCheckModNote } = await import("../../scripts/data/item/helpers.mjs"));
    ({ evaluateBonusRows } = await import("../../scripts/rules/tnx-formula.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const effect = (id, name, changes, flags = {}) => ({ id, uuid: `Actor.a.ActiveEffect.${id}`, name, active: true, disabled: false,
    statuses: new Set(), transfer: true, changes: changes.map(([key, value]) => ({ key, value: String(value), type: "add" })), flags: { [SYS]: flags } });
const itemsOf = (...items) => { const m = new Map(items.map(i => [i.id, i])); return Object.assign([...items], { get: id => m.get(id) }); };
const skill = (id, key, name, effects = []) => ({ id, type: "styleSkill", name, system: { identificationKey: key, level: 1 }, effects });
const armor = (id, name, effects = []) => ({ id, type: "armor", name, system: { identificationKey: id, isPrepared: true, isPreparedEffective: true }, effects });
const actorOf = (effects, items = []) => ({ id: "a", documentName: "Actor", effects: Object.assign([...effects], { get: id => effects.find(e => e.id === id) }),
    items: itemsOf(...items), system: {} });

describe("キー system.ignore.check.*", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.ignore.check.minus")).toMatchObject({ scope: "ignoreCheckMods", selector: "minus" });
        expect(parseEffectTargetKey("ignore.check.styleSkill[combined.ultra_relax==1]"))
            .toMatchObject({ scope: "ignoreCheckMods", selector: "styleSkill", conditions: [{ path: "combined.ultra_relax" }] });
        expect(parseEffectTargetKey("system.ignore.check.bs")).toMatchObject({ scope: "ignoreCheckMods", selector: "bs" });
        expect(parseEffectTargetKey("system.ignore.check.outfit")).toBeNull();
    });
    it("条件はこの判定で読む", () => {
        const buffs = [{ active: true, name: "ウルトラリラックス", changes: [{ key: "system.ignore.check.styleSkill[combined.ultra_relax==1]", value: "" }] }];
        expect(gatherIgnoredCheckMods(buffs, { skillKeys: ["ultra_relax"] })).toEqual({ minus: "", styleSkill: "ウルトラリラックス", styleSkillMinus: "", bs: "" });
        expect(gatherIgnoredCheckMods(buffs, { skillKeys: [] })).toEqual({ minus: "", styleSkill: "", styleSkillMinus: "", bs: "" });
    });
    it("受けない理由の文は、どの効果によるものかを書く", () => {
        const ignored = { minus: "不屈の盾", styleSkill: "" };
        expect(ignoredCheckModNote(ignored, { value: -3 })).toBe("「不屈の盾」により受けない");
        expect(ignoredCheckModNote(ignored, { value: 3 })).toBe("");
        expect(ignoredCheckModNote({ minus: "", styleSkill: "ウルトラリラックス" }, { value: 3, styleSkill: true })).toBe("「ウルトラリラックス」により受けない");
        expect(ignoredCheckModNote({ minus: "", styleSkill: "ウルトラリラックス" }, { value: -3, styleSkill: false })).toBe("");
    });
});

describe("達成値の修正の内訳", () => {
    const rowOf = (info, name) => info.sources.find(s => s.name === name);
    const debuff = effect("d", "威嚇", [["system.check.all", -3]], { grantedFrom: "Actor.b.Item.menace.ActiveEffect.x" });
    const cheer = effect("c", "声援", [["system.check.all", 2]], { grantedFrom: "Actor.b.Item.cheer.ActiveEffect.x" });
    const heavy = armor("heavy", "重い鎧", [effect("h", "重い鎧", [["system.check.all", -1]])]);
    const origins = { "Actor.b.Item.menace.ActiveEffect.x": skill("menace", "menace", "威嚇"),
        "Actor.b.Item.cheer.ActiveEffect.x": skill("cheer", "cheer", "声援") };
    const run = (extra, ctx = {}) => {
        vi.stubGlobal("fromUuidSync", uuid => (origins[uuid] ? { parent: { documentName: "Item", ...origins[uuid] } } : null));
        return Flow._computeCheckBonus(actorOf([debuff, cheer, ...extra], [heavy]), { type: "abilityCheck", ...ctx }, "reason");
    };
    it("何も無ければ、プラスもマイナスも足す", () => {
        expect(run([]).total).toBe(-2);
    });
    it("〈不屈の盾〉: スタイル技能・アウトフィットのマイナスの修正だけを受けず、内訳に理由を残す", () => {
        const info = run([effect("s", "不屈の盾", [["system.ignore.check.minus", ""]])]);
        expect(info.total).toBe(2);
        expect(rowOf(info, "威嚇")).toMatchObject({ value: 0, note: "「不屈の盾」により受けない" });
        expect(rowOf(info, "重い鎧")).toMatchObject({ value: 0, note: "「不屈の盾」により受けない" });
        expect(rowOf(info, "声援").value).toBe(2);
    });
    it("〈不屈の盾〉: バッドステータスによるマイナスの修正も受けない。ダメージによる修正(眼部損傷)は残る", () => {
        const state = kind => ({ id: kind, name: kind, active: true, disabled: false, statuses: new Set([kind]), changes: [], flags: { [SYS]: { conditionKind: kind } } });
        const perception = { id: "p", type: "generalSkill", name: "知覚", system: { identificationKey: "perception", level: 1 }, effects: [] };
        const shield = effect("s", "不屈の盾", [["system.ignore.check.minus", ""]]);
        const info = Flow._computeCheckBonus(actorOf([state("doped-minor"), state("phys-14"), shield], [perception]), { type: "skillCheck", skillIds: ["p"] }, "reason");
        expect(rowOf(info, "doped-minor")).toEqual({ name: "doped-minor", value: 0, note: "「不屈の盾」により受けない" });
        expect(info.total).toBe(rowOf(info, "phys-14").value);
    });
    it("〈ウルトラリラックス〉: スタイル技能による修正はプラスも受けず、アウトフィットの修正は受ける", () => {
        const info = run([effect("s", "ウルトラリラックス", [["system.ignore.check.styleSkill", ""]])]);
        expect(info.total).toBe(-1);
        expect(rowOf(info, "声援")).toMatchObject({ value: 0, note: "「ウルトラリラックス」により受けない" });
        expect(rowOf(info, "威嚇")).toMatchObject({ value: 0, note: "「ウルトラリラックス」により受けない" });
    });
    it("〈岩の拳〉: スタイル技能によるマイナスの修正だけを受けない。プラスの修正と、アウトフィットのマイナスは残る", () => {
        const info = run([effect("s", "岩の拳", [["system.ignore.check.styleSkillMinus", ""]])]);
        expect(rowOf(info, "威嚇")).toMatchObject({ value: 0, note: "「岩の拳」により受けない" });
        expect(rowOf(info, "声援").value).toBe(2);
        expect(rowOf(info, "重い鎧").value).toBe(-1);
        expect(info.total).toBe(1);
    });
    it("〈悪辣〉: バッドステータスによる修正だけを受けない。使えなくする効果(捕縛)と、ダメージによる修正(眼部損傷)は残る", () => {
        const state = (kind, more = {}) => ({ id: kind, name: kind, active: true, disabled: false, statuses: new Set([kind]), changes: [], flags: { [SYS]: { conditionKind: kind, ...more } } });
        const states = [state("doped-minor"), state("phys-14"), state("capture", { targetWeapon: "w" }), state("interference", { magnitude: 5 })];
        const gun = { id: "gun", type: "weapon", name: "銃", system: { identificationKey: "gun", majorCategory: "weapon", isPrepared: true, isPreparedEffective: true, hack: { mode: "value", value: 1, total: 1 } }, effects: [] };
        const perception = { id: "p", type: "generalSkill", name: "知覚", system: { identificationKey: "perception", level: 1 }, effects: [] };
        const check = extra => {
            const actor = actorOf([...states, ...extra], [gun, perception]);
            const ctx = { type: "skillCheck", skillIds: ["p"] };
            return { info: Flow._computeCheckBonus(actor, ctx, "reason"), left: Flow._gatherConditions(actor, ctx).map(c => c.kind) };
        };
        const before = check([]);
        expect(rowOf(before.info, "doped-minor").value).toBe(-2);
        expect(rowOf(before.info, "interference").value).toBeLessThan(0);
        const { info, left } = check([effect("s", "悪辣", [["system.ignore.check.bs", ""]])]);
        expect(rowOf(info, "doped-minor")).toEqual({ name: "doped-minor", value: 0, note: "「悪辣」により受けない" });
        expect(rowOf(info, "interference")).toEqual({ name: "interference", value: 0, note: "「悪辣」により受けない" });
        expect(info.total).toBe(rowOf(info, "phys-14").value);
        expect(info.total).toBe(-5);
        expect(left).toContain("capture");
    });
    it("用途の修正の行も、受けないものは 0 にして理由を残す", async () => {
        foundry.utils.mergeObject ??= Object.assign;
        const { total, sources } = await evaluateBonusRows([{ formula: "-4", label: "重い武器" }, { formula: "2", label: "照準器" }], null, null, null, null, null,
            { ignoreNote: (value) => (value < 0 ? "「不屈の盾」により受けない" : "") });
        expect(total).toBe(2);
        expect(sources).toEqual([{ name: "重い武器", value: 0, note: "「不屈の盾」により受けない" }, { name: "照準器", value: 2 }]);
    });
});
