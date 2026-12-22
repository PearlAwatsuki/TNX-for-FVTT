import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 部位を置き換える・増やすアウトフィットと、装備先の選択(一覧 B-3)
const { planPartUnits, planActorPartUnits } = await import("../../scripts/rules/part-units.mjs");

const s = (key, value, count = 1) => ({ key, value, count, occupiesOther: false });
const a = (key, value, targetKey, targetPart, targetCount) => ({ key, value, count: 0, occupiesOther: true, targetKey, targetPart, targetCount });
const SLOTS = [
    s("one-hand", "片手持ち", 2), a("two-hands", "両手持ち", "one-hand", "片手持ち", 2),
    s("gauntlet", "籠手"), s("finger", "指", 2),
    s("one-arm", "片腕", 2), a("two-arms", "両腕", "one-arm", "片腕", 2),
];
const ARM_PARTS = ["one-hand", "two-hands", "gauntlet", "finger", "one-arm", "two-arms"];
// 置き換える部位は部位の行ごとに持つ(ベーシックフレームの「片腕／片脚」のように行で置き換える部位が違うため)
const row = (partKey, value, slots = 1, replaces = []) => ({ kind: "bodyPart", partKey, value, slots, replaces });
const outfit = (id, name, partKey, value, extra = {}) => ({
    id, name, groupKey: extra.groupKey ?? name, isPrepared: true, part: [row(partKey, value, extra.slots ?? 1, extra.replaces ?? [])], ...extra,
});
const griffon = (id = "gr", extra = {}) => outfit(id, "グリフォン", "one-arm", "片腕", { replaces: ARM_PARTS, ...extra });
const longbow = (id = "lb", extra = {}) => outfit(id, "ロングボウ", "one-arm", "片腕", { replaces: ARM_PARTS, ...extra });
const sword = (id, extra = {}) => outfit(id, id, "one-hand", "片手持ち", extra);
const labels = (plan, key) => plan.choices[key].map(c => c.label);

describe("置き換える部位", () => {
    it("置き換えるアウトフィットが無ければ、選択肢は元の部位だけ", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [sword("剣")] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち"]);
        expect(plan.equippedBy).toEqual({});
    });
    it("片腕を置き換えると、2つある部位には名前入りの選択肢が足され、1つしかない部位は名前入りに置き換わる", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon()] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち", "片手持ち（グリフォン）"]);
        expect(labels(plan, "finger")).toEqual(["指", "指（グリフォン）"]);
        expect(labels(plan, "gauntlet")).toEqual(["籠手（グリフォン）"]);
        expect(labels(plan, "two-hands")).toEqual(["両手持ち（グリフォン）"]);
    });
    it("置き換えるアウトフィット自身が使う部位(片腕)は置き換わらない", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon()] });
        expect(labels(plan, "one-arm")).toEqual(["片腕"]);
    });
    it("2つある部位をすべて別のアウトフィットで置き換えると、元の部位名は出ない(並びはアイテムの順)", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [longbow(), griffon()] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち（ロングボウ）", "片手持ち（グリフォン）"]);
        expect(labels(plan, "two-hands")).toEqual(["両手持ち（ロングボウ・グリフォン）"]);
    });
    it("同じアウトフィット2つで置き換えると、同じ名前は1つにまとめる", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon("g1"), griffon("g2")] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち（グリフォン）"]);
        expect(labels(plan, "two-hands")).toEqual(["両手持ち（グリフォン）"]);
    });
    it("準備していないアウトフィットは置き換えない", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon("gr", { isPrepared: false })] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち"]);
    });
});

