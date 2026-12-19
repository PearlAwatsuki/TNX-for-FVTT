/**
 * @fileoverview exp-sync.mjs の純粋関数ユニットテスト
 *
 * calcSharedSpent は Foundry 不要の純粋関数のため
 * setup.mjs の mock なしでテストできる。
 */

import { describe, it, expect } from "vitest";
import { calcSharedSpent, buildCastHistorySyncUpdate, mergeHistories, separateHistoryByOrigin } from "../../scripts/rules/exp-sync.mjs";

describe("calcSharedSpent()", () => {
  it("空配列の場合 0 を返す", () => {
    expect(calcSharedSpent([])).toBe(0);
  });

  it("cast が1つで spent <= additional の場合 0 を返す(溢れなし)", () => {
    expect(calcSharedSpent([{ spent: 100, additional: 100 }])).toBe(0);
    expect(calcSharedSpent([{ spent: 50, additional: 100 }])).toBe(0);
  });

  it("cast が1つで spent > additional の場合 overflow を返す", () => {
    expect(calcSharedSpent([{ spent: 170, additional: 0 }])).toBe(170);
    expect(calcSharedSpent([{ spent: 200, additional: 50 }])).toBe(150);
  });

  it("複数 cast の overflow を合計する", () => {
    const list = [
      { spent: 200, additional: 50 },  // overflow: 150
      { spent: 100, additional: 30 },  // overflow: 70
    ];
    expect(calcSharedSpent(list)).toBe(220);
  });

  it("overflow が負にならない(additional が spent より大きい場合)", () => {
    const list = [
      { spent: 50, additional: 200 },  // overflow: 0(負にならない)
      { spent: 80, additional: 10 },   // overflow: 70
    ];
    expect(calcSharedSpent(list)).toBe(70);
  });

  it("文字列数値を正しく Number に変換する", () => {
    expect(calcSharedSpent([{ spent: "150", additional: "50" }])).toBe(100);
  });

  it("NaN / undefined / null のフィールドは 0 扱い", () => {
    expect(calcSharedSpent([{ spent: undefined, additional: undefined }])).toBe(0);
    expect(calcSharedSpent([{ spent: null, additional: null }])).toBe(0);
    expect(calcSharedSpent([{ spent: NaN, additional: NaN }])).toBe(0);
  });

  it("小数点を含む値は正しく計算する", () => {
    expect(calcSharedSpent([{ spent: 100.5, additional: 50.5 }])).toBe(50);
  });
});

describe("buildCastHistorySyncUpdate()", () => {
  it("両マップが空の場合は空オブジェクトを返す", () => {
    expect(buildCastHistorySyncUpdate({}, {})).toEqual({});
  });

  it("null/undefined は空マップとして扱う", () => {
    expect(buildCastHistorySyncUpdate(null, null)).toEqual({});
    expect(buildCastHistorySyncUpdate(undefined, undefined)).toEqual({});
  });

  it("新規エントリは追加される", () => {
    const result = buildCastHistorySyncUpdate({}, { "id1": { exp: 10, memo: "test" } });
    expect(result).toEqual({ "system.history.id1": { exp: 10, memo: "test" } });
  });

  it("既存エントリは上書きされる", () => {
    const old = { "id1": { exp: 10 } };
    const newMap = { "id1": { exp: 20 } };
    const result = buildCastHistorySyncUpdate(old, newMap);
    expect(result).toEqual({ "system.history.id1": { exp: 20 } });
  });

  it("旧にあって新にないエントリは ForcedDeletion で削除される", () => {
    const old = { "id1": { exp: 10 }, "id2": { exp: 5 } };
    const newMap = { "id1": { exp: 10 } };
    const result = buildCastHistorySyncUpdate(old, newMap);
    expect(result["system.history.id1"]).toEqual({ exp: 10 });
    expect(result.system.history.id2).toBeInstanceOf(foundry.data.operators.ForcedDeletion);
  });

  it("全エントリ削除の場合は全て ForcedDeletion になる", () => {
    const old = { "id1": { exp: 10 } };
    const result = buildCastHistorySyncUpdate(old, {});
    expect(result.system.history.id1).toBeInstanceOf(foundry.data.operators.ForcedDeletion);
  });

  it("追加・削除・上書きが混在する場合を正しく処理する", () => {
    const old = { "keep": { exp: 5 }, "del": { exp: 3 } };
    const newMap = { "keep": { exp: 99 }, "add": { exp: 1 } };
    const result = buildCastHistorySyncUpdate(old, newMap);
    expect(result.system.history.del).toBeInstanceOf(foundry.data.operators.ForcedDeletion);
    expect(result["system.history.keep"]).toEqual({ exp: 99 });
    expect(result["system.history.add"]).toEqual({ exp: 1 });
  });
});

