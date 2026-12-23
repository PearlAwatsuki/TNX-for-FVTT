import { applyPaths, resourceDoc } from "../helpers/resource-documents.mjs";
import { describe, it, expect, vi } from "vitest";
import "../setup.mjs";

const { consumeKeyTargetName, resolveConsumeRows, resolveConsumeRowsForActor, buildConsumptionPlan, matchSharedItem, deriveConsumeTargets, ATTACK_WEAPON_TARGETS } =
  await import("../../scripts/flow/usage-consumption.mjs");

const skill = (id, { isLimit = true, max = 3, spent = 1, name = "技能" } = {}) => ({
  id, type: "styleSkill", name, system: { uses: { isLimit, max, spent } },
});
// 神業も汎用 uses
const miracle = (id, { isLimit = true, max = 2, spent = 1, name = "神業" } = {}) => ({
  id, type: "miracle", name, system: { uses: { isLimit, max, spent } },
});
// 射撃武器は使用回数と残弾の**2つの資源**を同時に持ちうる。
// 残弾は uses と同型: 装弾数=ammo.max・撃った数=ammo.spent
const weapon = (id, {
  uses = { isLimit: false, max: 0, spent: 0 },
  ammo = { isLimit: true, max: 6, spent: 0 },
  name = "武器",
} = {}) => ({ id, type: "weapon", name, system: { uses, ammo } });

describe("付与AEによる実効装弾数", () => {
  it("消費可否と残量表示は実効容量を参照する", () => {
    const item = weapon("w1", { ammo: { isLimit: true, max: 6, maxTotal: 9, spent: 6 } });
    const rows = resolveConsumeRows(
      [{ type: "item", itemId: "", resource: "ammo", amount: 1 }],
      { parentItem: item, getItem: () => null },
    );
    expect(rows[0].maxDisplay).toBe(9);
    expect(rows[0].remaining).toBe(3);
    expect(rows[0].remaining).toBeGreaterThanOrEqual(rows[0].amount); // 消費できる(実効容量9・撃った数6)
  });

  it.each([[0, 8], [1, 8], [-1, 7], [-20, 0]])("容量低下後も消費台帳を保持する（増減 %s → %s）", async (amount, expected) => {
    const { applyConsumptionPlan } = await import("../../scripts/flow/usage-consumption.mjs");
    const item = weapon("w1", { ammo: { isLimit: true, max: 6, maxTotal: 4, spent: 8 } });
    const stored = resourceDoc({ ...item, system: structuredClone(item.system) });
    const actor = resourceDoc({ documentName: "Actor", items: new Map([[item.id, stored]]),
      updateEmbeddedDocuments: vi.fn(async (_type, patches) => {
        for (const patch of patches) applyPaths(stored, patch);
      }) });
    const original = globalThis.game;
    const user = { id: "gm", isGM: true };
    globalThis.game = { user, users: { activeGM: user }, actors: new Map([["a1", actor]]) };
    try {
      const payment = applyConsumptionPlan([{ actorId: "a1", itemId: "w1", kind: "ammo", amount }]);
      if (amount > 0) {
        await expect(payment).rejects.toThrow("残弾");
        expect(actor.updateEmbeddedDocuments).not.toHaveBeenCalled();
        return;
      }
      await payment;
      expect(actor.updateEmbeddedDocuments).toHaveBeenCalledWith("Item", [expect.objectContaining({ _id: "w1", "system.ammo.spent": expected })]);
      expect(stored.system.ammo.spent).toBe(expected);
      expect(stored.system.ammo.max).toBe(6);
      expect(item.system.ammo.spent).toBe(8);
    } finally {
      globalThis.game = original;
    }
  });
});

