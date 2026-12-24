import { describe, it, expect } from "vitest";
import { enumerateDamageSkillOptions, damageModifyTargetChoices, filterRowsByCategory, damageRowMode, modifyDirection,
    buildDamageModifyRows, DAMAGE_CARD_TIMINGS } from "../../scripts/rules/damage-skill-use-logic.mjs";
import { gatherReductionSkillSources } from "../../scripts/data/item/helpers.mjs";

// ダメージのカードから技能を使うときの純ロジック
const timing = value => [{ value }];
const skill = (id, system = {}) => ({ id, name: id, type: "styleSkill", system: {
    identificationKey: id, level: 1, levelTotal: 1, suits: { spade: true, heart: true }, timing: timing("preDamage"),
    isAction: false, comboSkill: [], actions: [], ...system } });
const checkUsage = (extra = {}) => ({ _id: "u1", type: "check", skillRefs: [], ...extra });

describe("アウトフィット", () => {
    const outfit = (id, processes, usage = {}) => ({ id, name: id, type: "general", system: { identificationKey: id, processes,
        actions: [{ _id: `u-${id}`, type: "declaration", effects: processes.map(p => ({ itemId: "", effectId: p._id })), ...usage }] } });
    it("そのダメージだけを増減する処理を、宣言の用途で行うアウトフィットも並べる(鎧皮)", () => {
        const options = enumerateDamageSkillOptions({ skills: [], outfits: [
            outfit("鎧皮", [{ _id: "p", kind: "damageModify" }]), outfit("チューンランス", [{ _id: "q", kind: "outfitStatus" }]),
            outfit("隠した用途", [{ _id: "r", kind: "damageModify" }], { hideFromUsageSelection: true })] });
        expect(options).toEqual([{ itemId: "鎧皮", baseId: "鎧皮", skillIds: ["鎧皮"], usageId: "u-鎧皮", comboId: null, usageName: "",
            executionForm: "declaration", outfit: true }]);
    });
});

