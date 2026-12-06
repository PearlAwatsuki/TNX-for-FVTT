import { describe, it, expect } from "vitest";

const { resolveUsageEffectData, splitEffectsByTiming, attackCardEffectMode,
        prepareUsageEffectPayload, hitEffectTargetRefs, buildGrantedEffectDataFrom } =
    await import("../../scripts/flow/usage-effects.mjs");

// toObject を持つ簡易 effect / effects コレクション
const mkEffect = (id, name) => ({ id, name, toObject: () => ({ _id: id, name, disabled: true, transfer: true }) });
const mkEffects = (effs) => ({ get: (id) => effs.find(e => e.id === id) ?? null });

describe("resolveUsageEffectData()（用途effects→付与用AEデータ・2026-07-10）", () => {
  const parentItem = { id: "parent1", effects: mkEffects([mkEffect("e_par", "毒")]) };
  const weapon = { id: "wep1", effects: mkEffects([mkEffect("e_wep", "呪い")]) };
  const actor = { items: { get: (id) => (id === "wep1" ? weapon : null) } };

  it("itemId 空＝親アイテムから効果を引く（disabled=false・transfer=false・_id除去）", () => {
    const out = resolveUsageEffectData(actor, parentItem, { effects: [{ itemId: "", effectId: "e_par" }] });
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe("毒");
    expect(out[0].data.disabled).toBe(false);
    expect(out[0].data.transfer).toBe(false);
    expect(out[0].data._id).toBeUndefined();
  });

  it("itemId 指定＝そのアイテム（使用武器など）から引く", () => {
    const out = resolveUsageEffectData(actor, parentItem, { effects: [{ itemId: "wep1", effectId: "e_wep" }] });
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe("呪い");
  });

  it("解決できない参照（effectId 空・見つからない）は捨てる", () => {
    const out = resolveUsageEffectData(actor, parentItem, { effects: [
      { itemId: "", effectId: "" },
      { itemId: "", effectId: "missing" },
      { itemId: "nope", effectId: "e_wep" },
    ] });
    expect(out).toEqual([]);
  });

  it("effects 無しは空配列", () => {
    expect(resolveUsageEffectData(actor, parentItem, {})).toEqual([]);
    expect(resolveUsageEffectData(actor, parentItem, { effects: [] })).toEqual([]);
  });
});

describe("適用タイミング（用途のリスト所属で決定・2026-07-18 確定設計）", () => {
  const mk = (id, name) => ({ id, name, toObject: () => ({ _id: id, name, disabled: true, transfer: true }) });
  const parent = { id: "p", effects: { get: (id) => (id === "e1" ? mk("e1", "毒") : mk("e2", "呪い")) } };

  it("effects（一般）→ timing='hit'・damageEffects（攻撃専用の2つ目のリスト）→ timing='damage'", () => {
    const out = resolveUsageEffectData(null, parent, {
      effects: [{ itemId: "", effectId: "e1" }],
      damageEffects: [{ itemId: "", effectId: "e2" }],
    });
    expect(out.map(e => [e.name, e.timing])).toEqual([["毒", "hit"], ["呪い", "damage"]]);
  });

  it("AE 側の grantTiming フラグは読まない（撤去済み・効果側にタイミング概念は無い）", () => {
    const flagged = {
      id: "e3", name: "旧設定つき",
      flags: { "tokyo-nova-axleration": { grantTiming: "damage" } },
      toObject: () => ({ _id: "e3", name: "旧設定つき", disabled: true, transfer: true }),
    };
    const host = { id: "p2", effects: { get: () => flagged } };
    const out = resolveUsageEffectData(null, host, { effects: [{ itemId: "", effectId: "e3" }] });
    expect(out[0].timing).toBe("hit");
  });
});

describe("splitEffectsByTiming()（ペイロードの二股・2026-07-18）", () => {
  it("timing='hit' と 'damage' を分ける・timing 無し（旧カード互換）は damage", () => {
    const { hit, damage } = splitEffectsByTiming([
      { name: "a", timing: "hit" },
      { name: "b", timing: "damage" },
      { name: "c" },
    ]);
    expect(hit.map(e => e.name)).toEqual(["a"]);
    expect(damage.map(e => e.name)).toEqual(["b", "c"]);
  });

  it("空・null は両方空配列", () => {
    expect(splitEffectsByTiming([])).toEqual({ hit: [], damage: [] });
    expect(splitEffectsByTiming(null)).toEqual({ hit: [], damage: [] });
  });
});