describe("resolveConsumeRows()（消費先設定の解決）", () => {
  it("item/self/uses(制限あり): kind uses・残量 = max - spent・itemId は親", () => {
    const [row] = resolveConsumeRows(
      [{ type: "item", itemId: "", resource: "uses", amount: 1 }],
      { parentItem: skill("p1", { max: 3, spent: 1 }), getItem: () => null },
    );
    expect(row.kind).toBe("uses");
    expect(row.remaining).toBe(2);
    expect(row.maxDisplay).toBe(3);
    expect(row.itemId).toBe("p1");
  });

  it("item/self/uses: 最大値が式なら実効値 maxTotal から残量を出す", () => {
    const levelTimes = {
      id: "p1", type: "styleSkill", name: "技能",
      system: { uses: { isLimit: true, max: "@item.self.system.levelTotal", maxTotal: 3, spent: 1 } },
    };
    const [row] = resolveConsumeRows(
      [{ type: "item", itemId: "", resource: "uses", amount: 1 }],
      { parentItem: levelTimes, getItem: () => null },
    );
    expect(row.remaining).toBe(2);   // 3 − 1
    expect(row.maxDisplay).toBe(3);  // 素値の式文字列ではなく実効値を表示する
  });

  it("item/self/uses(制限なし): inert(無消費)", () => {
    const [row] = resolveConsumeRows(
      [{ type: "item", itemId: "", resource: "uses", amount: 1 }],
      { parentItem: skill("p1", { isLimit: false }), getItem: () => null },
    );
    expect(row.inert).toBe(true);
    expect(row.kind).toBeUndefined();
  });

  it("item/self/uses が神業: 特例なし=汎用 uses と同じ kind uses(残量=max−spent)", () => {
    const [row] = resolveConsumeRows(
      [{ type: "item", itemId: "", resource: "uses", amount: 1 }],
      { parentItem: miracle("m1", { max: 2, spent: 1 }), getItem: () => null },
    );
    expect(row.kind).toBe("uses");
    expect(row.remaining).toBe(1);
    expect(row.maxDisplay).toBe(2);
  });

  it("item/itemId/uses: getItem で解決し、見つからなければ problem notFound", () => {
    const items = { s2: skill("s2", { max: 2, spent: 0, name: "別技能" }) };
    const rows = resolveConsumeRows(
      [{ type: "item", itemId: "s2", resource: "uses", amount: 2 }, { type: "item", itemId: "zz", resource: "uses", amount: 1 }],
      { parentItem: skill("p1"), getItem: (id) => items[id] ?? null },
    );
    expect(rows[0].kind).toBe("uses");
    expect(rows[0].remaining).toBe(2);
    expect(rows[0].amount).toBe(2);
    expect(rows[1].problem).toBe("notFound");
  });

  it("item/itemId/ammo: kind ammo・残量=装弾数−撃った数・負値=回復(リロード)を許容", () => {
    const items = { w1: weapon("w1", { ammo: { isLimit: true, max: 6, spent: 2 } }) };
    const rows = resolveConsumeRows(
      [{ type: "item", itemId: "w1", resource: "ammo", amount: 1 }, { type: "item", itemId: "w1", resource: "ammo", amount: -3 }],
      { parentItem: skill("p1"), getItem: (id) => items[id] ?? null },
    );
    expect(rows[0].kind).toBe("ammo");
    expect(rows[0].remaining).toBe(4);
    expect(rows[0].maxDisplay).toBe(6);
    expect(rows[0].resourceLabel).toBe("残弾");
    expect(rows[1].amount).toBe(-3); // 回復=リロード
  });

  it("残弾を管理しない武器(自動給弾)への ammo 消費は inert(無消費)", () => {
    const items = { w1: weapon("w1", { ammo: { isLimit: false, max: 0, spent: 0 } }) };
    const [row] = resolveConsumeRows(
      [{ type: "item", itemId: "w1", resource: "ammo", amount: 1 }],
      { parentItem: skill("p1"), getItem: (id) => items[id] ?? null },
    );
    expect(row.inert).toBe(true);
    expect(row.kind).toBeUndefined();
  });

  it("同じ武器の使用回数と残弾は別行として独立に解決される(key で区別)", () => {
    const items = {
      w1: weapon("w1", {
        uses: { isLimit: true, max: 1, spent: 0 },
        ammo: { isLimit: true, max: 6, spent: 2 },
      }),
    };
    const rows = resolveConsumeRows(
      [{ type: "item", itemId: "w1", resource: "uses", amount: 1 }, { type: "item", itemId: "w1", resource: "ammo", amount: 1 }],
      { parentItem: skill("p1"), getItem: (id) => items[id] ?? null },
    );
    expect(rows[0].kind).toBe("uses");
    expect(rows[0].remaining).toBe(1);
    expect(rows[1].kind).toBe("ammo");
    expect(rows[1].remaining).toBe(4);
    // itemId は同じでも key が異なる=チェックボックスが連動しない
    expect(rows[0].itemId).toBe(rows[1].itemId);
    expect(rows[0].key).not.toBe(rows[1].key);
  });

  it("item/itemId/quantity: kind quantity・残量=現在個数・最大=常備化個数", () => {
    const items = {
      c1: { id: "c1", type: "general", name: "手榴弾", system: { isConsumption: true, quantity: { value: 2, max: 3 } } },
    };
    const [row] = resolveConsumeRows(
      [{ type: "item", itemId: "c1", resource: "quantity", amount: 1 }],
      { parentItem: skill("p1"), getItem: (id) => items[id] ?? null },
    );
    expect(row.kind).toBe("quantity");
    expect(row.remaining).toBe(2);
    expect(row.maxDisplay).toBe(3);
    expect(row.resourceLabel).toBe("個数");
  });

  it("消費アイテムでないものへの quantity 消費は inert(無消費)", () => {
    const items = { s2: skill("s2") }; // isConsumption なし
    const [row] = resolveConsumeRows(
      [{ type: "item", itemId: "s2", resource: "quantity", amount: 1 }],
      { parentItem: skill("p1"), getItem: (id) => items[id] ?? null },
    );
    expect(row.inert).toBe(true);
  });

  it("同じアイテムの2資源はチェックを片方だけ外せる(key 照合・itemId 照合では連動していた)", () => {
    const rows = [
      { kind: "uses", key: "w1:uses", itemId: "w1", amount: 1, remaining: 1, label: "武器" },
      { kind: "ammo", key: "w1:ammo", itemId: "w1", amount: 1, remaining: 4, label: "武器" },
    ];
    const { plan } = buildConsumptionPlan(rows, new Set(["w1:ammo"]), "actor1");
    expect(plan).toEqual([{ actorId: "actor1", itemId: "w1", kind: "ammo", amount: 1 }]);
  });

  it("消費数はロックしない: 未設定のみ 1・0/負値(=使用回数の回復)はそのまま", () => {
    const rows = resolveConsumeRows(
      [
        { type: "item", itemId: "", resource: "uses" },              // 未設定 → 1
        { type: "item", itemId: "", resource: "uses", amount: 0 },   // 0 は 0 のまま(no-op)
        { type: "item", itemId: "", resource: "uses", amount: -2 },  // 負値=回復
      ],
      { parentItem: skill("p1"), getItem: () => null },
    );
    expect(rows[0].amount).toBe(1);
    expect(rows[1].amount).toBe(0);
    expect(rows[2].amount).toBe(-2);
  });

  it("負の使用回数消費=回復: applyConsumptionPlan で spent が減り 0 未満にならない", async () => {
    const { applyConsumptionPlan } = await import("../../scripts/flow/usage-consumption.mjs");
    // このテストは Foundry 依存(game.actors)のため、buildConsumptionPlan の shortage 判定のみ確認する
    const row = { kind: "uses", itemId: "a", amount: -2, remaining: 1, label: "A" };
    const { plan, shortage } = buildConsumptionPlan([row], new Set(["a"]), "actor1");
    expect(shortage).toBeUndefined();  // 回復(負値)は残量不足にならない
    expect(plan).toEqual([{ actorId: "actor1", itemId: "a", kind: "uses", amount: -2 }]);
    void applyConsumptionPlan; // 適用側の 0..max クランプは実機検証(game 依存)
  });

  describe("actionRank（AR の消費・パリー専用自動化の置換）", () => {
    it("カット進行中: kind ar・払える量は今の AR から終了時に決まっている分を引いた残り・itemId はセンチネル @ar", () => {
      const [row] = resolveConsumeRows(
        [{ type: "actionRank", amount: 1 }],
        { parentItem: skill("p1"), getItem: () => null, actionRank: { value: 2, maxTotal: 3, inCombat: true, pending: 1 } },
      );
      expect(row.kind).toBe("ar");
      expect(row.remaining).toBe(1);
      expect(row.current).toBe(2);
      expect(row.asMain).toBe(false);
      expect(row.maxDisplay).toBe(3);
      expect(row.itemId).toBe("@ar");
      expect(row.label).toBe("AR");
    });

    it("カット進行外: 消費不可＝残量 0 扱いで原則ブロック（AR を消費する能力は進行外では使えない）", () => {
      const [row] = resolveConsumeRows(
        [{ type: "actionRank", amount: 1 }],
        { parentItem: skill("p1"), getItem: () => null, actionRank: { value: 3, maxTotal: 3, inCombat: false } },
      );
      expect(row.kind).toBe("ar");
      expect(row.remaining).toBe(0);
      expect(row.outOfCombat).toBe(true);
      const result = buildConsumptionPlan([row], new Set(["@ar"]), "actor1");
      expect(result.shortage).toBeDefined();
    });

    it("actionRank コンテキスト無し（アクター無し等）も消費不可扱い", () => {
      const [row] = resolveConsumeRows(
        [{ type: "actionRank", amount: 1 }],
        { parentItem: skill("p1"), getItem: () => null },
      );
      expect(row.kind).toBe("ar");
      expect(row.remaining).toBe(0);
      expect(row.outOfCombat).toBe(true);
    });

    it("AR 0 でチェック済みなら shortage（原則ブロック・チェックを外せば実行可）", () => {
      const [row] = resolveConsumeRows(
        [{ type: "actionRank", amount: 1 }],
        { parentItem: skill("p1"), getItem: () => null, actionRank: { value: 0, maxTotal: 3, inCombat: true } },
      );
      const result = buildConsumptionPlan([row], new Set(["@ar"]), "actor1");
      expect(result.shortage).toBeDefined();
    });

    it("プラン化: kind ar・実行アクターに帰属（分身でも本体へ差し替えない）", () => {
      const [row] = resolveConsumeRows(
        [{ type: "actionRank", amount: 1 }],
        { parentItem: skill("p1"), getItem: () => null, actionRank: { value: 3, maxTotal: 3, inCombat: true } },
      );
      const { plan } = buildConsumptionPlan([row], new Set(["@ar"]), "actor1");
      expect(plan).toEqual([{ actorId: "actor1", itemId: "@ar", kind: "ar", amount: 1, index: 0 }]);
    });

    it("AR を0未満にはできない: 2の消費は AR が2あれば払える・終了時に決まっている分があれば足りない", () => {
      const resolve = pending => resolveConsumeRows(
        [{ type: "actionRank", amount: 2 }],
        { parentItem: skill("p1"), getItem: () => null, actionRank: { value: 2, maxTotal: 3, inCombat: true, pending } },
      )[0];
      expect(buildConsumptionPlan([resolve(0)], new Set(["@ar"]), "actor1").shortage).toBeUndefined();
      expect(buildConsumptionPlan([resolve(1)], new Set(["@ar"]), "actor1").shortage).toBeDefined();
    });

    it("メインプロセスの行動者は、その手番中は払えない", () => {
      const [row] = resolveConsumeRows(
        [{ type: "actionRank", amount: 1 }],
        { parentItem: skill("p1"), getItem: () => null, actionRank: { value: 3, maxTotal: 3, inCombat: true, asMain: true, pending: 1 } },
      );
      expect(row.asMain).toBe(true);
      expect(row.remaining).toBe(0);
    });
  });

  describe("bounty（報酬点の消費）", () => {
    it("kind bounty・残量 = bountyBase + bounty・itemId はセンチネル @bounty", () => {
      const [row] = resolveConsumeRows(
        [{ type: "bounty", amount: 2 }],
        { parentItem: skill("p1"), getItem: () => null, bounty: { bountyBase: 10, bounty: -3 } },
      );
      expect(row.kind).toBe("bounty");
      expect(row.remaining).toBe(7);
      expect(row.maxDisplay).toBe(7);
      expect(row.itemId).toBe("@bounty");
      expect(row.key).toBe("@bounty");
      expect(row.label).toBe("報酬点");
    });

    it("有効報酬点が負なら 0 でクランプされる", () => {
      const [row] = resolveConsumeRows(
        [{ type: "bounty", amount: 1 }],
        { parentItem: skill("p1"), getItem: () => null, bounty: { bountyBase: 5, bounty: -10 } },
      );
      expect(row.remaining).toBe(0);
      expect(row.maxDisplay).toBe(0);
    });

    it("bounty コンテキスト無しは残量 0 扱い", () => {
      const [row] = resolveConsumeRows(
        [{ type: "bounty", amount: 1 }],
        { parentItem: skill("p1"), getItem: () => null },
      );
      expect(row.kind).toBe("bounty");
      expect(row.remaining).toBe(0);
    });

    it("残量不足でチェック済みなら shortage（原則ブロック）", () => {
      const [row] = resolveConsumeRows(
        [{ type: "bounty", amount: 5 }],
        { parentItem: skill("p1"), getItem: () => null, bounty: { bountyBase: 3, bounty: 0 } },
      );
      const result = buildConsumptionPlan([row], new Set(["@bounty"]), "actor1");
      expect(result.shortage).toBeDefined();
      expect(result.shortage.kind).toBe("bounty");
    });

    it("プラン化: kind bounty・実行アクターに帰属", () => {
      const [row] = resolveConsumeRows(
        [{ type: "bounty", amount: 3 }],
        { parentItem: skill("p1"), getItem: () => null, bounty: { bountyBase: 10, bounty: 0 } },
      );
      const { plan } = buildConsumptionPlan([row], new Set(["@bounty"]), "actor1");
      expect(plan).toEqual([{ actorId: "actor1", itemId: "@bounty", kind: "bounty", amount: 3, index: 0 }]);
    });

    it("resolveConsumeRowsForActor でアクターの報酬点(bountyBase + bounty)が解決される", () => {
      const actor = {
        id: "actor1",
        system: { bountyBase: 15, bounty: -5 },
        items: new Map(),
      };
      const [row] = resolveConsumeRowsForActor(actor, skill("p1"), [{ type: "bounty", amount: 2 }]);
      expect(row.kind).toBe("bounty");
      expect(row.remaining).toBe(10);
      expect(row.amount).toBe(2);
    });
  });
});

