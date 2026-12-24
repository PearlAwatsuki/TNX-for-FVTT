import { describe, it, expect } from "vitest";
import "../setup.mjs";

// この効果を持つ間、効果を受けないアイテム(flags.ignoredItemEffects)
const { collectActorEffectBuffs, normalEffectSourceIsAvailable, conditionTextMet } = await import("../../scripts/data/item/helpers.mjs");
const SYS = "tokyo-nova-axleration";

const outfit = (id, key, { cat = "general", part = [], effects = [] } = {}) => ({
    id, type: "general", documentName: "Item",
    system: { identificationKey: key, majorCategory: cat, isPrepared: true, part: part.map(k => ({ kind: "bodyPart", partKey: k, value: k })) },
    effects,
});
const passive = (id, name) => ({ id, name, active: true, transfer: true, flags: {}, changes: [{ key: "system.check.all", value: "1" }] });
const granted = (id, name, itemId, extra = {}) => ({ id, name, active: true, transfer: false,
    flags: { [SYS]: { grantedFrom: `Actor.A.Item.${itemId}.ActiveEffect.src`, ...extra } }, changes: [{ key: "system.check.all", value: "1" }] });
const ban = (text) => ({ id: "ban", name: "弱点", active: true, transfer: false, flags: { [SYS]: { ignoredItemEffects: text } }, changes: [] });
const actorOf = (items, effects = []) => {
    const a = { id: "A", documentName: "Actor", effects, items: [...items] };
    a.items.get = (id) => items.find(i => i.id === id);
    for (const it of items) { it.parent = a; for (const e of it.effects) e.parent = it; }
    for (const e of effects) e.parent = a;
    return a;
};
const names = (actor) => collectActorEffectBuffs(actor).map(e => e.name).filter(n => n !== "弱点");

describe("効果を受けないアイテムを、分類や部位で指す", () => {
    const cyber = () => outfit("c", "sharp_ear", { cat: "cyberware", part: ["heart"], effects: [passive("e1", "サイバーウェアの効果")] });
    const drug = () => outfit("d", "tonic", { cat: "drug", effects: [passive("e2", "ドラッグの効果")] });

    it("cat.<分類>: その分類のアウトフィットの効果を受けない(〈血脈③：妖精の一族（魔性）〉「サイバーウェアの効果を受けることができなくなる」)", () => {
        expect(names(actorOf([cyber(), drug()]))).toEqual(["サイバーウェアの効果", "ドラッグの効果"]);
        expect(names(actorOf([cyber(), drug()], [ban("cat.cyberware")]))).toEqual(["ドラッグの効果"]);
    });

    it("part.<部位>: その部位のアウトフィットの効果を受けない(〈血脈⑤：人形の一族（魔性）〉「「部位：心臓」のアウトフィットの効果を適用できない」)", () => {
        expect(names(actorOf([cyber(), drug()], [ban("part.heart")]))).toEqual(["ドラッグの効果"]);
        expect(names(actorOf([cyber(), drug()], [ban("part.finger")]))).toEqual(["サイバーウェアの効果", "ドラッグの効果"]);
    });

    it("識別キーと並べて書ける", () => {
        expect(names(actorOf([cyber(), drug()], [ban("part.finger, tonic")]))).toEqual(["サイバーウェアの効果"]);
    });

    it("識別キーの無いアウトフィットも、分類で止まる", () => {
        const nameless = outfit("n", "", { cat: "cyberware", effects: [passive("e3", "識別キーの無いサイバーウェア")] });
        expect(names(actorOf([nameless], [ban("cat.cyberware")]))).toEqual([]);
    });

    it("! を付けたものは、ほかの指定に当たっていても効果を受ける(〈血脈Ⅱ③：妖精の一族〉「選択したアウトフィットは…効果を受けている間も、使用効果を適用できる」)", () => {
        const favourite = () => outfit("f", "chrome_arm", { cat: "cyberware", effects: [passive("e4", "選んだサイバーウェア")] });
        const keep = text => ({ ...ban(text), id: "keep" });
        expect(names(actorOf([cyber(), favourite()], [ban("cat.cyberware"), keep("!id.f")]))).toEqual(["選んだサイバーウェア"]);
        expect(names(actorOf([cyber(), favourite()], [ban("cat.cyberware"), keep("!id.f,!id.c")]))).toEqual(["サイバーウェアの効果", "選んだサイバーウェア"]);
        expect(names(actorOf([cyber(), favourite()], [ban("cat.cyberware"), keep("!sharp_ear")]))).toEqual(["サイバーウェアの効果"]);
        expect(names(actorOf([cyber(), favourite()], [keep("!id.f")]))).toEqual(["サイバーウェアの効果", "選んだサイバーウェア"]);
    });
});

