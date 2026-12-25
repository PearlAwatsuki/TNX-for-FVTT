/**
 * @fileoverview アウトフィットタブの列値・グループ分けのテスト。
 *
 * これらは Foundry なしで動かせる純粋関数。
 *
 * 共通の性質: {mode,value} 形式のフィールドは **mode が value のときだけ数値を出し、それ以外は
 * "-"**(なし/解説参照/制御値 は数値にならない)。実効値(total=AE・改造込み)があればそちらを出す。
 */

import { describe, it, expect } from "vitest";
import {
  computeColValue, computeCombinedColValue, displayGroupKey, optionConsumption,
  prepareOutfitGroups, preparePartOccupancy,
  OUTFIT_GROUP_CONFIG,
} from "../../scripts/actor/outfit-tab.mjs";
import { OUTFIT_CATEGORIES } from "../../scripts/data/item/outfit-categories.mjs";

/** {mode,value} フィールドを作る。 */
const mv = (value, over = {}) => ({ mode: "value", value, ...over });

describe("computeColValue()（アウトフィット行の列の値）", () => {
  it("実効値(total)があれば素値より優先する（AE・改造込みの値を出す）", () => {
    expect(computeColValue("guard", { guardValue: mv(2, { total: 5 }) })).toBe("5");
    expect(computeColValue("hack", { hack: mv(1, { total: 4 }) })).toBe("4");
    // total が 0 でも「値がある」ので 0 を出す(?? で拾うため 0 が消えない)
    expect(computeColValue("guard", { guardValue: mv(3, { total: 0 }) })).toBe("0");
  });

  it("mode が value でなければ数値を出さない（なし・解説参照・制御値）", () => {
    for (const mode of ["none", "reference", "control"]) {
      expect(computeColValue("guard", { guardValue: { mode, value: 9, total: 9 } })).toBe(({ none: "-", reference: "解説参照", control: "制御値" })[mode]);
    }
    expect(computeColValue("guard", {})).toBe("-");
  });

  it("隠匿値／登場ペナルティは両方なければ「-」・片方だけでも併記する", () => {
    expect(computeColValue("hide", {})).toBe("-");
    expect(computeColValue("hide", { hide: mv(2) })).toBe("2／-");
    expect(computeColValue("hide", { appearancePenalty: mv(-1) })).toBe("-／-1");
    expect(computeColValue("hide", { hide: mv(2), appearancePenalty: mv(-1) })).toBe("2／-1");
  });

  it("偽装されている隠匿値は（ ）、括弧内の値を持つ隠匿値は両方を出す（隠匿値には切り替えが無い）", () => {
    expect(computeColValue("hide", { hide: mv(20), isDisguisedHide: true, appearancePenalty: mv(-1) })).toBe("（20）／-1");
    expect(computeColValue("hide", { hide: mv(12), brackets: [{ param: "hide", value: 16 }] })).toBe("12（16）／-");
    expect(computeColValue("hide", { hide: { mode: "none" }, brackets: [{ param: "hide", value: 7 }] })).toBe("-（7）／-");
  });

  it("ゴーストのとき読み飛ばす CS 修正は、説明タブと同じ（ ）を付ける", () => {
    expect(computeColValue("cs", { combatSpeedMod: mv(-20), combatSpeedModGhostIgnore: true })).toBe("（-20）");
    expect(computeColValue("cs", { combatSpeedMod: mv(0) })).toBe("0");
  });

  it("攻撃力は「種別+値」・種別が無ければ「-」（値だけでは列に出さない）", () => {
    expect(computeColValue("attack", { attack: { damageType: "P", value: 3 } })).toBe("P+3");
    expect(computeColValue("attack", { attack: { value: 3 } })).toBe("-");
    // 実効種別(damageTypeTotal)と実効値(total)を優先する
    expect(computeColValue("attack", {
      attack: { damageType: "P", damageTypeTotal: "S", value: 3, total: 6 },
    })).toBe("S+6");
    // 値なしは 0 として出す(種別があるなら列は埋まる)
    expect(computeColValue("attack", { attack: { damageType: "I" } })).toBe("I+0");
  });

  it("防御力は S／P／I の 3 つ組・mode が value のときだけ", () => {
    const d = { mode: "value", S_defence: 1, P_defence: 2, I_defence: 3 };
    expect(computeColValue("defence", { defence: d })).toBe("1／2／3");
    expect(computeColValue("defence", { defence: { ...d, S_total: 4, I_total: 9 } })).toBe("4／2／9");
    expect(computeColValue("defence", { defence: { ...d, mode: "none" } })).toBe("-");
  });

  it("スロット列は種別(normal/software/hardware)で引き当てる", () => {
    const sys = { slots: [
      { kind: "normal",   count: mv(2) },
      { kind: "software", count: mv(3) },
      { kind: "hardware", count: mv(4) },
    ] };
    expect(computeColValue("slot", sys)).toBe("2");
    expect(computeColValue("soft", sys)).toBe("3");
    expect(computeColValue("hard", sys)).toBe("4");
    // 該当種別が無い行は "-"（他種別の値を借りない）
    expect(computeColValue("soft", { slots: [{ kind: "normal", count: mv(2) }] })).toBe("-");
    expect(computeColValue("slot", {})).toBe("-");
  });

  it("住宅施設の登場目標値・セキュリティは実効値 → Total → 素値 → 0 の順に拾う", () => {
    expect(computeColValue("appearance", { appearanceTarget: 8 }, null)).toBe("8");
    expect(computeColValue("appearance", { appearanceTarget: 8, appearanceTargetTotal: 10 }, null)).toBe("10");
    expect(computeColValue("appearance", { appearanceTarget: 8 }, { appearanceTarget: 12 })).toBe("12");
    expect(computeColValue("appearance", {}, null)).toBe("0");
    expect(computeColValue("security", { cyberSecurity: 1, analogSecurity: 2 }, null)).toBe("1／2");
    expect(computeColValue("security", {cyberSecurity:0, cyberSecurityMode:"none", analogSecurity:7}, {cyberSecurity:10,analogSecurity:9})).toBe("-／9");
    expect(computeColValue("security", {cyberSecurity:0, analogSecurity:0}, null)).toBe("0／0");

    expect(computeColValue("security", {}, { cyberSecurity: 5 })).toBe("5／0");
  });

  it("射程は min が未設定・none なら出さない", () => {
    expect(computeColValue("range", { range: { min: "none", max: "none" } })).toBe("-");
    expect(computeColValue("range", {})).toBe("-");
  });

  it("知らない列キーは「-」（列を増やしても既存行が壊れない）", () => {
    expect(computeColValue("nosuchColumn", { guardValue: mv(3) })).toBe("-");
  });
});