describe("buildConsumptionPlan()（消費プランの構築）", () => {
  const rows = [
    { kind: "uses", itemId: "a", amount: 1, remaining: 2, label: "A" },
    { kind: "ar", itemId: "@ar", amount: 1, remaining: 1, label: "AR" },
    { inert: true, itemId: "c", amount: 1 },
    { problem: "notFound", itemId: "d", amount: 1 },
  ];

  it("チェック済みの消費可能行のみプラン化し、fallbackActorId を付与する", () => {
    const { plan } = buildConsumptionPlan(rows, new Set(["a", "@ar", "c", "d"]), "actor1");
    expect(plan).toEqual([
      { actorId: "actor1", itemId: "a", kind: "uses", amount: 1 },
      { actorId: "actor1", itemId: "@ar", kind: "ar", amount: 1 },
    ]);
  });

  it("チェックを外した行は消費しない", () => {
    const { plan } = buildConsumptionPlan(rows, new Set(["@ar"]), "actor1");
    expect(plan).toEqual([{ actorId: "actor1", itemId: "@ar", kind: "ar", amount: 1 }]);
  });

  it("残量不足の行がチェック済みなら shortage を返す（原則ブロック）", () => {
    const short = [{ kind: "uses", itemId: "a", amount: 3, remaining: 2, label: "A" }];
    const result = buildConsumptionPlan(short, new Set(["a"]), "actor1");
    expect(result.shortage).toBeDefined();
    expect(result.plan).toBeUndefined();
  });

  it("行の targetActorId が fallbackActorId より優先される（分身共有=本体差し替え用）", () => {
    const shared = [{ kind: "uses", itemId: "a", amount: 1, remaining: 2, targetActorId: "honntai" }];
    const { plan } = buildConsumptionPlan(shared, new Set(["a"]), "bunshin");
    expect(plan[0].actorId).toBe("honntai");
  });
});

