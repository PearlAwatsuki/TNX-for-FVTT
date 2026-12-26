import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../setup.mjs";
import { ArithmeticRoll } from "../helpers/arithmetic-roll.mjs";

// 本文にあるのに辞典に入っていなかった効果を書くための、条件の語・アウトフィットの絞り込み・式の参照
let H, F, setSceneFactsProvider, SYSTEM_ID;
beforeAll(async () => {
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.utils.deepClone = structuredClone;
    H = await import("../../scripts/data/item/helpers.mjs");
    F = await import("../../scripts/rules/tnx-formula.mjs");
    ({ setSceneFactsProvider } = await import("../../scripts/rules/scene-facts.mjs"));
    ({ SYSTEM_ID } = await import("../../scripts/constants.mjs"));
});
afterEach(() => { setSceneFactsProvider(null); vi.unstubAllGlobals(); });

function makeActor({ id = "me", items = [], effects = [], system = {} } = {}) {
    const actor = { documentName: "Actor", id, uuid: `Actor.${id}`, effects, type: "cast", system: { badStatusCount: 0, ...system }, getFlag: () => undefined };
    for (const item of items) { item.actor = actor; item.parent = actor; }
    actor.items = Object.assign([...items], { get: iid => items.find(i => i.id === iid) });
    return actor;
}
const outfit = (id, system = {}, type = "general") => ({ id, type, documentName: "Item", name: id, effects: [], system: { identificationKey: id, isPrepared: true, part: [], additionalCategories: [], ...system } });
const skill = (key, system = {}, type = "styleSkill") => ({ id: key, type, documentName: "Item", name: key, effects: [], system: { identificationKey: key, level: 1, ...system } });
const own = bearer => ({ identity: "x", name: "x", active: true, bearer, changes: [] });
const met = (text, bearer, context = {}) => H.checkContextConditionsMet(`system.check.all[${text}]`, own(bearer), context);

describe("白兵武器・射撃武器の絞り込みは、武器として使えるもの(攻撃力の欄を持つもの)だけに当たる", () => {
    // 生体装備は分類の既定で「白兵武器」の印が付くが、武器でないもの(タンテナ・硬羅)は攻撃力の欄を持たない
    const tongue = outfit("tongue_antenna", { minorCategory: "biotech", isMeleeWeapon: true });
    const claw = outfit("bio_weapon_claw", { minorCategory: "biotech", isMeleeWeapon: true, attack: { damageType: "S", value: 4 } }, "weapon");
    it("準備の数(〈ソードダンス〉「“生身”以外の白兵武器を準備していなければ」)", () => {
        expect(H.countPreparedOutfits(makeActor({ items: [tongue] }), ["melee"])).toBe(0);
        expect(H.countPreparedOutfits(makeActor({ items: [tongue, claw] }), ["melee"])).toBe(1);
        expect(H.countPreparedOutfits(makeActor({ items: [outfit("lens", { isRangedWeapon: true })] }), ["ranged"])).toBe(0);
    });
    it("値を変えるアイテムの条件 melee・ranged", () => {
        expect(H.evalEffectConditions(tongue.system, H.parseEffectConditions("melee==1"))).toBe(false);
        expect(H.evalEffectConditions(claw.system, H.parseEffectConditions("melee==1"))).toBe(true);
        expect(H.evalEffectConditions({ isRangedWeapon: true }, H.parseEffectConditions("ranged==1"))).toBe(false);
    });
});