describe("prepareUsageEffectPayload()（timing のペイロード伝搬・2026-07-18 是正）", () => {
  const mkEffect = (id, name) => ({ id, name, toObject: () => ({ _id: id, name, disabled: true, transfer: true }) });

  it("対象向けエントリにリスト所属の timing が載る（欠落すると二股が全て一括扱いになる＝実機報告バグ）", async () => {
    const parent = { id: "p", effects: { get: (id) =>
      (id === "e1" ? mkEffect("e1", "毒") : mkEffect("e2", "呪い")) } };
    const payload = await prepareUsageEffectPayload(null, parent,
      { effects: [{ itemId: "", effectId: "e1" }], damageEffects: [{ itemId: "", effectId: "e2" }] },
      { targetOverride: [{ uuid: "u1", name: "A" }] });
    expect(payload.effects.map(e => e.timing)).toEqual(["hit", "damage"]);
  });

  // 効果セクション再設計(2026-08-30 ユーザー確定): 代償効果もペイロードで運び、解決時の
  // 即時自動付与はしない(自動付与はどこにも無い)。適用済み状態もカードに持たせない。
  const mkSelfEffect = (id, name) => ({ id, name,
    flags: { "tokyo-nova-axleration": { grantTarget: "self" } },
    toObject: () => ({ _id: id, name, disabled: true, transfer: true,
      flags: { "tokyo-nova-axleration": { grantTarget: "self" } } }) });

  it("代償効果(grantTarget='self')は self=true でペイロードに載る（即時付与しない・2026-08-30）", async () => {
    const parent = { id: "p", effects: { get: (id) =>
      (id === "e1" ? mkEffect("e1", "毒") : mkSelfEffect("e3", "代償")) } };
    const payload = await prepareUsageEffectPayload(null, parent,
      { effects: [{ itemId: "", effectId: "e1" }, { itemId: "", effectId: "e3" }] },
      { targetOverride: [{ uuid: "u1", name: "A" }] });
    expect(payload.effects.map(e => [e.name, e.self === true])).toEqual([["毒", false], ["代償", true]]);
    // 旧・適用済み状態フィールドは持たない(カードは状態を主張しない)
    expect(payload.applied).toBeUndefined();
    expect(payload.selfApplied).toBeUndefined();
  });

  it("使用者の uuid を sourceActorUuid で運ぶ（代償の適用先・2026-08-30）", async () => {
    const parent = { id: "p", effects: { get: () => mkEffect("e1", "毒") } };
    const actor = { uuid: "Actor.abc", items: { get: () => null } };
    const payload = await prepareUsageEffectPayload(actor, parent,
      { effects: [{ itemId: "", effectId: "e1" }] },
      { targetOverride: [] });
    expect(payload.sourceActorUuid).toBe("Actor.abc");
  });

  it("技能の「ウェットの対象には効果がない」は、その技能の効果のエントリにだけ載る（2026-12-07）", async () => {
    const parent = { id: "p", effects: { get: () => mkEffect("e1", "毒") } };
    const skill = { id: "s", type: "styleSkill", system: { noEffectVsWet: true },
      effects: { get: () => mkEffect("e2", "酸") } };
    const actor = { uuid: "Actor.abc", items: { get: (id) => (id === "s" ? skill : null) } };
    const payload = await prepareUsageEffectPayload(actor, parent,
      { effects: [{ itemId: "", effectId: "e1" }, { itemId: "s", effectId: "e2" }] },
      { targetOverride: [] });
    expect(payload.effects.map(e => [e.name, e.noEffectVsWet === true])).toEqual([["毒", false], ["酸", true]]);
    expect(payload.noEffectVsWet).toBeUndefined();
  });

  it("代償のみの構成はターゲットを読まない（targets=[]・game 非依存で解決できる）", async () => {
    const parent = { id: "p", effects: { get: () => mkSelfEffect("e3", "代償") } };
    const payload = await prepareUsageEffectPayload(null, parent,
      { effects: [{ itemId: "", effectId: "e3" }] });
    expect(payload.targets).toEqual([]);
    expect(payload.effects[0].self).toBe(true);
  });
});

