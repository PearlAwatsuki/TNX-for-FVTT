import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 分類・識別キーで乗せる効果の条件を、乗せる先のアイテムの値で見る(一覧 B-3)
const { buildTransferredEffectData, evalEffectConditions, parseEffectConditions } = await import("../../scripts/data/item/helpers.mjs");

const SID = "tokyo-nova-axleration";
const outfit = (id, type, system = {}) => ({ documentName: "Item", id, type, name: id, system: { identificationKey: id, ...system } });
const effect = (changes, flags = {}) => ({ uuid: "Actor.a.Item.src.ActiveEffect.e1", name: "効果", img: "", disabled: false, changes, flags: { [SID]: flags } });
const met = (system, text) => evalEffectConditions(system, parseEffectConditions(text));

describe("効果を持つアウトフィットを準備していなければ写さない", () => {
    const weapon = outfit("w", "weapon", { majorCategory: "weapon" });
    const e = effect([{ key: "system.category.outfit.hack[carried==1]", type: "add", value: "2" }]);
    it("準備していないサイバーコートの効果は、携帯しているアウトフィットに写さない", () => {
        expect(buildTransferredEffectData(e, weapon, outfit("src", "armor", { isPrepared: false }))).toBe(null);
    });
    it("準備していれば写す。準備の要らないもの(部位「ー」)も写す", () => {
        expect(buildTransferredEffectData(e, weapon, outfit("src", "armor", { isPrepared: true }))).not.toBe(null);
        expect(buildTransferredEffectData(e, weapon, outfit("src", "armor", { isPrepared: false, noPrepareRequired: true }))).not.toBe(null);
    });
});

describe("乗せる先に写すとき、キーの条件を残す", () => {
    it("分類のキーの条件は、写した先のキーに残る(乗せる先の値で毎回見る)", () => {
        const weapon = outfit("w", "weapon", { majorCategory: "weapon" });
        const e = effect([{ key: "system.category.weapon.appearancePenalty[carried==1;prepared==0;hide>=10]", type: "add", value: "1" }]);
        const data = buildTransferredEffectData(e, weapon, outfit("src", "armor", { isPrepared: true }));
        expect(data.changes.map(c => c.key)).toEqual(["system.appearancePenalty[carried==1;prepared==0;hide>=10]"]);
    });
    it("source(乗せる先が効果を持つアイテム自身か)は写すときに見て、写した先には残さない(ルックアウト「このアウトフィット以外」)", () => {
        const lookout = outfit("src", "general", { majorCategory: "cyberware", isPrepared: true });
        const other = outfit("o", "general", { majorCategory: "cyberware" });
        const e = effect([{ key: "system.category.cyberware.hack[source==0;prepared==1]", type: "add", value: "1" }]);
        expect(buildTransferredEffectData(e, lookout, lookout)).toBeNull();
        expect(buildTransferredEffectData(e, other, lookout).changes.map(c => c.key)).toEqual(["system.hack[prepared==1]"]);
    });
    it("combine(乗せる先が、効果を持つアイテムとコンバインしているか。自分自身を含む)は写すときに見て、写した先には残さない(マイティシルエット)", () => {
        const union = { id: "u", type: "combiner", system: { isCombineActive: true } };
        const actor = { items: { get: (id) => (id === "u" ? union : null) } };
        const mighty = { ...outfit("src", "general", { majorCategory: "armor", isPrepared: true, combineGroupId: "u", controlMod: { mode: "value", value: 0 } }), actor };
        const partner = outfit("p", "armor", { majorCategory: "armor", combineGroupId: "u", controlMod: { mode: "value", value: -2 } });
        const other = outfit("o", "armor", { majorCategory: "armor", controlMod: { mode: "value", value: -2 } });
        const e = effect([{ key: "system.category.outfit.controlMod[combine==1;controlMod<=0]", type: "add", value: "1" }]);
        expect(buildTransferredEffectData(e, partner, mighty).changes.map(c => c.key)).toEqual(["system.controlMod[controlMod<=0]"]);
        expect(buildTransferredEffectData(e, mighty, mighty).changes.map(c => c.key)).toEqual(["system.controlMod[controlMod<=0]"]);
        expect(buildTransferredEffectData(e, other, mighty)).toBeNull();
        // コンバインを解いた(コンバイナーが動いていない)なら、相手にも写さない
        union.system.isCombineActive = false;
        expect(buildTransferredEffectData(e, partner, mighty)).toBeNull();
    });
    it("準備先に適用する効果も、条件を準備先の値で見る(ウェポンマウント「その武器を準備していない時のみ」)", () => {
        const host = outfit("w", "weapon", { majorCategory: "weapon" });
        const mount = outfit("src", "weapon", { majorCategory: "weapon", parentItemId: "w", isPrepared: true });
        const e = effect([{ key: "system.hide.value[prepared==0]", type: "override", value: "15" }], { applyToParent: true });
        expect(buildTransferredEffectData(e, host, mount).changes.map(c => c.key)).toEqual(["system.hide.value[prepared==0]"]);
    });
});