describe("enumerateDamageSkillOptions(組み合わせの列挙)", () => {
    const a = skill("a", { damageBonusSelf: "-3", actions: [checkUsage()] });
    const b = skill("b", { damageBonusSelf: "-2", actions: [checkUsage({ _id: "u2" })] });

    it("同じタイミングの2技能で、単体2件と組み合わせ1件を出す", () => {
        const options = enumerateDamageSkillOptions({ skills: [a, b], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => [...o.skillIds].sort().join("+")).sort()).toEqual(["a", "a+b", "b"]);
        expect(options.find(o => o.skillIds.join() === "a")).toMatchObject({ itemId: "a", baseId: "a", usageId: "u1", executionForm: "check" });
    });
    it("技能欄が「単独」の技能は、他の技能の組み合わせに足さない(リアクションの一覧と同じ規則)", () => {
        const alone = skill("b", { damageBonusSelf: "-2", comboSkill: [{ value: "single" }], actions: [checkUsage({ _id: "u2" })] });
        const options = enumerateDamageSkillOptions({ skills: [a, alone], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.some(o => o.baseId !== "b" && o.skillIds.includes("b"))).toBe(false);
        expect(options.map(o => o.skillIds.join("+")).sort()).toEqual(["a", "b", "b+a"]);
    });
    it("タイミングの違う技能は足さず、ベースにもしない", () => {
        const major = skill("m", { damageBonusSelf: "3", timing: [{ value: "action", actionName: "major" }], actions: [checkUsage({ _id: "u3" })] });
        const options = enumerateDamageSkillOptions({ skills: [a, major], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => o.skillIds.join("+"))).toEqual(["a"]);
    });
    it("タイミングが「説明」でダメージ修正を持つ技能(〈烈火の如く〉など)は、ほかの技能の組み合わせに足す", () => {
        const fire = skill("f", { damageBonusSelf: "-(@abilities.passion.value)", timing: timing("explanation"), comboSkill: [{ value: "explanation" }] });
        const options = enumerateDamageSkillOptions({ skills: [a, fire], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => o.skillIds.join("+")).sort()).toEqual(["a", "a+f"]);
    });
    it("技能欄が技能名の技能は、その技能にだけ足す(〈緊急特番Ⅱ〉は〈緊急特番〉、〈元力Ⅱ⑥〉は〈元力〉)", () => {
        const named = (id, name) => skill(id, { damageBonusSelf: "-1", comboSkill: [{ value: "skillName", name }] });
        const fire = skill("element_fire", { damageBonusSelf: "-3", actions: [checkUsage({ _id: "u9" })] });
        const options = enumerateDamageSkillOptions({ skills: [a, fire, named("a2", "a"), named("e2", "@element")], timingKeys: DAMAGE_CARD_TIMINGS });
        const withExtra = options.map(o => o.skillIds.join("+")).filter(text => /a2|e2/.test(text)).sort();
        expect(withExtra).toEqual(["a+a2", "element_fire+e2"]);
    });
    it("増やす技能と減らす技能は組み合わせない(〈戦女神〉に〈烈火の如く〉を足さない)", () => {
        const goddess = skill("g", { unique: "damageIncrease", damageBonusSelf: "@abilities.passion.value", actions: [checkUsage({ _id: "u10" })] });
        const fire = skill("f", { damageBonusSelf: "-(@abilities.passion.value)", timing: timing("explanation"), comboSkill: [{ value: "explanation" }] });
        const second = skill("g2", { damageBonusSelf: "@override.damage.dealtNoReductionSkill", timing: timing("explanation"),
            comboSkill: [{ value: "skillName", name: "g" }] });
        const options = enumerateDamageSkillOptions({ skills: [goddess, fire, second], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => o.skillIds.join("+")).sort()).toEqual(["g", "g+g2"]);
    });
    it("タイミングが「説明」「その他」でダメージ修正を持つ技能(〈免罪符〉〈ナイトホース〉)は、用途があればベースにする", () => {
        const indulgence = skill("i", { damageBonusSelf: "-(@card + 5)", timing: timing("explanation"),
            comboSkill: [{ value: "single" }], actions: [checkUsage({ _id: "u4" })] });
        const horse = skill("h", { damageBonusSelf: "@skill.h.level * 2", timing: [{ value: "other", timingOther: "ダメージ判定の直前" }],
            comboSkill: [{ value: "single" }], actions: [checkUsage({ _id: "u5" })] });
        const options = enumerateDamageSkillOptions({ skills: [indulgence, horse], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => o.skillIds.join("+")).sort()).toEqual(["h", "i"]);
    });
    it("対象のダメージを代わりに受ける技能(〈セルフサクリファイス〉)・カードを入れ替える技能(〈ショウアップ〉)は、タイミングを問わずベースにする", () => {
        const sacrifice = skill("s", { takesDamageFor: true, timing: timing("postDamage"), actions: [checkUsage({ _id: "u7", type: "declaration" })] });
        const showUp = skill("w", { swapsCard: true, timing: timing("explanation"), actions: [checkUsage({ _id: "u8" })] });
        const options = enumerateDamageSkillOptions({ skills: [sacrifice, showUp], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => o.skillIds.join("+")).sort()).toEqual(["s", "w"]);
    });
    it("対象の行を、代わりに受ける人自身の行は選べない(〈セルフサクリファイス〉)", () => {
        const f = { targets: [{ uuid: "A", name: "甲" }, { uuid: "B", name: "乙" }] };
        const choices = damageModifyTargetChoices(f, { actorUuid: "A", targetMode: "single", others: true });
        expect(choices.map(c => c.selectable)).toEqual([false, true]);
        expect(choices[0].reason).toBe("あなた自身の行です");
    });
    it("タイミングが「説明」でダメージ修正の無い技能は、用途があってもベースにしない", () => {
        const plainOpen = skill("o", { timing: timing("explanation"), actions: [checkUsage({ _id: "u6" })] });
        const options = enumerateDamageSkillOptions({ skills: [plainOpen], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options).toEqual([]);
    });
    it("ダメージ修正の無い技能は足さない", () => {
        const plain = skill("p", {});
        const options = enumerateDamageSkillOptions({ skills: [a, plain], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => o.skillIds.join("+"))).toEqual(["a"]);
    });
    it("共通のスートが無い組み合わせは出さない", () => {
        const club = skill("c", { damageBonusSelf: "-1", suits: { club: true } });
        const options = enumerateDamageSkillOptions({ skills: [a, club], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => o.skillIds.join("+"))).toEqual(["a"]);
    });
    it("組み合わせ不可の技能は組み合わせない", () => {
        const solo = skill("s", { damageBonusSelf: "-1", noCombo: true });
        const options = enumerateDamageSkillOptions({ skills: [a, solo], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.map(o => o.skillIds.join("+"))).toEqual(["a"]);
    });
    it("宣言の用途は実行形式が宣言", () => {
        const d = skill("d", { damageBonusSelf: "-1", actions: [{ _id: "ud", type: "declaration", skillRefs: [] }] });
        expect(enumerateDamageSkillOptions({ skills: [d], timingKeys: DAMAGE_CARD_TIMINGS })[0].executionForm).toBe("declaration");
    });
    it("用途が無い技能はベースにしない。レベル0の技能は並べない", () => {
        const noUsage = skill("n", { damageBonusSelf: "-1" });
        const zero = skill("z", { damageBonusSelf: "-1", level: 0, levelTotal: 0, actions: [checkUsage({ _id: "uz" })] });
        expect(enumerateDamageSkillOptions({ skills: [noUsage, zero], timingKeys: DAMAGE_CARD_TIMINGS })).toEqual([]);
    });
    it("保存した技能の組み合わせは別に並べる", () => {
        const combo = { _id: "c1", type: "check", baseSkillRef: { itemId: "a" }, skillRefs: [{ itemId: "b" }] };
        const options = enumerateDamageSkillOptions({ skills: [a, b], combos: [combo], timingKeys: DAMAGE_CARD_TIMINGS });
        expect(options.filter(o => o.comboId === "c1")).toEqual([expect.objectContaining({ baseId: "a", skillIds: ["a", "b"], usageId: "c1" })]);
    });
});

describe("damageModifyTargetChoices(修正する対象)", () => {
    const f = { targets: [{ uuid: "A", name: "甲" }, { uuid: "B", name: "乙", protectedBy: { name: "不可侵" } }, { uuid: "C", name: "丙" }],
        applicationRows: { 2: { status: "done" } } };
    it("適用済みと神業で防がれた対象は選べない", () => {
        expect(damageModifyTargetChoices(f, { actorUuid: "X", targetMode: "other" }).map(c => c.selectable)).toEqual([true, false, false]);
    });
    it("対象：自分では使う人の行だけを選べる", () => {
        expect(damageModifyTargetChoices(f, { actorUuid: "A", targetMode: "self" }).map(c => c.selectable)).toEqual([true, false, false]);
    });
    it("対象：自分で本人が対象にいなければ、全行選べず理由を付ける", () => {
        const choices = damageModifyTargetChoices(f, { actorUuid: "X", targetMode: "self" });
        expect(choices.every(c => !c.selectable)).toBe(true);
        expect(choices[0].reason).toBe("あなたはこのダメージの対象ではありません");
    });
    it("自分が与えるダメージを増やす技能では、自分の攻撃のダメージの、適用していない行をすべて選べる", () => {
        expect(damageModifyTargetChoices({ ...f, attackerUuid: "X" }, { actorUuid: "X", targetMode: "dealt" }).map(c => c.selectable)).toEqual([true, false, false]);
        const others = damageModifyTargetChoices({ ...f, attackerUuid: "Y" }, { actorUuid: "A", targetMode: "dealt" });
        expect(others.every(c => !c.selectable)).toBe(true);
        expect(others[0].reason).toBe("あなたが与えるダメージではありません");
    });
    it("ほかの人が与えるダメージを増やす技能では、適用していない行をすべて選べる。自身に適用できない技能は、自分の攻撃には使えない", () => {
        const mode = { targetMode: "attacker", actorUuid: "X" };
        expect(damageModifyTargetChoices({ ...f, attackerUuid: "Y" }, { ...mode, cannotTargetSelf: true }).map(c => c.selectable)).toEqual([true, false, false]);
        expect(damageModifyTargetChoices({ ...f, attackerUuid: "X" }, mode).map(c => c.selectable)).toEqual([true, false, false]);
        const own = damageModifyTargetChoices({ ...f, attackerUuid: "X" }, { ...mode, cannotTargetSelf: true });
        expect(own.every(c => !c.selectable)).toBe(true);
        expect(own[0].reason).toBe("あなた自身が与えるダメージには使えません");
    });
});

describe("modifyDirection(増やす技能か減らす技能か)", () => {
    it("［ダメージ増加技能］［ダメージ軽減技能］は種類で決め、ほかは式の頭の符号で決める", () => {
        expect(modifyDirection({ unique: "damageIncrease", formula: "@card * (1 - 2 * @check.fumble)" })).toBe("increase");
        expect(modifyDirection({ unique: "damageReduction", formula: "@card" })).toBe("reduce");
        expect(modifyDirection({ formula: "@skill.night_horse.level * 2" })).toBe("increase");
        expect(modifyDirection({ formula: " -(@card + 5)" })).toBe("reduce");
    });
    it("値を使うときに入力するもの・上書きだけの式・空の式は、向きを決めない", () => {
        expect(modifyDirection({ formula: "", manual: true })).toBeNull();
        expect(modifyDirection({ formula: "@override.damage.dealtNoReductionSkill" })).toBeNull();
        expect(modifyDirection({ formula: "@override.damage.dealtNoReductionSkill + 2" })).toBe("increase");
        expect(modifyDirection({})).toBeNull();
    });
});

describe("damageRowMode(カードのどの行を直すか)", () => {
    const row = (formula, extra = {}) => ({ formula, ...extra });
    const goddess = skill("g", { unique: "damageIncrease" });
    it("ほかの人が与えるダメージを増やす技能の対象は、ダメージの算出を行なう人。すべての行を直す(〈戦女神〉〈ナイトホース〉)", () => {
        expect(damageRowMode({ target: "single" }, [goddess], [row("@abilities.passion.value")])).toBe("attacker");
        expect(damageRowMode({ target: "single" }, [skill("h")], [row("@skill.h.level * 2")])).toBe("attacker");
        expect(damageRowMode({ target: "single" }, [goddess, skill("g2")], [row("3"), row("@override.damage.dealtNoReductionSkill")])).toBe("attacker");
    });
    it("ダメージ種別を変える技能も同じ(〈腐敗の指先〉「対象が肉体ダメージの算出を行なう直前に使用する」)", () => {
        expect(damageRowMode({ target: "single", damageType: "X" }, [skill("r")], [])).toBe("attacker");
        expect(damageRowMode({ target: "single", damageType: "reference" }, [skill("r")], [])).toBe("single");
    });
    it("対象：自身で増やすものは、自分が与えるダメージのすべての行(〈カミカゼ〉・リミットブレイカー)", () => {
        expect(damageRowMode({ target: "self" }, [goddess], [row("@card")])).toBe("dealt");
        expect(damageRowMode({ target: "self" }, [{ id: "o", type: "general", system: {} }], [row("@system.combatSpeed.baseTotal")])).toBe("dealt");
    });
    it("減らすものは、対象：自身なら自分の行、単体なら1つ、ほかは選ぶ", () => {
        expect(damageRowMode({ target: "self" }, [skill("a")], [row("-3")])).toBe("self");
        expect(damageRowMode({ target: "single" }, [skill("a")], [row("-3")])).toBe("single");
        expect(damageRowMode({ target: "areaSelect" }, [skill("a")], [row("", { manual: true })])).toBe("multi");
        expect(damageRowMode({ target: "" }, [skill("a")], [])).toBe("multi");
    });
});

describe("filterRowsByCategory(系統で行を絞る)", () => {
    it("行の系統が合わないものを外す(系統を持たない行は残す)", () => {
        const rows = [{ formula: "1", categories: { physical: true, mental: false } }, { formula: "2", categories: { mental: true } }, { formula: "3" }];
        expect(filterRowsByCategory(rows, "mental").map(r => r.formula)).toEqual(["2", "3"]);
    });
});

describe("gatherReductionSkillSources(［ダメージ軽減技能］の軽減量)", () => {
    const effect = (identity, changes, extra = {}) => ({ identity, name: identity, active: true, changes, ...extra });
    const values = (effects, criteria) => gatherReductionSkillSources(effects, criteria).map(s => s.value);
    it("全体・系統・参加した技能の識別キーのキーが当たり、系統や技能の合わないキーは当たらない", () => {
        const effects = [effect("a", [{ key: "system.damage.reductionSkill", value: "1" }]),
            effect("b", [{ key: "system.damage.reductionSkill.physical", value: "2" }]),
            effect("c", [{ key: "system.damage.reductionSkill.mental", value: "4" }]),
            effect("d", [{ key: "system.damage.reductionSkill.mikiri", value: "8" }]),
            effect("e", [{ key: "system.damage.reductionSkill.other", value: "16" }]),
            effect("f", [{ key: "system.damage.taken", value: "32" }])];
        expect(values(effects, { category: "physical", skillKeys: ["mikiri"] })).toEqual([1, 2, 8]);
        expect(values(effects, { category: "social", skillKeys: [] })).toEqual([1]);
    });
    it("同じ効果は1回分(重複可でなければ当たった行のうち大きい1行・同じ AE は大きいほう)", () => {
        const one = effect("a", [{ key: "system.damage.reductionSkill", value: "1" }, { key: "system.damage.reductionSkill.physical", value: "3" }]);
        expect(values([one], { category: "physical", skillKeys: [] })).toEqual([3]);
        expect(values([effect("x", [{ key: "system.damage.reductionSkill", value: "2" }]),
            { ...effect("x", [{ key: "system.damage.reductionSkill", value: "5" }]), instance: "x2" }], { category: "physical", skillKeys: [] })).toEqual([5]);
    });
});

describe("buildDamageModifyRows(カードへ積む行)", () => {
    const sources = [{ name: "見切り", value: -3 }, { name: "女神の灯", value: 0, note: "同じ式キーの重複により式全体を不採用" }];
    it("採用された行を1行ずつ出し、上乗せが0なら上乗せの行は無い", () => {
        expect(buildDamageModifyRows({ sources, bonus: 0, bonusLabel: "探偵覚悟", checkMessageId: "m1" }))
            .toEqual([{ label: "見切り", value: -3, checkMessageId: "m1" }]);
    });
    it("上乗せがあれば、軽減を増やす行を足す", () => {
        expect(buildDamageModifyRows({ sources, bonus: 2, bonusLabel: "探偵覚悟", checkMessageId: "m1" }).at(-1))
            .toEqual({ label: "探偵覚悟", value: -2, checkMessageId: "m1" });
    });
});
