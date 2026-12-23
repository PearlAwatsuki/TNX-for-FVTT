import { describe, it, expect } from "vitest";
import {
  computePartOccupancy, computeHostOccupancy, formatOptionLabel, formatPartDesignation,
  joinPartDesignations, buildEffectivePartSlots, findPartLabelByKey, findPartKeyByLabel,
  resolvePartRowsForDisplay, resolvePartAdditions, matchesHostDescriptor, OUTFIT_NAME_SLOT_KIND,
} from "../../../scripts/data/item/part-helpers.mjs";

/** body part 行を作るヘルパー */
const body = (value, slots = 1, extra = {}) => ({ kind: "bodyPart", value, slots, ...extra });
/** 準備済みアウトフィットを作るヘルパー */
const prepared = (part, extra = {}) => ({ isPrepared: true, part, ...extra });

describe("computePartOccupancy()", () => {
  it("基本: 占有を実スロットへ集計し used/free/over を返す", () => {
    const partSlots = [{ value: "片手持ち", count: 2 }, { value: "頭部", count: 1 }];
    const outfits = [prepared([body("片手持ち", 1)]), prepared([body("頭部", 1)])];
    const { slots } = computePartOccupancy(partSlots, outfits);
    const hand = slots.find((s) => s.label === "片手持ち");
    expect(hand).toMatchObject({ count: 2, used: 1, free: 1, over: false });
    expect(slots.find((s) => s.label === "頭部")).toMatchObject({ used: 1, free: 0, over: false });
  });

  it("超過: used > count で over=true・free は負", () => {
    const { slots } = computePartOccupancy(
      [{ value: "武器", count: 1 }],
      [prepared([body("武器", 2)])]
    );
    expect(slots[0]).toMatchObject({ count: 1, used: 2, free: -1, over: true });
  });

  it("エイリアス: 両手持ち=片手持ち×2 を実部位へ展開する(エイリアス自身は slot に出ない)", () => {
    const partSlots = [
      { value: "片手持ち", count: 2 },
      { value: "両手持ち", occupiesOther: true, targetPart: "片手持ち", targetCount: 2 },
    ];
    const { slots } = computePartOccupancy(partSlots, [prepared([body("両手持ち", 1)])]);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ label: "片手持ち", count: 2, used: 2, free: 0, over: false });
  });

  it("エイリアスは消費数倍率も掛かる(両手持ち×2 = 片手持ち4)", () => {
    const partSlots = [
      { value: "片手持ち", count: 2 },
      { value: "両手持ち", occupiesOther: true, targetPart: "片手持ち", targetCount: 2 },
    ];
    const { slots } = computePartOccupancy(partSlots, [prepared([body("両手持ち", 2)])]);
    expect(slots[0]).toMatchObject({ used: 4, over: true });
  });

  it("非消費: slots=0 は数えない", () => {
    const { slots } = computePartOccupancy([{ value: "武器", count: 1 }], [prepared([body("武器", 0)])]);
    expect(slots[0].used).toBe(0);
  });

  it("非消費: 小分類=住宅アクセサリは数えない", () => {
    const { slots } = computePartOccupancy(
      [{ value: "頭部", count: 1 }],
      [prepared([body("頭部", 1)], { minorCategory: "housingAccessory" })]
    );
    expect(slots[0].used).toBe(0);
  });

  it("非消費: 任意(部位全体 partOptional)は数えない", () => {
    const { slots, unlisted } = computePartOccupancy(
      [{ value: "指", count: 2 }],
      [prepared([body("指", 1)], { partOptional: true })]
    );
    expect(slots[0].used).toBe(0);
    expect(unlisted).toHaveLength(0);
  });

  it("準備していないアウトフィットは数えない", () => {
    const { slots } = computePartOccupancy(
      [{ value: "武器", count: 1 }],
      [{ isPrepared: false, part: [body("武器", 1)] }]
    );
    expect(slots[0].used).toBe(0);
  });

  it("relation=or: 装備先トグル(partOrChoice)で選んだ1行だけ占有", () => {
    const partSlots = [{ value: "片腕", count: 2 }, { value: "片脚", count: 2 }];
    const outfit = prepared([body("片腕", 1), body("片脚", 1)], { partRelation: "or", partOrChoice: 1 });
    const { slots } = computePartOccupancy(partSlots, [outfit]);
    expect(slots.find((s) => s.label === "片腕").used).toBe(0);
    expect(slots.find((s) => s.label === "片脚").used).toBe(1);
  });

  it("relation=and: 全行を占有(電脳+籠手)", () => {
    const partSlots = [{ value: "電脳", count: 1 }, { value: "籠手", count: 1 }];
    const outfit = prepared([body("電脳", 1), body("籠手", 1)], { partRelation: "and" });
    const { slots } = computePartOccupancy(partSlots, [outfit]);
    expect(slots.find((s) => s.label === "電脳").used).toBe(1);
    expect(slots.find((s) => s.label === "籠手").used).toBe(1);
  });

  it("解説参照: 実部位 refSubKind=bodyPart は占有に数える", () => {
    const outfit = prepared([{ kind: "reference", refSubKind: "bodyPart", value: "頭部", slots: 1 }]);
    const { slots } = computePartOccupancy([{ value: "頭部", count: 1 }], [outfit]);
    expect(slots[0].used).toBe(1);
  });

  it("オプション(kind=option)は身体スロットを占有しない(別系統)", () => {
    const outfit = prepared([{ kind: "option", hostMajor: "weapon", slots: 1 }]);
    const { slots } = computePartOccupancy([{ value: "武器", count: 1 }], [outfit]);
    expect(slots[0].used).toBe(0);
  });

  it("プリセット未掲載ラベルへの消費は unlisted に分離(非カウント枠)", () => {
    const { slots, unlisted } = computePartOccupancy(
      [{ value: "脳下垂体", count: 1 }],
      [prepared([body("下垂体", 1)])]
    );
    expect(slots[0].used).toBe(0);
    expect(unlisted).toEqual([{ label: "下垂体", used: 1 }]);
  });
});

