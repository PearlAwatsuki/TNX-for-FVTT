import { describe, it, expect, afterEach } from "vitest";

// だれがシーンにいるかで決まる条件と、登場していないキャラクターの登場判定に働く効果
const { checkContextConditionsMet, collectActorEffectBuffs, gatherCheckBonusSources, gatherConditionalUseBlocks } =
    await import("../../scripts/data/item/helpers.mjs");
const { setSceneFactsProvider } = await import("../../scripts/rules/scene-facts.mjs");
const { SYSTEM_ID } = await import("../../scripts/constants.mjs");

function makeActor({ id, items = [], effects = [], appearing = true, type = "cast", system = {} }) {
    const actor = { documentName: "Actor", id, uuid: `Actor.${id}`, type, effects, system, getFlag: (_s, key) => (key === "appearing" ? appearing : undefined) };
    for (const item of items) { item.actor = actor; item.parent = actor; }
    actor.items = Object.assign([...items], { get: iid => items.find(i => i.id === iid) });
    return actor;
}
const effect = (name, changes, flags = {}) => ({ id: `e-${name}`, name, active: true, disabled: false, transfer: true,
    changes: changes.map(([key, value]) => ({ key, value, type: "add" })), flags: { [SYSTEM_ID]: flags } });
const outfit = (id, effects = [], system = {}) => ({ id, type: "general", documentName: "Item", effects,
    system: { identificationKey: id, isPrepared: true, outfitCategories: [], ...system } });
const skill = (id, effects = [], system = {}) => ({ id, type: "styleSkill", documentName: "Item", effects, system: { identificationKey: id, level: 3, ...system } });
const own = bearer => ({ identity: "x", name: "x", active: true, bearer, changes: [] });
const troop = (id, ownerId, { heads = 5, mode = "troop" } = {}) => makeActor({ id, type: "troop",
    system: { troopMode: mode, ownerActorRef: { uuid: `Actor.${ownerId}` }, heads: { value: heads, max: 5 } } });
const appearance = { checkKind: "appearance" };
const criteria = { type: "skill", skills: [], checkSubKind: "appearance" };

afterEach(() => { setSceneFactsProvider(null); delete globalThis.fromUuidSync; });

describe("自分が登場しているか(self.appearing)", () => {
    it("登場している間は1、していなければ0(〈天災〉「あなたが舞台裏にいる間しか使用できず」)", () => {
        const on = makeActor({ id: "a" }), off = makeActor({ id: "b", appearing: false });
        expect(checkContextConditionsMet("check.all[self.appearing==1]", own(on), {})).toBe(true);
        expect(checkContextConditionsMet("check.all[self.appearing==1]", own(off), {})).toBe(false);
        expect(checkContextConditionsMet("check.all[self.appearing==0]", own(off), {})).toBe(true);
    });
});

describe("登場している自分のトループの数(self.troops)", () => {
    const boss = makeActor({ id: "boss" });
    const count = (n, appearing) => { setSceneFactsProvider(() => ({ appearing })); return checkContextConditionsMet(`check.all[self.troops==${n}]`, own(boss), {}); };
    it("自分が所有者のトループだけを数える", () => {
        expect(count(1, [boss, troop("t1", "boss"), troop("t2", "other")])).toBe(true);
        expect(count(2, [troop("t1", "boss"), troop("t2", "boss")])).toBe(true);
    });
    it("所有者を決めていなくても、自分のトループ取得技能・用途で呼び出すアクターは、自分のトループ", () => {
        const summoner = makeActor({ id: "summoner", items: [skill("troop_skill", [], { npcAcquisition: { mode: "troop", actorRef: { uuid: "Actor.t1" } } }),
            outfit("van", [], { actions: [{ acquireActorRef: { uuid: "Actor.t2" } }] })] });
        const met = (n, appearing) => { setSceneFactsProvider(() => ({ appearing })); return checkContextConditionsMet(`check.all[self.troops==${n}]`, own(summoner), {}); };
        expect(met(2, [troop("t1", ""), troop("t2", "other"), troop("t3", "")])).toBe(true);
        // 所有者としても、呼び出すアクターとしても当てはまるものは1グループ
        expect(met(1, [troop("t1", "summoner")])).toBe(true);
        expect(met(0, [troop("t1", "", { heads: 0 })])).toBe(true);
    });
    it("登場していないトループ・壊滅したトループ・エニグマと分身は数えない", () => {
        expect(count(0, [boss])).toBe(true);
        expect(count(0, [troop("t1", "boss", { heads: 0 }), troop("t2", "boss", { mode: "enigma" }), troop("t3", "boss", { mode: "bunshin" })])).toBe(true);
    });
    it("〈狂信者〉はトループもエキストラも登場していない間だけ使えない", () => {
        const fanatic = skill("fanatic", [effect("狂信者", [], { unusableWhen: "self.troops==0;self.extras==0" })]);
        const priest = makeActor({ id: "priest", items: [fanatic] });
        setSceneFactsProvider(() => ({ appearing: [priest] }));
        expect(gatherConditionalUseBlocks(priest)).toEqual([{ name: "狂信者", skills: ["fanatic"], bounty: false }]);
        setSceneFactsProvider(() => ({ appearing: [priest, troop("t1", "priest")] }));
        expect(gatherConditionalUseBlocks(priest)).toEqual([]);
        priest.items.push(outfit("sp", [], { minorCategory: "extra", extraActorRef: { uuid: "Actor.sp" } }));
        globalThis.fromUuidSync = uuid => (uuid === "Actor.sp" ? makeActor({ id: "sp", type: "extra" }) : null);
        setSceneFactsProvider(() => ({ appearing: [priest] }));
        expect(gatherConditionalUseBlocks(priest)).toEqual([]);
    });
});

