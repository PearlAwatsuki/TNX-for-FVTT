import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hiddenStyleSkillFields, hiddenGeneralSkillFields } from "../../scripts/rules/skill-hidden-fields.mjs";

vi.mock("../../scripts/app/tnx-usage-sheet.mjs", () => ({ TnxUsageSheet: class {}, USAGE_TYPES: {} }));
vi.mock("../../scripts/flow/item-activation.mjs", () => ({ activateItemCheck: vi.fn() }));

// 値やフラグの切り替えで非表示になる項目はリセットする(ユーザー指示 2026-12-01)

const base = (patch = {}) => ({
    styleSkillCategory: "special", unique: "none", dealsDamage: true, reacts: true, covers: true, purchases: true, attackMethod: "physical",
    damageBonusSelfCondition: { kind: "style", mode: "exclude", key: "k" }, grantsInterrupt: true,
    isSubstitute: true, levelRef: { enabled: true }, autoAcquireItems: [{ uuid: "u", name: "n" }],
    special: { works: { value: true } }, maxLevel: "number", target: "other", range: "other", targetValue: "number",
    ...patch,
});
const paths = system => hiddenStyleSkillFields(system).map(e => e.path);

describe("非表示になる項目の表", () => {
    it("全部のスイッチがオンなら、選択で出し分ける欄のほかは何も隠れない", () => {
        expect(paths(base())).toEqual(["miracleRewrite", "npcAcquisition", "maxLevelOther", "targetValueOther", "excludeFromCount"]);
    });
    it("攻撃を切ると、ダメージの中身がすべて隠れる", () => {
        expect(paths(base({ dealsDamage: false }))).toEqual(expect.arrayContaining(["attackMethod", "damageType", "canStun",
            "damageBonusCategories", "damageBonusSelf", "damageBonusSelfStackable", "damageBonusSelfCondition"]));
    });
    it("物理以外ではダメージ種別とスタンだけが隠れる", () => {
        const hidden = paths(base({ attackMethod: "mental" }));
        expect(hidden).toEqual(expect.arrayContaining(["damageType", "canStun"]));
        expect(hidden).not.toContain("damageBonusSelf");
    });
    it("対象条件の詳細は条件の種類しだいで隠れる", () => {
        expect(paths(base({ damageBonusSelfCondition: { kind: "wet" } }))).toContain("damageBonusSelfCondition.key");
        expect(paths(base({ damageBonusSelfCondition: { kind: "none" } })))
            .toEqual(expect.arrayContaining(["damageBonusSelfCondition.key", "damageBonusSelfCondition.mode"]));
    });
    it("ワークス技能: 種別が特技でなければスイッチごと、オフなら組織名(空は「」)と部署が隠れる", () => {
        expect(paths(base({ styleSkillCategory: "secret" })))
            .toEqual(expect.arrayContaining(["special.works.value", "special.works.organization", "special.works.isDepartment"]));
        const off = hiddenStyleSkillFields(base({ special: { works: { value: false } } }));
        expect(off.find(e => e.path === "special.works.organization")).toEqual({ path: "special.works.organization", value: "" });
        expect(off.map(e => e.path)).not.toContain("special.works.value");
    });
    it("神業書き換え技能でなければ書き換えはまとまりごと戻し、中の項目を重ねない", () => {
        const hidden = paths(base());
        expect(hidden).toContain("miracleRewrite");
        expect(hidden.some(p => p.startsWith("miracleRewrite."))).toBe(false);
    });
    it("神業書き換え技能では、効果の出どころと取得条件しだいで中の項目が隠れる", () => {
        const rw = miracleRewrite => paths(base({ unique: "miracleChange", miracleRewrite }));
        expect(rw({ effect: "ref" })).toEqual(expect.arrayContaining(["miracleRewrite.description", "miracleRewrite.condition"]));
        expect(rw({ effect: "own", rewriteCondition: false })).toEqual(expect.arrayContaining(["miracleRewrite.refUuid", "miracleRewrite.condition"]));
        expect(rw({ effect: "own", rewriteCondition: true })).toEqual(["miracleRewrite.refUuid", "npcAcquisition", "maxLevelOther", "targetValueOther", "excludeFromCount"]);
    });
    it("割り込み・代用・レベル参照のスイッチを切ると中身が隠れる", () => {
        expect(paths(base({ grantsInterrupt: false, isSubstitute: false, levelRef: { enabled: false } })))
            .toEqual(expect.arrayContaining(["interruptConsumesAr", "substituteTarget", "levelRef.key", "levelRef.fromDictionary"]));
    });
    it("取得アイテムは常に出し、武器使用義務は取得アイテムが無いときだけ隠れる(2026-12-09)", () => {
        expect(paths(base({ autoAcquireItems: [] }))).toContain("weaponUseMandatory");
        expect(paths(base({ autoAcquireItems: [] }))).not.toContain("autoAcquireItems");
        expect(paths(base())).not.toContain("weaponUseMandatory");
    });
    it("リアクション・カバー・購入を切ると中身が隠れる(2026-12-08)", () => {
        expect(paths(base({ reacts: false }))).toEqual(expect.arrayContaining(["actionQualifications", "reactionFailsCheck",
            "reactionMultiTarget", "ignoresUnopposable", "damageReductionCategories", "damageReductionSelf",
            "damageReductionSelfStackable", "guardBonusSelf", "guardBonusSelfStackable"]));
        expect(paths(base({ covers: false }))).toContain("coverCategories");
        expect(paths(base({ purchases: false }))).toContain("acquisitionModification");
        expect(paths(base({ covers: false }))).not.toContain("actionQualifications");
    });
    it("取得数に含まないは秘技・奥義のときだけ出る", () => {
        expect(paths(base({ styleSkillCategory: "mystery" }))).not.toContain("excludeFromCount");
    });
});