const opt = (extra) => ({ kind: "option", slots: 1, ...extra });

describe("formatOptionLabel()", () => {
  it("大分類レベル(武器): 大分類名・小分類は括弧で絞る", () => {
    expect(formatOptionLabel(opt({ hostMajor: "weapon" }))).toBe("武器");
    expect(formatOptionLabel(opt({ hostMajor: "weapon", hostMinor: "melee" }))).toBe("武器(白兵武器)");
  });

  it("武器: 非消費(slots0)は名前直後・括弧の前に数字(武器0(白兵武器))", () => {
    expect(formatOptionLabel(opt({ hostMajor: "weapon", hostMinor: "melee", slots: 0 }))).toBe("武器0(白兵武器)");
  });

  it("武器: 除外は括弧内『以外』(武器(搭載兵器以外))", () => {
    expect(formatOptionLabel(opt({ hostMajor: "weapon", hostMinor: "mounted", hostMinorExclude: true })))
      .toBe("武器(搭載兵器以外)");
  });

  it("武器: その他特徴は括弧(武器(レーザー武器)/武器(サイバーウェア))", () => {
    expect(formatOptionLabel(opt({ hostMajor: "weapon", hostFeature: "isLaser" }))).toBe("武器(レーザー武器)");
    expect(formatOptionLabel(opt({ hostMajor: "weapon", hostFeature: "isCyber" }))).toBe("武器(サイバーウェア)");
  });

  it("小分類レベル(ヴィークル): 小分類名のまま(船舶。ヴィークル(船舶)ではない)", () => {
    expect(formatOptionLabel(opt({ hostMajor: "vehicle", hostMinor: "ship" }))).toBe("船舶");
  });

  it("小分類レベル: タップ / IANUS", () => {
    expect(formatOptionLabel(opt({ hostMajor: "tron", hostMinor: "tap" }))).toBe("タップ");
    expect(formatOptionLabel(opt({ hostMajor: "cyberware", hostMinor: "ianus" }))).toBe("IANUS");
  });

  it("タップのソフト/ハードはルール表示では「タップ」のみ(種別区別 タップ/ソフトウェア は占有リスト専用)", () => {
    expect(formatOptionLabel(opt({ hostMajor: "tron", hostMinor: "software" }))).toBe("タップ");
    expect(formatOptionLabel(opt({ hostMajor: "tron", hostMinor: "hardware" }))).toBe("タップ");
    expect(formatOptionLabel(opt({ hostMajor: "tron", hostMinor: "software", slots: 2 }))).toBe("タップ2");
  });

  it("アイテム名あり: 名前を表示(数字も付く)", () => {
    expect(formatOptionLabel(opt({ hostName: "アサルトナーヴス" }))).toBe("アサルトナーヴス");
    expect(formatOptionLabel(opt({ hostName: "アサルトナーヴス", slots: 0 }))).toBe("アサルトナーヴス0");
  });

  it("特殊弾は大例外: 「武器」に畳まず「特殊弾」。ホスト名ありは「特殊弾(スリング)」", () => {
    expect(formatOptionLabel(opt({ hostMajor: "weapon", hostMinor: "specialAmmo" }))).toBe("特殊弾");
    expect(formatOptionLabel(opt({ hostMajor: "weapon", hostMinor: "specialAmmo", hostName: "スリング" })))
      .toBe("特殊弾(スリング)");
    // 数字は種別の直後・ホスト名括弧の前
    expect(formatOptionLabel(opt({ hostMajor: "weapon", hostMinor: "specialAmmo", slots: 0 }))).toBe("特殊弾0");
  });
});