describe("シーンに登場している他のキャラクターにも適用する効果を、チームの仲間に限る(flags.sharedToScene)", () => {
    const names = actor => collectActorEffectBuffs(actor).map(e => e.name);
    const stadium = shared => outfit("stadium", [effect("スタジアム", [["system.check.athletics", 1]], { sharedToScene: shared })]);
    it("チームを組んでいるキャラクターだけに働く(スタジアム)。持ち主自身には働く", () => {
        const owner = makeActor({ id: "owner", items: [stadium("team")] }), mate = makeActor({ id: "mate" }), other = makeActor({ id: "other" });
        setSceneFactsProvider(() => ({ appearing: [owner, mate, other], teams: [{ memberActorIds: ["owner", "mate"] }, { memberActorIds: ["other"] }] }));
        expect([owner, mate, other].map(names)).toEqual([["スタジアム"], ["スタジアム"], []]);
    });
    it("全員に適用する設定は、今までの印(true)でも新しい値(all)でも同じ", () => {
        for (const shared of [true, "all"]) {
            const owner = makeActor({ id: "owner", items: [stadium(shared)] }), other = makeActor({ id: "other" });
            setSceneFactsProvider(() => ({ appearing: [owner, other], teams: [] }));
            expect(names(other)).toEqual(["スタジアム"]);
        }
    });
});

describe("舞台の住宅施設の効果(条件 scene.stage.*)は、持ち主が登場しているかによらず、登場しているキャラクターに働く", () => {
    const ROW = "system.check.all.information[scene.stage.parent==1]", PLAIN = "system.check.all";
    const home = outfit("home"), library = shared => outfit("library", [effect("ライブラリ", [[ROW, 2], [PLAIN, 1]], { sharedToScene: shared })], { parentItemId: "home" });
    const setup = ({ shared = true, key = null, ownerIn = false } = {}) => {
        const item = library(shared); if (key) item.effects[0].changes = [{ key, value: 1, type: "add" }];
        const owner = makeActor({ id: "owner", items: [home, item], appearing: ownerIn }), guest = makeActor({ id: "guest" }), away = makeActor({ id: "away", appearing: false });
        const at = (stage, teams = []) => setSceneFactsProvider(() => ({ stage, stageOwner: stage.startsWith("owner:") ? owner : null, teams, appearing: ownerIn ? [owner, guest] : [guest] }));
        return { owner, guest, away, at };
    };
    const rows = actor => collectActorEffectBuffs(actor).flatMap(e => e.changes.map(c => c.key));
    const info = actor => gatherCheckBonusSources(collectActorEffectBuffs(actor), { type: "skill", skills: [], checkSubKind: "information" }, Number, { checkKind: "information" })
        .reduce((sum, r) => sum + r.value, 0);
    it("持ち主が登場していなくても、舞台がその住宅施設なら、登場しているキャラクターに働く(ライブラリ)。舞台と関係のない行は、持ち主が登場している間だけ", () => {
        const { guest, at } = setup();
        at("owner:home");
        expect(rows(guest)).toEqual([ROW]);
        expect(info(guest)).toBe(2);
        const present = setup({ ownerIn: true }); present.at("owner:home");
        expect(rows(present.guest)).toEqual([ROW, PLAIN]);
    });
    it("舞台が同じ持ち主のほかの住宅施設・ほかの人の住宅施設・未設定なら働かない", () => {
        const { guest, at } = setup();
        for (const stage of ["owner:other", "someone:home", ""]) { at(stage); expect(info(guest)).toBe(0); }
    });
    it("登場していないキャラクターには働かない。持ち主も、登場していなければ同じ(舞台裏の情報収集)", () => {
        const { owner, away, at } = setup();
        at("owner:home");
        expect(info(away)).toBe(0);
        expect(rows(owner)).toEqual([PLAIN]);
        expect(info(owner)).toBe(1); // 舞台と関係のない行は、持ち主にはいつも働く
        const present = setup({ ownerIn: true }); present.at("owner:home");
        expect(rows(present.owner)).toEqual([ROW, PLAIN]);
        expect(info(present.owner)).toBe(2); // 1つの効果の中では、いちばん大きい行だけ
    });
    it("これから登場するキャラクターの登場判定には、登場判定の行だけが働く", () => {
        const key = "system.check.all.appearance[scene.stage.parent==1]", { away, guest, at } = setup({ key });
        at("owner:home");
        expect([away, guest].map(rows)).toEqual([[key], [key]]);
    });
    it("チームに限る設定なら、登場していない持ち主とチームを組んでいるキャラクターだけ(スタジアム)", () => {
        const { guest, at } = setup({ shared: "team" });
        at("owner:home");
        expect(rows(guest)).toEqual([]);
        at("owner:home", [{ memberActorIds: ["owner", "guest"] }]);
        expect(rows(guest)).toEqual([ROW]);
    });
    it("選んだ住居を舞台にしたシーンの効果(scene.stage.item.<id>。〈一国一城〉)も同じ。持ち主自身には、登場していなくても働く", () => {
        const key = "system.check.all[scene.stage.item.home==1]", { owner, guest, at } = setup({ key });
        at("owner:home");
        expect([owner, guest].map(rows)).toEqual([[key], [key]]);
    });
    it("ほかのキャラクターに適用しない効果は、持ち主だけに、今までどおり働く", () => {
        const { owner, guest, at } = setup({ shared: "" });
        at("owner:home");
        expect([owner, guest].map(rows)).toEqual([[ROW, PLAIN], []]);
    });
});