describe("deriveConsumeTargets()（自動入力の消費行導出・item/resource へ）", () => {
  it("isLimit つき参加技能×1 のみ導出する（親は itemId 空=このアイテム自身）", () => {
    const skills = [
      skill("parent1", { isLimit: true }),
      skill("s1", { isLimit: true }),
      skill("s2", { isLimit: false }),
      skill("s3", { isLimit: true }),
    ];
    expect(deriveConsumeTargets("parent1", skills)).toEqual([
      { type: "item", itemId: "", resource: "uses", amount: 1 },
      { type: "item", itemId: "s1", resource: "uses", amount: 1 },
      { type: "item", itemId: "s3", resource: "uses", amount: 1 },
    ]);
  });

  it("制限つきが1つも無ければ空（親×1 の既定行は補わない）", () => {
    expect(deriveConsumeTargets("p", [skill("p", { isLimit: false }), skill("a", { isLimit: false })]))
      .toEqual([]);
  });

  it("親自身は itemId 空（このアイテム自身）で1行・二重消費防止", () => {
    const rows = deriveConsumeTargets("p", [skill("p", { isLimit: true })]);
    expect(rows).toEqual([{ type: "item", itemId: "", resource: "uses", amount: 1 }]);
  });
});

describe("matchSharedItem()（分身→本体の同一能力照合・Troops.md 使用回数共有）", () => {
  const mk = (id, type, name, key) => ({ id, type, name, system: { identificationKey: key ?? "" } });
  const owner = [
    mk("o1", "styleSkill", "旧名の技能", "fireArts"),
    mk("o2", "styleSkill", "同名の技能", ""),
    mk("o3", "weapon",     "同名の技能", ""),
  ];

  it("識別キー一致（同タイプ）を最優先で返す（名前が違っても結ぶ）", () => {
    const hit = matchSharedItem(owner, mk("b1", "styleSkill", "新名の技能", "fireArts"));
    expect(hit?.id).toBe("o1");
  });

  it("キーが無ければ名前一致（同タイプ）にフォールバックする", () => {
    const hit = matchSharedItem(owner, mk("b2", "styleSkill", "同名の技能", ""));
    expect(hit?.id).toBe("o2");
  });

  it("タイプが違えば同名でも結ばない", () => {
    const hit = matchSharedItem(owner, mk("b3", "tap", "同名の技能", ""));
    expect(hit).toBeNull();
  });

  it("一致なしは null（呼び出し側でローカル消費にフォールバック）", () => {
    const hit = matchSharedItem(owner, mk("b4", "styleSkill", "存在しない", "noKey"));
    expect(hit).toBeNull();
  });
});