describe("formatPartDesignation()", () => {
  const bp = (value, slots = 1, extra = {}) => ({ kind: "bodyPart", value, slots, ...extra });

  it("単一: 部位名のみ。身体部位は数字を付けない(片手持ち2 とはしない)", () => {
    expect(formatPartDesignation([bp("頭部")])).toBe("頭部");
    expect(formatPartDesignation([bp("片手持ち", 2)])).toBe("片手持ち");
  });

  it("and: 「A+B」(電脳+籠手)", () => {
    expect(formatPartDesignation([bp("電脳"), bp("籠手")], "and")).toBe("電脳+籠手");
  });

  it("or 身体部位: 「A、もしくはB」", () => {
    expect(formatPartDesignation([bp("片腕"), bp("片脚")], "or")).toBe("片腕、もしくは片脚");
  });

  it("or スロット持ちホスト(オプション): 「A／B」", () => {
    const part = [opt({ hostMajor: "tron", hostMinor: "pocketron" }), opt({ hostMajor: "tron", hostMinor: "tap" })];
    expect(formatPartDesignation(part, "or")).toBe("ポケットロン／タップ");
  });

  it("任意(部位全体): 「任意(指)」/ 素の任意は「任意」", () => {
    expect(formatPartDesignation([bp("指")], "and", true)).toBe("任意(指)");
    expect(formatPartDesignation([], "and", true)).toBe("任意");
  });

  it("任意＋その他: 「任意(武器、防具など)」(任意は part 全体・その他は行)", () => {
    const part = [
      { kind: "other", value: "" },
      opt({ hostMajor: "weapon" }),
      opt({ hostMajor: "armor" }),
    ];
    expect(formatPartDesignation(part, "or", true)).toBe("任意(武器、防具など)");
  });

  it("解説参照は常に「解説参照」", () => {
    expect(formatPartDesignation([{ kind: "reference", refSubKind: "bodyPart", value: "頭部", slots: 1 }]))
      .toBe("解説参照");
  });

  it("部位なし(none/空)は「-」", () => {
    expect(formatPartDesignation([])).toBe("-");
    expect(formatPartDesignation([{ kind: "none" }])).toBe("-");
  });
});

