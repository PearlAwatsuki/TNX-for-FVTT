import { describe, it, expect } from "vitest";
import "../setup.mjs";

// そのほかの小さな足し(一覧 B-14)
const { conditionTextMet, preparationWarnings } = await import("../../scripts/data/item/helpers.mjs");
const SYS = "tokyo-nova-axleration";

describe("条件を足す", () => {
    it("self.troop: この効果を持つキャラクターがトループ(種類がトループのもの)", () => {
        const troop = { type: "troop", system: { troopMode: "troop" }, items: [] };
        const cast = { type: "cast", system: {}, items: [] };
        expect(conditionTextMet("self.troop==1", { bearer: { actor: troop } }, {})).toBe(true);
        expect(conditionTextMet("self.troop==1", { bearer: { actor: cast } }, {})).toBe(false);
    });
});

describe("この条件のとき、このアイテムを準備できない(準備すると警告。蟻心「トループのみ準備可能」)", () => {
    const item = (actor) => ({ name: "蟻心", actor, effects: [{ disabled: false, flags: { [SYS]: { unpreparableWhen: "self.troop==0" } } }] });
    it("条件に当てはまれば、警告の文を返す", () => {
        const cast = { type: "cast", system: {}, items: [] };
        expect(preparationWarnings(item(cast))).toEqual(["「蟻心」は、この条件のとき準備できません（self.troop==0）。"]);
    });
    it("当てはまらなければ何も返さない", () => {
        const troop = { type: "troop", system: { troopMode: "troop" }, items: [] };
        expect(preparationWarnings(item(troop))).toEqual([]);
        expect(preparationWarnings({ name: "x", actor: troop, effects: [] })).toEqual([]);
    });
});

describe("式で、アクトの間にシーンに登場した回数を読む(怪盗)", () => {
    it("@appearances は進行の状態の登場の記録(無ければ 0)", async () => {
        const { buildFormulaData } = await import("../../scripts/rules/tnx-formula.mjs");
        const before = globalThis.game;
        globalThis.game = { ...(before ?? {}), settings: { get: (sys, key) => (sys === SYS && key === "sessionState" ? { appearanceCounts: { a1: 4 } } : undefined) } };
        try {
            expect(buildFormulaData({ id: "a1", items: [] }).appearances).toBe(4);
            expect(buildFormulaData({ id: "a2", items: [] }).appearances).toBe(0);
        } finally { globalThis.game = before; }
    });
});

describe("この効果を持つ間、効果を受けないアイテム(ディスポーザル「N.I.K.鑑札の効果を受けられない」)", async () => {
    const { collectActorEffectBuffs } = await import("../../scripts/data/item/helpers.mjs");
    const mkItem = (id, key, effect) => ({ id, type: "general", system: { identificationKey: key, isPrepared: true }, effects: [effect] });
    const license = () => mkItem("lic", "nik_license", { id: "e1", name: "N.I.K.鑑札", active: true, transfer: true, flags: {},
        changes: [{ key: "system.check.society_*.information", value: "1" }] });
    const disposal = (flags = { [SYS]: { ignoredItemEffects: "nik_license" } }, disabled = false) => mkItem("dis", "disposal",
        { id: "e2", name: "ディスポーザル", active: !disabled, disabled, transfer: true, flags, changes: [{ key: "system.check.society.city", value: "2" }] });
    const actorOf = (...items) => { const a = { id: "A", effects: [], items }; for (const it of items) { it.parent = a; for (const e of it.effects) e.parent = it; } return a; };
    it("ディスポーザルがあると、N.I.K.鑑札の効果は集まらない", () => {
        const names = collectActorEffectBuffs(actorOf(license(), disposal())).map(e => e.name);
        expect(names).toEqual(["ディスポーザル"]);
    });
    it("ディスポーザルが無い・止めてあるときは、N.I.K.鑑札の効果を受ける", () => {
        expect(collectActorEffectBuffs(actorOf(license())).map(e => e.name)).toEqual(["N.I.K.鑑札"]);
        expect(collectActorEffectBuffs(actorOf(license(), disposal(undefined, true))).map(e => e.name)).toContain("N.I.K.鑑札");
    });
});

describe("「または」で選んで準備した部位を条件で読む(撃滅バット「「部位：両手持ち」としても準備でき、その場合「攻：I+2」」)", async () => {
    const { evalEffectConditions, parseEffectConditions } = await import("../../scripts/data/item/helpers.mjs");
    const bat = (choice) => ({ partOrChoice: choice, part: [
        { requirement: "or", kind: "bodyPart", value: "片手持ち", partKey: "one-hand" },
        { requirement: "or", kind: "bodyPart", value: "両手持ち", partKey: "two-hands" }] });
    it("partChosen.<部位>: 選んだ部位だけを見る(part.<部位> は候補のどれかに当たる)", () => {
        const cond = parseEffectConditions("partChosen.two-hands==1");
        expect(evalEffectConditions(bat(1), cond)).toBe(true);
        expect(evalEffectConditions(bat(0), cond)).toBe(false);
        expect(evalEffectConditions(bat(0), parseEffectConditions("part.two-hands==1"))).toBe(true);
    });
});

