/** 「1回だけ行う処理」を、カードのボタンから行う(flow/usage-effects.mjs の効果の欄・flow/once-process.mjs)。 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { JSDOM } from "jsdom";
import { ArithmeticRoll } from "../helpers/arithmetic-roll.mjs";

const SYSTEM_ID = "tokyo-nova-axleration";
const session = vi.hoisted(() => ({ add: vi.fn(async () => true) }));
vi.mock("../../scripts/session/session-state.mjs", async (original) => ({ ...(await original()), addSceneAppearanceMod: session.add }));
foundry.applications.api.HandlebarsApplicationMixin ??= Base => Base;
foundry.applications.api.ApplicationV2 ??= class {};
const { renderUsageEffectButton, resolveUsageEffectData } = await import("../../scripts/flow/usage-effects.mjs");
await import("../../scripts/flow/damage-flow.mjs"); // 式の @damage を読むときに読み込まれるもの
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const outfit = (id, name, system = {}) => ({ id, name, type: "weapon", uuid: `Item.${id}`, documentName: "Item", effects: [],
    system: { majorCategory: "weapon", minorCategory: "melee", ...system } });
const makeActor = (id, { items = [], system = {}, isOwner = true } = {}) => ({
    id, uuid: `Actor.${id}`, name: id, documentName: "Actor", isOwner, effects: [], getRollData: () => ({}),
    system: { actionRank: { value: 2, inCombat: true }, bounty: 1, bountyBase: 3, ...system },
    items: Object.assign([...items], { get: (i) => items.find(x => x.id === i) ?? null }),
    update: vi.fn(async () => {}), updateEmbeddedDocuments: vi.fn(async () => []), createEmbeddedDocuments: vi.fn(async () => []),
});
const process = extra => ({ _id: "p", name: "", kind: "outfitStatus", target: "target", status: "malfunction", outfits: "", resource: "ar",
    formula: "", category: "physical", categories: {}, draws: 0, irreducible: false, condition: "", hostUuid: "Item.w1", ...extra });
const row = (name, extra, more = {}) => ({ name, timing: "hit", process: process(extra), ...(extra.target === "self" ? { self: true } : {}), ...more });

/** カードを描いて、処理のボタンを押す。picks=一覧で選ぶ id(null=やめる)、confirm=もう一度行うか */
async function press({ rows, targets = [], source, others = [], manual = [], flags = {}, picks = [], confirm = true, isGM = true }) {
    const d = new JSDOM('<div class="tnx-card"></div>');
    const warn = vi.fn();
    const created = [];
    const requests = [];
    const lists = [];
    const user = { isGM, id: "u", targets: manual.map(actor => ({ actor, isVisible: true })),
        update: async (data) => { requests.push(data); } };
    vi.stubGlobal("document", d.window.document);
    vi.stubGlobal("game", { user, users: { activeGM: isGM ? user : { id: "gm" } }, messages: { get: () => null } });
    vi.stubGlobal("ui", { notifications: { warn, info: vi.fn() } });
    const docs = [source, ...others, ...[source, ...others].flatMap(a => [...a.items])];
    vi.stubGlobal("fromUuidSync", (uuid) => docs.find(a => a.uuid === uuid) ?? null);
    vi.stubGlobal("fromUuid", async (uuid) => docs.find(a => a.uuid === uuid) ?? null);
    vi.stubGlobal("ChatMessage", { getSpeaker: () => ({}), create: async (data) => { created.push(data); } });
    foundry.utils.deepClone = structuredClone;
    foundry.utils.randomID = () => "req";
    foundry.utils.escapeHTML = (s) => String(s);
    let buttons = [];
    foundry.applications.handlebars = { renderTemplate: async (path, data) => {
        if (!path.endsWith("usage-effect-tray.hbs")) return "";
        buttons = data.processes;
        return (data.targets ?? []).map(t => `<label class="tnx-effect-target-row"><input type="checkbox" checked data-uuid="${t.uuid}" data-name="${t.name}"></label>`).join("")
            + data.processes.map(p => `<button data-action="trayProcess" data-key="${p.key}">${p.label}</button>`).join("");
    } };
    const { DialogV2 } = foundry.applications.api;
    vi.spyOn(DialogV2, "confirm").mockImplementation(async () => confirm);
    vi.spyOn(DialogV2, "wait").mockImplementation(async (o) => {
        lists.push({ title: o.window.title, content: o.content });
        const pick = picks[lists.length - 1];
        if (pick === null) return false;
        const element = new JSDOM(`<form>${o.content}</form>`).window.document.querySelector("form");
        for (const box of element.querySelectorAll("input")) box.checked = pick.includes(box.value);
        return o.buttons[0].callback(null, null, { element });
    });
    const store = { usageEffects: { effects: rows, targets, sourceActorUuid: source.uuid }, ...flags };
    const message = { id: "m", isAuthor: true, getFlag: (_s, key) => store[key], update: vi.fn(async () => {}) };
    await renderUsageEffectButton(message, d.window.document.body);
    const shown = buttons.map(b => ({ label: b.label, done: b.done }));
    d.window.document.querySelector('[data-action="trayProcess"]')?.click();
    for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 0));
    d.window.close();
    return { shown, warn, created, lists, requests, message };
}
const at = a => [{ uuid: a.uuid, name: a.name }];