describe("joinPartDesignations()（コンバイン合成の部位併記）", () => {
  const bp = (value, slots = 1) => ({ kind: "bodyPart", value, slots });

  it("ルールブックの表記法則「部位1+部位2」で連結する(「、」ではない)", () => {
    const s1 = { part: [bp("片手持ち")], partRelation: "and" };
    const s2 = { part: [bp("籠手")], partRelation: "and" };
    expect(joinPartDesignations([s1, s2])).toBe("片手持ち+籠手");
  });

  it("片方が「-」なら残る方のみ、両方「-」なら「-」", () => {
    const s1 = { part: [bp("頭部")], partRelation: "and" };
    const none = { part: [], partRelation: "and" };
    expect(joinPartDesignations([s1, none])).toBe("頭部");
    expect(joinPartDesignations([none, none])).toBe("-");
  });
});

describe("computeHostOccupancy()", () => {
  /** スロット保有ホスト */
  const host = (id, name, slots) => ({ id, name, slots });
  /** オプション(装備先指定済み) */
  const opt = (name, parentItemId, parentSlotKind, slots = 1) =>
    ({ name, parentItemId, parentSlotKind, slots });

  it("基本: ホストの normal スロットにオプションの消費を当て used/free/over を返す", () => {
    const rows = computeHostOccupancy(
      [host("w1", "雷神刀", [{ kind: "normal", count: 2 }])],
      [opt("特殊弾", "w1", "normal", 1)]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hostId: "w1", hostName: "雷神刀", kind: "normal",
      capacity: 2, used: 1, free: 1, over: false,
    });
  });

  it("超過: used > capacity で over=true・free は負", () => {
    const rows = computeHostOccupancy(
      [host("w1", "拳銃", [{ kind: "normal", count: 1 }])],
      [opt("A", "w1", "normal", 1), opt("B", "w1", "normal", 1)]
    );
    expect(rows[0]).toMatchObject({ capacity: 1, used: 2, free: -1, over: true });
  });

  it("消費数: 部位表記の数字を消費(武器2=2)、0=非消費、未指定は1", () => {
    const rows = computeHostOccupancy(
      [host("w1", "ホスト", [{ kind: "normal", count: 5 }])],
      [opt("二枠", "w1", "normal", 2), opt("非消費", "w1", "normal", 0),
       { name: "既定", parentItemId: "w1", parentSlotKind: "normal" }]
    );
    expect(rows[0].used).toBe(3); // 2 + 0 + 1
  });

  it("種別を区別: IANUS の意識3種は別容量・別占有で集計する", () => {
    const rows = computeHostOccupancy(
      [host("i1", "IANUS", [
        { kind: "normal", count: 2 },
        { kind: "surface", count: 1 },
        { kind: "deep", count: 1 },
      ])],
      [opt("表層アプリ", "i1", "surface", 1), opt("通常オプション", "i1", "normal", 1)]
    );
    expect(rows.find((r) => r.kind === "surface")).toMatchObject({ capacity: 1, used: 1, over: false });
    expect(rows.find((r) => r.kind === "normal")).toMatchObject({ capacity: 2, used: 1, over: false });
    expect(rows.find((r) => r.kind === "deep")).toMatchObject({ capacity: 1, used: 0, over: false });
  });

  it("ソフト/ハードを区別: タップの software/hardware は別枠", () => {
    const rows = computeHostOccupancy(
      [host("t1", "タップ", [
        { kind: "software", count: 2 },
        { kind: "hardware", count: 1 },
      ])],
      [opt("ソフトA", "t1", "software", 1), opt("ハードB", "t1", "hardware", 1)]
    );
    expect(rows.find((r) => r.kind === "software")).toMatchObject({ used: 1, free: 1 });
    expect(rows.find((r) => r.kind === "hardware")).toMatchObject({ used: 1, free: 0 });
  });

  it("スロット0/無スロットのホストは拾わない(使えるスロットが無い)", () => {
    // 無スロット(slots 空): オプションがあっても行を出さない
    expect(computeHostOccupancy([host("s1", "無スロット", [])], [opt("A", "s1", "", 1)]))
      .toHaveLength(0);
    // 全スロット容量0: 同上
    expect(computeHostOccupancy(
      [host("s2", "0スロット", [{ kind: "normal", count: 0 }])],
      [opt("B", "s2", "normal", 1)]
    )).toHaveLength(0);
  });

  it("準備ゲート: 装備先が準備済みホスト一覧に無いオプションは数えない", () => {
    const rows = computeHostOccupancy(
      [host("w1", "準備済み", [{ kind: "normal", count: 2 }])],
      [opt("孤児", "w_missing", "normal", 1), opt("正常", "w1", "normal", 1)]
    );
    const w1 = rows.find((r) => r.hostId === "w1");
    expect(w1.used).toBe(1);
    expect(rows.some((r) => r.hostId === "w_missing")).toBe(false);
  });

  it("容量0の種別は出さず、ホストに無い種別へのオプションは数えない", () => {
    const rows = computeHostOccupancy(
      [host("w1", "ホスト", [{ kind: "normal", count: 1 }, { kind: "software", count: 0 }])],
      [opt("別種別", "w1", "software", 1)]
    );
    // normal(容量1)のみ。software(容量0)とそこへのオプションは出さない
    expect(rows.map((r) => r.kind)).toEqual(["normal"]);
    expect(rows[0]).toMatchObject({ capacity: 1, used: 0 });
  });

  it("同ホスト・同種別の複数オプションは合算し occupants に列挙する", () => {
    const rows = computeHostOccupancy(
      [host("w1", "ホスト", [{ kind: "normal", count: 3 }])],
      [opt("A", "w1", "normal", 1), opt("B", "w1", "normal", 1)]
    );
    expect(rows[0].used).toBe(2);
    expect(rows[0].occupants.map((o) => o.name)).toEqual(["A", "B"]);
  });

  // ── 便宜スロット「アイテム名」(スロットなしホストへの名前指定装備) ──
  it("スロットなしホスト＋名前指定オプション(outfitName)は容量1の便宜スロットを占有する", () => {
    const rows = computeHostOccupancy(
      [host("t1", "特殊ツール", [])],
      [opt("専用オプション", "t1", OUTFIT_NAME_SLOT_KIND, 1)]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hostId: "t1", hostName: "特殊ツール", kind: OUTFIT_NAME_SLOT_KIND,
      capacity: 1, used: 1, free: 0, over: false,
    });
  });

  it("アイテム名スロットは容量1: 2個目は over(対象1つにつき1個の制限が占有で効く)", () => {
    const rows = computeHostOccupancy(
      [host("t1", "ツール", [])],
      [opt("A", "t1", OUTFIT_NAME_SLOT_KIND, 1), opt("B", "t1", OUTFIT_NAME_SLOT_KIND, 1)]
    );
    expect(rows[0]).toMatchObject({ kind: OUTFIT_NAME_SLOT_KIND, capacity: 1, used: 2, over: true });
  });

  it("アイテム名スロットは占有が発生したホストにだけ出す(非占有のスロットなし品には出さない)", () => {
    // オプションが載っていないスロットなしホストは行を出さない(0/1 のノイズを出さない)
    expect(computeHostOccupancy([host("t1", "ツール", [])], [])).toHaveLength(0);
    // 実スロットは(名前指定オプションが無くても 0/容量 を出す)
    const rows = computeHostOccupancy([host("w1", "武器", [{ kind: "normal", count: 1 }])], []);
    expect(rows).toEqual([expect.objectContaining({ kind: "normal", capacity: 1, used: 0 })]);
  });

  it("実スロット持ちホストに名前指定オプションが載れば、実スロット行＋アイテム名行を併記", () => {
    const rows = computeHostOccupancy(
      [host("w1", "銃", [{ kind: "normal", count: 2 }])],
      [opt("拡張", "w1", "normal", 1), opt("固有弾", "w1", OUTFIT_NAME_SLOT_KIND, 1)]
    );
    expect(rows.find((r) => r.kind === "normal")).toMatchObject({ capacity: 2, used: 1 });
    expect(rows.find((r) => r.kind === OUTFIT_NAME_SLOT_KIND)).toMatchObject({ capacity: 1, used: 1 });
  });
});

