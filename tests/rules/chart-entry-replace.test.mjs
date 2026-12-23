import { describe, it, expect } from "vitest";
import "../setup.mjs";

// ダメージチャートの項目を番号で置き換える
const { parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs");
const { gatherChartEntryReplacements, resolveChartEntryReplacement, buildReplacedEntryEffectsData, weaponChartEntryEffects, isNoWoundReplacement } =
    await import("../../scripts/rules/chart-entry-replace.mjs");

const SYS = "tokyo-nova-axleration";
const eff = (name, key, value, active = true) => ({ name, active, changes: [{ key, value }] });

describe("キー damage.replaceEntry / damage.dealtReplaceEntry", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("damage.replaceEntry.physical.18"))
            .toMatchObject({ scope: "chartEntry", side: "taken", category: "physical", number: 18 });
        expect(parseEffectTargetKey("damage.dealtReplaceEntry.physical.19"))
            .toMatchObject({ scope: "chartEntry", side: "dealt", category: "physical", number: 19 });
        expect(parseEffectTargetKey("damage.replaceEntry.physical.22")).toBeNull();
        expect(parseEffectTargetKey("damage.replaceEntry.other.3")).toBeNull();
    });
});

describe("gatherChartEntryReplacements", () => {
    it("受ける側のキーだけを集める(剣龍 17 → 衰弱)", () => {
        const map = gatherChartEntryReplacements([
            eff("剣龍", "damage.replaceEntry.physical.17", "weakness"),
            eff("ゲシュペンスト", "damage.dealtReplaceEntry.physical.19", "dead"),
        ], "taken");
        expect(map).toEqual({ "physical-17": ["weakness"] });
    });
    it("与える側のキーを集める。無効な効果と知らない状態は除く", () => {
        const map = gatherChartEntryReplacements([
            eff("ゲシュペンスト", "damage.dealtReplaceEntry.physical.19", "dead"),
            eff("無効", "damage.dealtReplaceEntry.physical.9", "doped-major", false),
            eff("誤記", "damage.dealtReplaceEntry.physical.10", "nothing"),
        ], "dealt");
        expect(map).toEqual({ "physical-19": ["dead"] });
    });
    it("値 none は「無傷 行動に支障なし」に変える(エリミネイター)", () => {
        const map = gatherChartEntryReplacements([eff("エリミネイター", "system.damage.replaceEntry.physical.12", "none")], "taken");
        expect(map).toEqual({ "physical-12": ["none"] });
        expect(isNoWoundReplacement(resolveChartEntryReplacement("physical", 12, { taken: map }))).toBe(true);
        expect(isNoWoundReplacement(["weakness"])).toBe(false);
        expect(isNoWoundReplacement(null)).toBe(false);
    });
    it("値に複数の状態を「,」で並べられる", () => {
        expect(gatherChartEntryReplacements([eff("x", "damage.replaceEntry.mental.5", "weakness, doped-minor")], "taken"))
            .toEqual({ "mental-5": ["weakness", "doped-minor"] });
    });
});

describe("resolveChartEntryReplacement", () => {
    it("チャートと番号が合うときだけ置き換える。攻撃する側が先", () => {
        const taken = { "physical-17": ["weakness"], "physical-19": ["weakness"] };
        const dealt = { "physical-19": ["dead"] };
        expect(resolveChartEntryReplacement("physical", 17, { taken, dealt })).toEqual(["weakness"]);
        expect(resolveChartEntryReplacement("physical", 19, { taken, dealt })).toEqual(["dead"]);
        expect(resolveChartEntryReplacement("mental", 17, { taken, dealt })).toBeNull();
        expect(resolveChartEntryReplacement("physical", 25, { taken: { "physical-21": ["dead"] } })).toEqual(["dead"]);
    });
});

describe("buildReplacedEntryEffectsData", () => {
    it("置き換えた状態の付与データ", () => {
        const [d] = buildReplacedEntryEffectsData(["doped-major"]);
        expect(d.statuses).toEqual(["doped-major"]);
        expect(d.flags[SYS]).toMatchObject({ conditionKind: "doped-major", hideFromList: true });
    });
});

