import { describe, it, expect, vi } from "vitest";
import "../../../setup.mjs";

// 実行検証: アイテム AE の適用エンジン(_applyEffectBuffs)を実コードのまま走らせる。
// エンジン経路を推測でなく実行で確認するテスト。
// 綴りは素の system.*(旧 item.self.system.* は使わない)で、自動適用ゲート(transfer)がある。
// - setProperty / deepClone は setup に無いためここで補う(実装は Foundry 相当の最小)
foundry.utils.setProperty ??= (obj, path, value) => {
  const parts = path.split(".");
  let cur = obj;
  for (const p of parts.slice(0, -1)) {
    if (cur[p] === null || cur[p] === undefined) cur[p] = {};
    cur = cur[p];
  }
  cur[parts.at(-1)] = value;
  return true;
};
foundry.utils.getProperty ??= (obj, path) =>
  path.split(".").reduce((o, p) => o?.[p], obj);

const { CharacterBaseDataModel } = await import("../../../../scripts/data/actor/common/character-base.mjs");

/** 効果モック(実 ActiveEffect の読み取り面だけ)。apply は呼び出し記録用。 */
function effectMock({ id = "e1", changes, disabled = false, transfer = true, flags = {}, type = "base" }) {
  return {
    id, name: "テスト効果", img: "",
    active: !disabled, disabled, transfer, type,
    flags,
    changes,
    apply: vi.fn(),
  };
}

/** 武器モック(実 prepareDerivedData 後の形: total=base / damageTypeTotal=base 済み)。 */
function weaponMock(effects = []) {
  const weapon = {
    id: "w1", documentName: "Item", name: "新規白兵武器", type: "weapon",
    system: {
      identificationKey: "",
      attack: { damageType: "I", value: 4, total: 4, damageTypeTotal: "I" },
      isPrepared: true,
    },
    effects,
  };
  // 実 ActiveEffect と同じく parent がアイテムを指す(自動適用ゲートの判定に使う)
  for (const e of effects) e.parent = weapon;
  return weapon;
}

function runBuffs(items, actorEffects = []) {
  const actor = {
    documentName: "Actor",
    effects: actorEffects,
    items: Object.assign(items, { get: (id) => items.find(i => i.id === id) }),
  };
  const self = Object.create(CharacterBaseDataModel.prototype);
  self.parent = actor;
  self._applyEffectBuffs();
  return actor;
}