describe("matchesHostDescriptor()（装備先候補/アイテム名辞典の共通絞り込み）", () => {
  const wpn = (extra = {}) => ({ majorCategory: "weapon", minorCategory: "melee", ...extra });

  it("大分類一致(自身の大分類では絞らない=大分類跨ぎOK)", () => {
    const vehicle = { majorCategory: "vehicle", minorCategory: "groundVehicle" };
    // 搭載兵器(武器)がヴィークルをホストに取れる
    expect(matchesHostDescriptor(vehicle, { hostMajor: "vehicle" })).toBe(true);
    expect(matchesHostDescriptor(wpn(), { hostMajor: "vehicle" })).toBe(false);
  });

  it("特殊弾(準備先の小分類 specialAmmo)は、射撃武器(射撃武器の欄がオン)に準備できる", () => {
    const spec = { hostMajor: "weapon", hostMinor: "specialAmmo" };
    expect(matchesHostDescriptor(wpn({ minorCategory: "ranged", isRangedWeapon: true }), spec)).toBe(true);
    expect(matchesHostDescriptor(wpn({ minorCategory: "mounted", isRangedWeapon: true }), spec)).toBe(true);
    expect(matchesHostDescriptor(wpn({ minorCategory: "melee", isMeleeWeapon: true }), spec)).toBe(false);
    expect(matchesHostDescriptor(wpn({ minorCategory: "specialAmmo" }), spec)).toBe(false);
  });

  it("小分類＋除外", () => {
    expect(matchesHostDescriptor(wpn({ minorCategory: "ranged" }), { hostMajor: "weapon", hostMinor: "ranged" })).toBe(true);
    // 除外: 搭載兵器『以外』の武器
    expect(matchesHostDescriptor(wpn({ minorCategory: "mounted" }), { hostMajor: "weapon", hostMinor: "mounted", hostMinorExclude: true })).toBe(false);
    expect(matchesHostDescriptor(wpn({ minorCategory: "melee" }), { hostMajor: "weapon", hostMinor: "mounted", hostMinorExclude: true })).toBe(true);
  });

  it("その他特徴は実効フラグで絞る", () => {
    expect(matchesHostDescriptor(wpn({ isLaser: true }), { hostMajor: "weapon", hostFeature: "isLaser" })).toBe(true);
    expect(matchesHostDescriptor(wpn({ isLaser: false }), { hostMajor: "weapon", hostFeature: "isLaser" })).toBe(false);
  });

  it("大分類 cyberware は isCyber でも一致する", () => {
    const cyberWeapon = { majorCategory: "weapon", minorCategory: "melee", isCyber: true };
    expect(matchesHostDescriptor(cyberWeapon, { hostMajor: "cyberware" })).toBe(true);
  });

  it("hostKey(識別キー)があればそのキーのホストだけが対象(種別に依らずキー一本で照合)", () => {
    const host = { majorCategory: "item", minorCategory: "tool", identificationKey: "sling" };
    expect(matchesHostDescriptor(host, { hostKey: "sling" })).toBe(true);
    expect(matchesHostDescriptor(host, { hostKey: "other" })).toBe(false);
    // キーが一致すれば大分類がズレていても対象(名前指定が優先)
    expect(matchesHostDescriptor(host, { hostKey: "sling", hostMajor: "weapon" })).toBe(true);
  });
});