describe("mergeHistories()", () => {
  it("両方空の場合は空オブジェクトを返す", () => {
    expect(mergeHistories({}, {})).toEqual({});
  });

  it("null/undefined は空マップとして扱う", () => {
    expect(mergeHistories(null, null)).toEqual({});
    expect(mergeHistories(undefined, undefined)).toEqual({});
  });

  it("cast のみにエントリがある場合 cast のエントリが残る", () => {
    const cast = { "c1": { exp: 10, title: "castOnly" } };
    expect(mergeHistories(cast, {})).toEqual({ "c1": { exp: 10, title: "castOnly" } });
  });

  it("User のみにエントリがある場合 User のエントリが残る", () => {
    const user = { "u1": { exp: 5, title: "userOnly" } };
    expect(mergeHistories({}, user)).toEqual({ "u1": { exp: 5, title: "userOnly" } });
  });

  it("重複しないエントリは両者を統合する", () => {
    const cast = { "c1": { exp: 10 } };
    const user = { "u1": { exp: 5 } };
    const result = mergeHistories(cast, user);
    expect(result).toEqual({ "u1": { exp: 5 }, "c1": { exp: 10 } });
  });

  it("同一 ID が重複する場合は cast 側が優先される(_onDrop と同じ規則)", () => {
    const cast = { "dup": { exp: 20, title: "cast-wins" } };
    const user = { "dup": { exp: 99, title: "user-loses" } };
    const result = mergeHistories(cast, user);
    expect(result["dup"].exp).toBe(20);
    expect(result["dup"].title).toBe("cast-wins");
  });

  it("マージ結果は冪等(再マージしても同じ結果)", () => {
    const cast = { "c1": { exp: 10 } };
    const user = { "u1": { exp: 5 } };
    const merged1 = mergeHistories(cast, user);
    // merged1 を user として再マージ
    const merged2 = mergeHistories(cast, merged1);
    expect(merged2).toEqual(merged1);
  });

  it("cast が null / User が非空でも User エントリが残る", () => {
    const user = { "u1": { exp: 5 } };
    expect(mergeHistories(null, user)).toEqual({ "u1": { exp: 5 } });
  });

  it("origin フィールドを保持したままマージする", () => {
    const cast = { "c1": { exp: 10, origin: "Actor.castUuid" } };
    const user = { "u1": { exp: 5, origin: "userId-abc" } };
    const result = mergeHistories(cast, user);
    expect(result["c1"].origin).toBe("Actor.castUuid");
    expect(result["u1"].origin).toBe("userId-abc");
  });
});

describe("separateHistoryByOrigin()", () => {
  it("空マップの場合 両方空オブジェクトを返す", () => {
    expect(separateHistoryByOrigin({}, "castUuid")).toEqual({
      ownedByOrigin: {},
      ownedByOther: {},
    });
  });

  it("null/undefined は空マップとして扱う", () => {
    expect(separateHistoryByOrigin(null, "castUuid")).toEqual({
      ownedByOrigin: {},
      ownedByOther: {},
    });
    expect(separateHistoryByOrigin(undefined, "castUuid")).toEqual({
      ownedByOrigin: {},
      ownedByOther: {},
    });
  });

  it("全エントリが originId に一致する場合 全て ownedByOrigin に入る", () => {
    const map = {
      "id1": { exp: 10, origin: "castUuid" },
      "id2": { exp: 5,  origin: "castUuid" },
    };
    const { ownedByOrigin, ownedByOther } = separateHistoryByOrigin(map, "castUuid");
    expect(Object.keys(ownedByOrigin)).toEqual(["id1", "id2"]);
    expect(ownedByOther).toEqual({});
  });

  it("全エントリが originId に一致しない場合 全て ownedByOther に入る", () => {
    const map = {
      "id1": { exp: 10, origin: "otherUuid" },
      "id2": { exp: 5,  origin: "userId-abc" },
    };
    const { ownedByOrigin, ownedByOther } = separateHistoryByOrigin(map, "castUuid");
    expect(ownedByOrigin).toEqual({});
    expect(Object.keys(ownedByOther)).toEqual(["id1", "id2"]);
  });

  it("混在する場合 originId に一致するものだけ ownedByOrigin に入る", () => {
    const map = {
      "c1": { exp: 10, origin: "castUuid" },
      "u1": { exp: 5,  origin: "userId-abc" },
      "c2": { exp: 3,  origin: "castUuid" },
    };
    const { ownedByOrigin, ownedByOther } = separateHistoryByOrigin(map, "castUuid");
    expect(Object.keys(ownedByOrigin).sort()).toEqual(["c1", "c2"]);
    expect(Object.keys(ownedByOther)).toEqual(["u1"]);
  });

  it("origin フィールドがないエントリは ownedByOther に入る", () => {
    const map = {
      "id1": { exp: 10 },
      "id2": { exp: 5, origin: "castUuid" },
    };
    const { ownedByOrigin, ownedByOther } = separateHistoryByOrigin(map, "castUuid");
    expect(Object.keys(ownedByOrigin)).toEqual(["id2"]);
    expect(Object.keys(ownedByOther)).toEqual(["id1"]);
  });

  it("複数 cast origin が混在する場合 対象 cast 分のみ ownedByOrigin に入る", () => {
    const map = {
      "c1": { exp: 10, origin: "castA" },
      "c2": { exp: 5,  origin: "castB" },
      "u1": { exp: 3,  origin: "userId-abc" },
    };
    const { ownedByOrigin, ownedByOther } = separateHistoryByOrigin(map, "castA");
    expect(Object.keys(ownedByOrigin)).toEqual(["c1"]);
    expect(Object.keys(ownedByOther).sort()).toEqual(["c2", "u1"]);
  });
});