describe("一般技能: 行動(攻撃)と一般技能固有の項目", () => {
    const ONOMASTIC = ["onomasticType", "societyClass", "craftCategory", "onomasticSkill.initialLevels", "onomasticSkill.isInitial"];
    const gpaths = (system, env) => hiddenGeneralSkillFields(system, env).map(e => e.path);
    it("攻撃を切るとダメージの中身が隠れ、スタイル技能固有の項目は扱わない", () => {
        const hidden = gpaths({ generalSkillCategory: "initialSkill", dealsDamage: false, reacts: true, covers: true, purchases: true, maxLevel: "none", grantsInterrupt: false });
        expect(hidden).toEqual([...ONOMASTIC, "attackMethod", "damageType", "canStun", "damageBonusCategories",
            "damageBonusSelf", "damageBonusSelfStackable", "damageBonusSelfCondition"]);
    });
    it("物理以外ではダメージ種別とスタンが隠れる", () => {
        const hidden = gpaths({ generalSkillCategory: "initialSkill", dealsDamage: true, reacts: true, covers: true, purchases: true, attackMethod: "social", damageBonusSelfCondition: { kind: "style" } });
        expect(hidden).toEqual([...ONOMASTIC, "damageType", "canStun"]);
    });
    it("初期技能は初期スートだけ、固有名詞技能は区分ごとの欄だけが出る", () => {
        const onom = env => gpaths({ generalSkillCategory: "onomasticSkill", dealsDamage: true, reacts: true, covers: true, purchases: true, attackMethod: "physical",
            damageBonusSelfCondition: { kind: "style" } }, env);
        expect(onom({ onomasticType: "society" })).toEqual(["initialSkill.initialSuit", "craftCategory"]);
        expect(onom({ onomasticType: "craft" })).toEqual(["initialSkill.initialSuit", "societyClass", "onomasticSkill.initialLevels", "onomasticSkill.isInitial"]);
        expect(onom({ onomasticType: "contact" })).toEqual(["initialSkill.initialSuit", "societyClass", "craftCategory"]);
        expect(onom({ onomasticType: "art" })).toEqual(["initialSkill.initialSuit", "societyClass", "craftCategory", "onomasticSkill.initialLevels", "onomasticSkill.isInitial"]);
    });
});

