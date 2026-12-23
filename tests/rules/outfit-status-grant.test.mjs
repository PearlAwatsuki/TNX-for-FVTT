import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 捕縛・故障・破壊で、相手のアウトフィットを複数選ぶ
const {
  OUTFIT_STATUS_GRANTS, splitOutfitStatusChanges, outfitStatusTargets, outfitStatusUpdates,
  outfitStatusAtEndRows, planOutfitStatusAtEnd,
  hasWeaponCondition, captureWeaponChoices, captureGrantDataList,
} = await import("../../scripts/rules/outfit-status-grant.mjs");
const { TNX_BOUNDARIES } = await import("../../scripts/rules/time-boundary.mjs");

const SYS = "tokyo-nova-axleration";
const outfit = (id, name, type, majorCategory, minorCategory, system = {}) => ({ id, name, type, system: { majorCategory, minorCategory, ...system } });
const items = [
  outfit("w1", "刀", "weapon", "weapon", "melee", { isPrepared: true }),
  outfit("w2", "銃", "weapon", "weapon", "ranged"),
  outfit("a1", "服", "armor", "armor", "bodyArmor", { isPrepared: true }),
  outfit("ammo", "強装弾", "weapon", "weapon", "ranged", { parentItemId: "w2" }),
  outfit("v1", "車", "vehicle", "vehicle", "car", { isPrepared: true }),
  outfit("sv", "保険", "general", "service", "service"),
  { id: "s1", name: "〈白兵〉", type: "generalSkill", system: {} },
];
const row = (key, value = "true") => ({ key, type: "override", value });
const ids = (list) => list.map(i => i.id);

describe("相手のアウトフィットを［故障］／［破壊］にする", () => {
  it("［故障］と［破壊］で書き換える項目が決まっている", () => {
    expect(OUTFIT_STATUS_GRANTS.malfunction.field).toBe("system.isMalfunction");
    expect(OUTFIT_STATUS_GRANTS.destroy.field).toBe("system.isDestroyed");
  });
  it("［故障］［破壊］にする行と、ほかの行を分ける。「［故障］しない」(オフ)はほかの行に残す", () => {
    const { marks, rest } = splitOutfitStatusChanges([
      row("system.category.outfit.isMalfunction"), row("system.category.vehicle.destroyedAtEnd[prepared==1]"),
      row("system.category.shiki.isMalfunction", "false"), { key: "system.category.vehicle.speedFactor", type: "add", value: "1" },
    ]);
    expect(marks.map(m => [m.kind, m.atEnd])).toEqual([["malfunction", false], ["destroy", true]]);
    expect(rest.map(c => c.key)).toEqual(["system.category.shiki.isMalfunction", "system.category.vehicle.speedFactor"]);
  });
  const targets = (keys, context) => ids(outfitStatusTargets(items, splitOutfitStatusChanges(keys.map(k => row(k))).marks, context));
  it("候補はキーに合うアウトフィット(技能と、故障・破壊しないサービスは出さない)", () => {
    expect(targets(["system.category.outfit.isMalfunction"])).toEqual(["w1", "w2", "a1", "ammo", "v1"]);
    expect(targets(["system.category.outfit.isMalfunction[prepared==1]"])).toEqual(["w1", "a1", "v1"]);
    expect(targets(["system.category.armor.isMalfunction[prepared==1]"])).toEqual(["a1"]);
  });
  it("行が2つ以上あれば、どれかに合うもの(〈機甲心拳〉「サイバーウェア」「トロン」)", () => {
    expect(targets(["system.category.armor.isDestroyed", "system.category.vehicle.isDestroyed"])).toEqual(["a1", "v1"]);
  });
  it("この攻撃に使った武器(used)・この効果の元のアウトフィット(source)・元のオプションの準備先(parent)で絞る", () => {
    expect(targets(["system.category.weapon.malfunctionAtEnd[used==1]"], { usedIds: ["w1"] })).toEqual(["w1"]);
    expect(targets(["system.category.weapon.malfunctionAtEnd[used==1]"])).toEqual([]);
    expect(targets(["system.category.outfit.malfunctionAtEnd[source==1]"], { sourceItem: items[4] })).toEqual(["v1"]);
    expect(targets(["system.category.weapon.malfunctionAtEnd[parent==1]"], { sourceItem: items[3] })).toEqual(["w2"]);
  });
  it("選んだアウトフィットごとに書き換えを作る(複数)", () => {
    expect(outfitStatusUpdates("destroy", ["w1", "a1"])).toEqual([
      { _id: "w1", "system.isDestroyed": true },
      { _id: "a1", "system.isDestroyed": true },
    ]);
  });
  it("設定に無い値は何も書き換えない", () => {
    expect(outfitStatusUpdates("", ["w1"])).toEqual([]);
    expect(outfitStatusUpdates("other", ["w1"])).toEqual([]);
  });
});

