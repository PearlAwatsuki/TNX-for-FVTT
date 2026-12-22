import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 判定・ダメージの修正でも、AE の種類は選んだ文言どおりに効く。減算は値を引き、ダウングレード・
// アップグレード・上書きは修正の合計に効かせる(合計との差を1行として内訳に出す)
const { collectActorEffectBuffs, gatherDamageDealtSources, gatherCheckBonusSources } = await import("../../scripts/data/item/helpers.mjs");
const { selectFormulaContributions } = await import("../../scripts/rules/formula-duplicates.mjs");
const { SYSTEM_ID } = await import("../../scripts/constants.mjs");

const eff = (id, name, changes, flags = {}) => ({
  id, uuid: `Actor.a1.ActiveEffect.${id}`, name, active: true,
  changes, flags: { [SYSTEM_ID]: { effectId: id, ...flags } },
});
const ch = (key, value, type, priority) => ({ key, value: String(value), type, ...(priority === undefined ? {} : { priority }) });
const total = (rows) => rows.reduce((s, r) => s + r.value, 0);
const dealt = (effects) => gatherDamageDealtSources(collectActorEffectBuffs({ effects, items: [] }), "physical");
const KEY = "system.damage.dealt.physical";

describe("判定・ダメージの修正の減算", () => {
  it("減算 3 は −3 として足す(符号が逆にならない)", () => {
    expect(total(dealt([eff("a", "A", [ch(KEY, 3, "subtract")])]))).toBe(-3);
  });
  it("減算にマイナスの値を入れれば実質の追加", () => {
    expect(total(dealt([eff("a", "A", [ch(KEY, -3, "subtract")])]))).toBe(3);
  });
  it("判定の修正でも同じ", () => {
    const effects = collectActorEffectBuffs({ effects: [eff("a", "A", [ch("system.check.all", 2, "subtract")])], items: [] });
    expect(total(gatherCheckBonusSources(effects, { type: "skill", skillKeys: ["x"] }))).toBe(-2);
  });
});

describe("判定・ダメージの修正の上書き・ダウングレード・アップグレードは、修正の合計に効く", () => {
  it("上書き 0 は、ほかの修正をすべて打ち消す", () => {
    const rows = dealt([
      eff("a", "A", [ch(KEY, 2, "add")]),
      eff("b", "B", [ch(KEY, 3, "add")]),
      eff("c", "C", [ch(KEY, 0, "override")]),
    ]);
    expect(total(rows)).toBe(0);
    expect(rows.find(r => r.finalRule)).toMatchObject({ name: "C（上書き 0）", value: -5 });
  });
  it("アップグレード 0 は、ペナルティだけ打ち消してボーナスは残す", () => {
    expect(total(dealt([eff("a", "A", [ch(KEY, -4, "add")]), eff("u", "U", [ch(KEY, 0, "upgrade")])]))).toBe(0);
    expect(total(dealt([eff("a", "A", [ch(KEY, 3, "add")]), eff("u", "U", [ch(KEY, 0, "upgrade")])]))).toBe(3);
  });
  it("ダウングレードは合計の上限", () => {
    expect(total(dealt([eff("a", "A", [ch(KEY, 5, "add")]), eff("d", "D", [ch(KEY, 2, "downgrade")])]))).toBe(2);
  });
  it("合計が変わらなければ行は足さない", () => {
    const rows = dealt([eff("a", "A", [ch(KEY, 1, "add")]), eff("d", "D", [ch(KEY, 2, "downgrade")])]);
    expect(rows.some(r => r.finalRule)).toBe(false);
    expect(total(rows)).toBe(1);
  });
  it("優先度を手で入れれば、上書きの後に追加を乗せられる", () => {
    expect(total(dealt([eff("c", "C", [ch(KEY, 0, "override")]), eff("a", "A", [ch(KEY, 2, "add", 60)])]))).toBe(2);
  });
});

describe("式を含む修正(内訳つき)でも、上書きは重複を除いた後の合計に効く", () => {
  // 式の内訳を持つ経路(createEffectBonusEvaluator の withReferences)を真似た評価
  const evaluate = Object.assign((v) => Number(v), { describe: () => ({ referenceKeys: [], stackable: false }) });
  it("用途の修正も含めた合計を上書きする", () => {
    const effects = collectActorEffectBuffs({ effects: [
      eff("a", "A", [ch(KEY, 2, "add")]),
      eff("c", "C", [ch(KEY, 1, "override")]),
    ], items: [] });
    const rows = gatherDamageDealtSources(effects, "physical", evaluate);
    const { total: sum, sources } = selectFormulaContributions([...rows, { name: "用途", value: 4 }]);
    expect(sum).toBe(1);
    expect(sources.find(r => r.finalRule)).toMatchObject({ name: "C（上書き 1）", value: -5 });
  });
});
