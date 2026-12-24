import { describe, it, expect } from "vitest";
import "../setup.mjs";

// アウトフィットで、切り替えによって非表示になる項目を戻す
const { hiddenOutfitFields, isPartlessSystem, isOptionSystem } = await import("../../scripts/rules/outfit-hidden-fields.mjs");
const { OutfitBaseTemplate } = await import("../../scripts/data/item/common/outfit-base.mjs");

const paths = (system, env) => hiddenOutfitFields(system, env).map(f => f.path);
const valueAt = (system, path, env) => hiddenOutfitFields(system, env).find(f => f.path === path)?.value;
const row = (kind, extra = {}) => ({ rowId: "r", kind, requirement: "and", optional: false, value: "", partKey: "", slots: 1,
    hostMajor: "", hostMinor: "", hostMinorExclude: false, hostFeature: "", hostKey: "", refSubKind: "none", ...extra });

describe("部位行の戻す値はスキーマの初期値", () => {
    it("種別で隠れる欄を戻した値が、部位行のスキーマの初期値と一致する", () => {
        const element = OutfitBaseTemplate.defineSchema().part.element.fields;
        const dirty = row("none", { value: "x", partKey: "k", slots: 3, refSubKind: "option",
            hostMajor: "a", hostMinor: "b", hostMinorExclude: true, hostFeature: "c", hostKey: "d" });
        const [reset] = valueAt({ part: [dirty] }, "part");
        for (const key of ["value", "partKey", "slots", "refSubKind", "hostMajor", "hostMinor", "hostMinorExclude", "hostFeature", "hostKey"]) {
            expect(reset[key], key).toEqual(element[key].options.initial);
        }
    });
});

describe("hiddenOutfitFields()", () => {
    it("消費アイテムでなければ個数を戻す", () => {
        expect(paths({ isConsumption: false })).toEqual(expect.arrayContaining(["quantity.value", "quantity.max"]));
        expect(paths({ isConsumption: true })).not.toContain("quantity.max");
    });
    it("分類の「その他」入力と副分類の行の「その他」入力", () => {
        expect(paths({ majorCategory: "weapon", minorCategory: "other" })).toContain("majorCategoryOther");
        expect(paths({ majorCategory: "weapon", minorCategory: "other" })).not.toContain("minorCategoryOther");
        const rows = valueAt({ additionalCategories: [{ major: "cyberware", minor: "other", majorOther: "x", minorOther: "y" }] }, "additionalCategories");
        expect(rows).toEqual([{ major: "cyberware", minor: "other", majorOther: "", minorOther: "y" }]);
        expect(paths({ additionalCategories: [{ major: "other", minor: "", majorOther: "x", minorOther: "" }] })).not.toContain("additionalCategories");
    });
    it("エキストラ以外の一般アイテムは、場に出るエキストラアクターを戻す", () => {
        expect(paths({ minorCategory: "service" }, { type: "general" })).toContain("extraActorRef");
        expect(paths({ minorCategory: "extra" }, { type: "general" })).not.toContain("extraActorRef");
    });
    it("ヘッダーの状態トグル: 携帯しない分類・背景・部位「-」・サービス", () => {
        const part = [row("bodyPart")];
        expect(paths({ minorCategory: "housingOption", part })).toContain("isCarrying");
        expect(paths({ minorCategory: "background", part })).toEqual(expect.arrayContaining(["isCarrying", "isPrepared"]));
        expect(paths({ part: [row("none")] })).toContain("isPrepared");
        expect(paths({ part })).not.toContain("isPrepared");
        expect(paths({ majorCategory: "service", part })).toEqual(expect.arrayContaining(["isMalfunction", "isDestroyed"]));
    });
    it("特性: 派生データ・式神", () => {
        expect(paths({ derivedDataRefs: [{ uuid: "u", name: "n" }], isShiki: true })).toContain("isDerivedData");
        expect(paths({ derivedDataRefs: [] })).toEqual(expect.arrayContaining(["shikiType"]));
        expect(paths({ derivedDataRefs: [] })).not.toContain("derivedDataRefs");
    });
    it("数値パラメータは「数値」以外で値を戻し、住宅オプションは危険値ごと戻す", () => {
        const p = paths({ buy: { mode: "reference", value: 3 }, hide: { mode: "value", value: 2 }, controlMod: { mode: "none", value: 1 },
            defence: { mode: "reference" }, attack: { damageType: "reference", value: 2 } });
        expect(p).toEqual(expect.arrayContaining(["buy.value", "controlMod.value", "defence.S_defence", "defence.P_defence", "defence.I_defence", "attack.value"]));
        expect(p).not.toContain("hide.value");
        expect(paths({ minorCategory: "housingAccessory", appearancePenalty: { mode: "value", value: 2 } }))
            .toEqual(expect.arrayContaining(["appearancePenalty.mode", "appearancePenalty.value"]));
    });
    it("武器: 射程の上限・FA値・残弾", () => {
        const w = { type: "weapon" };
        expect(paths({ range: { min: "none", max: "far" }, isFullAuto: false }, w)).toEqual(expect.arrayContaining(["range.max", "FAValue"]));
        expect(paths({ isRangedWeapon: false, ammo: { isLimit: true } }, w)).toEqual(expect.arrayContaining(["ammo.isLimit", "ammo.spent", "ammo.max"]));
        expect(paths({ isRangedWeapon: true, ammo: { isLimit: false } }, w)).toEqual(expect.arrayContaining(["ammo.spent", "ammo.max"]));
        expect(paths({ isRangedWeapon: true, ammo: { isLimit: true } }, w)).not.toContain("ammo.max");
        expect(paths({ isRangedWeapon: false }, { type: "armor" })).not.toContain("ammo.isLimit");
    });
    it("住宅施設のセキュリティ・スロットの数・使用回数", () => {
        expect(paths({ cyberSecurityMode: "reference", analogSecurityMode: "value" })).toContain("cyberSecurity");
        expect(paths({ cyberSecurityMode: "reference", analogSecurityMode: "value" })).not.toContain("analogSecurity");
        expect(valueAt({ slots: [{ kind: "normal", count: { mode: "reference", value: 2 } }] }, "slots"))
            .toEqual([{ kind: "normal", count: { mode: "reference", value: 0 } }]);
        expect(paths({ uses: { isLimit: false } })).toEqual(expect.arrayContaining(["uses.type", "uses.max", "uses.spent"]));
        expect(paths({ uses: { isLimit: true } })).not.toContain("uses.max");
    });
    it("部位: 行の中は種別しだい。選択候補・装備先", () => {
        const body = row("bodyPart", { value: "腕", partKey: "arm", hostKey: "x" });
        expect(valueAt({ part: [body] }, "part")[0]).toMatchObject({ value: "腕", partKey: "arm", hostKey: "" });
        const ref = row("reference", { refSubKind: "option", value: "腕", hostMajor: "weapon", slots: 2 });
        expect(valueAt({ part: [ref] }, "part")[0]).toMatchObject({ value: "", hostMajor: "weapon", slots: 2 });
        expect(paths({ part: [row("other", { value: "自由" })] })).not.toContain("part");
        expect(paths({ part: [body] })).toContain("partOrChoice");
        expect(paths({ part: [row("bodyPart", { requirement: "or" })] })).not.toContain("partOrChoice");
        expect(paths({ part: [body], parentItemId: "h" })).toEqual(expect.arrayContaining(["parentItemId", "parentSlotKind"]));
        expect(paths({ part: [row("option")], parentItemId: "h" })).not.toContain("parentItemId");
        expect(paths({ part: [row("option")], parentItemId: "" })).toContain("parentSlotKind");
    });
    it("部位: 効果でヴィークルに装備するものへ変わっている間(兵器化した武器)は、選んだ装備先を戻さない", () => {
        const system = { part: [row("bodyPart")], parentItemId: "車", parentSlotKind: "normal" };
        const env = { optionByEffect: true };
        expect(paths(system, env).filter(p => p.startsWith("parent"))).toEqual([]);
        expect(paths({ ...system, parentItemId: "" }, env).filter(p => p.startsWith("parent"))).toEqual(["parentSlotKind"]);
    });
    it("コンバイナー: 外見の選択と食い違うパラメータの選択", () => {
        const params = { attack: "2", range: "2" };
        expect(paths({ combine: { source1: "a", source2: "", appearance: "2", params } }))
            .toEqual(expect.arrayContaining(["combine.appearance", "combine.params.attack", "combine.params.range"]));
        const both = { combine: { source1: "a", source2: "b", appearance: "2", params } };
        expect(paths(both)).not.toContain("combine.appearance");
        expect(paths(both)).not.toContain("combine.params.attack"); // 中身を引けないときは戻さない
        expect(paths(both, { combineParamKeys: new Set(["attack"]) })).toContain("combine.params.range");
        expect(paths(both, { combineParamKeys: new Set(["attack"]) })).not.toContain("combine.params.attack");
    });
});