describe("置き換えた負傷は元の項目の効果を持たない", () => {
    it("readConditions の定義から、付ける状態と負傷そのものの効果を外す", async () => {
        const { readConditions, CONDITION_KINDS } = await import("../../scripts/rules/conditions.mjs");
        const wound = (flags) => ({ id: "w", name: "眼部損傷", statuses: new Set(["phys-5"]),
            flags: { [SYS]: { conditionKind: "phys-5", ...flags } } });
        const kind = Object.keys(CONDITION_KINDS).find(k => CONDITION_KINDS[k].skillPenalty);
        const w = (flags) => ({ ...wound(flags), statuses: new Set([kind]), flags: { [SYS]: { conditionKind: kind, ...flags } } });
        expect(readConditions(w({}))[0].def.skillPenalty).toBeTruthy();
        const replaced = readConditions(w({ entryReplacedBy: ["weakness"] }))[0].def;
        expect(replaced.skillPenalty).toBeUndefined();
        expect(replaced.inflicts).toBeUndefined();
        expect(replaced.label).toBe(CONDITION_KINDS[kind].label);
    });
});

describe("ダメージのカードに保存できる形", () => {
    it("キーに「.」を含まない(フラグに保存すると入れ子に展開されるため)", () => {
        const map = gatherChartEntryReplacements([eff("x", "damage.dealtReplaceEntry.physical.10", "doped-major")], "dealt");
        expect(Object.keys(map).every(k => !k.includes("."))).toBe(true);
        expect(resolveChartEntryReplacement("physical", 10, { dealt: map })).toEqual(["doped-major"]);
    });
});

describe("攻撃に使った武器から読む効果", () => {
    const item = (effects) => ({ documentName: "Item", effects });
    const ae = (name, { transfer = true, disabled = false, flags = {} } = {}, parent = null) => {
        const e = { name, transfer, disabled, flags: { [SYS]: flags }, changes: [{ key: "damage.dealtReplaceEntry.physical.19", value: "dead" }] };
        e.parent = parent; return e;
    };
    it("使ったときに付ける元の効果(自動適用オフ)は読まず、付けた効果と常に効く効果は読む", () => {
        const w = item([]);
        const payload = ae("深化(元)", { transfer: false }, w);
        const granted = ae("深化(付与)", { transfer: false, flags: { grantedFrom: "x" } }, w);
        const always = ae("常に", {}, w);
        const off = ae("無効", { disabled: true }, w);
        w.effects = [payload, granted, always, off];
        expect(weaponChartEntryEffects([w]).map(e => e.name)).toEqual(["深化(付与)", "常に"]);
    });
});

describe("対象がウェットかどうかの条件(キルナイン「ウェットには効果がない」)", () => {
    const killnine = eff("キルナイン", "system.damage.dealtReplaceEntry.physical.9[target.wet==0]", "doped-major");
    it("条件付きの置き換えは印を付けて集める", () => {
        expect(gatherChartEntryReplacements([killnine], "dealt")).toEqual({ "physical-9@notWet": ["doped-major"] });
        expect(gatherChartEntryReplacements([eff("x", "system.damage.dealtReplaceEntry.physical.9[target.wet==1]", "dead")], "dealt"))
            .toEqual({ "physical-9@wet": ["dead"] });
    });
    it("ウェットでない対象には置き換え、ウェットの対象には置き換えない", () => {
        const dealt = gatherChartEntryReplacements([killnine], "dealt");
        expect(resolveChartEntryReplacement("physical", 9, { dealt, isWet: false })).toEqual(["doped-major"]);
        expect(resolveChartEntryReplacement("physical", 9, { dealt, isWet: true })).toBeNull();
        expect(resolveChartEntryReplacement("physical", 9, { dealt })).toEqual(["doped-major"]);
    });
    it("条件の無い置き換えは今までどおりウェットにも効く", () => {
        const dealt = gatherChartEntryReplacements([eff("ゲシュペンスト", "damage.dealtReplaceEntry.physical.19", "dead")], "dealt");
        expect(resolveChartEntryReplacement("physical", 19, { dealt, isWet: true })).toEqual(["dead"]);
    });
});
