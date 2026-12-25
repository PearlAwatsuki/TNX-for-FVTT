/** 括弧内の値(「攻：S+2（6）」)の読み方・切り替え・表記 */
import { describe, expect, it } from "vitest";
import { BRACKET_PARAMS, bracketParamChoices, bracketSuffix, isBracketOn, switchBracket, bracketedRange, bracketEditorRows } from "../../scripts/rules/bracket-values.mjs";
import { effectiveWeaponRange, parseEffectTargetKey } from "../../scripts/data/item/helpers.mjs";

const mv = (value, total = value) => ({ mode: "value", value, total });
const weapon = (more = {}) => ({ attack: { damageType: "S", damageTypeTotal: "S", value: 2, total: 2 }, guardValue: mv(0), range: { min: "close", max: "none", stepTotal: 0, stepMaxTotal: "" },
    hide: mv(12), appearancePenalty: mv(-2), preserveExp: mv(5), bracketOn: {}, ...more });
const row = (param, value, more = {}) => ({ param, value, rangeMin: "", rangeMax: "", ...more });

describe("括弧内の値への切り替え", () => {
    it("攻撃力を括弧内の値にする(雷牙「攻：S+2（6）」)。元の値は変えない", () => {
        const system = weapon({ brackets: [row("attack", 6)] });
        expect(switchBracket(system, "attack")).toBe(true);
        expect(system.attack).toMatchObject({ value: 2, total: 6 });
        expect(isBracketOn(system, "attack")).toBe(true);
    });
    it("改造などの修正は、括弧内の値にもそのまま乗る", () => {
        const system = weapon({ brackets: [row("attack", 6)], attack: { damageType: "S", value: 2, total: 5 } });
        switchBracket(system, "attack");
        expect(system.attack.total).toBe(9);
    });
    it("受け値は guard、値が 0 でも切り替わる(制御値修正「-2（0）」)", () => {
        const guard = weapon({ brackets: [row("guard", 10)] });
        switchBracket(guard, "guard");
        expect(guard.guardValue.total).toBe(10);
        const armor = { controlMod: mv(-2), brackets: [row("controlMod", 0)], bracketOn: {} };
        switchBracket(armor, "controlMod");
        expect(armor.controlMod.total).toBe(0);
    });
    it("同じ項目は、何度切り替えても1回分", () => {
        const system = weapon({ brackets: [row("attack", 6)] });
        switchBracket(system, "attack");
        expect(switchBracket(system, "attack")).toBe(false);
        expect(system.attack.total).toBe(6);
    });
    it("括弧内の値が無い項目・隠匿値は切り替えない", () => {
        const system = weapon({ brackets: [row("hide", 16)] });
        expect(switchBracket(system, "attack")).toBe(false);
        expect(switchBracket(system, "hide")).toBe(false);
        expect(system.hide.total).toBe(12);
        expect(system.bracketOn).toEqual({});
    });
    it("射程は、書いてある値を変えずに、読むときに括弧内の射程にする(為朝「近～中（遠）」)", () => {
        const system = weapon({ range: { min: "short", max: "middle", stepTotal: 0, stepMaxTotal: "" }, brackets: [row("range", 0, { rangeMin: "short", rangeMax: "long" })] });
        expect(effectiveWeaponRange(system)).toEqual({ min: "short", max: "middle" });
        switchBracket(system, "range");
        expect(system.range).toMatchObject({ min: "short", max: "middle" });
        expect(effectiveWeaponRange(system)).toEqual({ min: "short", max: "long" });
        system.range.stepTotal = 1; // 段階を足す効果は、括弧内の射程の上に重なる
        expect(effectiveWeaponRange(system)).toEqual({ min: "middle", max: "superLong" });
        expect(bracketedRange({ range: { min: "close" } })).toEqual({ min: "close" });
    });
});

describe("キー", () => {
    it("system.bracket.<項目>[条件] を読む", () => {
        expect(parseEffectTargetKey("system.bracket.attack[self.skill.melee>=5]")).toEqual({ scope: "bracket", selector: "attack", path: "bracket.attack",
            conditions: [{ path: "self.skill.melee", op: ">=", value: 5 }] });
        expect(parseEffectTargetKey("system.bracket.guard")).toMatchObject({ scope: "bracket", selector: "guard" });
    });
    it("括弧内の値を持てない項目・切り替えの無い隠匿値は、キーとして読まない", () => {
        expect(parseEffectTargetKey("system.bracket.hack")).toBeNull();
        expect(parseEffectTargetKey("system.bracket.hide")).toBeNull();
        expect(parseEffectTargetKey("system.bracket")).toBeNull();
    });
});

