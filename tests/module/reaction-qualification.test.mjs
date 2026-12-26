import { checkChangeMatches } from "../../scripts/data/item/helpers.mjs";
import { checkCriteria } from "../../scripts/rules/next-check-expiry.mjs";
import { describe, it, expect } from "vitest";
import { migrateReactionUsages, hasReactionQualification, hasLegacyGenericQualification, reactionQualifications,
    effectiveReactionQualifications, qualifiesForReaction, qualificationFlags, vehicleActionFlags } from "../../scripts/rules/action-qualifications.mjs";
import { computeFlagEffectiveValues, resolveItemTotalPath } from "../../scripts/data/item/helpers.mjs";
import { resolveReactionQualification, findReactionCombination, effectsAllowUnopposable, enumerateReactionOptions,
    reactionMethodsFor, reactionModesFor, reactionRowsFor } from "../../scripts/rules/reaction-qualification.mjs";
import { GeneralSkillDataModel } from "../../scripts/data/item/general-skill.mjs";
import { StyleSkillDataModel } from "../../scripts/data/item/style-skill.mjs";
import { USAGE_TYPE_DEFS } from "../../scripts/rules/usage-types.mjs";

const row = (value, name = "") => ({ value, name });
const usage = { _id: "u", type: "reaction", skillRefs: [] };
const skill = (id, qualifications = [], extra = {}, type = "generalSkill") => ({ id, name: id, type,
    system: { identificationKey: id, isAction: true, level: 1, suits: { spade: true }, actionQualifications: qualifications, actions: [usage], ...extra } });
const base = skill("base", ["parry"]);
const grant = skill("grant", ["dodge"], { isAction: false, comboSkill: [row("skillName", "base")] }, "styleSkill");
const resolve = (b, members = [], options = {}) => resolveReactionQualification({ base: b, participants: members,
    usage, mode: "dodge", rows: [row("dodge")], ...options });
const find = (b, skills, options = {}) => findReactionCombination({ base: b, skills, usage, mode: "dodge", rows: [row("dodge")], ...options });