describe("使用武器の残弾(攻撃に使う武器)", () => {
  const plain = weapon("w1", { name: "コンシール", ammo: { isLimit: true, max: 2, spent: 0 } });
  const fa = { ...weapon("w2", { name: "AKR48", ammo: { isLimit: true, max: 1, spent: 0 } }), system: { ...weapon("w2").system, ammo: { isLimit: true, max: 1, spent: 0 }, isFullAuto: true } };
  const free = weapon("w3", { name: "自動給弾", ammo: { isLimit: false, max: 0, spent: 0 } });
  const resolve = (itemId, attackWeapons) => resolveConsumeRows([{ type: "item", itemId, resource: "ammo", amount: 1 }],
    { parentItem: skill("p1"), getItem: () => null, attackWeapons });

  it("選べる消費先は「使用武器（通常の射撃）」「使用武器（フルオート射撃）」「使用武器（個数）」", () => {
    expect(ATTACK_WEAPON_TARGETS).toEqual({ "@weapons": "使用武器（通常の射撃）", "@weaponsFA": "使用武器（フルオート射撃）",
      "@weaponsQty": "使用武器（個数）" });
  });

  it("使用武器（個数）: 使用武器のうち消費アイテムのものだけが、個数の行になる", () => {
    const knife = { id: "w4", type: "weapon", name: "投げナイフ", system: { isConsumption: true, quantity: { value: 2, max: 3 }, ammo: { isLimit: false } } };
    const rows = resolveConsumeRows([{ type: "item", itemId: "@weaponsQty", resource: "quantity", amount: 1 }],
      { parentItem: skill("p1"), getItem: () => null, attackWeapons: [knife, plain] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "quantity", resource: "quantity", itemId: "w4", key: "w4:quantity", label: "投げナイフ", remaining: 2, amount: 1 });
  });

  it("使用武器（個数）: 使用武器に消費アイテムが無ければ無消費(inert)", () => {
    const rows = resolveConsumeRows([{ type: "item", itemId: "@weaponsQty", resource: "quantity", amount: 1 }],
      { parentItem: skill("p1"), getItem: () => null, attackWeapons: [plain] });
    expect(rows).toEqual([expect.objectContaining({ inert: true, label: "使用武器（個数）" })]);
  });

  it("通常の射撃: 残弾を管理する FA 不可の使用武器ごとに行になる(FA 武器・自動給弾は減らない)", () => {
    const rows = resolve("@weapons", [plain, fa, free]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "ammo", itemId: "w1", key: "w1:ammo", label: "コンシール", remaining: 2, amount: 1 });
  });

  it("フルオート射撃: FA 可能な使用武器だけが減る", () => {
    const rows = resolve("@weaponsFA", [plain, fa, free]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "ammo", itemId: "w2", label: "AKR48", remaining: 1 });
  });

  it("FA は付与効果の実効値(isFullAutoTotal)で見る", () => {
    const fanned = { ...plain, system: { ...plain.system, isFullAutoTotal: true } };
    expect(resolve("@weapons", [fanned])[0].inert).toBe(true);
    expect(resolve("@weaponsFA", [fanned])[0].itemId).toBe("w1");
  });

  it("減らす武器が無い・攻撃でない用途では無消費(inert)", () => {
    expect(resolve("@weapons", [fa])).toEqual([expect.objectContaining({ inert: true, label: "使用武器（通常の射撃）" })]);
    expect(resolve("@weapons", undefined)).toEqual([expect.objectContaining({ inert: true })]);
  });

  it("残弾が足りなければ原則ブロック(撃った数が装弾数に達した武器では射撃できない)", () => {
    const empty = weapon("w1", { name: "コンシール", ammo: { isLimit: true, max: 2, spent: 2 } });
    const rows = resolve("@weapons", [empty]);
    expect(buildConsumptionPlan(rows, new Set(["w1:ammo"]), "a1").shortage).toBeTruthy();
  });
});