describe("computeCombinedColValue()（コンバイン合成後の列の値）", () => {
  // combine.params[列] が "2" なら元アイテム2、それ以外は元アイテム1 の値を採る
  const combiner = (params = {}, appearance = "1") => ({ system: { combine: { params, appearance } } });
  const src = (sys) => ({ system: sys });
  const s1 = src({ guardValue: mv(2) });
  const s2 = src({ guardValue: mv(7) });

  it("params の指定どおりに元アイテムを選ぶ（既定は元1）", () => {
    expect(computeCombinedColValue("guard", combiner(), s1, s2, null)).toBe("2");
    expect(computeCombinedColValue("guard", combiner({ guardValue: "2" }), s1, s2, null)).toBe("7");
    expect(computeCombinedColValue("guard", combiner({ guardValue: "1" }), s1, s2, null)).toBe("2");
  });

  it("片方にしか欄が無ければ、選択に関わらずある方の値（ルール「片方にしかなければそのまま適用」）", () => {
    expect(computeCombinedColValue("guard", combiner({ guardValue: "2" }), s1, src({}), null)).toBe("2");
    expect(computeCombinedColValue("control", combiner(), src({}), src({ controlMod: mv(-1) }), null)).toBe("-1");
  });
  it("両方に欄があれば、選んだ側が「-」でも選んだ側", () => {
    expect(computeCombinedColValue("guard", combiner({ guardValue: "2" }), s1, src({ guardValue: { mode: "none", value: 0 } }), null)).toBe("-");
  });

  it("実効値(total)は合成行でも効く（AE がコンバイン行にだけ乗らない不具合の再発防止）", () => {
    expect(computeCombinedColValue("guard", combiner(),
      src({ guardValue: mv(2, { total: 9 }) }), s2, null)).toBe("9");
  });

  // 隠匿値だけは他の列と形が違う: 「見た目元の隠(コンバイナー自身の隠)／選んだ元の登場ペナルティ」。
  // 見た目をどちらから採るかは params でなく combine.appearance が決める(既定は元1)
  it("隠匿値は 見た目元の隠(コンバイナーの隠)／登場ペナルティ の形", () => {
    const c = (appearance) => ({ system: { combine: { params: {}, appearance }, hide: mv(-3) } });
    const a = src({ hide: mv(1), appearancePenalty: mv(-2) });
    const b = src({ hide: mv(5) });
    expect(computeCombinedColValue("hide", c("1"), a, b, null)).toBe("1(-3)／-2");
    expect(computeCombinedColValue("hide", c("2"), a, b, null)).toBe("5(-3)／-2");
  });

  it("隠匿値は 3 つとも値が無いときだけ「-」に畳む", () => {
    const c = { system: { combine: { params: {}, appearance: "1" } } };
    expect(computeCombinedColValue("hide", c, src({}), src({}), null)).toBe("-");
    // 見た目元が偽装されていれば、その隠匿値に（ ）
    expect(computeCombinedColValue("hide", c, src({ hide: mv(20), isDisguisedHide: true }), src({}), null)).toBe("（20）(-)／-");
  });
});