describe("まだ登場していないキャラクターの登場判定に働く効果", () => {
    const KEY = "system.check.all.appearance[self.appearing==1]";
    const elvis = (key = KEY) => outfit("elvis", [effect("エルヴィス", [[key, 2], ["system.check.all", 1]], { sharedToScene: true })]);
    const sum = (actor, context) => gatherCheckBonusSources(collectActorEffectBuffs(actor), criteria, Number, context);
    it("登場しているキャラクターの効果のうち、登場判定の行だけが働く(エルヴィス)。判定の種類の条件で書いた行も同じ", () => {
        for (const key of [KEY, "system.check.all[self.appearing==1;kind.appearance==1]"]) {
            const player = makeActor({ id: "player", items: [elvis(key)] }), guest = makeActor({ id: "guest", appearing: false });
            setSceneFactsProvider(() => ({ appearing: [player] }));
            expect(collectActorEffectBuffs(guest).map(e => e.changes.map(c => c.key))).toEqual([[key]]);
            expect(sum(guest, appearance).map(r => [r.name, r.value])).toEqual([["エルヴィス", 2]]);
        }
    });
    it("持ち主自身の登場判定には働かない。持ち主が登場していなければだれにも働かない", () => {
        const player = makeActor({ id: "player", items: [elvis()], appearing: false }), guest = makeActor({ id: "guest", appearing: false });
        setSceneFactsProvider(() => ({ appearing: [] }));
        expect(sum(player, appearance).map(r => r.value)).toEqual([1]); // 自分のふつうの修正だけ
        expect(sum(guest, appearance)).toEqual([]);
    });
});

describe("自分が効果を付けた相手がシーンにいる(scene.others.effectBySelf.<識別キー>)", () => {
    it("自分の〈契約〉の相手が登場しているシーンだけ。ほかの人の〈契約〉の相手は数えない", () => {
        const contract = skill("contract"), other = skill("contract");
        const kurogane = makeActor({ id: "kurogane", items: [contract], appearing: false }), another = makeActor({ id: "another", items: [other] });
        const src = { "Actor.kurogane.Item.contract.ActiveEffect.e": contract, "Actor.another.Item.contract.ActiveEffect.e": other };
        globalThis.fromUuidSync = uuid => (src[uuid] ? { parent: src[uuid] } : null);
        const mark = uuid => ({ id: "m", name: "契約", active: true, disabled: false, changes: [], flags: { [SYSTEM_ID]: { grantedFrom: uuid } } });
        const master = makeActor({ id: "master", effects: [mark("Actor.kurogane.Item.contract.ActiveEffect.e")] });
        const stranger = makeActor({ id: "stranger", effects: [mark("Actor.another.Item.contract.ActiveEffect.e")] });
        const met = appearing => { setSceneFactsProvider(() => ({ appearing }));
            return checkContextConditionsMet("check.all.appearance[scene.others.effectBySelf.contract>=1]", own(contract), appearance); };
        expect(met([master])).toBe(true);
        expect(met([stranger])).toBe(false);
        expect(met([])).toBe(false);
        expect(kurogane.items).toHaveLength(1);
        expect(another.items).toHaveLength(1);
    });
});
