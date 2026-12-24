import { describe, it, expect } from "vitest";
import "../setup.mjs";

// ほかの技能の効果に連動して効果を付ける(一覧 B-13)
const { parseEffectTargetKey, gatherLinkedGrantRows, attackRecordContext, conditionTextMet } = await import("../../scripts/data/item/helpers.mjs");
const { linkedConditionEntry, mergeLinkedEntries, entryAppliesTo, linkedItemSpec, linkedSourceUsage } = await import("../../scripts/rules/linked-grants.mjs");
const { itemsConsumedOnUse, choiceOptions, readChoiceDefs } = await import("../../scripts/rules/item-choices.mjs");

const SYS = "tokyo-nova-axleration";
const eff = (name, key, value, bearer = null) => ({ identity: name, name, active: true, stackable: false, bearer,
    instance: `Actor.a.Item.${name}.ActiveEffect.e`, changes: [{ key, value: String(value) }] });

describe("キーを読む", () => {
    it("判定で付ける効果に BS を足す / 選んだアイテムの効果を足す", () => {
        expect(parseEffectTargetKey("system.grant.with.interference[combined.giga_security==1]"))
            .toMatchObject({ scope: "grantWith", kind: "interference", onDamage: false });
        expect(parseEffectTargetKey("system.grant.with.panic.onDamage")).toMatchObject({ scope: "grantWith", kind: "panic", onDamage: true });
        expect(parseEffectTargetKey("system.grant.withItem.self.onDamage[combined.taste_of_feast==1]"))
            .toMatchObject({ scope: "grantWithItem", side: "self", onDamage: true });
        expect(parseEffectTargetKey("system.grant.withItem.target")).toMatchObject({ scope: "grantWithItem", side: "target", onDamage: false });
        expect(parseEffectTargetKey("system.grant.withItem.ally")).toBeNull();
        expect(parseEffectTargetKey("system.grant.with")).toBeNull();
    });
    it("ダメージの代わりに、選んだアイテムの効果を与える(グラスBEE)", () => {
        expect(parseEffectTargetKey("system.damage.dealtAsItem[weapon.self==1]")).toMatchObject({ scope: "damageAsItem" });
    });
});

describe("条件を足す", () => {
    it("style.<スタイル>.<分類>: そのスタイルの特技・奥義・秘技を組み合わせた(メイクバディ「マネキンの特技」)", () => {
        const ctx = { skillStyles: ["mannequin"], skillStyleCategories: ["mannequin.special"] };
        expect(conditionTextMet("style.mannequin.special==1", null, ctx)).toBe(true);
        expect(conditionTextMet("style.mannequin.secret==1", null, ctx)).toBe(false);
        expect(conditionTextMet("style.mannequin==1", null, ctx)).toBe(true);
    });
    it("attack.category.<系統>: この攻撃の系統(〈宴の味〉「肉体ダメージを与えた時」)", () => {
        const ctx = attackRecordContext({ category: "physical" });
        expect(conditionTextMet("attack.category.physical==1", null, ctx)).toBe(true);
        expect(conditionTextMet("attack.category.mental|social==1", null, ctx)).toBe(false);
    });
});

describe("条件に合う行を、対象ごとに集める", () => {
    const targets = [
        { uuid: "Actor.self", name: "自分", facts: { actor: { uuid: "Actor.self" } } },
        { uuid: "Actor.other", name: "相手", facts: { actor: { uuid: "Actor.other" } } },
    ];
    const bearer = { id: "mb", actor: { uuid: "Actor.self" }, parent: { uuid: "Actor.self" } };
    it("ヘビィアクセル01: 〈ギガセキュリティ〉を組み合わせた判定だけ。対象の条件が無ければ全員", () => {
        const effects = [eff("ヘビィアクセル01", "system.grant.with.interference[combined.giga_security==1]", 18)];
        const rows = gatherLinkedGrantRows(effects, { skillKeys: ["giga_security"] }, targets);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ scope: "grantWith", kind: "interference", value: "18", onlyTargets: null });
        expect(gatherLinkedGrantRows(effects, { skillKeys: ["cybertech"] }, targets)).toEqual([]);
    });
    it("メイクバディ: 対象の条件(target.self==0)は対象ごとに読み、合う対象だけに付ける", () => {
        const effects = [eff("メイクバディ", "system.grant.with.weakness[style.mannequin.special==1;target.self==0]", 1, bearer)];
        const ctx = { skillStyles: ["mannequin"], skillStyleCategories: ["mannequin.special"] };
        const rows = gatherLinkedGrantRows(effects, ctx, targets);
        expect(rows).toHaveLength(1);
        expect(rows[0].onlyTargets).toEqual(["Actor.other"]);
        // 自分だけを対象にしたときは付けない
        expect(gatherLinkedGrantRows(effects, ctx, [targets[0]])).toEqual([]);
    });
});