describe("displayGroupKey()（大分類 → 表示グループ）", () => {
  it("アイテム・サービスは「その他」にまとめる", () => {
    expect(displayGroupKey("item")).toBe("other");
    expect(displayGroupKey("service")).toBe("other");
  });

  it("未設定も「その他」（分類なしの行が消えない）", () => {
    expect(displayGroupKey("")).toBe("other");
    expect(displayGroupKey(null)).toBe("other");
    expect(displayGroupKey(undefined)).toBe("other");
  });

  it("それ以外の大分類はそのままグループになる", () => {
    for (const k of ["weapon", "armor", "cyberware", "tron", "vehicle", "housing"]) {
      expect(displayGroupKey(k)).toBe(k);
    }
  });

  // 大分類が増えたときに「表示先の無い行」が生まれるのを防ぐ。分類の一覧を直書きせず
  // OUTFIT_CATEGORIES から取るので、分類を足してグループを足し忘れればここで落ちる
  it("すべての大分類が、存在するグループへ落ちる", () => {
    const groups = new Set(OUTFIT_GROUP_CONFIG.map(c => c.key));
    for (const major of Object.keys(OUTFIT_CATEGORIES)) {
      expect(groups.has(displayGroupKey(major))).toBe(true);
    }
    expect(groups.has(displayGroupKey(""))).toBe(true);   // 未設定も行き先がある
  });

  // 逆向き: グループの sourceKeys に書かれた大分類は、displayGroupKey がそのグループへ
  // 落とすものと一致していなければならない(2 箇所に同じ対応表があるため、片方だけ直すと崩れる)
  it("グループの sourceKeys と displayGroupKey の対応が一致する", () => {
    for (const g of OUTFIT_GROUP_CONFIG) {
      for (const major of g.sourceKeys) expect(displayGroupKey(major)).toBe(g.key);
    }
  });
});

describe("optionConsumption()（オプションが装備先で消費するスロット数）", () => {
  const part = (rows) => ({ part: rows });

  it("option 行の slots を採る", () => {
    expect(optionConsumption(part([{ kind: "option", slots: 2 }]))).toBe(2);
  });

  it("解説参照でも中身が option ならオプション行として扱う", () => {
    expect(optionConsumption(part([{ kind: "reference", refSubKind: "option", slots: 3 }]))).toBe(3);
  });

  it("0 は非消費として保つ（既定 1 に化けない＝武器0 等）", () => {
    expect(optionConsumption(part([{ kind: "option", slots: 0 }]))).toBe(0);
  });

  it("負の指定は 0 に丸める（占有を減らす方向には使えない）", () => {
    expect(optionConsumption(part([{ kind: "option", slots: -5 }]))).toBe(0);
  });

  it("オプション行が無い・数でない・part が配列でなければ既定 1", () => {
    expect(optionConsumption(part([{ kind: "bodyPart", slots: 4 }]))).toBe(1);
    expect(optionConsumption(part([{ kind: "option", slots: "ー" }]))).toBe(1);
    expect(optionConsumption(part([{ kind: "option" }]))).toBe(1);
    expect(optionConsumption({})).toBe(1);
    expect(optionConsumption({ part: null })).toBe(1);
  });

  it("最初のオプション行だけを見る（複数あっても合算しない）", () => {
    expect(optionConsumption(part([
      { kind: "option", slots: 1 },
      { kind: "option", slots: 5 },
    ]))).toBe(1);
  });
});