describe("カードから「1回だけ行う処理」を行う", () => {
    it("用途の一覧にある処理を、効果とは別の行としてカードに載せる(スートの変更・そのダメージの増減は載せない)", () => {
        const host = { id: "k", name: "急所攻撃", type: "styleSkill", uuid: "Item.k", effects: new Map(), system: { processes: [
            process({ _id: "a", kind: "resource", formula: "-1" }), process({ _id: "b", kind: "suit" }), process({ _id: "c", kind: "damageModify" })] } };
        const refs = ["a", "b", "c"].map(effectId => ({ itemId: "", effectId }));
        const out = resolveUsageEffectData(null, host, { effects: [], damageEffects: refs });
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ name: "急所攻撃", timing: "damage", grantTarget: "target", process: { _id: "a", hostUuid: "Item.k" } });
    });

    it("相手のアウトフィットを一覧から選んで［故障］にし、行ったことをカードに記す(〈斬裁剣〉)", async () => {
        const source = makeActor("me");
        const foe = makeActor("foe", { items: [outfit("w1", "刀"), outfit("w2", "銃")] });
        const r = await press({ source, others: [foe], targets: at(foe), rows: [row("斬裁剣", {})], picks: [["w2"]] });
        expect(r.shown).toEqual([{ label: "斬裁剣：対象のアウトフィットを［故障］にする", done: false }]);
        expect(r.lists[0].title).toBe("「斬裁剣」で［故障］にするアウトフィット（foe）");
        expect(foe.updateEmbeddedDocuments).toHaveBeenCalledWith("Item", [{ _id: "w2", "system.isMalfunction": true }]);
        expect(r.message.update).toHaveBeenCalledWith({ [`flags.${SYSTEM_ID}.processRuns.w1_p`]: true });
    });

    it("選ぶのをやめたら何も書き換えず、行ったことにもしない", async () => {
        const source = makeActor("me");
        const foe = makeActor("foe", { items: [outfit("w1", "刀")] });
        const r = await press({ source, others: [foe], targets: at(foe), rows: [row("斬裁剣", {})], picks: [null] });
        expect(r.lists).toHaveLength(1);
        expect(foe.updateEmbeddedDocuments).not.toHaveBeenCalled();
        expect(r.message.update).not.toHaveBeenCalled();
    });

    it("攻撃に使った武器は選ばせずに［故障］にする(〈粉砕剣〉)", async () => {
        const source = makeActor("me", { items: [outfit("w1", "刀"), outfit("w2", "銃")] });
        const r = await press({ source, rows: [row("粉砕剣", { target: "self", outfits: "weapon" })], flags: { attackCheck: { attackWeaponIds: ["w1"] } } });
        expect(r.lists).toEqual([]);
        expect(source.updateEmbeddedDocuments).toHaveBeenCalledWith("Item", [{ _id: "w1", "system.isMalfunction": true }]);
    });

    it("対象の【AR】を減らす(〈急所攻撃〉)。操作できない相手は RL に頼む", async () => {
        const source = makeActor("me");
        const foe = makeActor("foe");
        await press({ source, others: [foe], targets: at(foe), rows: [row("急所攻撃", { kind: "resource", formula: "-1" })] });
        expect(foe.update).toHaveBeenCalledWith({ "system.actionRank.value": 1 });
        const other = makeActor("other", { isOwner: false });
        const r = await press({ source, others: [other], targets: at(other), isGM: false, rows: [row("急所攻撃", { kind: "resource", formula: "-1" })] });
        expect(other.update).not.toHaveBeenCalled();
        expect(Object.values(r.requests[0])[0]).toMatchObject({ gm: "gm", kind: "processResource" });
    });

    it("対象のスタイル技能を一覧から選び、使用回数を1回分回復する(〈グッドネイバー〉)。使ったものが無ければ知らせる", async () => {
        const skill = (id, spent) => ({ id, name: id, type: "styleSkill", uuid: `Item.${id}`, documentName: "Item", effects: [],
            system: { identificationKey: id, uses: { isLimit: true, type: "act", spent, max: "3" } } });
        const source = makeActor("me");
        const foe = makeActor("foe", { items: [skill("a", 2), skill("b", 0)] });
        const r = await press({ source, others: [foe], targets: at(foe), picks: [["a"]], rows: [row("グッドネイバー", { kind: "uses", skills: "style" })] });
        expect(r.lists[0].content).toContain('value="a"');
        expect(r.lists[0].content).not.toContain('value="b"');
        expect(foe.updateEmbeddedDocuments).toHaveBeenCalledWith("Item", [{ _id: "a", "system.uses.spent": 1 }]);
        const none = makeActor("none", { items: [skill("b", 0)] });
        const w = await press({ source, others: [none], targets: at(none), rows: [row("グッドネイバー", { kind: "uses", skills: "style" })] });
        expect(none.updateEmbeddedDocuments).not.toHaveBeenCalled();
        expect(w.warn).toHaveBeenCalled();
    });

    it("期間の違う制限を2つ持つ技能は、使用したときと同じく、両方の制限を1回分戻す", async () => {
        const uses = { isLimit: true, type: "scene", spent: 1, max: "1", extraLimits: [{ type: "act", max: "3", spent: 3 }] };
        const skill = { id: "a", name: "a", type: "styleSkill", uuid: "Item.a", documentName: "Item", effects: [], system: { identificationKey: "a", uses } };
        const foe = makeActor("foe", { items: [skill] });
        await press({ source: makeActor("me"), others: [foe], targets: at(foe), picks: [["a"]],
            rows: [row("グッドネイバー", { kind: "uses", skills: "style" })] });
        expect(foe.updateEmbeddedDocuments).toHaveBeenCalledWith("Item", [{ _id: "a", "system.uses.spent": 0,
            "system.uses.extraLimits": [{ type: "act", max: "3", spent: 2 }] }]);
    });

    it("今のシーンの登場目標値を増減する(結界石・〈誘いの扉〉)。相手は決めない。プレイヤーが押したら RL に頼む", async () => {
        const stone = { ...outfit("stone", "結界石", { identificationKey: "barrier_stone" }), effects: new Map() };
        stone.system.processes = [process({ _id: "a", kind: "appearanceTarget", formula: "3" })];
        const [entry] = resolveUsageEffectData(null, stone, { effects: [{ itemId: "", effectId: "a" }] });
        expect(entry.grantTarget).toBe("self");
        const source = makeActor("me", { items: [stone] });
        const rows = [row("結界石", { kind: "appearanceTarget", formula: "3", hostUuid: "Item.stone" }, { self: true })];
        const r = await press({ source, rows });
        expect(session.add.mock.calls).toEqual([[{ key: "barrier_stone", name: "結界石", value: 3 }]]);
        expect(r.message.update).toHaveBeenCalledWith({ [`flags.${SYSTEM_ID}.processRuns.stone_p`]: true });
        const player = await press({ source, rows, isGM: false });
        expect(session.add).toHaveBeenCalledTimes(1);
        const request = Object.values(player.requests[0])[0];
        expect([request.kind, JSON.parse(request.payload)]).toEqual(["appearanceTarget", { key: "barrier_stone", name: "結界石", value: 3 }]);
    });

    it("シーンが始まっていなければ、登場目標値を変えられないと知らせて、行ったことにしない", async () => {
        session.add.mockResolvedValueOnce(false);
        const r = await press({ source: makeActor("me"), rows: [row("結界石", { kind: "appearanceTarget", formula: "3" }, { self: true })] });
        expect(r.warn).toHaveBeenCalledTimes(1);
        expect(r.message.update).not.toHaveBeenCalled();
    });

    it("カット進行中でない相手の【AR】は変えられないと知らせる", async () => {
        const source = makeActor("me");
        const foe = makeActor("foe", { system: { actionRank: { value: 0, inCombat: false } } });
        const r = await press({ source, others: [foe], targets: at(foe), rows: [row("急所攻撃", { kind: "resource", formula: "-1" })] });
        expect(r.warn).toHaveBeenCalledWith("「foe」はカット進行中でないため、【AR】がありません。");
        expect(r.message.update).not.toHaveBeenCalled();
    });

    it("与えたダメージに等しい報酬点を得る(〈営業〉。最大20)", async () => {
        const source = makeActor("me");
        const foe = makeActor("foe");
        const applied = final => ({ damageRoll: { category: "social", targets: at(foe), applicationRows: { 0: { status: "done", result: { final } } } } });
        const rows = [row("営業", { kind: "resource", resource: "bounty", target: "self", formula: "min(20, @damage)" }, { timing: "damage" })];
        vi.stubGlobal("Roll", class { // Foundry の式の計算の代わり(@damage と min だけ)
            constructor(f, data) { this.f = f.replace(/@damage/g, data.damage); this.isDeterministic = true; }
            evaluateSync() { this.total = Function("min", `return ${this.f}`)(Math.min); return this; }
        });
        await press({ source, others: [foe], rows, flags: applied(8) });
        expect(source.update).toHaveBeenCalledWith({ "system.bounty": 9 });
    });

    it("自分にダメージを与えるカードを出す。軽減、減少できないダメージなら、その印を付ける(〈カミカゼ〉)", async () => {
        const source = makeActor("me");
        const r = await press({ source, rows: [row("カミカゼ", { kind: "damage", target: "self", formula: "7", irreducible: true })] });
        expect(r.created).toHaveLength(1);
        expect(r.created[0].flags[SYSTEM_ID].damageRoll).toMatchObject({ category: "physical", damageType: "X", rlGrant: { value: 7 },
            noReduction: { by: "カミカゼ" }, targets: [{ uuid: "Actor.me", name: "me" }] });
    });

    it("式で、処理を受ける人の値を読む(〈毒術〉「対象に［BS：邪毒］によるダメージを与える」＝対象の邪毒の強度)", async () => {
        const poisoned = magnitude => Object.assign(makeActor("foe"), { effects: magnitude === null ? [] : [{ id: "e", name: "邪毒", active: true, disabled: false, changes: [],
            statuses: new Set(["poison"]), flags: { [SYSTEM_ID]: { conditionKind: "poison", conditions: { poison: { magnitude } } } } }] });
        vi.stubGlobal("Roll", ArithmeticRoll);
        const damage = async (foe) => (await press({ source: makeActor("me"), others: [foe], targets: at(foe),
            rows: [row("毒術", { kind: "damage", formula: "@target.condition.poison.magnitude + 1" })] })).created[0].flags[SYSTEM_ID].damageRoll.rlGrant.value;
        expect(await damage(poisoned(6))).toBe(7);
        // 受けていなければ0として読む
        expect(await damage(poisoned(null))).toBe(1);
    });

    it("このカードですでに行った処理は、もう一度行うかを尋ねる(押せなくはしない)", async () => {
        const make = () => [makeActor("me"), makeActor("foe")];
        const rows = [row("急所攻撃", { kind: "resource", formula: "-1" })];
        let [source, foe] = make();
        const r = await press({ source, others: [foe], targets: at(foe), rows, flags: { processRuns: { w1_p: true } }, confirm: false });
        expect(r.shown[0].done).toBe(true);
        expect(foe.update).not.toHaveBeenCalled();
        [source, foe] = make();
        await press({ source, others: [foe], targets: at(foe), rows, flags: { processRuns: { w1_p: true } }, confirm: true });
        expect(foe.update).toHaveBeenCalled();
    });

    it.each([
        ["ストッパーⅡ", "target.troop==1", 1],
        ["狩りの庭", "target.troopClass==1", 2],
    ])("%s は条件を満たした対象だけに処理する", async (name, condition, count) => {
        const source = makeActor("me");
        const others = ["troop", "enigma", "cast"].map(mode => ({
            ...makeActor(mode, { system: { troopMode: mode } }), type: mode === "cast" ? "cast" : "troop",
        }));
        const targets = others.flatMap(at);
        const rows = [row(name, { kind: "damage", formula: "7", condition })];
        const r = await press({ source, others, rows, flags: { attackCheck: { targets } } });
        expect(r.shown).toHaveLength(1);
        expect(r.created).toHaveLength(1);
        expect(r.created[0].flags[SYSTEM_ID].damageRoll.targets.map(t => t.uuid))
            .toEqual(targets.slice(0, count).map(t => t.uuid));
    });

    it("処理の条件はカバー後の相手で調べ、外した対象には適用しない", async () => {
        const source = makeActor("me"), cast = makeActor("cast");
        const troop = { ...makeActor("troop"), type: "troop" };
        const rows = [row("壊滅", { kind: "damage", formula: "7", condition: "target.troop==1" })];
        const targets = [{ ...at(troop)[0], coveredBy: at(cast)[0] }, { ...at(troop)[0], included: false }];
        const r = await press({ source, others: [cast, troop], rows, flags: { attackCheck: { targets } } });
        expect(r.shown).toEqual([]);
        expect(r.created).toEqual([]);
    });

    it("宣言の処理にも対象の条件を使う", async () => {
        const source = makeActor("me"), cast = makeActor("cast");
        const rows = [row("壊滅", { kind: "damage", formula: "7", condition: "target.troop==1" })];
        const r = await press({ source, others: [cast], rows, targets: at(cast) });
        expect(r.created).toEqual([]);
        expect(r.message.update).not.toHaveBeenCalled();
    });

    it("対象を後から選ぶときも、攻撃と対象の両方の条件を満たした人だけに適用する", async () => {
        const source = makeActor("me"), cast = makeActor("cast");
        const troop = { ...makeActor("troop"), type: "troop" };
        const rows = [row("壊滅", { kind: "damage", formula: "7", condition: "weapon.flesh==1;target.troop==1" })];
        const args = { source, others: [cast, troop], rows, flags: { attackCheck: { attackWeaponFlesh: true, targets: [] } } };
        const none = await press({ ...args, manual: [cast] });
        expect(none.created).toEqual([]);
        expect(none.message.update).not.toHaveBeenCalled();
        const hit = await press({ ...args, manual: [cast, troop] });
        expect(hit.created[0].flags[SYSTEM_ID].damageRoll.targets.map(t => t.uuid)).toEqual([troop.uuid]);
    });

    it("攻撃の条件に合わない処理は出さない", async () => {
        const source = makeActor("me", { items: [outfit("w1", "刀")] });
        const rows = [row("重破撃", { target: "self", outfits: "weapon", condition: "weapon.flesh==1" })];
        const r = await press({ source, rows, flags: { attackCheck: { attackWeaponIds: ["w1"] } } });
        expect(r.shown).toEqual([]);
    });
});