describe("選択済みの手段と技能構成の資格", () => {
    it.each(["dodge", "parry"])("旧AEキー check.%s は選択済み手段で照合する", mode => {
        const criteria = checkCriteria({ items: new Map([[base.id, base]]) }, {
            type: "skillCheck", skillIds: [base.id], usageType: "reaction", usageKind: "reaction", reaction: { mode } }, "reason");
        expect(checkChangeMatches(`check.${mode}`, criteria)).toBe(true);
        expect(checkChangeMatches(`check.${mode === "dodge" ? "parry" : "dodge"}`, criteria)).toBe(false);
        expect(checkChangeMatches("check.reaction", criteria)).toBe(true);
    });
    it.each([["mentalAttack", "mentalReaction"], ["socialAttack", "socialReaction"],
        ["move", "moveBlockReaction"], ["escape", "escapeBlockReaction"]])(
        "%sへのリアクション分類は複数の選択肢があっても能動側から決まる", (activeUsageType, checkType) => {
            const reaction = { mode: "reaction", activeUsageType,
                confrontation: [row("mentalReaction"), row("socialReaction"), row("dodge"), row("reaction")] };
            const criteria = checkCriteria({}, { type: "skillCheck", usageType: "reaction", reaction }, "reason");
            expect(checkChangeMatches(`check.${checkType}`, criteria)).toBe(true);
            expect(checkChangeMatches("check.reaction", criteria)).toBe(true);
            expect(checkChangeMatches("check.parry", criteria)).toBe(false);
            expect(reaction.mode).toBe("reaction");
        });
    it("その他・オープン入口でも精神攻撃へのリアクション分類を失わない", () => {
        for (const reaction of [{ mode: "other" }, { mode: "reaction", open: true }]) {
            const criteria = checkCriteria({}, { type: "skillCheck", usageType: "check",
                reaction: { ...reaction, activeUsageType: "mentalAttack" } }, "reason");
            expect(checkChangeMatches("check.mentalReaction", criteria)).toBe(true);
            expect(checkChangeMatches("check.reaction", criteria)).toBe(true);
            expect(checkChangeMatches("check.socialReaction", criteria)).toBe(false);
        }
    });
    it("精神攻撃への「リアクション」に、物理攻撃・攻撃以外の判定へのリアクションの資格は使えない", () => {
        const options = { mode: "reaction", rows: [row("mentalReaction")] };
        expect(resolve(skill("p", ["physicalReaction"]), [], options).ok).toBe(false);
        expect(resolve(skill("c", ["checkReaction"]), [], options).ok).toBe(false);
    });
    it("一般アクション技能のドッジ", () => expect(resolve(skill("a", ["dodge"])).ok).toBe(true));
    it("技能欄が「ドッジ」の技能と、それを技能欄に持つ技能の資格だけでは、ドッジにならない(〈緊急回避〉＋〈集団退避〉・〈ダイナミックドッジ〉)", () => {
        const style = (id, qualifications, comboSkill) => skill(id, qualifications, { isAction: false, comboSkill, timing: [{ value: "action", actionName: "reaction" }] }, "styleSkill");
        const perception = skill("perception"), evasion = skill("evasion", ["dodge"]), will = skill("will", [], { isAction: false });
        const emergency = style("emergency", [], [row("dodge")]), mass = style("mass", ["dodge"], [row("skillName", "emergency")]);
        const dynamic = style("dynamic", ["dodge"], [row("dodge")]), guardian = style("guardian", ["dodge"], [row("skillName", "will")]);
        expect(resolve(evasion, [emergency, mass]).ok).toBe(true);
        expect(resolve(evasion, [dynamic]).ok).toBe(true);
        expect(resolve(will, [guardian, emergency, mass]).ok).toBe(true); // 〈影の守り手〉がドッジの資格を与える
        expect(resolve(perception, [emergency, mass]).ok).toBe(false);
        expect(resolve(emergency, [mass]).ok).toBe(false);
        expect(resolve(perception, [dynamic]).ok).toBe(false);
        const listed = enumerateReactionOptions({ skills: [perception, evasion, emergency, mass], scope: "attack", rows: [row("dodge")] }).map(o => `${o.mode}:${[...o.skillIds].sort().join("+")}`);
        expect(listed.sort()).toEqual(["dodge:emergency+evasion", "dodge:emergency+evasion+mass", "dodge:evasion"]);
    });
    it("技能欄が「ドッジ」の技能は、必須の技能として引き込まれても、パリーには組み合わせられない(〈白兵〉＋〈緊急回避〉＋〈集団退避〉)", () => {
        const style = (id, qualifications, comboSkill) => skill(id, qualifications, { isAction: false, comboSkill, timing: [{ value: "action", actionName: "reaction" }] }, "styleSkill");
        const melee = skill("melee", ["parry"]), evasion = skill("evasion", ["dodge"]);
        const emergency = style("emergency", [], [row("dodge")]), mass = style("mass", ["dodge"], [row("skillName", "emergency")]);
        const parry = resolve(melee, [emergency, mass], { mode: "parry", rows: [row("parry")] });
        expect(parry).toEqual({ ok: false, reason: "〈emergency〉は、ドッジの判定とだけ組み合わせられます。" });
        const listed = enumerateReactionOptions({ skills: [melee, evasion, emergency, mass], scope: "attack", rows: [row("dodge"), row("parry")] }).map(o => `${o.mode}:${[...o.skillIds].sort().join("+")}`);
        expect(listed.sort()).toEqual(["dodge:emergency+evasion", "dodge:emergency+evasion+mass", "dodge:evasion", "parry:melee"]);
    });
    it("一般アクション技能のパリー", () => expect(resolve(base, [], { mode: "parry", rows: [row("parry")] }).ok).toBe(true));
    it("ケースA: スタイルがベース、一般技能は必須コンボ", () => {
        const general = skill("general", [], { isAction: false });
        const action = skill("style", ["dodge"], { comboSkill: [row("skillName", "general")] }, "styleSkill");
        expect(resolve(action).ok).toBe(false);
        expect(resolve(action, [general]).ok).toBe(true);
        expect(find(action, [action, general])).toEqual(["style", "general"]);
        // アクション技能同士は組み合わせられない
        expect(resolve(action, [base]).ok).toBe(false);
    });
    it("ケースB: 所持する付与技能まで探索し、実参加したときだけ資格を加える", () => {
        expect(find(base, [base, grant])).toEqual(["base", "grant"]);
        expect(resolve(base).ok).toBe(false);
        expect(resolve(base, [grant]).ok).toBe(true);
        expect(base.system.actionQualifications).toEqual(["parry"]);
    });
    it("追加技能の必須条件が足りなければ候補にも実行にも使えない", () => {
        const invalid = skill("grant", ["dodge"], { isAction: false, comboSkill: [row("skillName", "missing")] }, "styleSkill");
        expect(find(base, [base, invalid])).toBeNull();
        expect(resolve(base, [invalid]).reason).toContain("missing");
    });
    it("組み合わせにアクション技能があれば、それ以外の技能をベースにしない", () => {
        expect(resolve(grant, [base]).ok).toBe(false);
        expect(find(grant, [grant, base])).toBeNull();
        expect(resolve(base, [grant]).ok).toBe(true);
    });
    it("アクション技能を含まない組み合わせでは、非アクション技能がベースになる", () => {
        const options = { mode: "reaction", rows: [row("reaction")] };
        // 技能：単独の〈黄金の精神〉のような技能
        const alone = skill("alone", ["reaction"], { isAction: false }, "styleSkill");
        expect(resolve(alone, [], options).ok).toBe(true);
        expect(find(alone, [alone], options)).toEqual(["alone"]);
        // 非アクションの一般技能(〈電脳〉)と組み合わせる〈ポルターガイスト〉のような技能
        const cyber = skill("cyber", [], { isAction: false });
        const polter = skill("polter", ["reaction"], { isAction: false, comboSkill: [row("skillName", "cyber")] }, "styleSkill");
        expect(resolve(cyber, [polter], options).ok).toBe(true);
        expect(find(cyber, [cyber, polter], options)).toEqual(["cyber", "polter"]);
        expect(resolve(cyber, [], options).ok).toBe(false);
    });
    it("非アクション技能のベースも資格が無ければリアクションできない", () => {
        expect(resolve(skill("plain", [], { isAction: false })).ok).toBe(false);
    });
    it("他のアクション技能の資格を組み合わせから借用しない", () => {
        expect(resolve(base, [skill("otherAction", ["dodge"])]).ok).toBe(false);
    });
    it("「リアクション（すべて）」はすべての手段の資格で、技能名には依存しない", () => {
        const generic = skill("任意の名前", ["reaction"]);
        expect(resolve(generic).ok).toBe(true);
        expect(resolve(generic, [], { mode: "socialReaction", rows: [row("socialReaction")] }).ok).toBe(true);
    });
    it("空の資格はリアクション用途があっても資格にならない", () => {
        expect(resolve(skill("a", [])).ok).toBe(false);
        expect(hasReactionQualification(skill("a", []).system, "dodge")).toBe(false);
        expect(resolve(base, [skill("a", [], { isAction: false }, "styleSkill")]).ok).toBe(false);
    });
    it("資格は行動資格だけで決まり、リアクション用途の有無は見ない", () => {
        const noUsage = skill("a", ["dodge"], { actions: [] });
        expect(hasReactionQualification(noUsage.system, "dodge")).toBe(true);
        expect(resolve(noUsage).ok).toBe(true);
    });
    it("非アクションの技能の「リアクション（すべて）」はどの手段の資格も与える", () => {
        const all = skill("all", ["reaction"], { isAction: false, actions: [] }, "styleSkill");
        expect(resolve(base, [all]).ok).toBe(true);
        expect(find(base, [base, all])).toEqual(["base", "all"]);
        expect(resolve(base, [all], { mode: "socialReaction", rows: [row("socialReaction")] }).ok).toBe(true);
    });
    it("その他は資格ゲートだけを外し、他種用途も許可する", () => {
        const other = skill("x", [], { actions: [{ type: "check" }] });
        expect(resolve(other, [], { usage: { type: "check" } }).ok).toBe(false);
        expect(resolve(other, [], { usage: { type: "check" }, mode: "other" }).ok).toBe(true);
    });
    it("名前行で指定した技能を含む構成を探索する", () => {
        const named = skill("named", [], { isAction: false, actions: [] }, "styleSkill");
        const options = { mode: "reaction", rows: [row("skillName", "named")] };
        expect(resolve(base, [], options).ok).toBe(false);
        expect(find(base, [base, named], options)).toEqual(["base", "named"]);
        expect(resolve(base, [named], options).ok).toBe(true);
    });
    it("※行はすべて実参加が必要", () => {
        const a = skill("a", [], { isAction: false });
        const b = skill("b", [], { isAction: false });
        const options = { rows: [row("skillNameAsterisk", "a"), row("skillNameAsterisk", "b")] };
        expect(resolve(base, [a], options).ok).toBe(false);
        expect(find(base, [base, a, b], options)).toEqual(["base", "a", "b"]);
        expect(resolve(base, [a, b], options).ok).toBe(true);
    });
    it("汎用技能でも選択手段は対決欄の下地に従う", () => {
        expect(resolve(skill("generic", ["reaction"]), [], { rows: [row("mentalReaction")] }).ok).toBe(false);
    });
    it("不可を無視しても下地の資格を満たさなければ実行できない", () => {
        const options = { rows: [row("cannot"), row("dodge")] };
        expect(resolve(base, [grant], options).ok).toBe(false);
        options.usage = { ...usage, ignoresUnopposable: true };
        expect(resolve(base, [], options).ok).toBe(false);
        expect(resolve(base, [grant], options).ok).toBe(true);
    });
    it("対決不可へのリアクションは、参加した技能のどれかが許していればよい", () => {
        const options = { rows: [row("cannot"), row("dodge")] };
        const shingan = skill("shingan", [], { isAction: false, actions: [], ignoresUnopposable: true }, "styleSkill");
        const dodge = skill("dodge", ["dodge"]);
        expect(resolve(dodge, [], options).ok).toBe(false);
        expect(resolve(dodge, [shingan], options).ok).toBe(true);
        expect(find(dodge, [dodge, shingan], options)).toEqual(["dodge", "shingan"]);
        // 資格を与える技能と、対決不可を許す技能の両方を足した構成も探す
        expect(find(base, [base, grant, shingan], options)).toEqual(["base", "shingan", "grant"]);
        expect(find(base, [base, grant], options)).toBeNull();
    });
    it("対決不可へのリアクションは、受けている効果が許していてもよい(〈運命の輪Ⅱ〉〈コールディフェンス〉)", () => {
        const options = { rows: [row("cannot"), row("dodge")] };
        const dodge = skill("dodge", ["dodge"]);
        expect(resolve(dodge, [], options).ok).toBe(false);
        expect(resolve(dodge, [], { ...options, allowsUnopposable: true }).ok).toBe(true);
        expect(find(dodge, [dodge], { ...options, allowsUnopposable: true })).toEqual(["dodge"]);
        // 許すのは対決不可だけ: 下地の資格は要る
        expect(resolve(base, [], { ...options, allowsUnopposable: true }).ok).toBe(false);
    });
    it("効果の印: 有効な効果のどれかが対決不可へのリアクションを許していれば真", () => {
        const eff = (flags, extra = {}) => ({ flags: { "tokyo-nova-axleration": flags }, ...extra });
        expect(effectsAllowUnopposable([eff({ ignoresUnopposable: true })])).toBe(true);
        expect(effectsAllowUnopposable([eff({})])).toBe(false);
        expect(effectsAllowUnopposable([eff({ ignoresUnopposable: true }, { disabled: true })])).toBe(false);
        expect(effectsAllowUnopposable([eff({ ignoresUnopposable: true }, { active: false })])).toBe(false);
        expect(effectsAllowUnopposable(undefined)).toBe(false);
    });
    it("受けている効果が攻撃を対決：不可として扱わせていれば、対決欄に「不可」を足す(〈天命尽きる時〉)", () => {
        const eff = (flags, extra = {}) => ({ flags: { "tokyo-nova-axleration": flags }, ...extra });
        const rows = [row("dodge")];
        const forced = reactionRowsFor(rows, [eff({ forcesUnopposable: true })]);
        expect(forced.map(r => r.value)).toEqual(["dodge", "cannot"]);
        expect(resolve(skill("dodge", ["dodge"]), [], { rows: forced }).ok).toBe(false);
        // 対決不可へのリアクションを許す効果(〈運命の輪Ⅱ〉)があればリアクションできる
        expect(resolve(skill("dodge", ["dodge"]), [], { rows: forced, allowsUnopposable: true }).ok).toBe(true);
        expect(reactionRowsFor(rows, [eff({})])).toBe(rows);
        expect(reactionRowsFor(rows, [eff({ forcesUnopposable: true }, { disabled: true })])).toBe(rows);
    });
    it("オープン入口はドッジを含む全手段の和集合", () => {
        expect(resolve(skill("a", ["dodge"]), [], { mode: "open" }).ok).toBe(true);
        expect(resolve(base, [], { mode: "open" }).ok).toBe(false);
    });
    it.each(["mentalReaction", "socialReaction", "escapeBlockReaction"])("%s は統合入口から実行できる", method => {
        expect(resolve(skill("a", [method]), [], { mode: "reaction", rows: [row(method)] }).ok).toBe(true);
    });
    it("移動妨害・ドッジは、一般技能のヴィークル準備時の印で使える技能が切り替わる", () => {
        const run = skill("run", ["moveBlockReaction"]);
        const pilot = skill("pilot", ["moveBlockReaction"], { vehicleActions: ["moveBlockReaction"] });
        const options = { mode: "moveBlockReaction", rows: [row("moveBlockReaction")] };
        expect(resolve(run, [], options).ok).toBe(true);
        expect(resolve(run, [], { ...options, hasVehicle: true }))
            .toEqual({ ok: false, reason: "ヴィークルを準備しているため、この技能ではリアクションできません。" });
        expect(resolve(pilot, [], options))
            .toEqual({ ok: false, reason: "準備済みのヴィークルが無いため、この技能ではリアクションできません。" });
        expect(resolve(pilot, [], { ...options, hasVehicle: true }).ok).toBe(true);
        const dodger = skill("dodger", ["dodge"]);
        expect(find(dodger, [dodger])).toEqual(["dodger"]);
        expect(find(dodger, [dodger], { hasVehicle: true })).toBeNull();
    });
    it("ヴィークルを準備しているときは、その操縦技能の識別キーで印のある一般技能をさらに絞る", () => {
        const pilot = skill("pilot", ["dodge"], { vehicleActions: ["dodge"] });
        expect(resolve(pilot, [], { hasVehicle: true, operateSkillKeys: ["pilot"] }).ok).toBe(true);
        expect(resolve(pilot, [], { hasVehicle: true, operateSkillKeys: ["other"] }).ok).toBe(false);
        expect(resolve(pilot, [], { hasVehicle: true }).ok).toBe(true);
    });
    it("組み合わせれば、ほかの種類の〈操縦〉でもドッジできる代用技能(〈マルチドライバー〉)。要るときだけ一覧に出す", () => {
        const car = skill("operate_ground", ["dodge"], { vehicleActions: ["dodge"] });
        const multi = skill("multi", [], { isAction: false, isSubstitute: true, substituteTarget: ["operate_ground", "operate_air"], actions: [] }, "styleSkill");
        const plane = { hasVehicle: true, operateSkillKeys: ["operate_air"] }, own = { hasVehicle: true, operateSkillKeys: ["operate_ground"] };
        expect(resolve(car, [], plane)).toEqual({ ok: false, reason: "ヴィークルを準備しているため、この技能ではリアクションできません。" });
        expect(resolve(car, [multi], plane).ok).toBe(true);
        // 用途から始めるとき: 画面で〈マルチドライバー〉を足せば行えるので、行えない用途として外さない
        expect(find(car, [car], plane)).toBeNull();
        expect(find(car, [car, multi], plane)).toEqual(["operate_ground", "multi"]);
        const listed = vehicle => enumerateReactionOptions({ skills: [car, multi], scope: "attack", rows: [row("dodge")], ...vehicle }).map(o => `${o.mode}:${o.skillIds.join("+")}`);
        expect(listed(plane)).toEqual(["dodge:operate_ground+multi"]);
        expect(listed(own)).toEqual(["dodge:operate_ground"]);
    });
    it("スタイル技能と、切り替わらない手段(パリーなど)はヴィークルの状態によらない", () => {
        const style = skill("style", ["dodge"], {}, "styleSkill");
        expect(resolve(style, [], { hasVehicle: true }).ok).toBe(true);
        expect(resolve(base, [], { mode: "parry", rows: [row("parry")], hasVehicle: true }).ok).toBe(true);
        // 組み合わせた非アクションのスタイル技能の資格も切り替えない
        const evade = skill("evade", []);
        const granter = skill("granter", ["dodge"], { isAction: false }, "styleSkill");
        expect(resolve(evade, [granter], { hasVehicle: true }).ok).toBe(true);
    });
    it("代用技能で必要条件を満たす", () => {
        const substitute = skill("sub", [], { isAction: false, isSubstitute: true, substituteTarget: ["required"] });
        const action = skill("action", ["dodge"], { comboSkill: [row("skillName", "required")] }, "styleSkill");
        expect(find(action, [action, substitute])).toEqual(["action", "sub"]);
        expect(resolve(action, [substitute]).ok).toBe(true);
    });
    it("選択組み合わせは所持・実参加のどちらでも条件を検証する", () => {
        const action = skill("action", ["dodge"], { comboSkill: [row("skillName", "a"), row("skillName", "b")] });
        const a = skill("a", [], { isAction: false });
        expect(find(action, [action])).toBeNull();
        expect(find(action, [action, a])).toEqual(["action", "a"]);
        expect(resolve(action).ok).toBe(false);
        expect(resolve(action, [a]).ok).toBe(true);
    });
    it("共通スートがない組み合わせや組み合わせ不可では資格を供給しない", () => {
        const invalid = structuredClone(grant);
        invalid.system.suits = { heart: true };
        expect(find(base, [base, invalid])).toBeNull();
        expect(resolve(base, [invalid]).reason).toContain("スート");
        invalid.system.suits = { spade: true };
        invalid.system.noCombo = true;
        expect(find(base, [base, invalid])).toBeNull();
    });
    it("繰り返し解決・資格編集・技能削除は用途や資格を変更しない", () => {
        const b = structuredClone(base), g = structuredClone(grant);
        const before = structuredClone([b, g, usage]);
        expect(find(b, [b, g])).toEqual(find(b, [b, g]));
        expect([b, g, usage]).toEqual(before);
        g.system.actionQualifications = ["socialReaction"];
        expect(find(b, [b, g])).toBeNull();
        expect(find(b, [b])).toBeNull();
    });
});