describe("付ける効果の行を作る", () => {
    it("BS: 強度のある BS は値を強度にする。名前に元のアイテムを書く", () => {
        const row = { scope: "grantWith", kind: "interference", value: "18", onDamage: false, name: "ヘビィアクセル01",
            bearer: { name: "ヘビィアクセル01" }, instance: "Actor.a.Item.h.ActiveEffect.e", onlyTargets: null };
        const entry = linkedConditionEntry(row);
        expect(entry.name).toBe("［BS：電子妨害18］（ヘビィアクセル01）");
        expect(entry).toMatchObject({ grantTarget: "target", timing: "hit", linked: true });
        expect(entry.data.statuses).toEqual(["interference"]);
        expect(entry.data.flags[SYS].conditions).toEqual({ interference: { magnitude: 18 } });
        expect(entry.data.flags[SYS].effectId).toBe("linked:Actor.a.Item.h.ActiveEffect.e:interference");
    });
    it("強度の無い BS・ダメージ時", () => {
        const row = { scope: "grantWith", kind: "panic", value: "1", onDamage: true, name: "空ろなる中心Ⅱ",
            bearer: { name: "空ろなる中心Ⅱ" }, instance: "x", onlyTargets: ["Actor.b"] };
        const entry = linkedConditionEntry(row);
        expect(entry.name).toBe("［BS：恐慌］（空ろなる中心Ⅱ）");
        expect(entry.timing).toBe("damage");
        expect(entry.onlyTargets).toEqual(["Actor.b"]);
        expect(entry.data.flags[SYS].conditions).toBeUndefined();
    });
    it("強度を書いていない衰弱は 0(強度を入れない。付けるときに山札から引いて決める・メイクバディ)", () => {
        const entry = linkedConditionEntry({ scope: "grantWith", kind: "weakness", value: "0", name: "メイクバディ", bearer: { name: "メイクバディ" } });
        expect(entry.name).toBe("［BS：衰弱］（メイクバディ）");
        expect(entry.data.flags[SYS].conditions).toBeUndefined();
    });
    it("使って自分に付けた効果が元のときは、持っている人でなく効果の名前を出す(呪言爆導符)", () => {
        const entry = linkedConditionEntry({ scope: "grantWith", kind: "fear", value: "0", onDamage: true, name: "呪言爆導符", bearer: { name: "使った人", documentName: "Actor" } });
        expect(entry.name).toBe("［BS：萎縮］（呪言爆導符）");
        expect(entry.data.flags[SYS].linkedFrom).toBe("呪言爆導符");
    });
    it("知らない BS は作らない", () => {
        expect(linkedConditionEntry({ scope: "grantWith", kind: "nope", value: "1", name: "x", bearer: null })).toBeNull();
    });
    it("選んだアイテム: 値はアイテムの id。self/target と、ダメージ時を読む", () => {
        const row = { scope: "grantWithItem", side: "self", value: "food1", onDamage: true, name: "宴の味", bearer: { name: "宴の味" }, onlyTargets: null };
        expect(linkedItemSpec(row)).toEqual({ itemId: "food1", grantTarget: "self", timing: "damage", by: "宴の味", onlyTargets: null });
        expect(linkedItemSpec({ ...row, value: "{choice.a}" })).toBeNull();
        expect(linkedItemSpec({ ...row, value: "" })).toBeNull();
    });
    it("値 @self は、この効果を持つアイテム自身(デビルメイクライ「この武器でダメージを与えた場合」)", () => {
        const row = { scope: "grantWithItem", side: "target", onDamage: true, value: "@self", name: "デビルメイクライ", bearer: { id: "w1", name: "デビルメイクライ" } };
        expect(linkedItemSpec(row)).toMatchObject({ itemId: "w1", grantTarget: "target", timing: "damage" });
        expect(linkedItemSpec({ ...row, bearer: null })).toBeNull();
    });
    it("付ける効果: 効果を持つ最初の用途。用途が無ければ、アイテムに置いた付ける元の効果(常には乗らないもの)", () => {
        const withUsage = { system: { actions: [{ effects: [] }, { effects: [{ effectId: "u" }] }] }, effects: [] };
        expect(linkedSourceUsage(withUsage)).toEqual({ effects: [{ effectId: "u" }] });
        const weapon = { system: { actions: [] }, effects: [{ id: "t", transfer: false }, { id: "p", transfer: true }] };
        expect(linkedSourceUsage(weapon)).toEqual({ effects: [{ effectId: "t" }] });
        expect(linkedSourceUsage({ system: {}, effects: [{ id: "p", transfer: true }] })).toBeNull();
    });
    it("1回だけ行う処理だけを持つアイテムは、その処理を足す(チューンランス「この武器でダメージを与えた場合、［故障］にする」)", () => {
        expect(linkedSourceUsage({ system: { actions: [], processes: [{ _id: "x", kind: "outfitStatus" }] }, effects: [] }))
            .toEqual({ effects: [{ effectId: "x" }] });
    });
});

