/**
 * 「1回だけ行う処理」(技能・アウトフィットの system.processes)の決まり(rules/once-process.mjs)。
 * 使ったその場で終わるので、持続する効果(ActiveEffect)とは別に持つ。本体は技能・アウトフィット、使うのは用途。
 */
import { describe, it, expect } from "vitest";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { processLabel, processFields, reduceProcess, findProcess, usageProcesses, processOutfits, resourceUpdate, processDamageRows,
    recoverableSkills, ONCE_PROCESS_KINDS } from "../../scripts/rules/once-process.mjs";

const p = extra => ({ _id: "x", name: "", kind: "outfitStatus", target: "target", status: "malfunction", outfits: "", resource: "ar",
    formula: "", category: "physical", categories: { physical: true, mental: true, social: true }, draws: 0, irreducible: false,
    condition: "", ...extra });
const outfit = (id, extra = {}) => ({ id, name: id, type: "weapon", system: { majorCategory: "weapon", ...extra } });

describe("処理の名前", () => {
    it.each([
        [{}, "対象のアウトフィットを［故障］にする"],
        [{ status: "destroy", target: "self", outfits: "item" }, "このアウトフィットを［破壊］にする"],
        [{ target: "self", outfits: "weapon" }, "使った武器を［故障］にする"],
        [{ kind: "resource", formula: "-1" }, "対象の【AR】を−1する"],
        [{ kind: "resource", resource: "bounty", target: "self", formula: "min(20, @damage)" }, "自分の報酬点を［min(20, @damage)］増減する"],
        [{ kind: "damage", target: "self", category: "mental", draws: 1 }, "自分に［山札1枚］点の精神ダメージを与える"],
        [{ kind: "damage", formula: "3" }, "対象に3点の肉体ダメージを与える"],
        [{ kind: "damageModify", formula: "-5", categories: { physical: true } }, "このダメージを−5する（肉体）"],
        [{ kind: "suit" }, "直前の判定のカードのスートを変える"],
        [{ kind: "uses" }, "対象の技能ひとつの使用回数を1回分回復する"],
        [{ kind: "uses", target: "self" }, "自分の技能ひとつの使用回数を1回分回復する"],
        [{ kind: "appearanceTarget", formula: "3" }, "今のシーンの登場目標値を＋3する"],
        [{ kind: "appearanceTarget", formula: "-@skill.inviting_door.level" }, "今のシーンの登場目標値を［-@skill.inviting_door.level］増減する"],
        [{ name: "メインプロセス終了時に［故障］" }, "メインプロセス終了時に［故障］"],
    ])("%o → %s", (extra, label) => expect(processLabel(p(extra))).toBe(label));

    it("種類ごとに要る項目だけを出す", () => {
        expect(processFields(p({ kind: "suit" }))).toEqual([]);
        expect(processFields(p({ kind: "damageModify" }))).toEqual(["categories", "formula", "condition"]);
        // シーンのことなので、処理の相手は無い
        expect(processFields(p({ kind: "appearanceTarget" }))).toEqual(["formula"]);
        for (const kind of Object.keys(ONCE_PROCESS_KINDS)) expect(Array.isArray(processFields(p({ kind })))).toBe(true);
    });

    it("どのアウトフィットかは、自分のアウトフィットのときだけ決めておける(対象のものは使うときに選ぶ)", () => {
        expect(processFields(p({ target: "self" }))).toContain("outfits");
        expect(processFields(p())).not.toContain("outfits");
    });

    it("種類を変えたら、その種類に無い項目は残さない(名前と ID は残る)", () => {
        expect(reduceProcess(p({ _id: "a", name: "名", kind: "damageModify", formula: "-5", draws: 2, target: "self" })))
            .toEqual({ _id: "a", name: "名", kind: "damageModify", formula: "-5", condition: "",
                categories: { physical: true, mental: true, social: true } });
        expect(reduceProcess(p({ _id: "a", kind: "suit", formula: "1" }))).toEqual({ _id: "a", name: "", kind: "suit" });
    });
});

describe("技能の使用回数を回復する", () => {
    const skill = (id, type, spent, extra = {}) => ({ id, name: id, type: "styleSkill",
        system: { identificationKey: id, style: "kugutsu", uses: { isLimit: true, type, spent, max: "1" }, ...extra } });
    const items = [skill("cut", "cut", 1), skill("scene", "scene", 2, { styleSkillCategory: "mystery" }), skill("act", "act", 1),
        skill("unused", "cut", 0), skill("other", "cut", 1, { style: "kabuki" }), { id: "w", name: "刀", type: "weapon", system: { uses: { type: "cut", spent: 1 } } }];
    const ids = skills => recoverableSkills(p({ kind: "uses", skills }), items).map(i => i.id);
    it("使った分のある技能だけを、絞り込みに合うものから選ぶ(〈ヒューマンギア〉〈黄龍〉)", () => {
        expect(ids("")).toEqual(["cut", "scene", "act", "other"]);
        expect(ids("style.kugutsu;uses.cut|scene")).toEqual(["cut", "scene"]);
        expect(ids("uses.cut|scene;!category.mystery")).toEqual(["cut", "other"]);
    });
    it("期間の違う制限を2つ持つ技能は、どちらかの制限で使っていれば選べる(〈スケルトンキー〉「1カットに1回、1シーンに［レベル］回」)", () => {
        const key = skill("key", "cut", 0);
        key.system.uses.extraLimits = [{ type: "scene", max: "3", spent: 2 }];
        const recover = skills => recoverableSkills(p({ kind: "uses", skills }), [key]).map(i => i.id);
        expect(recover("")).toEqual(["key"]);
        expect(recover("uses.scene")).toEqual(["key"]);
        expect(recover("uses.cut")).toEqual(["key"]);
        expect(recover("uses.act")).toEqual([]);
    });
    it("相手・技能の絞り込み・条件を決める", () => {
        expect(processFields(p({ kind: "uses" }))).toEqual(["target", "skills", "condition"]);
    });
});