describe("旧用途の移行", () => {
    it("新規作成のリアクション用途は1タイプのみ", () => {
        expect(Object.keys(USAGE_TYPE_DEFS).filter(k => USAGE_TYPE_DEFS[k].kind === "reaction")).toEqual(["reaction"]);
    });
    it("用途を合併せずタイプ以外の全フィールドと対決行を保持する", () => {
        const source = { actions: ["dodge", "parry", "dodge"].map((type, i) => ({ _id: String(i), type,
            name: "別用途", effects: ["ae"], weaponRefs: [{ itemId: "weapon" }], consumeTargets: [{ amount: 2 }],
            guardBonuses: [{ formula: "3", source: "manual" }], hideFromUsageSelection: true,
            skillRefs: [{ itemId: "combo" }], confrontation: [row("parry"), row("cannot")],
            requiresVehicle: false, settingsBackup: { type, checkBonusSelf: "7" } })) };
        const original = structuredClone(source);
        migrateReactionUsages(source);
        expect(source.actionQualifications).toEqual(["dodge", "parry"]);
        expect(source.actions).toEqual(original.actions.map(u => ({ ...u, type: "reaction" })));
        const once = structuredClone(source);
        expect(migrateReactionUsages(source)).toEqual(once);
    });
    it("汎用と個別の混在は、アクション技能なら「リアクション（すべて）」で、技能名による補完をしない", () => {
        const src = { name: "回避", isAction: true, actions: [{ type: "parry" }, { type: "reaction" }] };
        expect(reactionQualifications(structuredClone(src))).toEqual(["reaction"]);
        expect(migrateReactionUsages(src).actionQualifications).toEqual(["reaction"]);
        expect(migrateReactionUsages(src).actionQualifications).toEqual(["reaction"]);
    });
    it("用途だけの更新の差分には資格を補わない(用途を書き換えるたびに資格が消えていた)", () => {
        const diff = { actions: [{ _id: "a", type: "check" }, { _id: "b", type: "reaction" }] };
        expect(migrateReactionUsages(diff)).not.toHaveProperty("actionQualifications");
        expect(GeneralSkillDataModel.migrateData(structuredClone(diff))).not.toHaveProperty("actionQualifications");
        // 旧タイプ(手段)を持つ差分は旧データなので取り出す
        expect(migrateReactionUsages({ actions: [{ type: "dodge" }] }).actionQualifications).toEqual(["dodge"]);
    });
    it("非アクション技能の旧汎用用途は資格を与えない(技能の判定用途と同じ扱い)", () => {
        const src = { isAction: false, actions: [{ type: "reaction" }] };
        expect(migrateReactionUsages(src).actionQualifications).toEqual([]);
    });
    it("ワールドの移行の対象は、空の資格とリアクション用途を持つアクション技能だけ", () => {
        expect(hasLegacyGenericQualification({ isAction: true, actionQualifications: [], actions: [{ type: "reaction" }] })).toBe(true);
        expect(hasLegacyGenericQualification({ isAction: true, actionQualifications: [], actions: [{ type: "check" }] })).toBe(false);
        expect(hasLegacyGenericQualification({ isAction: false, actionQualifications: [], actions: [{ type: "reaction" }] })).toBe(false);
        expect(hasLegacyGenericQualification({ isAction: true, actionQualifications: ["dodge"], actions: [{ type: "reaction" }] })).toBe(false);
        expect(hasLegacyGenericQualification({ isAction: true, actions: [{ type: "reaction" }] })).toBe(false);
    });
    it.each([GeneralSkillDataModel, StyleSkillDataModel])("DataModelの実際のmixin順序でも変換前の資格を読める (%s)", Model => {
        const source = { actions: [{ _id: "a", type: "dodge", confrontation: [row("parry")] }] };
        const result = Model.migrateData(source);
        expect(result.actionQualifications).toEqual(["dodge"]);
        expect(result.actions[0].type).toBe("reaction");
        const once = structuredClone(result);
        expect(Model.migrateData(result)).toEqual(once);
        expect(Model.defineSchema()).toHaveProperty("actionQualifications");
    });
});