// ─── 部位キー / 部位 AE ──────────────────────────────────────────

describe("部位キーの照合(computePartOccupancy)", () => {
  it("part 行の partKey でスロットキーへ照合し、表示は現在ラベルを返す", () => {
    const partSlots = [{ key: "one-hand", value: "片手持ち", count: 2 }];
    // ラベルは食い違う(リネーム後)が partKey で当てる
    const outfits = [prepared([{ kind: "bodyPart", value: "旧ラベル", partKey: "one-hand", slots: 1 }])];
    const { slots } = computePartOccupancy(partSlots, outfits);
    expect(slots[0]).toMatchObject({ key: "one-hand", label: "片手持ち", used: 1, free: 1 });
  });

  it("partKey が無い行はラベルで後方互換照合する(辞典・既存データ)", () => {
    const partSlots = [{ key: "one-hand", value: "片手持ち", count: 2 }];
    const outfits = [prepared([body("片手持ち", 1)])];
    const { slots } = computePartOccupancy(partSlots, outfits);
    expect(slots[0].used).toBe(1);
  });

  it("エイリアスは targetKey で解決する", () => {
    const partSlots = [
      { key: "one-hand", value: "片手持ち", count: 2 },
      { key: "two-hands", value: "両手持ち", occupiesOther: true, targetKey: "one-hand", targetCount: 2 },
    ];
    const outfits = [prepared([{ kind: "bodyPart", value: "両手持ち", partKey: "two-hands", slots: 1 }])];
    const { slots } = computePartOccupancy(partSlots, outfits);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ key: "one-hand", used: 2 });
  });
});

