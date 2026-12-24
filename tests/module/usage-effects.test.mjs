import { describe, it, expect, vi, afterEach } from "vitest";
import { JSDOM } from "jsdom";

const { resolveUsageEffectData, splitEffectsByTiming, attackCardEffectMode,
        prepareUsageEffectPayload, includedEffectTargetRefs, buildGrantedEffectDataFrom, renderUsageEffectButton } =
    await import("../../scripts/flow/usage-effects.mjs");
const { TnxSocketHandler } = await import("../../scripts/core/tnx-socket-handler.mjs");
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// toObject を持つ簡易 effect / effects コレクション
const mkEffect = (id, name) => ({ id, name, toObject: () => ({ _id: id, name, disabled: true, transfer: true }) });
const mkEffects = (effs) => ({ get: (id) => effs.find(e => e.id === id) ?? null });

describe("resolveUsageEffectData()（用途effects→付与用AEデータ）", () => {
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

describe("適用タイミング（用途のリスト所属で決定）", () => {
  const mk = (id, name) => ({ id, name, toObject: () => ({ _id: id, name, disabled: true, transfer: true }) });
  const parent = { id: "p", effects: { get: (id) => (id === "e1" ? mk("e1", "毒") : mk("e2", "呪い")) } };

  it("effects（一般）→ timing='hit'・damageEffects（攻撃専用の2つ目のリスト）→ timing='damage'", () => {
    const out = resolveUsageEffectData(null, parent, {
      effects: [{ itemId: "", effectId: "e1" }],
      damageEffects: [{ itemId: "", effectId: "e2" }],
    });
    expect(out.map(e => [e.name, e.timing])).toEqual([["毒", "hit"], ["呪い", "damage"]]);
  });

  it("AE 側の grantTiming フラグは読まない（効果側にタイミング概念は無い）", () => {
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

describe("splitEffectsByTiming()（ペイロードの二股）", () => {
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

describe("prepareUsageEffectPayload()（timing のペイロード伝搬）", () => {
  const mkEffect = (id, name) => ({ id, name, toObject: () => ({ _id: id, name, disabled: true, transfer: true }) });

  it("対象向けエントリにリスト所属の timing が載る（欠落すると二股が全て一括扱いになる）", async () => {
    const parent = { id: "p", effects: { get: (id) =>
      (id === "e1" ? mkEffect("e1", "毒") : mkEffect("e2", "呪い")) } };
    const payload = await prepareUsageEffectPayload(null, parent,
      { effects: [{ itemId: "", effectId: "e1" }], damageEffects: [{ itemId: "", effectId: "e2" }] },
      { targetOverride: [{ uuid: "u1", name: "A" }] });
    expect(payload.effects.map(e => e.timing)).toEqual(["hit", "damage"]);
  });

  // 効果セクション再設計: 代償効果もペイロードで運び、解決時の
  // 即時自動付与はしない(自動付与はどこにも無い)。適用済み状態もカードに持たせない。
  const mkSelfEffect = (id, name) => ({ id, name,
    flags: { "tokyo-nova-axleration": { grantTarget: "self" } },
    toObject: () => ({ _id: id, name, disabled: true, transfer: true,
      flags: { "tokyo-nova-axleration": { grantTarget: "self" } } }) });

  it("代償効果(grantTarget='self')は self=true でペイロードに載る（即時付与しない）", async () => {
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

  it("使用者の uuid を sourceActorUuid で運ぶ（代償の適用先）", async () => {
    const parent = { id: "p", effects: { get: () => mkEffect("e1", "毒") } };
    const actor = { uuid: "Actor.abc", items: { get: () => null } };
    const payload = await prepareUsageEffectPayload(actor, parent,
      { effects: [{ itemId: "", effectId: "e1" }] },
      { targetOverride: [] });
    expect(payload.sourceActorUuid).toBe("Actor.abc");
  });

  it("技能の「ウェットの対象には効果がない」は、その技能の効果のエントリにだけ載る", async () => {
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

describe("includedEffectTargetRefs()（効果の適用先＝チェックの付いた対象＋カバー付け替え）", () => {
  it("対決判定ではチェックの付いた対象を返す（既定=失敗した対象だけ外れる）", () => {
    const refs = includedEffectTargetRefs([
      { uuid: "a", name: "A", state: "hit" },
      { uuid: "b", name: "B", state: "miss" },
      { uuid: "c", name: "C", state: "pending" },
      { uuid: "d", name: "D", state: "miss", included: true },
      { uuid: "e", name: "E", state: "hit", included: false },
    ], { opposed: true });
    expect(refs.map(r => r.uuid)).toEqual(["a", "c", "d"]);
  });

  it("カバー宣言済みの対象はカバーした側へ付け替える（効果もダメージもカバー側）", () => {
    const refs = includedEffectTargetRefs([
      { uuid: "a", name: "A", state: "hit", coveredBy: { uuid: "x", name: "X" } },
    ], { opposed: true });
    expect(refs).toEqual([{ uuid: "x", name: "X" }]);
  });

  it("カバーした側が自分も対象なら1件に畳む", () => {
    const refs = includedEffectTargetRefs([
      { uuid: "a", name: "A", state: "hit", coveredBy: { uuid: "x", name: "X" } },
      { uuid: "x", name: "X", state: "hit" },
    ], { opposed: true });
    expect(refs).toEqual([{ uuid: "x", name: "X" }]);
  });

  it("空・null は空配列", () => {
    expect(includedEffectTargetRefs([], { opposed: true })).toEqual([]);
    expect(includedEffectTargetRefs(null, { opposed: true })).toEqual([]);
  });
});

describe("効果の適用欄の対象行", () => {
  const SYSTEM_ID = "tokyo-nova-axleration";
  const render = async (flags, fromUuidSync = () => null) => {
    const d = new JSDOM('<div class="tnx-card"></div>');
    vi.stubGlobal("document", d.window.document);
    vi.stubGlobal("game", { user: { isGM: false }, users: { activeGM: null } });
    vi.stubGlobal("fromUuidSync", fromUuidSync);
    foundry.utils.deepClone = structuredClone;
    foundry.applications.handlebars = { renderTemplate: async (_p, data) => data.targets.map(t =>
      t.fixed ? `<div class="tnx-effect-target-row">${t.name}</div>`
        : `<label class="tnx-effect-target-row"><input type="checkbox" ${t.checked ? "checked" : ""} data-index="${t.index}" data-uuid="${t.uuid}"></label>`).join("") };
    const message = { id: "m", getFlag: (_s, key) => flags[key] };
    await renderUsageEffectButton(message, document.body);
    return { d, message };
  };
  const effects = [{ name: "毒", data: { name: "毒" }, timing: "hit" }];

  it("対決でない判定・宣言では、全対象に付いたチェックボックスを出し、手で外した対象は外れている", async () => {
    const { d } = await render({ usageEffects: { effects, targets: [{ uuid: "a", name: "A" }, { uuid: "b", name: "B", included: false }] } });
    try {
      expect([...document.querySelectorAll("input")].map(i => i.checked)).toEqual([true, false]);
    } finally { d.window.close(); }
  });

  it("付け直すと included に保存する", async () => {
    const patch = vi.spyOn(TnxSocketHandler, "applyMessagePatch").mockResolvedValue(true);
    const { d } = await render({ usageEffects: { effects, targets: [{ uuid: "a", name: "A" }, { uuid: "b", name: "B", included: false }] } });
    try {
      const box = document.querySelectorAll("input")[1];
      box.checked = true;
      box.dispatchEvent(new d.window.Event("change", { bubbles: true }));
      await vi.waitFor(() => expect(patch).toHaveBeenCalled());
    } finally { d.window.close(); }
    expect(patch.mock.calls[0][1][`flags.${SYSTEM_ID}.usageEffects.targets`].map(t => t.included)).toEqual([undefined, true]);
  });

  it("攻撃・対決判定のカードの効果の適用欄は、別にチェックボックスを持たない(対象の行のチェックに従う)", async () => {
    const attackCheck = { state: "active", targets: [{ uuid: "a", name: "A", state: "hit" }, { uuid: "b", name: "B", state: "miss", included: true }] };
    const { d } = await render({ usageEffects: { effects, targets: [] }, attackCheck });
    try {
      expect(document.querySelectorAll("input")).toHaveLength(0);
      expect([...document.querySelectorAll(".tnx-effect-target-row")].map(r => r.textContent)).toEqual(["A", "B"]);
    } finally { d.window.close(); }
  });

  it("“生身”の攻撃だけに付ける効果(〈雷電〉)は、〈纏気〉を組み合わせた白兵武器の攻撃でも出る(攻撃のカードもダメージのカードも)", async () => {
    const items = [{ id: "sword", type: "weapon", effects: [], system: { isMeleeWeapon: true, attack: { value: 5 }, part: [] } }, { id: "aura", type: "styleSkill", name: "纏気", effects: [], system: { identificationKey: "qi_envelopment" } }];
    const me = { documentName: "Actor", uuid: "Actor.me", effects: [], system: {}, items: Object.assign([...items], { get: id => items.find(i => i.id === id) ?? null }) };
    const shown = async (flags, overrideRows) => {
      const record = { attackerUuid: "Actor.me", attackWeaponIds: ["sword"], attackWeaponFlesh: false, targets: [{ uuid: "a", name: "A", state: "hit", included: true }] };
      const { d } = await render({ usageEffects: { effects: [{ name: "電子妨害", timing: "hit", data: { name: "電子妨害", flags: { [SYSTEM_ID]: { grantConditions: "weapon.flesh==1" } } } }], targets: [] },
        ...flags(record, overrideRows) }, uuid => (uuid === "Actor.me" ? me : null));
      try { return document.querySelectorAll(".tnx-effect-target-row").length; } finally { d.window.close(); }
    };
    const rows = [{ formula: "@override.check.meleeAsFlesh", origin: { itemId: "aura" } }];
    const attackCard = (record, overrideRows) => ({ attackCheck: { ...record, state: "active" }, checkResult: { result: { overrideRows } } });
    const damageCard = (record, overrideRows) => ({ damageRoll: { ...record, overrideRows } });
    expect([await shown(attackCard, rows), await shown(attackCard, undefined)]).toEqual([1, 0]);
    expect([await shown(damageCard, rows), await shown(damageCard, undefined)]).toEqual([1, 0]);
  });
});

describe("attackCardEffectMode()（対決判定カードでの効果ブロックの出し分け）", () => {
  it("攻撃（isAttack 省略含む）は 'attack'（ボタンはダメージカードに出る）", () => {
    expect(attackCardEffectMode({ isAttack: true, targets: [{ state: "hit" }] })).toBe("attack");
    expect(attackCardEffectMode({ targets: [{ state: "pending" }] })).toBe("attack");
  });

  it("非攻撃対決: 未解決対象が残っていても 'button'", () => {
    expect(attackCardEffectMode({ isAttack: false, state: "active", targets: [{ state: "hit" }, { state: "pending" }] })).toBe("button");
    expect(attackCardEffectMode({ isAttack: false, state: "active", targets: [{ state: "hit" }, { state: "miss" }] })).toBe("button");
  });

  it("非攻撃対決（対象なし=オープン・旧形式）: 未解決でも 'button'", () => {
    expect(attackCardEffectMode({ isAttack: false, state: "open", targets: [], openReaction: { resolved: false } })).toBe("button");
    expect(attackCardEffectMode({ isAttack: false, state: "open", targets: [], openReaction: { resolved: true } })).toBe("button");
  });

  it("非攻撃対決（オープン・任意・複数化）: 終端が無い（ライブ成否）ため常に 'button'（押す時機は卓判断）", () => {
    expect(attackCardEffectMode({ isAttack: false, state: "open", targets: [], openReactions: [] })).toBe("button");
    expect(attackCardEffectMode({ isAttack: false, state: "open", targets: [], openReactions: [{ established: true }] })).toBe("button");
  });

  it("全体の終端状態（fumble/miss/failed）は対象が pending でも 'button'（結果カードの無条件表示と同じ=卓判断）", () => {
    expect(attackCardEffectMode({ isAttack: false, state: "fumble", targets: [{ state: "pending" }] })).toBe("button");
    expect(attackCardEffectMode({ isAttack: false, state: "miss", targets: [{ state: "pending" }] })).toBe("button");
    expect(attackCardEffectMode({ isAttack: false, state: "failed", targets: [], openReaction: { resolved: true } })).toBe("button");
  });
});

// 持続の引き継ぎの固定（回帰ガード）。持続の器はアイテム側の定義に
// 置き、失効はアクターに乗ったコピー側で起こる——コピーが持続を落とすとこの分担が崩れる。
describe("buildGrantedEffectDataFrom()（付与コピーは TNX の持続を引き継ぐ）", () => {
  it("供給元に載せた持続がコピーへ引き継がれる", () => {
    const source = { name: "毒", flags: { "tokyo-nova-axleration": { tnxDuration: "scene" } } };
    const out = buildGrantedEffectDataFrom(source, "Item.x.ActiveEffect.y");
    expect(out.flags["tokyo-nova-axleration"].tnxDuration).toBe("scene");
  });

  it("持続を持たない供給元のコピーは持続を持たない", () => {
    const out = buildGrantedEffectDataFrom({ name: "毒", flags: {} }, "Item.x.ActiveEffect.y");
    expect(out.flags["tokyo-nova-axleration"].tnxDuration).toBeUndefined();
  });

  it("供給元に刻まれた受けた場面はコピーへ引き継がない(付与先で受けた時点を刻み直す)", () => {
    const source = { name: "恐慌", statuses: ["panic"],
      flags: { "tokyo-nova-axleration": { grantTarget: "target", receivedScene: { act: "oldAct", number: 3 } } } };
    const out = buildGrantedEffectDataFrom(source, "Item.x.ActiveEffect.y");
    expect(out.flags["tokyo-nova-axleration"].receivedScene).toBeUndefined();
    expect(out.flags["tokyo-nova-axleration"].grantTarget).toBe("target");
  });
});