describe("無視する指定技能を技能が持つ", () => {
    // ベース〈回避〉に、技能:白兵 のスタイル技能 X を組み合わせる。白兵(アクション)は所持していない
    const dodgeBase = skill("evasion", ["dodge"]);
    const x = skill("x", [], { isAction: false, comboSkill: [row("skillName", "melee")] }, "styleSkill");
    it("どの参加技能も持たなければ、指定技能が足りずに成り立たない", () => {
        expect(resolve(dodgeBase, [x]).ok).toBe(false);
    });
    it("参加技能のどれかが一覧に持てば、指定技能を連れずに加わる", () => {
        const allows = skill("allows", [], { isAction: false, ignoreComboSkills: ["melee"] }, "styleSkill");
        expect(resolve(dodgeBase, [x, allows])).toEqual({ ok: true, reason: null });
        expect(resolve(dodgeBase, [x], { usage: { ...usage, ignoreComboSkills: ["melee"] } }).ok).toBe(true);
        expect(find(dodgeBase, [dodgeBase, x, allows], { usage: { ...usage, skillRefs: [{ itemId: "x" }, { itemId: "allows" }] } }))
            .toEqual(expect.arrayContaining(["evasion", "x", "allows"]));
    });
});

describe("リアクションの一覧(組み合わせ)", () => {
    const reactTiming = [{ value: "action", actionName: "reaction", processName: "blank", timingOther: "" }];
    const style = (id, qualifications, extra = {}) => skill(id, qualifications,
        { isAction: false, actions: [], timing: reactTiming, ...extra }, "styleSkill");
    const kaihi = skill("kaihi", ["dodge"]);
    const hakuhei = skill("hakuhei", ["parry"]);
    const jiga = skill("jiga", ["mentalReaction"]);
    const cyber = skill("cyber", [], { isAction: false, actions: [{ _id: "c1", type: "check" }] });
    const genryoku = style("genryoku", ["physicalReaction"], { comboSkill: [row("skillName", "jiga")] });
    const jidou = style("jidou", [], { comboSkill: [row("parry")] });
    const dominate = skill("dominate", ["dodge"], { actions: [], timing: reactTiming, comboSkill: [row("skillName", "cyber")] }, "styleSkill");
    const all = [kaihi, hakuhei, jiga, cyber, genryoku, jidou, dominate];
    const physical = [row("dodge"), row("parry")];
    const list = (options) => enumerateReactionOptions({ skills: all, scope: "attack", rows: physical, ...options })
        .map(o => `${o.mode}:${[...o.skillIds].sort().join("+")}`);

    it("手段: 攻撃と対象の無い対決は、ドッジ・パリーの行があればそれぞれと「リアクション」、判定へは判定へのリアクションだけ", () => {
        expect(reactionModesFor("attack", physical)).toEqual(["dodge", "parry", "reaction"]);
        expect(reactionModesFor("open", [row("mentalReaction")])).toEqual(["reaction"]);
        expect(reactionModesFor("check", [])).toEqual(["check"]);
    });
    it("「リアクション」は物理攻撃なら物理攻撃へのリアクションの資格を問う", () => {
        expect(reactionMethodsFor("reaction", physical)).toEqual(["physicalReaction"]);
        expect(reactionMethodsFor("reaction", [row("mentalReaction")])).toEqual(["mentalReaction"]);
        expect(reactionMethodsFor("open", [row("dodge")])).toEqual(["dodge", "physicalReaction"]);
        expect(reactionMethodsFor("check", [])).toEqual(["checkReaction"]);
    });
    it("物理攻撃: 資格を与える技能・技能欄の指定・用途を持たない技能まで、組み合わせで並ぶ", () => {
        expect(list()).toEqual([
            "dodge:kaihi",
            "dodge:cyber+dominate",
            "parry:hakuhei",
            "parry:hakuhei+jidou",
            "reaction:genryoku+jiga",
        ]);
    });
    it("資格の無い技能だけ(〈元力⑨：生物〉の無い〈自我〉)は、物理攻撃への一覧に出ない", () => {
        expect(list({ skills: [jiga] })).toEqual([]);
    });
    it("技能欄が「パリー」の技能は、ドッジの組み合わせに足さない。「単独」の技能は足さない", () => {
        expect(list({ skills: [kaihi, jidou] })).toEqual(["dodge:kaihi"]);
        const eye = style("eye", ["physicalReaction"], { comboSkill: [row("single")] });
        expect(list({ skills: [kaihi, eye] })).toEqual(["dodge:kaihi", "reaction:eye"]);
    });
    it("用途を持たない技能は保存しない用途、用途のある技能はその用途で並ぶ", () => {
        const options = enumerateReactionOptions({ skills: all, scope: "attack", rows: physical });
        expect(options.find(o => o.baseId === "dominate")).toMatchObject({ itemId: "dominate", usageId: null, comboId: null });
        expect(options.find(o => o.baseId === "kaihi")).toMatchObject({ itemId: "kaihi", usageId: "u" });
        // 〈元力⑨：生物〉の組み合わせは、〈自我〉のリアクション用途で起動する
        expect(options.find(o => o.mode === "reaction")).toMatchObject({ itemId: "jiga", baseId: "jiga", usageId: "u",
            skillIds: ["jiga", "genryoku"] });
    });
    it("精神攻撃: ドッジ・パリーは出ず、〈自我〉と、タイミングの合う技能を足した組み合わせが並ぶ", () => {
        expect(list({ rows: [row("mentalReaction")] })).toEqual(["reaction:jiga", "reaction:genryoku+jiga"]);
    });
    it("判定へのリアクション: 攻撃以外の判定へのリアクションか、すべてのリアクションの資格を持つものだけ", () => {
        const hideout = style("hideout", ["checkReaction"], { comboSkill: [row("skillName", "jiga")] });
        const golden = style("golden", ["reaction"], { comboSkill: [row("single")] });
        expect(enumerateReactionOptions({ skills: [...all, hideout, golden], scope: "check" })
            .map(o => `${o.mode}:${[...o.skillIds].sort().join("+")}`))
            .toEqual(["check:hideout+jiga", "check:golden"]);
    });
    it("保存された技能の組み合わせは別に並び、使えない手段には出ない", () => {
        const combo = { _id: "combo", type: "reaction", baseSkillRef: { itemId: "kaihi" }, skillRefs: [] };
        const options = enumerateReactionOptions({ skills: all, combos: [combo], scope: "attack", rows: physical });
        expect(options.filter(o => o.comboId === "combo").map(o => o.mode)).toEqual(["dodge"]);
    });
    it("レベル0の技能・一覧から隠した用途は並ばない", () => {
        const zero = skill("zero", ["dodge"], { level: 0 });
        const hidden = skill("hidden", ["dodge"], { actions: [{ ...usage, hideFromUsageSelection: true }] });
        expect(list({ skills: [zero, hidden] })).toEqual([]);
    });
    it("技能欄が総称(〈操縦〉)の技能は、その分類の技能と組み合わせたときだけ並ぶ(〈スピンターン〉)", () => {
        const drive = skill("drive", ["dodge"], { identificationKey: "operate_ground-vehicle" });
        const spin = style("spin", [], { comboSkill: [row("skillName", "@operate")] });
        expect(list({ skills: [kaihi, hakuhei, drive, spin] })).toEqual(["dodge:kaihi", "dodge:drive", "dodge:drive+spin", "parry:hakuhei"]);
        expect(resolve(hakuhei, [spin], { mode: "parry", rows: physical }))
            .toEqual({ ok: false, reason: "〈spin〉の技能欄で指定された技能（〈操縦〉など）が必要です。" });
        expect(resolve(drive, [spin], { mode: "dodge", rows: physical }).ok).toBe(true);
    });
    it("資格を持つ技能の技能欄が総称なら、その分類の技能を補った組み合わせで並ぶ。代用の技能でもよい", () => {
        const jump = style("jump", ["dodge"], { comboSkill: [row("skillName", "@society")] });
        const company = skill("company", [], { identificationKey: "society_company" });
        const substitute = style("substitute", [], { isSubstitute: true, substituteTarget: ["society_street"], timing: [] });
        expect(list({ skills: [jump] })).toEqual([]);
        expect(list({ skills: [jump, company, substitute] })).toEqual(["dodge:jump+substitute", "dodge:company+jump"]);
    });
    it("設定が同じで名前の無い用途は1つにまとめる。名前か設定が違えば別に並ぶ", () => {
        const same = value => ({ ...usage, _id: value, name: "", confrontation: [row(value)], autoConfrontationRows: [`${value}|`],
            settingsBackup: { _id: value, requiresVehicle: value === "none" } });
        const drive = skill("drive", ["dodge"], { actions: [same("moveBlockReaction"), same("escapeBlockReaction"), same("none")] });
        const options = skills => enumerateReactionOptions({ skills, scope: "attack", rows: physical }).map(o => [o.usageId, o.usageName]);
        expect(options([drive])).toEqual([["moveBlockReaction", ""]]);
        drive.system.actions = [same("none"), { ...same("a"), name: "急旋回" }, { ...same("b"), fixedResult: 12 }];
        expect(options([drive])).toEqual([["none", ""], ["a", "急旋回"], ["b", ""]]);
    });
    it("対決不可: 許す技能を足した組み合わせだけが並ぶ", () => {
        const shingan = style("shingan", [], { ignoresUnopposable: true, timing: [] });
        expect(list({ skills: [kaihi, shingan], rows: [row("cannot"), row("dodge")] })).toEqual(["dodge:kaihi+shingan"]);
    });
});