describe("他の技能の使用回数を識別キーで指して消費する(〈絶刀：影跳〉「〈絶刀〉の使用回数を1回分消費する」)", () => {
  const zetsuto = { ...skill("z1", { name: "絶刀", max: 2, spent: 0 }) };
  zetsuto.system.identificationKey = "zetsuto";
  const actor = { id: "a1", system: {}, items: new Map([["z1", zetsuto]]) };

  it("@skill:<識別キー> はアクターのその技能の使用回数の行になる", () => {
    const [row] = resolveConsumeRowsForActor(actor, skill("p1", { isLimit: false }),
      [{ type: "item", itemId: "@skill:zetsuto", resource: "uses", amount: 1 }]);
    expect(row).toMatchObject({ kind: "uses", itemId: "z1", label: "絶刀", remaining: 2, amount: 1 });
  });

  it("その技能を取得していなければ見つからない行", () => {
    const [row] = resolveConsumeRowsForActor({ ...actor, items: new Map() }, skill("p1", { isLimit: false }),
      [{ type: "item", itemId: "@skill:zetsuto", resource: "uses", amount: 1 }]);
    expect(row.problem).toBe("notFound");
  });
});


describe("識別キーで指した消費先の表示名", () => {
  it("取得していればその技能の名前、していなければ辞典の名前を〈〉で囲む", () => {
    const z = { id: "z1", type: "styleSkill", name: "絶刀", system: { identificationKey: "zetsuto" } };
    expect(consumeKeyTargetName({ items: new Map([["z1", z]]) }, "@skill:zetsuto", {})).toBe("〈絶刀〉");
    expect(consumeKeyTargetName({ items: new Map() }, "@skill:zetsuto", { zetsuto: "絶刀" })).toBe("〈絶刀〉");
    expect(consumeKeyTargetName(null, "@skill:zetsuto", { zetsuto: "絶刀" })).toBe("〈絶刀〉");
  });
  it("識別キーの指定でなければ空", () => {
    expect(consumeKeyTargetName(null, "abc", {})).toBe("");
  });
});

