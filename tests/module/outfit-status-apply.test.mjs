/** 「効果を適用」で、効果の［故障］［破壊］の行と、自分に付ける効果の分類の行をどう付けるか(カードのボタンから通す)。 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { JSDOM } from "jsdom";

const SYSTEM_ID = "tokyo-nova-axleration";
const { renderUsageEffectButton } = await import("../../scripts/flow/usage-effects.mjs");
foundry.applications.api.HandlebarsApplicationMixin ??= Base => Base;
foundry.applications.api.ApplicationV2 ??= class {};
const { TnxRlGrantEffectApp } = await import("../../scripts/app/tnx-rl-grant-effect-app.mjs");
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const outfit = (id, name, type, majorCategory, minorCategory, system = {}) =>
  ({ id, name, type, uuid: `Item.${id}`, documentName: "Item", effects: [], system: { majorCategory, minorCategory, ...system } });
const ownItems = () => [
  outfit("w1", "刀", "weapon", "weapon", "melee", { isPrepared: true }),
  outfit("w2", "銃", "weapon", "weapon", "ranged", { isPrepared: true }),
  outfit("t1", "タップ", "general", "tron", "tap", { isPrepared: true, hack: { mode: "value", total: 10 }, cycle: { mode: "value", total: 3 } }),
];
const makeActor = (id, items) => ({
  id, uuid: `Actor.${id}`, name: id, documentName: "Actor", isOwner: true, effects: [],
  items: Object.assign([...items], { get: (i) => items.find(x => x.id === i) ?? null }),
  createEmbeddedDocuments: vi.fn(async () => []), updateEmbeddedDocuments: vi.fn(async () => []),
});
const effect = (name, changes, { self = false, tnxDuration = "" } = {}) => ({
  name, timing: "hit", ...(self ? { self: true } : {}),
  data: { name, statuses: ["tnx-applied"], system: { changes: changes.map(([key, value, type = "override"]) => ({ key, type, value })) }, flags: { [SYSTEM_ID]: { tnxDuration } } },
});

/** カードを描いて「効果を適用」を押す。picks＝開いたダイアログごとに、付けるチェックの番号 */
async function applyCard({ effects, targets = [], source, others = [], attackCheck = null, picks = [] }) {
  const d = new JSDOM('<div class="tnx-card"></div>');
  const dialogs = [];
  const warn = vi.fn();
  vi.stubGlobal("document", d.window.document);
  vi.stubGlobal("game", { user: { isGM: true }, users: { activeGM: null } });
  vi.stubGlobal("ui", { notifications: { warn, info: vi.fn() } });
  vi.stubGlobal("fromUuidSync", () => null);
  vi.stubGlobal("fromUuid", async (uuid) => [source, ...others].find(a => a.uuid === uuid) ?? null);
  foundry.utils.deepClone = structuredClone;
  foundry.utils.escapeHTML = (s) => String(s);
  foundry.applications.handlebars = { renderTemplate: async (_p, data) => data.targets.map(t =>
    `<label class="tnx-effect-target-row"><input type="checkbox" checked data-uuid="${t.uuid}" data-name="${t.name}"></label>`).join("")
    + '<button type="button" data-action="trayApply"></button>' };
  foundry.applications.api.DialogV2 = { prompt: vi.fn(async (o) => {
    const form = new JSDOM(`<form>${o.content}</form>`).window.document.querySelector("form");
    const boxes = [...form.querySelectorAll('input[name="pick"]')];
    dialogs.push({ title: o.window.title, choices: boxes.map(b => b.closest("label").textContent.trim()) });
    const pick = picks[dialogs.length - 1];
    if (pick === null) return null;
    for (const i of pick ?? []) boxes[i].checked = true;
    return o.ok.callback(null, { form });
  }) };
  const flags = { usageEffects: { effects, targets, sourceActorUuid: source.uuid }, ...(attackCheck ? { attackCheck } : {}) };
  const message = { id: "m", getFlag: (_s, key) => flags[key] };
  await renderUsageEffectButton(message, d.window.document.body);
  const block = d.window.document.querySelector(".tnx-usage-effect-block");
  d.window.document.querySelector('[data-action="trayApply"]').click();
  // 適用が終わるまで待つ(終わると畳む。やめたときは畳まないので、処理が落ち着くのを待つ)
  for (let i = 0; i < 40 && !block.classList.contains("collapsed"); i++) await new Promise(r => setTimeout(r, 0));
  const collapsed = block.classList.contains("collapsed");
  d.window.close();
  return { dialogs, warn, collapsed };
}
const createdChanges = (actor) => actor.createEmbeddedDocuments.mock.calls.flatMap(([, list]) => list.map(e => e.system.changes));