describe("表記", () => {
    it("「（6）」を添える。修正は括弧内の値にも足して出す", () => {
        expect(bracketSuffix(weapon({ brackets: [row("attack", 6)] }), "attack")).toBe("（6）");
        expect(bracketSuffix(weapon({ brackets: [row("attack", 6)], attack: { damageType: "S", value: 2, total: 3 } }), "attack")).toBe("（7）");
        expect(bracketSuffix(weapon({ brackets: [row("appearancePenalty", 0)] }), "appearancePenalty")).toBe("（0）");
        expect(bracketSuffix(weapon({ brackets: [row("hide", 16)] }), "hide")).toBe("（16）");
    });
    it("値が「－」の項目にも添える(アームドキグルミ「隠：－（7）」)", () => {
        expect(bracketSuffix(weapon({ hide: { mode: "none", value: 3 }, brackets: [row("hide", 7)] }), "hide")).toBe("（7）");
    });
    it("括弧内の値が無い・切り替わっているあいだは添えない", () => {
        const system = weapon({ brackets: [row("attack", 6)] });
        expect(bracketSuffix(system, "guard")).toBe("");
        switchBracket(system, "attack");
        expect(bracketSuffix(system, "attack")).toBe("");
        expect(bracketSuffix({ attack: { value: 1 } }, "attack")).toBe("");
    });
    it("射程は、最低射程が同じなら最大射程だけを添える(「近～中（遠）」「至近（近）」)", () => {
        const label = (range, min, max) => bracketSuffix({ range, brackets: [row("range", 0, { rangeMin: min, rangeMax: max })], bracketOn: {} }, "range",
            { range: r => (r.max && r.max !== "none" ? `${r.min}~${r.max}` : r.min) });
        expect(label({ min: "short", max: "middle" }, "short", "long")).toBe("（long）");
        expect(label({ min: "close", max: "none" }, "short", "none")).toBe("（short）");
        expect(label({ min: "close", max: "none" }, "short", "middle")).toBe("（short~middle）");
    });
    it("数の書き方は渡せる(CS 修正「0（+1）」)", () => {
        expect(bracketSuffix({ combatSpeedMod: mv(0), brackets: [row("combatSpeedMod", 1)] }, "combatSpeedMod", { number: n => (n > 0 ? `+${n}` : String(n)) })).toBe("（+1）");
    });
});

describe("シートの選択肢", () => {
    it("そのアウトフィットが持つ項目だけを、名前つきで出す", () => {
        expect(bracketParamChoices(weapon())).toEqual({ hide: "隠匿値", attack: "攻撃力", guard: "受け値", range: "射程", appearancePenalty: "危険値", preserveExp: "常備化経験点" });
        expect(bracketParamChoices({ hide: mv(1), speedFactor: mv(1), passenger: mv(4), controlMod: mv(0) })).toEqual({ hide: "隠匿値", controlMod: "制御値修正", speedFactor: "SF", passenger: "乗員" });
        expect(Object.keys(BRACKET_PARAMS)).toEqual(["hide", "attack", "guard", "range", "appearancePenalty", "controlMod", "speedFactor", "passenger", "cycle", "combatSpeedMod", "preserveExp"]);
    });
    it("行ごとに、ほかの行で選んでいない項目を選べる。1行も無ければ空の行を1つ出す", () => {
        const rows = bracketEditorRows(weapon({ brackets: [row("attack", 6), row("range", 0, { rangeMin: "short" })] }));
        expect(rows.map(r => [r.index, r.param, r.value, r.isRange])).toEqual([[0, "attack", 6, false], [1, "range", 0, true]]);
        expect(rows[0].params.map(p => p.value)).toEqual(["hide", "attack", "guard", "appearancePenalty", "preserveExp"]);
        expect(rows[0].params.find(p => p.selected)).toEqual({ value: "attack", label: "攻撃力", selected: true });
        expect(rows[1].params.map(p => p.value)).toEqual(["hide", "guard", "range", "appearancePenalty", "preserveExp"]);
        expect(bracketEditorRows(weapon({ brackets: [] }))).toEqual([expect.objectContaining({ index: 0, param: "", isRange: false })]);
        // 種類を変えて無くなった項目の行も、消えずに見える
        expect(bracketEditorRows({ hide: mv(1), brackets: [row("cycle", 4)] })[0].params).toContainEqual({ value: "cycle", label: "サイクル", selected: true });
    });
});