describe("AE 追加部位行(partAdded)", () => {
  const slots = [{ key: "overhead", value: "頭上", count: 1 }, { key: "one-hand", value: "片手持ち", count: 2 }];

  it("and 追加は既存占有に加えて常に占有する", () => {
    const outfits = [prepared(
      [{ kind: "bodyPart", value: "片手持ち", partKey: "one-hand", slots: 1 }],
      { partAdded: [{ key: "overhead", relation: "and", slots: 1 }] },
    )];
    const { slots: occ } = computePartOccupancy(slots, outfits);
    expect(occ.find((s) => s.key === "one-hand").used).toBe(1);
    expect(occ.find((s) => s.key === "overhead").used).toBe(1);
  });

  it("or 追加は partAltChoice で選ばれたとき base の代わりに占有する", () => {
    const base = [{ kind: "bodyPart", value: "片手持ち", partKey: "one-hand", slots: 1 }];
    const added = [{ key: "overhead", relation: "or", slots: 1 }];
    // 未選択: base を占有
    let occ = computePartOccupancy(slots, [prepared(base, { partAdded: added })]).slots;
    expect(occ.find((s) => s.key === "one-hand").used).toBe(1);
    expect(occ.find((s) => s.key === "overhead").used).toBe(0);
    // 選択: or 追加行(頭上)を占有し base は占有しない
    occ = computePartOccupancy(slots, [prepared(base, { partAdded: added, partAltChoice: "overhead" })]).slots;
    expect(occ.find((s) => s.key === "one-hand").used).toBe(0);
    expect(occ.find((s) => s.key === "overhead").used).toBe(1);
  });
});

describe("buildEffectivePartSlots()", () => {
  const base = [{ key: "one-hand", value: "片手持ち", count: 2 }];

  it("AE デルタを既存スロットの count に加算する(キー照合)", () => {
    const eff = buildEffectivePartSlots(base, { "one-hand": 1 });
    expect(eff.find((s) => s.key === "one-hand").count).toBe(3);
  });

  it("負のデルタは 0 でクランプ", () => {
    const eff = buildEffectivePartSlots(base, { "one-hand": -5 });
    expect(eff.find((s) => s.key === "one-hand").count).toBe(0);
  });

  it("未知キーは正のデルタのときだけ新規スロットを作る(負は無視)", () => {
    expect(buildEffectivePartSlots(base, { tsubasa: 1 }).some((s) => s.key === "tsubasa")).toBe(true);
    expect(buildEffectivePartSlots(base, { ghost: -1 }).some((s) => s.key === "ghost")).toBe(false);
  });

  it("負傷 partSlotMod(Map・キー)も合成する", () => {
    const eff = buildEffectivePartSlots(base, {}, new Map([["one-hand", -1]]));
    expect(eff.find((s) => s.key === "one-hand").count).toBe(1);
  });
});