describe("カードの効果の欄に足す", () => {
    const own = { name: "ギガセキュリティ", data: {}, timing: "hit", noEffectVsWet: true };
    const linked = { name: "［BS：電子妨害18］（ヘビィアクセル01）", data: {}, timing: "hit", grantTarget: "target", linked: true };
    it("元の効果がすべてウェットに効かないなら、足す効果もウェットに効かない(〈ギガセキュリティ〉の効果を与えた場合)", () => {
        const out = mergeLinkedEntries({ effects: [own], targets: [{ uuid: "T" }], sourceActorUuid: "A" }, [linked], []);
        expect(out.effects).toHaveLength(2);
        expect(out.effects[1]).toMatchObject({ linked: true, noEffectVsWet: true });
    });
    it("前に足した行は入れ替える(再判定で二重にしない)", () => {
        const first = mergeLinkedEntries({ effects: [own], targets: [] }, [linked], []);
        const again = mergeLinkedEntries(first, [linked], []);
        expect(again.effects.filter(e => e.linked)).toHaveLength(1);
    });
    it("効果の欄が無いカードには、対象を入れて作る。足すものが無ければそのまま", () => {
        const out = mergeLinkedEntries(null, [linked], [{ uuid: "T", name: "相手" }], "Actor.A");
        expect(out).toEqual({ effects: [{ ...linked }], targets: [{ uuid: "T", name: "相手" }], sourceActorUuid: "Actor.A" });
        expect(mergeLinkedEntries(null, [], [])).toBeNull();
        const base = { effects: [own], targets: [] };
        expect(mergeLinkedEntries(base, [], [])).toEqual(base);
    });
    it("自分に付ける行は self の印を持つ", () => {
        const out = mergeLinkedEntries(null, [{ name: "x", data: {}, timing: "damage", grantTarget: "self", linked: true }], [], "Actor.A");
        expect(out.effects[0].self).toBe(true);
    });
    it("付ける相手を絞った行は、その相手にだけ付ける", () => {
        expect(entryAppliesTo({ onlyTargets: ["B"] }, "B")).toBe(true);
        expect(entryAppliesTo({ onlyTargets: ["B"] }, "C")).toBe(false);
        expect(entryAppliesTo({}, "C")).toBe(true);
    });
});

describe("選ぶ欄を足す", () => {
    const actor = { items: [
        { id: "d1", name: "鉄鬼", type: "general", system: { majorCategory: "item", minorCategory: "drug", isCarrying: true, buy: { mode: "value", value: 12 } } },
        { id: "d2", name: "置き薬", type: "general", system: { majorCategory: "item", minorCategory: "drug", isCarrying: false, buy: { mode: "value", value: 12 } } },
        { id: "f1", name: "ドラゴンステーキ", type: "general", system: { majorCategory: "item", minorCategory: "food", buy: { mode: "value", value: 20 } } },
        { id: "f2", name: "宇宙食", type: "general", system: { majorCategory: "item", minorCategory: "food", buy: { mode: "value", value: 10 } } },
        { id: "f3", name: "まかない", type: "general", system: { majorCategory: "item", minorCategory: "food", buy: { mode: "none" } } },
    ] };
    it("carried: 携帯しているアウトフィット(グラスBEE「携帯しているドラッグ」)", () => {
        expect(choiceOptions({ kind: "item", filter: "cat.drug;carried" }, actor).map(o => o.value)).toEqual(["d1"]);
    });
    it("buyMax.<数|level*N>: 購入目標値がその値以下(〈宴の味〉「購入目標値が［レベル×7］以下」)", () => {
        const skill = { system: { level: 2 } };
        expect(choiceOptions({ kind: "item", filter: "cat.food;buyMax.level*7" }, actor, skill).map(o => o.value)).toEqual(["f2"]);
        expect(choiceOptions({ kind: "item", filter: "cat.food;buyMax.20" }, actor).map(o => o.value)).toEqual(["f1", "f2"]);
    });
    it("consumesOnUse: 使うときに選んだアウトフィットを1つ消費する(グラスBEE)", () => {
        const bee = { flags: { [SYS]: { choices: [{ key: "a", kind: "item", timing: "use", consumesOnUse: true, value: ["d1"] }] } } };
        expect(readChoiceDefs(bee)[0].consumesOnUse).toBe(true);
        expect(itemsConsumedOnUse([bee, null])).toEqual(["d1"]);
    });
});