describe("条件の語", () => {
    it("scene.stage.self: シーンの舞台が、この効果を持つ住宅施設そのもの(宮殿「この住宅施設が舞台のシーン」)", () => {
        const palace = outfit("palace", {}, "residence");
        makeActor({ items: [palace] });
        const at = stage => { setSceneFactsProvider(() => ({ stage, appearing: [] })); return met("scene.stage.self==1", palace); };
        expect(at("me:palace")).toBe(true);
        expect(at("me:other")).toBe(false);
        expect(at("you:palace")).toBe(false);
        expect(at("")).toBe(false);
    });
    it("scene.stage.parent・scene.stage.self は、判定の文脈が無くても読める(コーヒーメーカーの「使えない条件」)", () => {
        const maker = outfit("coffee_maker", { parentItemId: "house" });
        makeActor({ items: [maker, outfit("house", {}, "residence")] });
        setSceneFactsProvider(() => ({ stage: "me:house", appearing: [] }));
        expect(H.conditionTextMet("scene.stage.parent==0", { bearer: maker }, null)).toBe(false);
        setSceneFactsProvider(() => ({ stage: "", appearing: [] }));
        expect(H.conditionTextMet("scene.stage.parent==0", { bearer: maker }, null)).toBe(true);
    });
    it("self.skill.<識別キー> は * と | を書け、当たる技能のいちばん高いレベルになる(博士号「いずれかの〈社会〉がレベル3以上」)", () => {
        const me = makeActor({ items: [skill("society_nova", { level: 2, levelTotal: 2 }, "generalSkill"), skill("craft_drug", { level: 3, levelTotal: 4 }, "generalSkill"), skill("medicine", { level: 1, levelTotal: 1 }, "generalSkill")] });
        expect(met("self.skill.medicine|craft_*|society_*>=4", me)).toBe(true);
        expect(met("self.skill.medicine|society_*>=3", me)).toBe(false);
        expect(met("self.skill.medicine|society_*==2", me)).toBe(true);
        expect(met("self.skill.psychology|art_*==0", me)).toBe(true);
    });
    it("self.ar: 今の【AR】(〈リブート〉「【AR】が0の時に使用する」)", () => {
        expect(met("self.ar==0", makeActor({ system: { actionRank: { value: 0 } } }))).toBe(true);
        expect(met("self.ar>=1", makeActor({ system: { actionRank: { value: 2 } } }))).toBe(true);
        expect(met("self.ar==0", makeActor())).toBe(true);
    });
    it("parry.flesh: “生身”でパリーした(〈拳法〉「“生身”を使用した攻撃・パリーに効果がある」)。相手の武器を見る weapon.flesh とは別", () => {
        const me = makeActor();
        expect(met("parry.flesh==1", me, { parryFlesh: true, weaponFlesh: false })).toBe(true);
        expect(met("parry.flesh==1", me, { weaponFlesh: true })).toBe(false);
        expect(met("parry.flesh==0", me, {})).toBe(true);
    });
    it("〈纏気〉(@override.check.meleeAsFlesh)を組み合わせると、白兵武器の攻撃・パリーが、スタイル技能の条件では“生身”になる", async () => {
        const { overrideBuffs } = await import("../../scripts/rules/formula-overrides.mjs");
        const fist = skill("kenpo"), glove = outfit("glove");
        const me = makeActor({ items: [skill("aura"), fist, glove,
            outfit("sword", { isMeleeWeapon: true, attack: { value: 5 } }, "weapon"), outfit("gun", { isRangedWeapon: true, attack: { value: 5 } }, "weapon")] });
        const overrides = overrideBuffs([{ formula: "@override.check.meleeAsFlesh", origin: { itemId: "aura" } }], me);
        const attack = (weapon, bearer = fist, more = { overrides }) => met("weapon.flesh==1", bearer, { weaponIds: [weapon], ...more });
        expect([attack("sword"), attack("sword", me), attack("gun"), attack("sword", glove), attack("sword", fist, {})]).toEqual([true, true, false, false, false]);
        // リアクションの文脈: weapon.flesh は相手の武器なので変わらない
        const parry = (key, weapon, bearer = fist) => met(key, bearer, { weaponIds: [weapon], parryFlesh: false, overrides });
        expect([parry("parry.flesh==1", "sword"), parry("parry.flesh==1", "gun"), parry("parry.flesh==1", "sword", glove), parry("weapon.flesh==1", "sword")]).toEqual([true, false, false, false]);
    });
});

describe("条件の文の「または」", () => {
    it("|| で区切ると、どれかに当てはまればよい(〈牙の王〉「“生身”か「大分類：生体装備」のアウトフィットを使用した」)", () => {
        const claw = outfit("claw", { minorCategory: "biotech" }, "weapon");
        const me = makeActor({ items: [claw, outfit("sword", {}, "weapon")] });
        const text = "weapon.flesh==1 || weapon.cat.biotech==1";
        const at = context => H.conditionTextMet(text, { bearer: me }, context);
        expect(at({ weaponFlesh: true, weaponIds: [] })).toBe(true);
        expect(at({ weaponFlesh: false, weaponIds: ["claw"] })).toBe(true);
        expect(at({ weaponFlesh: false, weaponIds: ["sword"] })).toBe(false);
        expect(H.conditionTextReadable(text)).toBe(true);
        expect(H.conditionTextReadable("weapon.flesh==1 || foo.bar==1")).toBe(false);
        expect(H.conditionTextMet("foo.bar==1 || weapon.flesh==1", { bearer: me }, { weaponFlesh: true })).toBe(true);
    });
});