describe("_applyEffectBuffs 実行検証（アイテム AE）", () => {
  it("必須の部位キーは数値を消費数として追加する(代替の部位は、アイテムの準備で候補として出しているのでここでは足さない)", () => {
    const effect = effectMock({ type: "enchantment", transfer: false,
      flags: { "tokyo-nova-axleration": { transferredFrom: "Item.option.ActiveEffect.e" } }, changes: [
      { key: "system.equip.required.hand", value: "2", type: "add" },
      { key: "system.equip.alternative.head", value: "1", type: "add" },
    ] });
    const weapon = weaponMock([effect]);
    weapon.system.partAdded = [];
    runBuffs([weapon]);
    expect(weapon.system.partAdded).toEqual([
      { key: "hand", relation: "and", slots: 2, source: effect.name },
    ]);
  });
  it("装弾数の補正は保存元maxではなくmaxTotalへ適用する", () => {
    const effect = effectMock({ type: "enchantment", transfer: false,
      flags: { "tokyo-nova-axleration": { transferredFrom: "Item.option.ActiveEffect.e" } }, changes: [{ key: "system.ammo.max", value: "2", type: "add" }] });
    const weapon = weaponMock([effect]);
    weapon.system.ammo = { max: 6, maxTotal: 6, spent: 2 };
    runBuffs([weapon]);
    expect(effect.apply.mock.calls[0][1].key).toBe("system.ammo.maxTotal");
    expect(weapon.system.ammo.max).toBe(6);
    expect(weapon.system.ammo.spent).toBe(2);
  });
  it("実体化した付与AEは転送先のアウトフィット属性だけに適用する", () => {
    const effect = effectMock({ type: "enchantment", transfer: false, flags: { "tokyo-nova-axleration": { transferredFrom: "Item.option.ActiveEffect.e" } }, changes: [
      { key: "system.attack.damageType", mode: 5, value: "S" },
      { key: "system.abilities.life.value", mode: 2, value: "99" },
    ] });
    const weapon = weaponMock([effect]);
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("S");
    expect(effect.apply).not.toHaveBeenCalled();
  });

  it("自動適用オフの付与定義は無効だが、実体化した付与コピーは適用する", () => {
    const effect = effectMock({ type: "enchantment", transfer: false, flags: { "tokyo-nova-axleration": { applyToSelf: true } }, changes: [
      { key: "system.attack.damageType", mode: 5, value: "S" },
    ] });
    const weapon = weaponMock([effect]);
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("I");
    effect.flags["tokyo-nova-axleration"].grantedFrom = "Item.source.ActiveEffect.e";
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("S");
  });
  it("射程のように選択肢で決まる欄は、数の計算に通さない(値は構造属性の処理が入れる)", () => {
    const effect = effectMock({ changes: [{ key: "system.range.max", mode: 5, value: "short" }] });
    const weapon = weaponMock([effect]);
    weapon.system.range = { min: "close", max: "short" };
    runBuffs([weapon]);
    expect(weapon.system.range).toEqual({ min: "close", max: "short" });
    expect(effect.apply).not.toHaveBeenCalled();
  });
  it("system.attack.damageType（上書き・値 S）→ 実効 damageTypeTotal が S になり素値は不変", () => {
    const weapon = weaponMock([effectMock({ changes: [
      { key: "system.attack.damageType", mode: 5, value: "S" },
    ] })]);
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("S");
    expect(weapon.system.attack.damageType).toBe("I"); // 設定欄(素値)は絶対に触らない
  });

  it("モードが追加(ADD)でも種別は上書きとして適用される（文字列に加算は無意味）", () => {
    const weapon = weaponMock([effectMock({ changes: [
      { key: "system.attack.damageType", mode: 2, value: "P" },
    ] })]);
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("P");
  });

  it("system.attack.value（追加）→ effect.apply が実効パス attack.total へモードそのまま委譲", () => {
    const eff = effectMock({ changes: [
      { key: "system.attack.value", mode: 2, value: "2" },
    ] });
    const weapon = weaponMock([eff]);
    runBuffs([weapon]);
    expect(eff.apply).toHaveBeenCalledTimes(1);
    const [doc, change] = eff.apply.mock.calls[0];
    expect(doc).toBe(weapon);
    expect(change.key).toBe("system.attack.total"); // base(value)でなく実効(total)へ
    expect(change.mode).toBe(2);
    expect(change.value).toBe("2");
  });

  it("値が空（セレクト未選択）の種別上書きは何もしない", () => {
    const weapon = weaponMock([effectMock({ changes: [
      { key: "system.attack.damageType", mode: 5, value: "" },
    ] })]);
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("I");
  });

  it("旧綴り（item.self.system.…）はパースされず何も起きない", () => {
    const weapon = weaponMock([effectMock({ changes: [
      { key: "item.self.system.attack.damageType", mode: 5, value: "S" },
    ] })]);
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("I");
  });

  it("無効化された効果は適用されない", () => {
    const weapon = weaponMock([effectMock({ disabled: true, changes: [
      { key: "system.attack.damageType", mode: 5, value: "S" },
    ] })]);
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("I");
  });

  it("自動適用オフ（transfer=false）のペイロードは適用されない", () => {
    const weapon = weaponMock([effectMock({ transfer: false, changes: [
      { key: "system.attack.damageType", mode: 5, value: "S" },
      { key: "system.attack.value", mode: 2, value: "2" },
    ] })]);
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("I");
    expect(weapon.effects[0].apply).not.toHaveBeenCalled();
  });

  it("転送コピー（transferredFrom）は transfer=false でも適用される（実体化済みインスタンス）", () => {
    const weapon = weaponMock([effectMock({ transfer: false,
      flags: { "tokyo-nova-axleration": { transferredFrom: "Actor.a.Item.o1.ActiveEffect.e9" } },
      changes: [{ key: "system.attack.damageType", mode: 5, value: "S" }],
    })]);
    runBuffs([weapon]);
    expect(weapon.system.attack.damageTypeTotal).toBe("S");
  });

  it("付与コピー（grantedFrom）は transfer=false でも適用される（使用時付与の着地）", () => {
    const weapon = weaponMock([effectMock({ transfer: false,
      flags: { "tokyo-nova-axleration": { grantedFrom: "Actor.a.Item.s1.ActiveEffect.e9" } },
      changes: [{ key: "system.attack.value", mode: 2, value: "3" }],
    })]);
    runBuffs([weapon]);
    expect(weapon.effects[0].apply).toHaveBeenCalledTimes(1);
  });

  it("「準備先（親アイテム）に適用」の供給元自身は適用されない（準備先の転送コピーが担う）", () => {
    const weapon = weaponMock([effectMock({
      flags: { "tokyo-nova-axleration": { applyToParent: true } },
      changes: [{ key: "system.attack.value", mode: 2, value: "2" }],
    })]);
    runBuffs([weapon]);
    expect(weapon.effects[0].apply).not.toHaveBeenCalled();
  });

  it("cs.current（CSカレントへのバフ）の AE は currentBuff へ着地し currentTotal には乗らない（一度計算・凍結）", () => {
    const effect = effectMock({ changes: [{ key: "system.cs.current", mode: 2, value: "3" }] });
    const weapon = weaponMock([effect]);
    const actor = {
      documentName: "Actor",
      effects: [],
      items: Object.assign([weapon], { get: (id) => [weapon].find(i => i.id === id) }),
      system: { combatSpeed: { baseTotal: 5, valueTotal: 5, currentTotal: 5, currentBuff: 0 } },
    };
    const self = Object.create(CharacterBaseDataModel.prototype);
    self.parent = actor;
    self._applyEffectBuffs();
    const keys = effect.apply.mock.calls.map(c => c[1]?.key);
    expect(keys).toContain("system.combatSpeed.currentBuff");   // 蓄積先＝焼き込み用
    expect(keys).not.toContain("system.combatSpeed.currentTotal"); // 実効値には毎回足さない
  });
});