describe("自分に付ける効果の、分類で指す行", () => {
  it("選ばせずにキャラクターへ付ける(ゾーンキャッスル「タップとソフトウェアの電制に＋3」。タップだけを持っていても付く)", async () => {
    const source = makeActor("me", ownItems());
    const rows = [["system.category.tap.hack", "3", "add"], ["system.category.software.hack", "3", "add"]];
    const { dialogs, warn } = await applyCard({ source, effects: [effect("ゾーンキャッスル", rows, { self: true, tnxDuration: "scene" })] });
    expect(dialogs).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(createdChanges(source).map(list => list.map(c => c.key))).toEqual([["system.category.tap.hack", "system.category.software.hack"]]);
  });
  it("攻撃に使った武器(used)の行は、付けるときにその武器を指す行にする", async () => {
    const source = makeActor("me", ownItems());
    await applyCard({ source, attackCheck: { attackWeaponIds: ["w2"] },
      effects: [effect("練気", [["system.category.weapon.attack[used==1;prepared==1]", "2", "add"]], { self: true })] });
    expect(createdChanges(source)[0].map(c => c.key)).toEqual(["item.#w2.system.attack[prepared==1]"]);
  });
});

describe("効果の［故障］［破壊］の行", () => {
  it("自分に付ける効果は、当てはまるアウトフィットに印を付け、効果としては残さない(〈アーマーパージ〉と同じ形)", async () => {
    const source = makeActor("me", ownItems());
    const { dialogs, collapsed } = await applyCard({ source, effects: [effect("放棄", [["system.category.weapon.isMalfunction[prepared==1]", "true"]], { self: true })] });
    expect(dialogs).toEqual([]);
    expect(source.updateEmbeddedDocuments).toHaveBeenCalledWith("Item", [{ _id: "w1", "system.isMalfunction": true }, { _id: "w2", "system.isMalfunction": true }]);
    expect(source.createEmbeddedDocuments).not.toHaveBeenCalled();
    expect(collapsed).toBe(true);
  });
  it("相手に付ける効果は、付ける人が当てはまるアウトフィットから選ぶ(〈斬裁剣〉)", async () => {
    const source = makeActor("me", []);
    const foe = makeActor("foe", [...ownItems(), outfit("sv", "保険", "general", "service", "service")]);
    const { dialogs } = await applyCard({ source, others: [foe], targets: [{ uuid: foe.uuid, name: "foe" }], picks: [[0, 2]],
      effects: [effect("斬裁剣", [["system.category.outfit.isMalfunction", "true"]])] });
    expect(dialogs).toEqual([{ title: "「斬裁剣」で［故障］にするアウトフィット（foe）", choices: ["刀", "銃", "タップ"] }]);
    expect(foe.updateEmbeddedDocuments).toHaveBeenCalledWith("Item", [{ _id: "w1", "system.isMalfunction": true }, { _id: "t1", "system.isMalfunction": true }]);
    expect(foe.createEmbeddedDocuments).not.toHaveBeenCalled();
  });
  it("選ぶのをやめたら何も書き換えず、畳まない(やり直せる)", async () => {
    const source = makeActor("me", []);
    const foe = makeActor("foe", ownItems());
    const { collapsed } = await applyCard({ source, others: [foe], targets: [{ uuid: foe.uuid, name: "foe" }], picks: [null],
      effects: [effect("斬裁剣", [["system.category.outfit.isMalfunction", "true"]])] });
    expect(foe.updateEmbeddedDocuments).not.toHaveBeenCalled();
    expect(collapsed).toBe(false);
  });
  it("効果が終わるときの行は、付けるときに決まった武器を指す行にして効果に残す(〈粉砕剣〉)", async () => {
    const source = makeActor("me", ownItems());
    await applyCard({ source, attackCheck: { attackWeaponIds: ["w1"] },
      effects: [effect("粉砕剣", [["system.category.weapon.malfunctionAtEnd[used==1]", "true"]], { self: true, tnxDuration: "mainProcess" })] });
    expect(source.updateEmbeddedDocuments).not.toHaveBeenCalled();
    expect(createdChanges(source)).toEqual([[{ key: "item.#w1.system.malfunctionAtEnd", type: "override", value: "true" }]]);
  });
  it("ほかの行のある効果は、残りの行だけを効果として付ける。当てはまるアウトフィットが無ければ知らせる", async () => {
    const source = makeActor("me", ownItems());
    const { warn } = await applyCard({ source, effects: [effect("限界突破", [["system.category.vehicle.malfunctionAtEnd[prepared==1]", "true"], ["system.cs.value", "2", "add"]],
      { self: true, tnxDuration: "scene" })] });
    expect(warn).toHaveBeenCalledWith("「限界突破」で［故障］にするアウトフィットが「me」にありません。");
    expect(createdChanges(source)[0].map(c => c.key)).toEqual(["system.cs.value"]);
  });
});