describe("置き換える部位は、使っている部位の行のものだけ", () => {
    const LIMBS = [...SLOTS, s("one-leg", "片脚", 2), s("shoes", "靴")];
    const frame = (choice) => ({ id: "bf", name: "ベーシックフレーム", groupKey: "basic_frame", isPrepared: true, partOrChoice: choice, part: [
        { ...row("one-arm", "片腕", 1, ["one-hand", "gauntlet"]), requirement: "or" },
        { ...row("one-leg", "片脚", 1, ["shoes"]), requirement: "or" },
    ] });
    it("片脚を選んだベーシックフレームは、靴だけを置き換える", () => {
        const plan = planPartUnits({ slots: LIMBS, outfits: [frame(1)] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち"]);
        expect(labels(plan, "shoes")).toEqual(["靴（ベーシックフレーム）"]);
    });
    it("片腕を選んだベーシックフレームは、腕の部位だけを置き換える", () => {
        const plan = planPartUnits({ slots: LIMBS, outfits: [frame(0)] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち", "片手持ち（ベーシックフレーム）"]);
        expect(labels(plan, "shoes")).toEqual(["靴"]);
    });
});

describe("全身義体のように、1つしかない部位で全身を置き換える", () => {
    const BODY = [...SLOTS, s("one-leg", "片脚", 2), s("shoes", "靴"), s("cyber-body", "義体")];
    const cyborg = { id: "cy", name: "ジェリーボディ", groupKey: "jelly_body", isPrepared: true,
        part: [row("cyber-body", "義体", 1, ["one-hand", "gauntlet", "one-arm", "one-leg", "shoes"])] };
    it("使った部位の割合(義体1つのうち1つ=すべて)で置き換える", () => {
        const plan = planPartUnits({ slots: BODY, outfits: [cyborg] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち（ジェリーボディ）"]);
        expect(labels(plan, "one-arm")).toEqual(["片腕（ジェリーボディ）"]);
        expect(labels(plan, "two-arms")).toEqual(["両腕（ジェリーボディ）"]);
        expect(labels(plan, "shoes")).toEqual(["靴（ジェリーボディ）"]);
    });
    it("全身義体の腕に準備したものは、全身義体の部位に準備したことになる", () => {
        const plan = planPartUnits({ slots: BODY, outfits: [cyborg, sword("剣")] });
        expect(plan.equippedBy).toEqual({ cy: ["剣"] });
    });
});

describe("装備先の割り当て", () => {
    it("装備先を選ばなければ、生身の部位を先に使う(置き換えた腕の効果は乗らない)", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon(), sword("剣")] });
        expect(plan.equippedBy.gr ?? []).toEqual([]);
    });
    it("名前入りの装備先を選ぶと、その部位に準備したことになる", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon(), sword("剣", { equipChoices: [{ key: "one-hand", choice: "g:グリフォン" }] })] });
        expect(plan.equippedBy.gr).toEqual(["剣"]);
    });
    it("生身の部位が埋まっていれば、選ばなかったものは置き換えた部位に準備したことになる", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon(), sword("剣A", { equipChoices: [{ key: "one-hand", choice: "body" }] }), sword("剣B")] });
        expect(plan.equippedBy.gr).toEqual(["剣B"]);
    });
    it("両腕とも置き換えていれば、選ばなかったものはプルダウンで上にある方に準備したことになる", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [longbow(), griffon(), sword("剣")] });
        expect(plan.equippedBy).toEqual({ lb: ["剣"] });
    });
    it("同じアウトフィット2つの部位を選んだものは、それぞれ別の腕に準備したことになる", () => {
        const pick = { equipChoices: [{ key: "one-hand", choice: "g:グリフォン" }] };
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon("g1"), griffon("g2"), sword("剣A", pick), sword("剣B", pick)] });
        expect(plan.equippedBy).toEqual({ g1: ["剣A"], g2: ["剣B"] });
    });
    it("両手持ちは両腕を使うので、置き換えたアウトフィットすべての部位に準備したことになる", () => {
        const bow = outfit("弓", "弓", "two-hands", "両手持ち");
        const plan = planPartUnits({ slots: SLOTS, outfits: [longbow(), griffon(), bow] });
        expect(plan.equippedBy).toEqual({ lb: ["弓"], gr: ["弓"] });
    });
    it("片腕だけ置き換えていても、両手持ちはその腕を使う", () => {
        const bow = outfit("弓", "弓", "two-hands", "両手持ち");
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon(), bow] });
        expect(plan.equippedBy).toEqual({ gr: ["弓"] });
    });
    it("割り当ての結果をアウトフィットごとに返す", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon(), sword("剣", { equipChoices: [{ key: "one-hand", choice: "g:グリフォン" }] })] });
        expect(plan.assignments["剣"]).toEqual([{ key: "one-hand", group: "g:グリフォン" }]);
    });
});