// シートの更新に、非表示になる項目の初期値を足す
let Sheet;
const realUtils = foundry.utils;
beforeAll(async () => {
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    foundry.applications.sheets = { ...foundry.applications.sheets, ItemSheetV2: class {} };
    ({ TokyoNovaStyleSkillSheet: Sheet } = await import("../../scripts/item/tnx-style-skill-sheet.mjs"));
});
beforeEach(() => {
    const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
    const getProperty = (o, p) => p.split(".").reduce((a, k) => a?.[k], o);
    const setProperty = (o, p, v) => { const ks = p.split("."); const last = ks.pop(); ks.reduce((a, k) => (a[k] ??= {}), o)[last] = v; };
    const flattenObject = (o, pre = "") => Object.entries(o).reduce((acc, [k, v]) =>
        (isObj(v) && Object.keys(v).length ? Object.assign(acc, flattenObject(v, `${pre}${k}.`)) : Object.assign(acc, { [`${pre}${k}`]: v })), {});
    const expandObject = o => { const out = {}; for (const [k, v] of Object.entries(o)) setProperty(out, k, v); return out; };
    foundry.utils = { ...realUtils, getProperty, setProperty, flattenObject, expandObject,
        deepClone: v => structuredClone(v), objectsEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b) };
});
afterEach(() => { foundry.utils = realUtils; });

const INITIAL = { attackMethod: "physical", damageType: "", canStun: false, damageBonusSelf: "", damageBonusSelfStackable: false,
    damageBonusCategories: { physical: true, mental: true, social: true },
    damageBonusSelfCondition: { kind: "none", mode: "exclude", key: "" }, miracleRewrite: { effect: "" },
    maxLevelOther: "", targetValueOther: "", excludeFromCount: false, interruptConsumesAr: true };
const sheetFor = source => Object.assign(Object.create(Sheet.prototype), { document: {
    _source: { system: source },
    system: { schema: { getField: path => (path in INITIAL ? { getInitialValue: () => structuredClone(INITIAL[path]) } : undefined) } },
} });

describe("スタイル技能シートの更新に、非表示になる項目のリセットを足す", () => {
    const source = () => base({ attackMethod: "mental", damageType: "", canStun: false, damageBonusSelf: "3",
        damageBonusSelfStackable: true, damageBonusCategories: { physical: false, mental: true, social: true },
        damageBonusSelfCondition: { kind: "none", mode: "exclude", key: "" }, miracleRewrite: { effect: "" },
        maxLevelOther: "", targetValueOther: "", excludeFromCount: false });

    it("攻撃を切ると、中身を初期値へ戻す(フォームから来た中の項目のキーは消す)", () => {
        const out = sheetFor(source())._withHiddenResets({
            "system.dealsDamage": false, "system.damageBonusSelf": "3", "system.damageBonusCategories.physical": false });
        expect(out).toEqual({ "system.dealsDamage": false, "system.damageBonusSelf": "",
            "system.attackMethod": "physical", "system.damageBonusSelfStackable": false,
            "system.damageBonusCategories": { physical: true, mental: true, social: true } });
    });
    it("割り込みを切ると AR 消費を初期値(オン)へ戻す。入れ子で来た更新は入れ子で返す", () => {
        const out = sheetFor({ ...source(), interruptConsumesAr: false })._withHiddenResets({ system: { grantsInterrupt: false } });
        expect(out).toEqual({ system: { grantsInterrupt: false, interruptConsumesAr: true } });
    });
    it("戻すものが無ければ受け取った更新をそのまま返す", () => {
        const update = { system: { damageBonusSelf: "4" } };
        expect(sheetFor(source())._withHiddenResets(update)).toBe(update);
    });
});