describe("効果が終わるときに［故障］／［破壊］にする(〈粉砕剣〉「このメインプロセスの終了時に、攻撃に使用した武器は［故障］する」)", () => {
  const ending = (tnxDuration, changes, extra = {}) => ({ id: "e", flags: { [SYS]: { tnxDuration } }, system: { changes }, ...extra });
  it("付けるときに決まったアウトフィットを、id で指す行にして効果に残す", () => {
    expect(outfitStatusAtEndRows("malfunction", ["w1"])).toEqual([{ key: "item.#w1.system.malfunctionAtEnd", type: "override", value: "true" }]);
  });
  it("効果が終わる区切りで書き換える。まだ終わらない区切りでは何もしない", () => {
    const e = ending("mainProcess", outfitStatusAtEndRows("malfunction", ["w1"]));
    expect(planOutfitStatusAtEnd([e], items, TNX_BOUNDARIES.mainProcessEnd)).toEqual([{ _id: "w1", "system.isMalfunction": true }]);
    expect(planOutfitStatusAtEnd([ending("scene", outfitStatusAtEndRows("destroy", ["v1"]))], items, TNX_BOUNDARIES.mainProcessEnd)).toEqual([]);
    expect(planOutfitStatusAtEnd([ending("scene", outfitStatusAtEndRows("destroy", ["v1"]))], items, TNX_BOUNDARIES.exit)).toEqual([{ _id: "v1", "system.isDestroyed": true }]);
  });
  it("アウトフィットに付けた効果が終わるときは、そのアウトフィットを書き換える。アイテムの設定としての効果と、まだ終わらない効果では何もしない", () => {
    const on = (flags) => [{ ...items[0], effects: [{ id: "g", parent: { documentName: "Item", id: "w1" },
      flags: { [SYS]: { tnxDuration: "scene", ...flags } }, system: { changes: [row("system.malfunctionAtEnd")] } }] }];
    expect(planOutfitStatusAtEnd([], on({ grantedFrom: "Item.o.ActiveEffect.e" }), TNX_BOUNDARIES.exit)).toEqual([{ _id: "w1", "system.isMalfunction": true }]);
    expect(planOutfitStatusAtEnd([], on({ grantedFrom: "Item.o.ActiveEffect.e" }), TNX_BOUNDARIES.mainProcessEnd)).toEqual([]);
    expect(planOutfitStatusAtEnd([], on({}), TNX_BOUNDARIES.exit)).toEqual([]);
  });
  it("アクト終了では書き換えない(故障・破壊はアクト終了で解除する)。無効の効果・もう持っていないアウトフィットも同じ", () => {
    const rows = outfitStatusAtEndRows("malfunction", ["w1"]);
    expect(planOutfitStatusAtEnd([ending("scene", rows)], items, TNX_BOUNDARIES.actEnd)).toEqual([]);
    expect(planOutfitStatusAtEnd([ending("scene", rows, { disabled: true })], items, TNX_BOUNDARIES.exit)).toEqual([]);
    expect(planOutfitStatusAtEnd([ending("scene", outfitStatusAtEndRows("malfunction", ["gone"]))], items, TNX_BOUNDARIES.exit)).toEqual([]);
  });
});

describe("［BS：捕縛］を付けるときに相手の武器を複数選ぶ", () => {
  const capture = { name: "捕縛", statuses: ["capture"], flags: { [SYS]: { conditions: { capture: { targetWeapon: "" } } } } };
  it("捕縛の効果を見分ける(ほかの BS は対象外)", () => {
    expect(hasWeaponCondition(capture)).toBe(true);
    expect(hasWeaponCondition({ statuses: ["pressure"] })).toBe(false);
  });
  it("候補は生身と相手の武器", () => {
    expect(captureWeaponChoices(items)).toEqual([{ id: "", name: "生身" }, { id: "w1", name: "刀" }, { id: "w2", name: "銃" }, { id: "ammo", name: "強装弾" }]);
  });
  it("選んだ武器ごとに、その武器を対象にした捕縛の効果を作る", () => {
    const list = captureGrantDataList(capture, ["w1", "w2"]);
    expect(list.map(d => d.flags[SYS].conditions.capture.targetWeapon)).toEqual(["w1", "w2"]);
    expect(capture.flags[SYS].conditions.capture.targetWeapon).toBe(""); // 元の効果は変えない
  });
});
