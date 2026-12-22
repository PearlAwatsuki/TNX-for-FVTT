import { describe, it, expect } from "vitest";
import { changeTypePriority, applyChangeOps, isFinalChangeType } from "../../scripts/rules/ae-change-types.mjs";

describe("AE の種類の既定の優先度(Foundry 公式と同じ)", () => {
  it("乗算10・追加20・減算20・ダウングレード30・アップグレード40・上書き50", () => {
    expect(["multiply", "add", "subtract", "downgrade", "upgrade", "override"].map(t => changeTypePriority({ type: t })))
      .toEqual([10, 20, 20, 30, 40, 50]);
  });
  it("優先度を手で入れたときはその値", () => {
    expect(changeTypePriority({ type: "override", priority: 5 })).toBe(5);
  });
  it("旧データの数値の mode も読む(2=追加・5=上書き)", () => {
    expect(changeTypePriority({ mode: 2 })).toBe(20);
    expect(changeTypePriority({ mode: 5 })).toBe(50);
  });
});

describe("ダウングレード・アップグレード・上書きは、最後の値に効く種類", () => {
  it("追加・減算・乗算は最後の値に効く種類ではない", () => {
    expect(["add", "subtract", "multiply"].map(isFinalChangeType)).toEqual([false, false, false]);
    expect(["downgrade", "upgrade", "override"].map(isFinalChangeType)).toEqual([true, true, true]);
  });
});

describe("種類を優先度の順に効かせる", () => {
  const op = (type, value, priority) => ({ type, value, ...(priority === undefined ? {} : { priority }) });
  it("追加は足し、減算は引く", () => {
    expect(applyChangeOps(10, [op("add", 3), op("subtract", 5)])).toBe(8);
  });
  it("ダウングレードは低いときだけ置き換える(上限)", () => {
    expect(applyChangeOps(5, [op("downgrade", 2)])).toBe(2);
    expect(applyChangeOps(1, [op("downgrade", 2)])).toBe(1);
  });
  it("アップグレードは高いときだけ置き換える(下限)", () => {
    expect(applyChangeOps(-3, [op("upgrade", 0)])).toBe(0);
    expect(applyChangeOps(4, [op("upgrade", 0)])).toBe(4);
  });
  it("上書きは置き換える", () => {
    expect(applyChangeOps(7, [op("override", 0)])).toBe(0);
  });
  it("既定の順では、上書きの後に追加は乗らない(並べた順に関わらず)", () => {
    expect(applyChangeOps(7, [op("override", 0), op("add", 3)])).toBe(0);
  });
  it("追加 ＋1 とダウングレード 2 で、＋1した結果の上限が2(〈スピードエンハンス〉)", () => {
    expect(applyChangeOps(1, [op("downgrade", 2), op("add", 1)])).toBe(2);
    expect(applyChangeOps(2, [op("downgrade", 2), op("add", 1)])).toBe(2);
  });
  it("優先度を手で入れれば、上書きの後に追加を乗せられる", () => {
    expect(applyChangeOps(7, [op("override", 0), op("add", 3, 60)])).toBe(3);
  });
  it("同じ優先度なら並べた順", () => {
    expect(applyChangeOps(0, [op("override", 4), op("override", 2)])).toBe(2);
  });
  it("数でない値は無視する", () => {
    expect(applyChangeOps(5, [op("override", Number.NaN), op("add", "x")])).toBe(5);
  });
});