describe("RLが効果を直接付ける画面", () => {
  /** 「新規作成」で組んだ効果を、対象へ付ける。pick＝開いたダイアログで付けるチェックの番号(選択欄なら値) */
  async function grantByRl(foe, changes, { pick = null, itemId = null } = {}) {
    const warn = vi.fn();
    const info = vi.fn();
    vi.stubGlobal("game", { user: { isGM: true }, users: { activeGM: null } });
    vi.stubGlobal("ui", { notifications: { warn, info } });
    vi.stubGlobal("fromUuidSync", () => null);
    vi.stubGlobal("fromUuid", async () => foe);
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = (s) => String(s);
    foundry.applications.api.DialogV2 = { prompt: vi.fn(async (o) => {
      const form = new JSDOM(`<form>${o.content}</form>`).window.document.querySelector("form");
      const boxes = [...form.querySelectorAll('input[name="pick"]')];
      for (const i of pick ?? []) boxes[i].checked = true;
      if (itemId) form.querySelector('select[name="itemId"]').value = itemId;
      return o.ok.callback(null, { form });
    }) };
    const form = new JSDOM('<form><input name="grantKind" value="effect"><input name="effectSource" value="new"></form>').window.document.querySelector("form");
    const composed = { name: "罠", system: { changes: changes.map(([key, value, type = "override"]) => ({ key, type, value })) } };
    await TnxRlGrantEffectApp._onSubmit.call({ _picker: { getTargets: () => [{ uuid: foe.uuid, name: foe.name }] }, _composed: composed }, null, form, null);
    return { warn, info };
  }
  it("［故障］の行は、カードから付けるときと同じく、対象のアウトフィットを選んで印を付ける", async () => {
    const foe = makeActor("foe", ownItems());
    await grantByRl(foe, [["system.category.outfit.isMalfunction", "true"]], { pick: [1] });
    expect(foe.updateEmbeddedDocuments).toHaveBeenCalledWith("Item", [{ _id: "w2", "system.isMalfunction": true }]);
    expect(foe.createEmbeddedDocuments).not.toHaveBeenCalled();
  });
  it("アイテムの値を変える行は、選んだアイテムに付ける(キャラクターに付けて何も起きない、を無くす)", async () => {
    const foe = makeActor("foe", ownItems());
    const gun = foe.items.get("w2");
    gun.createEmbeddedDocuments = vi.fn(async () => []);
    await grantByRl(foe, [["system.category.weapon.hide", "-1", "add"]], { itemId: "w2" });
    expect(createdChanges(gun)[0].map(c => c.key)).toEqual(["system.hide"]);
    expect(foe.createEmbeddedDocuments).not.toHaveBeenCalled();
  });
});
