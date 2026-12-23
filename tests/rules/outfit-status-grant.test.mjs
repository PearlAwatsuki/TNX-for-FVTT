import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 選んだアウトフィットを［故障］［破壊］にする書き換えと、捕縛の対象
const {
  OUTFIT_STATUS_GRANTS, outfitStatusUpdates,
  hasWeaponCondition, captureWeaponChoices, captureGrantDataList,
} = await import("../../scripts/rules/outfit-status-grant.mjs");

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

describe("アウトフィットを［故障］／［破壊］にする", () => {
  it("［故障］と［破壊］で書き換える項目が決まっている", () => {
    expect(OUTFIT_STATUS_GRANTS.malfunction.field).toBe("system.isMalfunction");
    expect(OUTFIT_STATUS_GRANTS.destroy.field).toBe("system.isDestroyed");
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