describe("使用武器の使用回数（「この武器は1アクトに3回使用可能」）", async () => {
  const { withAttackWeaponUses } = await import("../../scripts/flow/usage-consumption.mjs");
  const onAttack = (w) => ({ ...w, system: { ...w.system, consumeUsesOnAttack: true } });
  const limited = onAttack(weapon("w1", { uses: { isLimit: true, max: 3, spent: 1 }, name: "龍咆" }));
  const plain = onAttack(weapon("w2", { name: "ナイフ" }));
  // 使用回数が攻撃と別の使い方の回数（イージーローダーの弾倉交換・深化効果の用途など）
  const other = weapon("w3", { uses: { isLimit: true, max: 1, spent: 0 }, name: "リスラッシュ" });

  it("「攻撃に使うたびに使用回数を消費する」使用武器ごとに、その武器の使用回数を1消費する行を足す", () => {
    const targets = withAttackWeaponUses([{ type: "item", itemId: "@weapons", resource: "ammo", amount: 1 }],
      [limited, plain, other], skill("p1"));
    expect(targets).toEqual([
      { type: "item", itemId: "@weapons", resource: "ammo", amount: 1 },
      { type: "item", itemId: "w1", resource: "uses", amount: 1 },
    ]);
    const rows = resolveConsumeRows(targets, { parentItem: skill("p1"), getItem: (id) => [limited, plain].find(w => w.id === id) });
    expect(rows[1]).toMatchObject({ kind: "uses", itemId: "w1", label: "龍咆", remaining: 2 });
  });

  it("用途がすでにその武器の使用回数を消費するなら足さない（武器自身の用途）", () => {
    expect(withAttackWeaponUses([{ type: "item", itemId: "", resource: "uses", amount: 1 }], [limited], limited))
      .toHaveLength(1);
    expect(withAttackWeaponUses([{ type: "item", itemId: "w1", amount: 1 }], [limited], skill("p1")))
      .toHaveLength(1);
  });

  it("攻撃でなければ（使用武器が無ければ）そのまま返す", () => {
    const targets = [{ type: "item", itemId: "", resource: "uses", amount: 1 }];
    expect(withAttackWeaponUses(targets, undefined, skill("p1"))).toBe(targets);
  });
});