describe("住宅アクセサリ(housingAccessory)のスロット消費免除", () => {
  const createTestActor = (options = []) => {
    const residenceItem = {
      id: "res1",
      name: "セーフハウス",
      type: "residence",
      system: {
        majorCategory: "housing",
        minorCategory: "residence",
        isPrepared: true,
        isCarrying: true,
        slots: [{ kind: "normal", count: { mode: "value", value: 2 } }],
      },
    };
    const items = [residenceItem, ...options];
    items.get = (id) => items.find((i) => i.id === id);
    return {
      system: { partSlotsEffective: [] },
      items,
    };
  };

  const accessoryItem = {
    id: "acc1",
    name: "防犯カメラ",
    type: "general",
    system: {
      majorCategory: "housing",
      minorCategory: "housingAccessory",
      isOption: true,
      parentItemId: "res1",
      parentSlotKind: "normal",
      isPrepared: true,
      isPreparedEffective: true,
      isCarrying: true,
      part: [{ kind: "option", slots: 1 }],
    },
  };

  const normalOptionItem = {
    id: "opt1",
    name: "秘密シェルター",
    type: "general",
    system: {
      majorCategory: "housing",
      minorCategory: "housingOption",
      isOption: true,
      parentItemId: "res1",
      parentSlotKind: "normal",
      isPrepared: true,
      isPreparedEffective: true,
      isCarrying: true,
      part: [{ kind: "option", slots: 1 }],
    },
  };

  it("preparePartOccupancy: 住宅アクセサリは hostOptions に含まれずスロットを消費しない", () => {
    const actorWithAccessory = createTestActor([accessoryItem]);
    const resAccessory = preparePartOccupancy(actorWithAccessory);
    expect(resAccessory.hostChips).toHaveLength(1);
    expect(resAccessory.hostChips[0]).toMatchObject({
      label: "住宅施設",
      used: 0,
      capacity: 2,
    });

    const actorWithBoth = createTestActor([accessoryItem, normalOptionItem]);
    const resBoth = preparePartOccupancy(actorWithBoth);
    expect(resBoth.hostChips).toHaveLength(1);
    expect(resBoth.hostChips[0]).toMatchObject({
      label: "住宅施設",
      used: 1,
      capacity: 2,
    });
  });

  it("prepareOutfitGroups: 住宅アクセサリはホストの slotGauges で消費としてカウントされない", async () => {
    globalThis.foundry.applications.ux ??= { TextEditor: { enrichHTML: async (t) => t } };

    const actorWithAccessory = createTestActor([accessoryItem]);
    const groupsAcc = await prepareOutfitGroups(actorWithAccessory);
    const housingGroupAcc = groupsAcc.find((g) => g.key === "housing");
    const resRowAcc = housingGroupAcc.items.find((i) => i._id === "res1");
    expect(resRowAcc.slotGauges).toBeDefined();
    expect(resRowAcc.slotGauges[0]).toMatchObject({
      kind: "normal",
      used: 0,
      capacity: 2,
    });

    const actorWithBoth = createTestActor([accessoryItem, normalOptionItem]);
    const groupsBoth = await prepareOutfitGroups(actorWithBoth);
    const housingGroupBoth = groupsBoth.find((g) => g.key === "housing");
    const resRowBoth = housingGroupBoth.items.find((i) => i._id === "res1");
    expect(resRowBoth.slotGauges).toBeDefined();
    expect(resRowBoth.slotGauges[0]).toMatchObject({
      kind: "normal",
      used: 1,
      capacity: 2,
    });
  });
});