describe("用途からの参照", () => {
    const skill = { id: "s", name: "急所攻撃", system: { processes: [p({ _id: "ar", kind: "resource", formula: "-1" })] } };
    const parent = { id: "p", name: "親", system: { processes: [p({ _id: "own" })] } };
    const actor = { items: new Map([["s", skill], ["p", parent]]) };

    it("適用される効果の一覧から、処理だけを技能・アウトフィットの本体で引く", () => {
        const usage = { effects: [{ itemId: "", effectId: "own" }, { itemId: "", effectId: "anEffect" }],
            damageEffects: [{ itemId: "s", effectId: "ar" }] };
        expect(usageProcesses(actor, parent, usage).map(e => [e.host.id, e.process._id, e.timing]))
            .toEqual([["p", "own", "hit"], ["s", "ar", "damage"]]);
        expect(findProcess(skill, "none")).toBeNull();
    });
});

describe("［故障］［破壊］にするアウトフィット", () => {
    const items = [outfit("w1"), outfit("w2"), { id: "service", name: "s", type: "general", system: { majorCategory: "service" } },
        { id: "skill", name: "k", type: "styleSkill", system: {} }];
    const pick = (extra, ctx = {}) => processOutfits(p(extra), { items, host: items[0], weaponIds: [], ...ctx });

    it("相手のアウトフィットは一覧から選ぶ(故障・破壊しないサービスと、技能は出さない)", () => {
        expect(pick({})).toEqual({ ids: [], choices: [{ id: "w1", name: "w1" }, { id: "w2", name: "w2" }] });
    });

    it("自分のものは、このアウトフィット・使った武器に決まれば選ばせない。決まらなければ選ぶ", () => {
        expect(pick({ target: "self", outfits: "item" })).toEqual({ ids: ["w1"], choices: null });
        expect(pick({ target: "self", outfits: "weapon" }, { weaponIds: ["w2"] })).toEqual({ ids: ["w2"], choices: null });
        expect(pick({ target: "self", outfits: "weapon" }, { weaponIds: ["w1", "w2"] }).choices).toHaveLength(2);
        expect(pick({ target: "self", outfits: "weapon" }).choices).toHaveLength(2);
    });

    it("使うときに選択項目で選んだアウトフィット", () => {
        const host = { id: "h", name: "全弾集中", system: {},
            flags: { [SYSTEM_ID]: { choices: [{ key: "w", kind: "outfit", timing: "use", value: ["w2"] }] } } };
        expect(pick({ target: "self", outfits: "choice" }, { host })).toEqual({ ids: ["w2"], choices: null });
    });
});

describe("【AR】・報酬点", () => {
    const system = { actionRank: { value: 1, inCombat: true }, bounty: 2, bountyBase: 3 };
    it("【AR】は0未満にならず、報酬点は持っている分までしか減らない", () => {
        expect(resourceUpdate(system, "ar", -1)).toEqual({ "system.actionRank.value": 0 });
        expect(resourceUpdate(system, "ar", -3)).toEqual({ "system.actionRank.value": 0 });
        expect(resourceUpdate(system, "bounty", 4)).toEqual({ "system.bounty": 6 });
        expect(resourceUpdate(system, "bounty", -9)).toEqual({ "system.bounty": -3 });
    });
    it("カット進行中でなければ【AR】は無い", () => {
        expect(resourceUpdate({ actionRank: { value: 0, inCombat: false } }, "ar", 1)).toBeNull();
    });
});

describe("そのダメージだけの増減", () => {
    it("ダメージのカードに積む行にする(系統の限定・アイテムの名前つき)", () => {
        const host = { id: "a", name: "鎧皮", system: { identificationKey: "armor_skin" } };
        const rows = processDamageRows([{ host, process: p({ kind: "damageModify", formula: "-5", categories: { physical: true, mental: false, social: false } }) },
            { host, process: p({ kind: "resource", formula: "1" }) }]);
        expect(rows).toEqual([{ label: "鎧皮", source: "armor_skin", formula: "-5", categories: { physical: true, mental: false, social: false } }]);
    });
});