describe("乗せる先のアイテムについて書ける条件", () => {
    it("prepared(準備している。準備の要らないものも)・carried(携帯している)", () => {
        expect(met({ isPrepared: true }, "prepared==1")).toBe(true);
        expect(met({ isPrepared: false }, "prepared==1")).toBe(false);
        expect(met({ isPrepared: false, noPrepareRequired: true }, "prepared==1")).toBe(true);
        expect(met({ isCarrying: true }, "carried==1")).toBe(true);
        expect(met({ isCarrying: false }, "carried==0")).toBe(true);
    });
    it("cat.<分類>・part.<部位>・company.<企業名>(| で区切るとどれか)", () => {
        const s = { majorCategory: "weapon", minorCategory: "ranged", company: "CHIHAYA",
            part: [{ kind: "bodyPart", partKey: "two-hands", value: "両手持ち" }] };
        expect(met(s, "cat.weapon==1")).toBe(true);
        expect(met(s, "cat.cyberware==0")).toBe(true);
        expect(met(s, "part.one-hand|two-hands==1")).toBe(true);
        expect(met(s, "part.one-hand==1")).toBe(false);
        expect(met(s, "company.千早|CHIHAYA|C2==1")).toBe(true);
        expect(met({ company: "SSS" }, "company.千早|CHIHAYA|C2==1")).toBe(false);
    });
    it("style.<流派>(エクシードジーン: ヒルコの技能のスートだけ増やす)", () => {
        expect(met({ style: "hiruko" }, "style.hiruko==1")).toBe(true);
        expect(met({ style: "chakra" }, "style.hiruko|kurogane==1")).toBe(false);
        expect(met({ style: "kurogane" }, "style.hiruko|kurogane==1")).toBe(true);
    });
    it("shikiType.<タイプ>(剛なる鋼: 防御型の式神装備なら受け値にさらに＋1)", () => {
        expect(met({ shikiType: "defense" }, "shikiType.defense==1")).toBe(true);
        expect(met({ shikiType: "attack" }, "shikiType.defense==1")).toBe(false);
        expect(met({}, "shikiType.defense==1")).toBe(false);
    });
    it("capKnown・capSL(技能の上限が数で分かる / 上限が「SL」。士気高揚・クルードシーカー)", () => {
        expect(met({ maxLevelKnown: true }, "capKnown==1")).toBe(true);
        expect(met({}, "capKnown==1")).toBe(false);
        expect(met({ maxLevel: "sl" }, "capSL==1")).toBe(true);
        expect(met({ maxLevel: "other", maxLevelOther: "SL＋1" }, "capSL==1")).toBe(true);
        expect(met({ maxLevel: "number", maxLevelNumber: 3 }, "capSL==1")).toBe(false);
    });
    it("key.<識別キー>(ルックアウトを2つ準備したとき、ルックアウト自身に乗る分を分ける)", () => {
        expect(met({ identificationKey: "lookout" }, "key.lookout==1")).toBe(true);
        expect(met({ identificationKey: "neural_wire" }, "key.lookout|lookout_x==1")).toBe(false);
        // * はどこにでも書ける(高位元力「〈元力〉すべて」から〈元力Ⅱ〉を除く＝key.element_*_2==0)
        expect(met({ identificationKey: "element_chronos_2" }, "key.element_*_2==1")).toBe(true);
        expect(met({ identificationKey: "element_chronos" }, "key.element_*_2==1")).toBe(false);
    });
    it("melee・ranged と、オン/オフの特性(isFullAuto など)", () => {
        expect(met({ isMeleeWeapon: true, attack: { value: 1 } }, "melee==1")).toBe(true);
        expect(met({ isRangedWeapon: false, attack: { value: 1 } }, "ranged==1")).toBe(false);
        expect(met({ isFullAuto: true }, "isFullAuto==1")).toBe(true);
        expect(met({ isFullAuto: false, isFullAutoTotal: true }, "isFullAuto==1")).toBe(true); // 効果込みの値
    });
    it("「ー」の欄は、どの数の条件にも当てはまらない(電制が「ー」のものに乗せない)", () => {
        expect(met({ hack: { mode: "none", value: 0 } }, "hack>=0")).toBe(false);
        expect(met({ hack: { mode: "value", value: 14, total: 15 } }, "hack>=15")).toBe(true);
    });
});

describe("用途でキャラクターに付けた効果からも、分類で乗せる(ゾーンキャッスル)", async () => {
    const { itemTransferSource } = await import("../../scripts/data/item/helpers.mjs");
    const actor = { documentName: "Actor" };
    const item = { documentName: "Item" };
    it("キャラクターに付いた付与コピーは、写す元になり、自動で乗せる", () => {
        expect(itemTransferSource({ transfer: false, flags: { [SID]: { grantedFrom: "x" } } }, actor)).toEqual({ source: true, auto: true });
    });
    it("アイテムに付いた付与コピー・写したコピーは、写す元にならない", () => {
        expect(itemTransferSource({ transfer: false, flags: { [SID]: { grantedFrom: "x" } } }, item).source).toBe(false);
        expect(itemTransferSource({ transfer: true, flags: { [SID]: { transferredFrom: "x" } } }, actor).source).toBe(false);
    });
    it("ふつうの効果は今までどおり。自動適用オフは乗せない", () => {
        expect(itemTransferSource({ transfer: true, flags: {} }, item)).toEqual({ source: true, auto: true });
        expect(itemTransferSource({ transfer: false, flags: {} }, item)).toEqual({ source: true, auto: false });
    });
});