// 【CSカレント】を変える効果: 用途の「適用される効果」で対象のキャラクターに
// 付ける持続「カット中」の上書き AE で表す。キーは実データの system.combatSpeed.current
describe("キャラクターに付いた効果で【CSカレント】を変える", () => {
  function runActorEffect(changes) {
    const effect = effectMock({ changes });
    const actor = {
      documentName: "Actor",
      effects: [effect],
      items: Object.assign([], { get: () => undefined }),
      system: { combatSpeed: { current: 12, currentTotal: 12, currentBuff: 0 }, actionRank: { value: 3 } },
    };
    effect.parent = actor;
    const self = Object.create(CharacterBaseDataModel.prototype);
    self.parent = actor;
    self._applyEffectBuffs();
    return effect.apply.mock.calls.map(c => ({ doc: c[0], key: c[1]?.key, value: c[1]?.value }));
  }
  it("system.combatSpeed.current は CSカレントの実効値(currentTotal)に着地する", () => {
    const calls = runActorEffect([{ key: "system.combatSpeed.current", mode: 5, value: "-1" }]);
    expect(calls.map(c => c.key)).toEqual(["system.combatSpeed.currentTotal"]);
    expect(calls[0].doc.documentName).toBe("Actor");
  });
  it("消費・回復する値(【AR】・報酬点)は、効果では変わらない(1回だけ行う処理か、用途の消費で変える)", () => {
    expect(runActorEffect([{ key: "system.actionRank.value", mode: 2, value: "-1" }, { key: "system.bounty", mode: 2, value: "5" }])).toEqual([]);
  });
  it("ほかのキャラクターの素の system.* キーは今までどおり何にも着地しない", () => {
    const calls = runActorEffect([{ key: "system.combatSpeed.value", mode: 5, value: "1" }]);
    expect(calls).toEqual([]);
  });
});

/** 技能モック(実 prepareDerivedData 後の形: levelTotal=level 済み)。 */
function skillMock({ id = "s1", key = "shageki", type = "generalSkill", level = 2 } = {}) {
  return {
    id, documentName: "Item", name: "射撃", type,
    system: { identificationKey: key, level, levelTotal: level },
    effects: [],
  };
}