describe("効果を受けないアイテムに、条件を付ける", () => {
    const cyber = () => outfit("c", "sharp_ear", { cat: "cyberware", part: ["heart"], effects: [passive("e1", "サイバーウェアの効果")] });
    const drug = () => outfit("d", "tonic", { cat: "drug", effects: [passive("e2", "ドラッグの効果")] });
    const lord = () => ({ id: "l", type: "styleSkill", documentName: "Item", system: { identificationKey: "lord_of_twilight", timing: [] }, effects: [] });

    it("当てはまる間だけ受けない(〈黄昏の君〉の効果を受けている間は、〈血脈③：妖精の一族（魔性）〉の弱点を無視する)", () => {
        const text = "cat.cyberware[effect.lord_of_twilight==0]";
        expect(names(actorOf([cyber(), drug(), lord()], [ban(text)]))).toEqual(["ドラッグの効果"]);
        expect(names(actorOf([cyber(), drug(), lord()], [ban(text), granted("g", "弱点を無視する", "l")])))
            .toEqual(["弱点を無視する", "サイバーウェアの効果", "ドラッグの効果"]);
    });

    it("条件は1つずつに付く", () => {
        const text = "cat.cyberware[effect.lord_of_twilight==0], tonic[effect.lord_of_twilight==1]";
        expect(names(actorOf([cyber(), drug(), lord()], [ban(text)]))).toEqual(["ドラッグの効果"]);
        expect(names(actorOf([cyber(), drug(), lord()], [ban(text), granted("g", "弱点を無視する", "l")]))).toEqual(["弱点を無視する", "サイバーウェアの効果"]);
    });
});

describe("効果を受けないアイテムを使って付けた効果も受けない", () => {
    const seed = () => outfit("s", "stamina_seed", { cat: "cyberware", effects: [] });
    const other = () => outfit("o", "tonic", { cat: "drug", effects: [] });

    it("キャラクターに付いた効果は、付けた元のアイテムで見る(〈血脈④：鬼の一族（魔性）〉「制御判定を成功にするアウトフィットの効果も無効となる」)", () => {
        const given = () => [granted("g1", "自動成功", "s"), granted("g2", "ほかの効果", "o")];
        expect(names(actorOf([seed(), other()], given()))).toEqual(["自動成功", "ほかの効果"]);
        expect(names(actorOf([seed(), other()], [...given(), ban("stamina_seed")]))).toEqual(["ほかの効果"]);
        expect(names(actorOf([seed(), other()], [...given(), ban("cat.cyberware")]))).toEqual(["ほかの効果"]);
    });

    it("付けた効果の側に書いてあっても、その効果自身は止まらない", () => {
        const self = granted("g1", "鬼の一族", "o", { ignoredItemEffects: "stamina_seed" });
        expect(names(actorOf([seed(), other()], [self, granted("g2", "自動成功", "s")]))).toEqual(["鬼の一族"]);
    });

    it("別のアイテムに付いた効果(武器への付与など)も、付けた元のアイテムで見る", () => {
        const weapon = outfit("w", "knife", { cat: "weapon", effects: [granted("g1", "武器への付与", "s")] });
        const actor = actorOf([seed(), weapon], [ban("stamina_seed")]);
        expect(normalEffectSourceIsAvailable(weapon.effects[0], weapon)).toBe(false);
        expect(names(actor)).toEqual([]);
        const knife = outfit("w", "knife", { cat: "weapon", effects: [granted("g1", "武器への付与", "s")] });
        expect(names(actorOf([seed(), knife], [ban("knife")]))).toEqual(["武器への付与"]);
    });

    it("受けている効果にも数えない(デビルメイクライ「効果中の《血脈》を解除する」)", () => {
        const demonic = { id: "b", type: "styleSkill", documentName: "Item", system: { identificationKey: "bloodline_oni_demonic", timing: [] }, effects: [] };
        const giant = { id: "t", type: "styleSkill", documentName: "Item", system: { identificationKey: "bloodline_giant_demonic", timing: [{ value: "always" }] }, effects: [passive("p", "魔性（常に発現）")] };
        const under = (key, ...effects) => {
            const actor = actorOf([seed(), demonic, giant], effects);
            return conditionTextMet(`effect.${key}==1`, { bearer: actor }, {});
        };
        expect(under("bloodline_oni_demonic", granted("g", "魔性", "b"))).toBe(true);
        expect(under("bloodline_oni_demonic", granted("g", "魔性", "b"), ban("bloodline_*"))).toBe(false);
        expect(under("bloodline_giant_demonic")).toBe(true);
        expect(under("bloodline_giant_demonic", ban("bloodline_*"))).toBe(false);
        // その分類のアイテムで付いた効果の数
        const cyberEffects = (...effects) => conditionTextMet("effect.cat.cyberware>=1", { bearer: actorOf([seed()], effects) }, {});
        expect(cyberEffects(granted("g", "自動成功", "s"))).toBe(true);
        expect(cyberEffects(granted("g", "自動成功", "s"), ban("cat.cyberware"))).toBe(false);
    });

    it("付けた元のアイテムが見つからない効果は止めない", () => {
        expect(names(actorOf([], [granted("g1", "ほかの人が付けた効果", "x"), ban("cat.cyberware")]))).toEqual(["ほかの人が付けた効果"]);
    });
});