describe("部位を増やすアウトフィット", () => {
    const arm3 = [s("one-hand", "片手持ち", 3), s("one-arm", "片腕", 3)];
    const added = [{ key: "one-arm", itemId: "aa", amount: 1 }, { key: "one-hand", itemId: "aa", amount: 1 }];
    const attackArm = { id: "aa", name: "アタックアーム", groupKey: "アタックアーム", isPrepared: true, part: [] };
    it("増えた分は元の部位と見分けられる表記になる(数は単に増える)", () => {
        const plan = planPartUnits({ slots: arm3, addedSources: added, outfits: [attackArm] });
        expect(labels(plan, "one-arm")).toEqual(["片腕", "片腕（アタックアーム）"]);
        expect(labels(plan, "one-hand")).toEqual(["片手持ち", "片手持ち（アタックアーム）"]);
    });
    it("増えた分も、選ばなければ生身を先に使い、選べばそこに準備したことになる", () => {
        const pick = { equipChoices: [{ key: "one-hand", choice: "g:アタックアーム" }] };
        const plan = planPartUnits({ slots: arm3, addedSources: added, outfits: [attackArm, sword("剣A"), sword("剣B", pick)] });
        expect(plan.equippedBy).toEqual({ aa: ["剣B"] });
    });
    it("増えた腕を置き換えると、その腕の部位(増えた片手持ち)を置き換える", () => {
        const gr = griffon("gr", { replaces: ["one-hand"], equipChoices: [{ key: "one-arm", choice: "g:アタックアーム" }] });
        const plan = planPartUnits({ slots: arm3, addedSources: added, outfits: [attackArm, gr] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち", "片手持ち（グリフォン）"]);
    });
});

describe("片手持ちが3つ以上あるときの両手持ちの装備先", () => {
    const arm3 = [s("one-hand", "片手持ち", 3), a("two-hands", "両手持ち", "one-hand", "片手持ち", 2), s("one-arm", "片腕", 3)];
    const added = [{ key: "one-arm", itemId: "aa", amount: 1 }, { key: "one-hand", itemId: "aa", amount: 1 }];
    const attackArm = { id: "aa", name: "アタックアーム", groupKey: "アタックアーム", isPrepared: true, part: [] };
    const bow = (extra = {}) => outfit("弓", "弓", "two-hands", "両手持ち", extra);
    it("どの片手持ちを先に使うかで選択肢が分かれる", () => {
        const plan = planPartUnits({ slots: arm3, addedSources: added, outfits: [attackArm, bow()] });
        expect(plan.choices["two-hands"]).toEqual([
            { value: "body", label: "両手持ち" },
            { value: "g:アタックアーム", label: "両手持ち（アタックアーム）" },
        ]);
    });
    it("選ばなければ生身の両手を使い、増えた腕を選べばその腕と生身の片手を使う", () => {
        expect(planPartUnits({ slots: arm3, addedSources: added, outfits: [attackArm, bow()] }).equippedBy).toEqual({});
        const pick = { equipChoices: [{ key: "two-hands", choice: "g:アタックアーム" }] };
        const plan = planPartUnits({ slots: arm3, addedSources: added, outfits: [attackArm, bow(pick)] });
        expect(plan.equippedBy).toEqual({ aa: ["弓"] });
        expect(plan.assignments["弓"].map(x => x.group).sort()).toEqual(["body", "g:アタックアーム"]);
    });
    it("片手持ちが2つだけなら、選ぶ余地が無いので選択肢は1つ", () => {
        const plan = planPartUnits({ slots: SLOTS, outfits: [griffon(), bow()] });
        expect(plan.choices["two-hands"]).toEqual([{ value: "", label: "両手持ち（グリフォン）" }]);
    });
});

describe("キャラクターのアイテムから割り当てを作る", () => {
    const item = (id, name, type, system) => ({ id, name, type, sort: 0, system: { identificationKey: "", ...system } });
    it("アウトフィットだけを、並び順(sort)で渡す。識別キーが無ければ名前でまとめる", () => {
        const gr = item("gr", "グリフォン", "general", { isPrepared: true, part: [row("one-arm", "片腕", 1, ["one-hand"])] });
        const sw = item("sw", "剣", "weapon", { isPrepared: true, part: [row("one-hand", "片手持ち")], equipChoices: [{ key: "one-hand", choice: "g:グリフォン" }] });
        const skill = item("sk", "技能", "skill", {});
        const plan = planActorPartUnits({ items: [skill, gr, sw], system: { partSlotsEffective: SLOTS, partSlotSources: [] } });
        expect(plan.equippedBy).toEqual({ gr: ["sw"] });
        expect(labels(plan, "one-hand")).toEqual(["片手持ち", "片手持ち（グリフォン）"]);
    });
});