// 技能のレベルは「キャラクターが持つ技能のレベル」であって、モノの
// 性能ではない。モノ(アウトフィット)への効果は物理転送(エンチャント)で対象アイテムへ
// 実体コピーを作るが、技能・神業のようにキャラクターの一部を表すアイテムは転送せず、
// キャラクターに乗った効果のまま遠隔で適用する。
describe("キャラクターの一部を表すアイテムへの遠隔適用（技能レベル）", () => {
  it("アクターに乗った効果の item.<識別キー>.system.level が技能の実効レベルへ届く", () => {
    const skill = skillMock();
    const eff = effectMock({ changes: [{ key: "item.shageki.system.level", mode: 2, value: "1" }] });
    runBuffs([skill], [eff]);
    expect(eff.apply).toHaveBeenCalledTimes(1);
    const [doc, change] = eff.apply.mock.calls[0];
    expect(doc).toBe(skill);
    expect(change.key).toBe("system.levelTotal"); // 設定欄(level)でなく実効値へ
    expect(change.mode).toBe(2);
  });

  it("識別キーが一致しない技能には届かない", () => {
    const skill = skillMock({ key: "hakuhei" });
    const eff = effectMock({ changes: [{ key: "item.shageki.system.level", mode: 2, value: "1" }] });
    runBuffs([skill], [eff]);
    expect(eff.apply).not.toHaveBeenCalled();
  });

  it("疑似分類（system.category.generalSkill.level）も遠隔適用される", () => {
    const skill = skillMock();
    const eff = effectMock({ changes: [{ key: "system.category.generalSkill.level", mode: 2, value: "1" }] });
    runBuffs([skill], [eff]);
    expect(eff.apply).toHaveBeenCalledTimes(1);
    expect(eff.apply.mock.calls[0][0]).toBe(skill);
  });

  it("スタイル技能・神業もキャラクターの一部として遠隔適用される", () => {
    const styleSkill = skillMock({ id: "s2", key: "kamiwaza_moto", type: "styleSkill" });
    const eff = effectMock({ changes: [{ key: "item.kamiwaza_moto.system.level", mode: 2, value: "2" }] });
    runBuffs([styleSkill], [eff]);
    expect(eff.apply).toHaveBeenCalledTimes(1);
  });

  it("モノ（アウトフィット）を狙う変更は遠隔適用しない＝物理転送が担う", () => {
    const weapon = weaponMock();
    weapon.system.identificationKey = "buki";
    const eff = effectMock({ changes: [{ key: "item.buki.system.attack.value", mode: 2, value: "2" }] });
    runBuffs([weapon], [eff]);
    expect(eff.apply).not.toHaveBeenCalled();
  });

  it("アイテムに乗った効果からでも技能へ届く（供給元がドラッグ等でも同じ）", () => {
    const skill = skillMock();
    const drug = weaponMock([effectMock({ changes: [
      { key: "item.shageki.system.level", mode: 2, value: "1" },
    ] })]);
    drug.id = "d1";
    runBuffs([drug, skill]);
    expect(drug.effects[0].apply).toHaveBeenCalledTimes(1);
    expect(drug.effects[0].apply.mock.calls[0][0]).toBe(skill);
  });
});

describe("他の技能の使用回数の制限を変える効果(〈ハヤブサⅢ〉〈八重垣Ⅱ〉)", () => {
  const skillMock = (key, uses, effects = []) => {
    const item = { id: key, documentName: "Item", name: key, type: "styleSkill",
      system: { identificationKey: key, level: 1, levelTotal: 1, uses }, effects };
    for (const e of effects) e.parent = item;
    return item;
  };

  it("期間の上書きは対象の技能の実効の期間に着地し、設定の期間は変えない", () => {
    const hayabusa = skillMock("hayabusa", { isLimit: true, type: "scene", typeTotal: "scene", max: "1", maxTotal: 1, spent: 0 });
    const effect = effectMock({ changes: [{ key: "system.skill.hayabusa.uses.type", mode: 5, value: "cut" }] });
    const hayabusa3 = skillMock("hayabusa_3", { isLimit: false, type: "", typeTotal: "", max: "", spent: 0 }, [effect]);
    runBuffs([hayabusa, hayabusa3]);
    expect(hayabusa.system.uses.typeTotal).toBe("cut");
    expect(hayabusa.system.uses.type).toBe("scene");
    expect(effect.apply).not.toHaveBeenCalled();
  });

  it("最大値の上書きは対象の技能の実効の最大値に着地する", () => {
    const yaegaki = skillMock("yaegaki", { isLimit: true, type: "cut", typeTotal: "cut", max: "1", maxTotal: 1, spent: 0 });
    const effect = effectMock({ changes: [{ key: "system.skill.yaegaki.uses.max", mode: 5, value: "3" }] });
    const yaegaki2 = skillMock("yaegaki_2", { isLimit: false, type: "", typeTotal: "", max: "", spent: 0 }, [effect]);
    runBuffs([yaegaki, yaegaki2]);
    expect(effect.apply).toHaveBeenCalledTimes(1);
    expect(effect.apply.mock.calls[0][0]).toBe(yaegaki);
    expect(effect.apply.mock.calls[0][1].key).toBe("system.uses.maxTotal");
  });
});