describe("hitEffectTargetRefs()（命中時効果の適用先＝命中対象＋カバー付け替え・2026-07-18 是正）", () => {
  it("hit の対象だけを返す（miss/pending は除外）", () => {
    const refs = hitEffectTargetRefs([
      { uuid: "a", name: "A", state: "hit" },
      { uuid: "b", name: "B", state: "miss" },
      { uuid: "c", name: "C", state: "pending" },
    ]);
    expect(refs).toEqual([{ uuid: "a", name: "A" }]);
  });

  it("カバー宣言済みの対象はカバーした側へ付け替える（効果もダメージもカバー側＝2026-07-18 裁定）", () => {
    const refs = hitEffectTargetRefs([
      { uuid: "a", name: "A", state: "hit", coveredBy: { uuid: "x", name: "X" } },
    ]);
    expect(refs).toEqual([{ uuid: "x", name: "X" }]);
  });

  it("カバーした側が自分も命中対象なら1件に畳む", () => {
    const refs = hitEffectTargetRefs([
      { uuid: "a", name: "A", state: "hit", coveredBy: { uuid: "x", name: "X" } },
      { uuid: "x", name: "X", state: "hit" },
    ]);
    expect(refs).toEqual([{ uuid: "x", name: "X" }]);
  });

  it("空・null は空配列", () => {
    expect(hitEffectTargetRefs([])).toEqual([]);
    expect(hitEffectTargetRefs(null)).toEqual([]);
  });
});

describe("attackCardEffectMode()（対決判定カードでの効果ブロックの出し分け・KI-028 是正）", () => {
  it("攻撃（isAttack 省略含む）は 'attack'（ボタンはダメージカードへ一本化）", () => {
    expect(attackCardEffectMode({ isAttack: true, targets: [{ state: "hit" }] })).toBe("attack");
    expect(attackCardEffectMode({ targets: [{ state: "pending" }] })).toBe("attack");
  });

  it("非攻撃対決: 未解決対象が残る間は 'hide'・全対象解決で 'button'", () => {
    expect(attackCardEffectMode({ isAttack: false, state: "active", targets: [{ state: "hit" }, { state: "pending" }] })).toBe("hide");
    expect(attackCardEffectMode({ isAttack: false, state: "active", targets: [{ state: "hit" }, { state: "miss" }] })).toBe("button");
  });

  it("非攻撃対決（対象なし=オープン・旧形式）: openReaction.resolved で 'button'", () => {
    expect(attackCardEffectMode({ isAttack: false, state: "open", targets: [], openReaction: { resolved: false } })).toBe("hide");
    expect(attackCardEffectMode({ isAttack: false, state: "open", targets: [], openReaction: { resolved: true } })).toBe("button");
  });

  it("非攻撃対決（オープン・2026-07-18 任意・複数化）: 終端が無い（ライブ成否）ため常に 'button'（押す時機は卓判断）", () => {
    expect(attackCardEffectMode({ isAttack: false, state: "open", targets: [], openReactions: [] })).toBe("button");
    expect(attackCardEffectMode({ isAttack: false, state: "open", targets: [], openReactions: [{ established: true }] })).toBe("button");
  });

  it("全体の終端状態（fumble/miss/failed）は対象が pending でも 'button'（結果カードの無条件表示と同じ=卓判断）", () => {
    expect(attackCardEffectMode({ isAttack: false, state: "fumble", targets: [{ state: "pending" }] })).toBe("button");
    expect(attackCardEffectMode({ isAttack: false, state: "miss", targets: [{ state: "pending" }] })).toBe("button");
    expect(attackCardEffectMode({ isAttack: false, state: "failed", targets: [], openReaction: { resolved: true } })).toBe("button");
  });
});

// 15-3 が依存する既存挙動の固定（新規実装ではなく回帰ガード）。持続の器はアイテム側の定義に
// 置き、失効はアクターに乗ったコピー側で起こる——コピーが持続を落とすとこの分担が崩れる。
describe("buildGrantedEffectDataFrom()（付与コピーは TNX の持続を引き継ぐ・15-3 の前提）", () => {
  it("供給元に載せた持続がコピーへ引き継がれる", () => {
    const source = { name: "毒", flags: { "tokyo-nova-axleration": { tnxDuration: "scene" } } };
    const out = buildGrantedEffectDataFrom(source, "Item.x.ActiveEffect.y");
    expect(out.flags["tokyo-nova-axleration"].tnxDuration).toBe("scene");
  });

  it("持続を持たない供給元のコピーは持続を持たない", () => {
    const out = buildGrantedEffectDataFrom({ name: "毒", flags: {} }, "Item.x.ActiveEffect.y");
    expect(out.flags["tokyo-nova-axleration"].tnxDuration).toBeUndefined();
  });
});