describe("オプションを並べる表", () => {
  const slot = (value, kind = "normal") => [{ kind, count: { mode: "value", value } }];
  const item = (id, type, system) => ({ id, name: id, type, system: { isPrepared: true, isPreparedEffective: true, isCarrying: true, slots: [], part: [], ...system } });
  const option = (id, type, parentItemId, system) => item(id, type, { isOption: true, parentItemId, parentSlotKind: "normal", part: [{ kind: "option", slots: 1 }], ...system });
  const actorOf = (...items) => { items.get = (id) => items.find((i) => i.id === id); return { system: { partSlotsEffective: [] }, items }; };
  const car = () => item("車", "vehicle", { majorCategory: "vehicle", minorCategory: "drone", slots: slot(5) });
  const gun = (over = {}) => option("砲", "weapon", "車", { majorCategory: "weapon", minorCategory: "mounted", slots: slot(1), ...over });
  const ammo = (over = {}) => option("弾", "weapon", "砲", { majorCategory: "weapon", minorCategory: "specialAmmo", ...over });
  const stirrup = () => option("鐙", "general", "車", { majorCategory: "vehicle", minorCategory: "vehicleOption" });
  const rowsOf = async (...items) => (await prepareOutfitGroups(actorOf(...items))).flatMap((g) => g.items.map((row) => ({ group: g.key, columns: g.columns.map((c) => c.key), ...row })));
  const places = (rows) => rows.map((r) => [r.group, r._id, r.depth ?? 0]);

  it("装備先と同じ表のものは、装備先の下に並べる。表が違うもの（ヴィークルに準備した搭載兵器）は、自分の表に残す", async () => {
    expect(places(await rowsOf(car(), gun(), stirrup(), ammo()))).toEqual([
      ["weapon", "砲", 0], ["weapon", "弾", 1], ["vehicle", "車", 0], ["vehicle", "鐙", 1]]);
  });
  it("列は、どの行も並べた表の列", async () => {
    const rows = await rowsOf(car(), gun(), stirrup(), ammo());
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row.colValues.map((c) => c.key)).toEqual(row.columns);
  });
  it("自分の表に残したものには、装備先の名前を添える。準備していなければ添えない", async () => {
    const hostNames = (rows) => rows.map((r) => r.hostName);
    expect(hostNames(await rowsOf(car(), gun(), stirrup(), ammo()))).toEqual(["車", "", "", ""]);
    expect(hostNames(await rowsOf(car(), gun({ isPrepared: false, isPreparedEffective: false })))).toEqual(["", ""]);
  });
  it("スロットの使用数には、表が違うものも数える", async () => {
    const rows = await rowsOf(car(), gun(), stirrup(), ammo());
    expect(rows.find((r) => r._id === "車").slotGauges).toMatchObject([{ kind: "normal", used: 2, capacity: 5 }]);
    expect(rows.find((r) => r._id === "砲").slotGauges).toMatchObject([{ kind: "normal", used: 1, capacity: 1 }]);
    expect(preparePartOccupancy(actorOf(car(), gun(), stirrup(), ammo())).hostChips).toMatchObject([{ used: 2, capacity: 5 }, { used: 1, capacity: 1 }]);
  });
  it("オプションに装備したものは、さらにその下に並べる（タップ → 外部拡張キット → ソフトウェア）", async () => {
    const tron = { majorCategory: "tron", minorCategory: "tap" };
    const rows = await rowsOf(item("タップ", "tap", { ...tron, slots: slot(3, "software") }),
      option("拡張キット", "tap", "タップ", { ...tron, slots: slot(1, "software") }), option("ソフト2", "general", "タップ", tron), option("ソフト1", "general", "拡張キット", tron));
    expect(places(rows)).toEqual([["tron", "タップ", 0], ["tron", "拡張キット", 1], ["tron", "ソフト1", 2], ["tron", "ソフト2", 1]]);
    expect(rows.map((r) => !!r.isLastOption)).toEqual([false, false, true, true]);
    // まだ下に続く線(タップ → ソフト2)は、間にはさまるソフト1の行にも通す
    expect(rows.map((r) => r.traces ?? [])).toEqual([[], [], [1], []]);
  });
  it("装備先の準備が外れていても、準備したままのオプションの準備は外せる（兵器化）", async () => {
    const off = { isPrepared: false, isPreparedEffective: false };
    const rows = await rowsOf(car(), gun(off), ammo());
    expect(rows.find((r) => r._id === "弾").prepareToggleDisabled).toBe(false);
    const waiting = await rowsOf(car(), gun(off), ammo(off));
    expect(waiting.find((r) => r._id === "弾").prepareToggleDisabled).toBe(true);
  });
});