describe("上限・下限(方式「下げる」「上げる」)は、式の加算の後に効かせる", () => {
  // 四則だけの式を評価する Roll(試験環境に Foundry の Roll は無い)
  globalThis.Roll ??= class { constructor(f) { this.f = f; this.isDeterministic = true; } evaluateSync() { this.total = Number(Function(`return (${this.f})`)()); return this; } };
  /** 数値の方式を実際に計算する apply(加算・下げる=上限・上げる=下限) */
  const arith = (doc, ch) => {
    const cur = Number(foundry.utils.getProperty(doc, ch.key) ?? 0);
    const v = Number(ch.value);
    const next = ch.type === "downgrade" ? Math.min(cur, v) : ch.type === "upgrade" ? Math.max(cur, v) : cur + v;
    foundry.utils.setProperty(doc, ch.key, next);
  };
  const run = (startTotal, changes) => {
    const effect = effectMock({ changes });
    effect.apply = vi.fn(arith);
    const weapon = weaponMock([effect]);
    weapon.system.attack.total = startTotal;
    runBuffs([weapon]);
    return weapon.system.attack.total;
  };
  it("上限0(数字)に、式の加算 1+2 が付いても 0 で止まる", () => {
    expect(run(0, [
      { key: "system.attack.value", value: "0", type: "downgrade" },
      { key: "system.attack.value", value: "1+2", type: "add" },
    ])).toBe(0);
  });
  it("下限0(数字)に、式の加算 0-3 が付いても 0 で止まる", () => {
    expect(run(1, [
      { key: "system.attack.value", value: "0", type: "upgrade" },
      { key: "system.attack.value", value: "0-3", type: "add" },
    ])).toBe(0);
  });
  it("数字の加算だけなら今までどおり(1 に −3 と下限0 で 0)", () => {
    expect(run(1, [
      { key: "system.attack.value", value: "-3", type: "add" },
      { key: "system.attack.value", value: "0", type: "upgrade" },
    ])).toBe(0);
  });
});

describe("プレアクトで獲得する報酬点への修正", () => {
  it("system.bounty.preact はキャラクターの bountyPreactMod に着地する", () => {
    const effect = effectMock({ changes: [{ key: "system.bounty.preact", mode: 2, value: "3" }] });
    const actor = { documentName: "Actor", effects: [effect], items: Object.assign([], { get: () => undefined }), system: {} };
    effect.parent = actor;
    const self = Object.create(CharacterBaseDataModel.prototype);
    self.parent = actor;
    self._applyEffectBuffs();
    expect(effect.apply.mock.calls.map(c => c[1]?.key)).toEqual(["system.bountyPreactMod"]);
  });
});