describe("部位「-」とオプションの判定(データモデルと共有)", () => {
    it("種別「-」だけなら部位「-」、オプション行があればオプション", () => {
        expect(isPartlessSystem({ part: [row("none")] })).toBe(true);
        expect(isPartlessSystem({ part: [row("none", { optional: true })] })).toBe(false);
        expect(isOptionSystem({ part: [row("reference", { refSubKind: "option" })] })).toBe(true);
        expect(isOptionSystem({ part: [row("bodyPart")] })).toBe(false);
    });
});

describe("武器のダメージ修正の対象条件", () => {
    it("条件なしなら「有効・無効」と指定を戻す", () => {
        const p = paths({ damageBonusSelfCondition: { kind: "none", mode: "only", key: "x" } }, { type: "weapon" });
        expect(p).toEqual(expect.arrayContaining(["damageBonusSelfCondition.mode", "damageBonusSelfCondition.key"]));
    });
    it("ウェットなら指定だけを戻す", () => {
        const p = paths({ damageBonusSelfCondition: { kind: "wet", mode: "only", key: "x" } }, { type: "weapon" });
        expect(p).toContain("damageBonusSelfCondition.key");
        expect(p).not.toContain("damageBonusSelfCondition.mode");
    });
    it("スタイル・ワークスなら戻さない", () => {
        for (const kind of ["style", "works"]) {
            const p = paths({ damageBonusSelfCondition: { kind, mode: "only", key: "x" } }, { type: "weapon" });
            expect(p).not.toContain("damageBonusSelfCondition.key");
        }
    });
});

describe("武器の修正欄のスキーマ", () => {
    it("判定修正・ダメージ修正・重複可・対象条件を持つ", async () => {
        const { WeaponDataModel } = await import("../../scripts/data/item/weapon.mjs");
        const s = WeaponDataModel.defineSchema();
        for (const k of ["checkBonusSelf", "checkBonusSelfStackable", "damageBonusSelf", "damageBonusSelfStackable", "damageBonusSelfCondition"]) expect(s[k], k).toBeDefined();
        expect(s.damageBonusSelfCondition.fields.kind.options.initial).toBe("none");
    });
});