describe("効果で切り替える、ヴィークルを準備しているときの行動(グライド)", () => {
    const prepared = (key, vehicleActions) => {
        const system = { identificationKey: key, isAction: true, level: 1, suits: { spade: true }, actionQualifications: ["dodge"], vehicleActions, actions: [usage] };
        system.vehicleAction = vehicleActionFlags(system);
        computeFlagEffectiveValues(system);
        return { id: key, name: key, type: "generalSkill", system };
    };
    it("印の真偽フラグは素の値を印の一覧から作り、効果は実効値へ着地する", () => {
        expect(vehicleActionFlags({ vehicleActions: ["dodge"] }))
            .toEqual({ move: false, escape: false, dodge: true, moveBlockReaction: false, escapeBlockReaction: false });
        expect(resolveItemTotalPath("vehicleAction.dodge")).toBe("vehicleAction.dodgeTotal");
    });
    it("〈回避〉をオン、〈操縦〉をオフにすると、ドッジに使う技能が入れ替わる", () => {
        const evasion = prepared("evasion", []), board = prepared("operate_ground", ["dodge"]);
        const options = { hasVehicle: true, operateSkillKeys: ["operate_ground"] };
        expect(resolve(evasion, [], options).ok).toBe(false);
        expect(resolve(board, [], options).ok).toBe(true);
        evasion.system.vehicleAction.dodgeTotal = true;
        board.system.vehicleAction.dodgeTotal = false;
        expect(resolve(evasion, [], options).ok).toBe(true);
        expect(resolve(board, [], options).ok).toBe(false);
    });
});