describe("AE の種類は選んだ文言どおりに効く(既定の順: 追加・減算 → ダウングレード → アップグレード → 上書き)", () => {
  globalThis.Roll ??= class { constructor(f) { this.f = f; this.isDeterministic = true; } evaluateSync() { this.total = Number(Function(`return (${this.f})`)()); return this; } };
  /** 数値の種類を実際に計算する apply */
  const arith = (doc, ch) => {
    const cur = Number(foundry.utils.getProperty(doc, ch.key) ?? 0);
    const v = Number(ch.value);
    const next = { add: cur + v, subtract: cur - v, downgrade: Math.min(cur, v), upgrade: Math.max(cur, v), override: v }[ch.type] ?? cur + v;
    foundry.utils.setProperty(doc, ch.key, next);
  };
  const run = (startTotal, changes) => {
    const effect = effectMock({ changes });
    effect.apply = vi.fn(arith);
    const weapon = weaponMock([effect]);
    weapon.system.attack.total = startTotal;
    runBuffs([weapon]);
    return weapon.system.attack.total;
  };
  it("数字の上書き 0 の後に、式の加算 1+2 は乗らない", () => {
    expect(run(4, [
      { key: "system.attack.value", value: "0", type: "override" },
      { key: "system.attack.value", value: "1+2", type: "add" },
    ])).toBe(0);
  });
  it("優先度を手で入れれば、上書きの後に式の加算を乗せられる", () => {
    expect(run(4, [
      { key: "system.attack.value", value: "0", type: "override" },
      { key: "system.attack.value", value: "1+2", type: "add", priority: 60 },
    ])).toBe(3);
  });
  it("ダウングレードはアップグレードより先、上書きより先", () => {
    expect(run(4, [
      { key: "system.attack.value", value: "5", type: "upgrade" },
      { key: "system.attack.value", value: "2", type: "downgrade" },
    ])).toBe(5);
  });
});

describe("修正の欄に着地するキーの、ダウングレード・アップグレード・上書きは最後の値に効く", () => {
  const runActor = (changes) => {
    const effect = effectMock({ changes });
    const actor = { documentName: "Actor", effects: [effect], items: Object.assign([], { get: () => undefined }), system: {} };
    effect.parent = actor;
    const self = Object.create(CharacterBaseDataModel.prototype);
    self.parent = actor;
    self._applyEffectBuffs();
    return { actor, effect };
  };
  it("プレアクトの報酬点の上書き 0 は、修正に足さず規則として残す", () => {
    const { actor, effect } = runActor([
      { key: "system.bounty.preact", value: "0", type: "override" },
      { key: "system.bounty.preact", value: "2", type: "add" },
    ]);
    expect(effect.apply.mock.calls.map(c => [c[1]?.key, c[1]?.type])).toEqual([["system.bountyPreactMod", "add"]]);
    expect(actor.system.finalValueRules.bountyPreactMod).toEqual([{ type: "override", value: 0, priority: 50 }]);
  });
  it("キャラクターの防御力・“生身”の受け値・部位スロット・CSカレントのバフも同じ", () => {
    const { actor, effect } = runActor([
      { key: "system.characterDefence.S", value: "3", type: "downgrade" },
      { key: "system.fleshGuard", value: "1", type: "upgrade" },
      { key: "system.partSlot.hand", value: "0", type: "override" },
      { key: "system.cs.current", value: "0", type: "override" },
    ]);
    expect(effect.apply).not.toHaveBeenCalled();
    expect(Object.keys(actor.system.finalValueRules).sort()).toEqual(
      ["characterDefence.S", "combatSpeed.currentBuff", "fleshGuard", "partSlotDeltas.hand"]);
  });
  it("値そのものに着地するキー(【AR】)の上書きは今までどおり値に効かせる", () => {
    const { actor, effect } = runActor([{ key: "system.ar.max", value: "2", type: "override" }]);
    expect(effect.apply.mock.calls.map(c => c[1]?.key)).toEqual(["system.actionRank.maxTotal"]);
    expect(actor.system.finalValueRules ?? {}).toEqual({});
  });
});

describe("部位スロットを増やした効果は、増やしたアイテムを記録する(装備先の表記「片腕（アイテム名）」用)", () => {
  const run = (items) => {
    const actor = { documentName: "Actor", effects: [], items: Object.assign(items, { get: (id) => items.find(i => i.id === id) }) };
    const self = Object.create(CharacterBaseDataModel.prototype);
    self.parent = actor;
    self.partSlotDeltas = {};
    self._applyEffectBuffs();
    return self;
  };
  it("アイテムの効果で足した部位は、アイテムと数を partSlotSources に残す", () => {
    const item = weaponMock([effectMock({ changes: [{ key: "system.partSlot.one-arm", value: "1", type: "add" }] })]);
    expect(run([item]).partSlotSources).toEqual([{ key: "one-arm", itemId: "w1", amount: 1 }]);
  });
  it("減らす効果・キャラクターに付いた効果は残さない", () => {
    const item = weaponMock([effectMock({ changes: [{ key: "system.partSlot.one-arm", value: "-1", type: "add" }] })]);
    expect(run([item]).partSlotSources).toEqual([]);
  });
});