describe("アウトフィットの絞り込み", () => {
    const weapon = (id, attack, penalty) => outfit(id, { isRangedWeapon: true, attack: { value: attack }, appearancePenalty: { mode: "value", value: penalty } }, "weapon");
    it("penalty.<数>: 危険値がその数以上(〈大立ち回り〉「登場判定への修正値が0以上の武器」)。「－」は当たらない", () => {
        const me = makeActor({ items: [weapon("small", 3, 0), weapon("big", 9, -4), outfit("none", { appearancePenalty: { mode: "none", value: 0 } }, "weapon")] });
        const used = id => met("weapon.penalty.0==1", me, { weaponIds: [id] });
        expect([used("small"), used("big"), used("none")]).toEqual([true, false, false]);
        expect(met("weapon.penalty.-4==1", me, { weaponIds: ["big"] })).toBe(true);
    });
    it("attack.<数>: 攻撃力がその数以上(〈銃劇円舞〉「攻撃力が6以下の射撃武器を準備している」)。効果込みの値で見る", () => {
        const me = makeActor({ items: [weapon("a", 6, 0), weapon("b", 7, 0), outfit("c", { isRangedWeapon: true, attack: { value: 5, total: 8 } }, "weapon")] });
        expect(H.countPreparedOutfits(me, ["ranged"])).toBe(3);
        expect(H.countPreparedOutfits(me, ["ranged", "attack", "7"])).toBe(2);
    });
    it("part.<…>: ほかのアウトフィットに準備するもの(「部位：マスケンヴァル」)は、準備先の識別キーで当たる", () => {
        const card = outfit("friendly", { part: [{ kind: "option", hostKey: "masquenval" }] });
        const me = makeActor({ items: [card] });
        expect(met("self.prepared.part.masquenval>=1", me)).toBe(true);
        expect(met("self.prepared.part.heart>=1", me)).toBe(false);
        card.system.isPrepared = false;
        expect(met("self.prepared.part.masquenval>=1", me)).toBe(false);
    });
});

describe("式の参照", () => {
    const total = async (formula, actor, context = null, origin = "") => {
        vi.stubGlobal("Roll", ArithmeticRoll);
        return (await F.evaluateBonusRows([{ formula, origin: { itemId: origin } }], actor, null, null, null, null, { context })).total;
    };
    it("@effect.<識別キー>: その技能・アイテムの効果を受けていれば 1(〈隠された殺意〉「〈恍惚〉の効果中は2倍」)", async () => {
        const trance = skill("trance");
        const received = { id: "e", name: "恍惚", active: true, disabled: false, changes: [], flags: { [SYSTEM_ID]: { grantedFrom: "Actor.me.Item.trance.ActiveEffect.src" } } };
        const formula = "3 * (1 + @effect.trance)";
        expect(await total(formula, makeActor({ items: [trance], effects: [received] }))).toBe(6);
        expect(await total(formula, makeActor({ items: [trance] }))).toBe(3);
    });
    it("@combined.<絞り込み>: この判定・攻撃に組み合わせた技能のうち、絞り込みに合うものの数(〈竜の御子〉「他のハイランダーのスタイル技能と組み合わせている場合」)", async () => {
        const me = makeActor({ items: [skill("dragon_child", { style: "highlander" }), skill("noble", { style: "highlander" }), skill("iai", { style: "katana" })] });
        const formula = "4 * min(1, max(0, @combined.style.highlander - 1))";
        expect(await total(formula, me, { skillKeys: ["dragon_child", "noble"] })).toBe(4);
        expect(await total(formula, me, { skillKeys: ["dragon_child", "iai"] })).toBe(0);
        expect(await total("@combined.key.iai", me, { skillKeys: ["dragon_child", "iai"] })).toBe(1);
        expect(await total(`2 + ${formula}`, me)).toBe(2);
    });
    it("@kind.<判定の種類>・@cut.active: 情報収集判定とカット進行中は乗らない(〈曲芸式〉)", async () => {
        const me = makeActor({ items: [skill("acrobat_shiki", { level: 3 })] });
        const formula = "@skill.acrobat_shiki.level * (1 - @kind.information) * (1 - @cut.active)";
        expect(await total(formula, me, { checkKind: "" })).toBe(3);
        expect(await total(formula, me, { checkKind: "appearance" })).toBe(3);
        expect(await total(formula, me, { checkKind: "information" })).toBe(0);
        vi.stubGlobal("game", { combat: { started: true, getCombatantsByActor: a => (a === me ? [{}] : []) } });
        expect(await total(formula, me, { checkKind: "" })).toBe(0);
        // 判定の種類の分からないところ(ダメージなど)では0
        expect(await total("5 * (1 - @kind.information)", me)).toBe(5);
    });
});