describe("部位ラベル逆引き / 表示解決", () => {
  const slots = [{ key: "one-hand", value: "片手持ち", count: 2 }];

  it("findPartLabelByKey / findPartKeyByLabel", () => {
    expect(findPartLabelByKey(slots, "one-hand")).toBe("片手持ち");
    expect(findPartKeyByLabel(slots, "片手持ち")).toBe("one-hand");
    expect(findPartLabelByKey(slots, "unknown")).toBe("");
  });

  it("resolvePartRowsForDisplay: 身体部位行のラベルを現在ラベルへ差し替える", () => {
    const rows = [{ kind: "bodyPart", value: "旧", partKey: "one-hand", slots: 1 }];
    expect(resolvePartRowsForDisplay(rows, slots)[0].value).toBe("片手持ち");
  });

  it("resolvePartRowsForDisplay: オプション行は hostKey を解決名 hostName へ注入する", () => {
    const rows = [{ kind: "option", hostKey: "sling", slots: 0 }];
    const resolveHostName = (k) => (k === "sling" ? "スリング" : "");
    const out = resolvePartRowsForDisplay(rows, slots, resolveHostName);
    expect(out[0].hostName).toBe("スリング");
    // 注入された hostName でラベルが名前ベースになる
    expect(formatOptionLabel(out[0])).toBe("スリング0");
    // resolver 未指定なら注入しない(hostName は付かない)
    expect(resolvePartRowsForDisplay(rows, slots)[0].hostName).toBeUndefined();
  });

  it("resolvePartAdditions: and/or をラベル解決して分類する", () => {
    const added = [{ key: "one-hand", relation: "and", slots: 1 }, { key: "unknown", relation: "or", slots: 1 }];
    const res = resolvePartAdditions(added, slots);
    expect(res.and).toEqual([{ label: "片手持ち" }]);
    expect(res.or).toEqual([{ label: "unknown" }]); // 未解決はキーをそのまま表示
    expect(resolvePartAdditions([], slots)).toBeNull();
  });
});

describe("formatPartDesignation() の AE 追加併記", () => {
  it("and 追加は「(既存)+C」", () => {
    const s = formatPartDesignation([{ kind: "bodyPart", value: "片手持ち", slots: 1 }], "and", false,
      { and: [{ label: "頭上" }], or: [] });
    expect(s).toBe("片手持ち+頭上");
  });

  it("or 追加は「(既存)、もしくはC」", () => {
    const s = formatPartDesignation([{ kind: "bodyPart", value: "片手持ち", slots: 1 }], "and", false,
      { and: [], or: [{ label: "頭上" }] });
    expect(s).toBe("片手持ち、もしくは頭上");
  });
});

describe("matchesHostDescriptor と分類集合(複数分類)", () => {
  it("副分類の大分類でも hostMajor に一致する(生体装備の武器など)", () => {
    const host = { majorCategory: "item", minorCategory: "biotech",
      additionalCategories: [{ major: "weapon", minor: "melee" }] };
    expect(matchesHostDescriptor(host, { hostMajor: "weapon" })).toBe(true);
  });

  it("副分類の小分類でも hostMinor に一致し、除外指定なら弾かれる", () => {
    const host = { majorCategory: "item", minorCategory: "biotech",
      additionalCategories: [{ major: "weapon", minor: "melee" }] };
    expect(matchesHostDescriptor(host, { hostMajor: "weapon", hostMinor: "melee" })).toBe(true);
    expect(matchesHostDescriptor(host, { hostMajor: "weapon", hostMinor: "melee", hostMinorExclude: true })).toBe(false);
  });

  it("特徴 isCyber は分類集合にサイバーウェアを含むかで照合する(副分類・旧フラグ生データの両対応)", () => {
    const bySub = { majorCategory: "weapon", minorCategory: "melee",
      additionalCategories: [{ major: "cyberware", minor: "" }] };
    const byLegacy = { majorCategory: "weapon", minorCategory: "melee", isCyber: true };
    expect(matchesHostDescriptor(bySub, { hostFeature: "isCyber" })).toBe(true);
    expect(matchesHostDescriptor(byLegacy, { hostFeature: "isCyber" })).toBe(true);
    expect(matchesHostDescriptor({ majorCategory: "weapon", minorCategory: "melee" }, { hostFeature: "isCyber" })).toBe(false);
  });
});