describe("［故障］［破壊］の行", () => {
  const SYS = "tokyo-nova-axleration";
  /** フラグ(isMalfunction)と、効果の行の値で、実効の［故障］がどうなるか */
  function malfunctionAfter(flag, effect) {
    const weapon = weaponMock([effect]);
    Object.assign(weapon.system, { majorCategory: "weapon", minorCategory: "melee", isMalfunction: flag, isMalfunctionTotal: flag, isDestroyed: false, isDestroyedTotal: false });
    runBuffs([weapon]);
    return [weapon.system.isMalfunctionTotal, weapon.system.isDestroyedTotal];
  }
  const rows = (key, value) => [{ key, type: "override", value }];

  const enchantment = (flags) => ({ type: "enchantment", transfer: false, flags: { [SYS]: flags } });
  it.each([
    ["アウトフィットに直接置いた効果", {}, "system.isMalfunction"],
    ["カードからアウトフィットに付けた効果", enchantment({ grantedFrom: "Item.o.ActiveEffect.e" }), "system.isMalfunction"],
    ["分類の行から写した効果", { transfer: false, flags: { [SYS]: { transferredFrom: "Item.o.ActiveEffect.e" } } }, "system.isMalfunction"],
    ["［破壊］", {}, "system.isDestroyed"],
  ])("オンの行が残っていても［故障］［破壊］にはならない。状態はアウトフィットのフラグだけが持つ(%s)", (_name, extra, key) => {
    expect(malfunctionAfter(false, effectMock({ ...extra, changes: rows(key, "true") }))).toEqual([false, false]);
  });
  it("オフの行(「［故障］しない」)は、効いている間だけフラグを打ち消す", () => {
    expect(malfunctionAfter(true, effectMock({ changes: rows("system.isMalfunction", "false") }))).toEqual([false, false]);
    expect(malfunctionAfter(true, effectMock({ changes: rows("system.isMalfunction", "false"), disabled: true }))).toEqual([true, false]);
  });
});

describe("重ねたときの上限・重複しない群（値を変える効果）", () => {
  const SYS = "tokyo-nova-axleration";
  const stack = (id, value, flags, key = "system.attack.value") => effectMock({ id, changes: [{ key, value: String(value), type: "add" }],
    flags: { [SYS]: { effectId: "upgrade", stackable: true, ...flags } } });
  const applied = (effects) => effects.flatMap(e => e.apply.mock.calls.map(c => Number(c[1].value)));

  it("重複可の効果を重ねても、合計は上限までしか足さない（〈アップグレード〉「最大［レベル×3］」）", () => {
    const effects = ["a", "b", "c"].map(id => stack(id, 2, { stackMax: "5" }));
    runBuffs([weaponMock(effects)]);
    expect(applied(effects)).toEqual([2, 2, 1]);
  });
  it("マイナスの修正も大きさで止める。別の効果・別の値は別に数える（スプレッダー）", () => {
    const minus = ["a", "b"].map(id => stack(id, -2, { stackMax: "3" }));
    const other = stack("c", 2, { effectId: "other", stackMax: "3" });
    const guard = stack("d", 2, { stackMax: "3" }, "system.hack.value");
    const weapon = weaponMock([...minus, other, guard]);
    weapon.system.hack = { mode: "value", value: 10, total: 10 };
    runBuffs([weapon]);
    expect(applied(minus)).toEqual([-2, -1]);
    expect(applied([other])).toEqual([2]);
    expect(applied([guard])).toEqual([2]);
  });
  it("上限が無ければ、重ねただけ足す", () => {
    const effects = ["a", "b", "c"].map(id => stack(id, 2, {}));
    runBuffs([weaponMock(effects)]);
    expect(applied(effects)).toEqual([2, 2, 2]);
  });
  it("重複しない群は、別の効果でもひとつの効果として扱い、最も大きい1つだけを足す", () => {
    const effects = [["a", 1], ["b", 3]].map(([id, v]) => stack(id, v, { effectId: id, stackable: false, stackGroup: "holder" }));
    runBuffs([weaponMock(effects)]);
    expect(applied(effects)).toEqual([3]);
  });
});