describe("取得したトループ・エニグマの人数・エニグマポイントに足す(幽鬼の灯火「〈分心〉〈多重心〉で呼び出したエニグマのエニグマポイントを常に＋5する」)", async () => {
    const { parseEffectTargetKey } = await import("../../scripts/data/item/helpers.mjs");
    const { acquisitionHeadsBonuses } = await import("../../scripts/rules/npc-acquisition.mjs");
    const buffs = [{ name: "幽鬼の灯火", active: true, changes: [{ key: "system.npcAcquire.heads[combined.enigma|multi_enigma==1]", value: "5" }] }];
    it("キーを読む", () => {
        expect(parseEffectTargetKey("system.npcAcquire.heads")).toMatchObject({ scope: "npcAcquireHeads" });
    });
    it("取得の判定に組み合わせた技能で絞る", () => {
        expect(acquisitionHeadsBonuses(buffs, { skillKeys: ["multi_enigma"] })).toEqual([{ name: "幽鬼の灯火", value: 5 }]);
        expect(acquisitionHeadsBonuses(buffs, { skillKeys: ["troop_command"] })).toEqual([]);
    });
});

describe("デビルメイクライ「そのシーンの間、攻撃の対象は《血脈》（《魔性》も含む）を使用できなくなる。また効果中の《血脈》を解除する」", async () => {
    const { collectActorEffectBuffs, grantedEffectIdsFrom } = await import("../../scripts/data/item/helpers.mjs");
    const giant = () => ({ id: "g", type: "styleSkill", system: { identificationKey: "bloodline_giant_demonic", timing: [{ value: "always" }] },
        effects: [{ id: "ge", name: "魔性（常に発現）", active: true, transfer: true, flags: {}, changes: [{ key: "system.check.all", value: "1" }] }] });
    const ban = () => ({ id: "b", name: "デビルメイクライ", active: true, transfer: false, flags: { [SYS]: { ignoredItemEffects: "bloodline_*", grantedFrom: "Actor.X.Item.w.ActiveEffect.t" } }, changes: [] });
    const actorOf = (items, effects = []) => { const a = { id: "A", effects, items }; a.items.get = (id) => items.find(i => i.id === id); for (const it of items) { it.parent = a; for (const e of it.effects) e.parent = it; } for (const e of effects) e.parent = a; return a; };
    it("キャラクターに付いた効果でも、識別キーの始まりで(*)、そのアイテムの効果を受けない", () => {
        expect(collectActorEffectBuffs(actorOf([giant()])).map(e => e.name)).toEqual(["魔性（常に発現）"]);
        expect(collectActorEffectBuffs(actorOf([giant()], [ban()])).map(e => e.name)).not.toContain("魔性（常に発現）");
    });
    it("解除する効果: その識別キーの技能・アイテムで付いた効果だけ", () => {
        const bloodline = { id: "s", type: "styleSkill", system: { identificationKey: "bloodline_night" }, effects: [] };
        const melee = { id: "m", type: "generalSkill", system: { identificationKey: "melee" }, effects: [] };
        const copy = (id, itemId) => ({ id, name: id, active: true, flags: { [SYS]: { grantedFrom: `Actor.A.Item.${itemId}.ActiveEffect.z` } }, changes: [] });
        const actor = actorOf([bloodline, melee], [copy("c1", "s"), copy("c2", "m"), { id: "c3", name: "c3", flags: {}, changes: [] }]);
        expect(grantedEffectIdsFrom(actor, "bloodline_*")).toEqual(["c1"]);
        expect(grantedEffectIdsFrom(actor, "")).toEqual([]);
    });
});

describe("付ける元の効果(常には乗らないもの)に置いた「使えなくする技能」は、持ち主を止めない", async () => {
    const { gatherConditionalUseBlocks } = await import("../../scripts/data/item/helpers.mjs");
    it("デビルメイクライの《血脈》使用不可は、対象に付けるもので、持ち主の《血脈》は使える", () => {
        const weapon = { id: "w", type: "weapon", system: { identificationKey: "devil_may_cry", isPrepared: true },
            effects: [{ id: "t", name: "デビルメイクライ", transfer: false, disabled: false, flags: { [SYS]: { blockedSkills: "bloodline_*", grantTarget: "target" } }, changes: [] }] };
        const actor = { id: "A", effects: [], items: [weapon] };
        weapon.parent = actor; weapon.actor = actor;
        expect(gatherConditionalUseBlocks(actor)).toEqual([]);
        weapon.effects[0].transfer = true;
        expect(gatherConditionalUseBlocks(actor).map(b => b.skills)).toEqual([["bloodline_*"]]);
    });
});