describe("AE による行動資格のオン/オフ(〈獣の巣〉〈剣圧〉)", () => {
    // 技能の派生データと同じ手順: 素の資格から資格フラグを導き、実効値(…Total)を作る
    const prepared = (qualifications, extra = {}) => {
        const system = { identificationKey: "will", isAction: true, level: 1, suits: { spade: true },
            actionQualifications: qualifications, actions: [usage], ...extra };
        system.qualification = qualificationFlags(system);
        computeFlagEffectiveValues(system);
        return system;
    };
    it("資格フラグは AE の着地(実効値)へ正規化される", () => {
        expect(resolveItemTotalPath("qualification.escapeBlockReaction")).toBe("qualification.escapeBlockReactionTotal");
    });
    it("AE がオンにした資格は照合に入り、素の資格と設定を書く側の判定には入らない", () => {
        const system = prepared(["mentalReaction"]);
        expect(effectiveReactionQualifications(system)).toEqual(["mentalReaction"]);
        system.qualification.escapeBlockReactionTotal = true;
        expect(effectiveReactionQualifications(system)).toEqual(["mentalReaction", "escapeBlockReaction"]);
        expect(qualifiesForReaction(system, "escapeBlockReaction")).toBe(true);
        expect(reactionQualifications(system)).toEqual(["mentalReaction"]);
        expect(hasReactionQualification(system, "escapeBlockReaction")).toBe(false);
    });
    it("AE がオフにした資格は照合から外れる", () => {
        const system = prepared(["mentalReaction"]);
        system.qualification.mentalReactionTotal = false;
        expect(qualifiesForReaction(system, "mentalReaction")).toBe(false);
    });
    it("〈獣の巣〉の効果を受けた〈自我〉は、離脱妨害へのリアクションができる", () => {
        const will = { id: "will", name: "自我", type: "generalSkill", system: prepared(["mentalReaction"]) };
        const options = { mode: "escapeBlockReaction", rows: [row("escapeBlockReaction")] };
        expect(resolve(will, [], options).ok).toBe(false);
        will.system.qualification.escapeBlockReactionTotal = true;
        expect(resolve(will, [], options).ok).toBe(true);
        expect(enumerateReactionOptions({ skills: [will], scope: "attack", rows: [row("escapeBlockReaction")] })
            .map(o => o.mode)).toEqual(["reaction"]);
    });
});
