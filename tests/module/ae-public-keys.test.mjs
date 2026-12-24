import { describe, it, expect, vi } from "vitest";
import { toPublicEffectKey, toRuntimeEffectKey, actorEffectKeySuggestions } from "../../scripts/rules/ae-public-keys.mjs";
import { parseEffectTargetKey, itemChangeTargets, resolveItemTotalPath } from "../../scripts/data/item/helpers.mjs";
import { buildFormulaData, evaluateBonusRows } from "../../scripts/rules/tnx-formula.mjs";

describe("AE公開キー", () => {
    it.each(["check.all", "damage.taken.S", "ignore.bs.poison", "system.ability.life", "system.control.reason", "system.partSlot.arm", "name"])("%s は既存の適用先と条件を保持する", key => {
        const old = `${key}[hack>=3]`;
        const next = toPublicEffectKey(old);
        expect(parseEffectTargetKey(next)).toEqual(parseEffectTargetKey(old));
        expect(toPublicEffectKey(next)).toBe(next);
        expect(toRuntimeEffectKey(next)).toBe(old);
    });
    it("使用回数・報酬点の消費を変えるキーは、アイテムの使用回数の欄(system.uses.max)と取り違えない(〈霞斬りⅡ〉〈調停者〉)", () => {
        expect(parseEffectTargetKey("system.uses.free.mist_slash")).toMatchObject({ scope: "usesFree", selector: "mist_slash" });
        expect(parseEffectTargetKey("system.uses.bountyCost.dark_deal")).toMatchObject({ scope: "bountyCost", selector: "dark_deal" });
        expect(parseEffectTargetKey("system.uses.max")).toMatchObject({ scope: "self", path: "uses.max" });
        expect(toPublicEffectKey("uses.free.mist_slash")).toBe("system.uses.free.mist_slash");
        expect(toRuntimeEffectKey("system.uses.bountyCost.dark_deal")).toBe("uses.bountyCost.dark_deal");
    });
    it("［ダメージ軽減技能］の軽減量のキーは、実行時系統として読み、公開キーと往復する", () => {
        expect(parseEffectTargetKey("system.damage.reductionSkill")).toMatchObject({ scope: "damageReductionSkill", selector: null });
        expect(parseEffectTargetKey("system.damage.reductionSkill.physical")).toMatchObject({ scope: "damageReductionSkill", selector: "physical" });
        expect(parseEffectTargetKey("system.damage.reductionSkill.mikiri")).toMatchObject({ scope: "damageReductionSkill", selector: "mikiri" });
        expect(toRuntimeEffectKey("system.damage.reductionSkill.mental")).toBe("damage.reductionSkill.mental");
        expect(toPublicEffectKey("damage.reductionSkill.mental")).toBe("system.damage.reductionSkill.mental");
    });
    it("［ダメージ軽減技能］を持つと、その技能の軽減量のキーが候補に出る", () => {
        const mikiri = { type: "styleSkill", name: "見切り", system: { identificationKey: "mikiri", unique: "damageReduction" } };
        const other = { type: "styleSkill", name: "他", system: { identificationKey: "other", unique: "none" } };
        const keys = actorEffectKeySuggestions({ items: [mikiri, other] }).map(r => r.key);
        expect(keys).toContain("system.damage.reductionSkill.mikiri");
        expect(keys).not.toContain("system.damage.reductionSkill.other");
    });
    it("技能専用キーを同じ識別キーのアウトフィットへ転送しない", () => {
        const parsed = parseEffectTargetKey("system.skill.melee.level");
        expect(itemChangeTargets(parsed, { type: "generalSkill", system: { identificationKey: "melee" } })).toBe(true);
        expect(itemChangeTargets(parsed, { type: "weapon", system: { identificationKey: "melee" } })).toBe(false);
    });
    it("スロットを配列位置でなく種別から解決し、不在なら適用しない", () => {
        const system = { slots: [{ kind: "software" }, { kind: "normal" }] };
        expect(resolveItemTotalPath("slot.capacity", system)).toBe("slots.1.count.total");
        expect(resolveItemTotalPath("slot.software.capacity", system)).toBe("slots.0.count.total");
        expect(resolveItemTotalPath("slot.hardware.capacity", system)).toBeNull();
    });
    it("技能の実キー・名称を候補にし、空キーやアウトフィットは除く", () => {
        const skill = { type: "generalSkill", name: "白兵", system: { identificationKey: "melee" } };
        const rows = actorEffectKeySuggestions({ items: [skill, skill, { ...skill, system: {} }, { type: "weapon", system: { identificationKey: "sword" } }] });
        expect(rows.filter(r => r.key === "system.skill.melee.level")).toEqual([{ key: "system.skill.melee.level", label: "白兵 技能レベル melee" }]);
        expect(rows.some(r => r.key.includes("sword") || r.key.includes("<key>"))).toBe(false);
        // 行動資格のオン/オフ: キャラクターの AE から技能の資格フラグへ
        expect(rows.find(r => r.key === "system.skill.melee.qualification.escapeBlockReaction"))
            .toEqual({ key: "system.skill.melee.qualification.escapeBlockReaction", label: "白兵 行動資格：離脱妨害へのリアクション melee" });
        // ヴィークルを準備しているときに使う技能の切り替え(グライド)
        expect(rows.find(r => r.key === "system.skill.melee.vehicleAction.dodge"))
            .toEqual({ key: "system.skill.melee.vehicleAction.dodge", label: "白兵 ヴィークル準備時：ドッジ melee" });
        // 他の技能の使用回数の制限を変える(〈ハヤブサⅢ〉〈八重垣Ⅱ〉)
        expect(rows.find(r => r.key === "system.skill.melee.uses.max")).toEqual({ key: "system.skill.melee.uses.max", label: "白兵 使用回数の最大値 melee" });
        expect(rows.find(r => r.key === "system.skill.melee.uses.type")).toEqual({ key: "system.skill.melee.uses.type", label: "白兵 使用回数の種別 melee" });
        const parsed = parseEffectTargetKey("system.skill.melee.qualification.escapeBlockReaction");
        expect(parsed).toMatchObject({ scope: "skill", selector: "melee", path: "qualification.escapeBlockReaction", capability: true });
    });
    it("式の技能・能力・アウトフィット参照は実効値を返す", () => {
        const data = buildFormulaData({ system: { life: { value: 3, total: 6 } }, items: [
            { type: "generalSkill", system: { identificationKey: "melee", level: 1, levelTotal: 4 } },
            { type: "weapon", system: { identificationKey: "sword", attack: { value: 2, total: 7 } } },
        ] }, { diff: 5 });
        expect(data.abilities.life).toMatchObject({ value: 6, base: 3 });
        expect(data.skill.melee.level).toBe(4);
        expect(data.outfit.sword.attack.value).toBe(7);
        expect(data.check.margin).toBe(5);
    });
    it("スタイルレベルを @style.<識別キー>.level で読む(［SL］)", () => {
        const data = buildFormulaData({ system: {}, items: [
            { type: "style", system: { identificationKey: "mayakashi", level: 2 } },
            { type: "styleSkill", system: { identificationKey: "high_speed_sense", level: 1, levelTotal: 1 } },
        ] });
        expect(data.style.mayakashi.level).toBe(2);
        expect(data.skill.mayakashi).toBeUndefined();
    });
    it("戦闘タブの「攻撃で使用」「パリーで使用」の武器を @weapon / @weapon-parry で読む(〈堅牢なる盾〉「準備している武器ひとつの受け値」)", () => {
        const sword = { id: "s1", type: "weapon", system: { identificationKey: "sword", isPrepared: true,
            attack: { value: 3, total: 5 }, guardValue: { value: 2, total: 4, mode: "value" } } };
        const shield = { id: "h1", type: "weapon", system: { identificationKey: "shield", isPrepared: true,
            attack: { value: 0, total: 0 }, guardValue: { value: 6, total: 7, mode: "value" } } };
        const items = [sword, shield];
        const data = buildFormulaData({ system: { weaponRefs: { attackItemId: "s1", parryItemId: "h1" } }, items });
        expect(data.weapon.attack.value).toBe(5);
        expect(data["weapon-parry"].guard.value).toBe(7);
        // 選んでいなければ生身
        const flesh = buildFormulaData({ system: { weaponRefs: { attackItemId: "", parryItemId: "" },
            baseAttack: { value: 1, mod: 1 }, baseGuard: { value: 0, mod: 2 } }, items });
        expect(flesh.weapon.attack.value).toBe(2);
        expect(flesh["weapon-parry"].guard.value).toBe(2);
    });
    it("準備しているヴィークルを @vehicle で読む(〈アイアンジャック〉「操縦するヴィークルの防御力」)", () => {
        const car = { type: "vehicle", system: { identificationKey: "car", isPrepared: true, isCarrying: true, majorCategory: "vehicle", minorCategory: "vehicle",
            defence: { S_defence: 4, S_total: 9, P_defence: 4, P_total: 4, I_defence: 2, I_total: 2 } } };
        expect(buildFormulaData({ system: {}, items: [car] }).vehicle.defence).toEqual({ S: 9, P: 4, I: 2 });
        // 準備していなければ防御力は0(式が評価できなくならないように)
        const parked = { ...car, system: { ...car.system, isPrepared: false } };
        expect(buildFormulaData({ system: {}, items: [parked] }).vehicle.defence).toEqual({ S: 0, P: 0, I: 0 });
        // スマグラー「「SF」などヴィークルの値が必要な場合、0とする」
        expect(buildFormulaData({ system: {}, items: [parked] }).vehicle.speedFactor.value).toBe(0);
        expect(buildFormulaData({ system: {}, items: [parked] }).vehicle.attack.value).toBe(0);
    });
    it("準備しているタップのサイクルを @tap.cycle で読む(ブーストコード「攻撃力に＋［準備しているタップのサイクル］」)", () => {
        const tap = (id, cycle, isPrepared = true) => ({ id, type: "tap", system: { identificationKey: id, isPrepared, majorCategory: "tron", minorCategory: "tap",
            cycle: { mode: "value", value: cycle, total: cycle } } });
        expect(buildFormulaData({ system: {}, items: [tap("a", 2), tap("b", 4)] }).tap.cycle).toBe(4);
        // 準備していなければ0
        expect(buildFormulaData({ system: {}, items: [tap("a", 3, false)] }).tap.cycle).toBe(0);
    });
    it("その技能の選ぶ欄で選んだアイテムの値を @chosen.<欄>.* と読む(全弾集中「＋［選択した搭載兵器の攻撃力］」・疾き盾)", () => {
        const gun = { id: "w1", type: "weapon", system: { identificationKey: "", attack: { value: 5, total: 6 } } };
        const coat = { id: "r1", type: "armor", system: { identificationKey: "", defence: { S_total: 4, P_total: 7, I_total: 1 } } };
        const skillOf = (id) => ({ id: "s1", type: "styleSkill", system: { identificationKey: "focus" },
            flags: { "tokyo-nova-axleration": { choices: [{ key: "a", kind: "item", value: [id] }] } } });
        const actor = { system: {}, items: [gun, coat] };
        const d = buildFormulaData(actor, null, skillOf("w1"));
        expect(d.chosen.a.attack.value).toBe(6);
        // 無い値は0(武器の防御力・防具の受け値)
        expect(d.chosen.a.defence.S).toBe(0);
        const e = buildFormulaData(actor, null, skillOf("r1"));
        expect(e.chosen.a.guard.value).toBe(0);
        expect(e.chosen.a.defence.P).toBe(7);
        // 選んでいなければ0
        expect(buildFormulaData(actor, null, skillOf("zz")).chosen.a.attack.value).toBe(0);
    });
    it("選んだアイテム全部の危険値の合計を @chosen.<欄>.appearancePenaltySum と読む(即時換装「選択したアウトフィットの登場判定修正の合計」)", () => {
        const opt = (id, mode, value, total) => ({ id, type: "weapon", system: { identificationKey: "", appearancePenalty: { mode, value, total } } });
        const items = [opt("o1", "value", -2), opt("o2", "value", -1, -3), opt("o3", "none", 0)];
        const skill = { id: "s1", type: "styleSkill", system: { identificationKey: "instant_rearm" },
            flags: { "tokyo-nova-axleration": { choices: [{ key: "a", kind: "item", value: ["o1", "o2", "o3"] }] } } };
        // 効果込みの値(total)があればそれ。「なし」は0
        expect(buildFormulaData({ system: {}, items }, null, skill).chosen.a.appearancePenaltySum).toBe(-5);
        skill.flags["tokyo-nova-axleration"].choices[0].value = [];
        expect(buildFormulaData({ system: {}, items }, null, skill).chosen.a.appearancePenaltySum).toBe(0);
    });
    it("組み合わせた技能の修正の行の @chosen は、その行の技能の選ぶ欄を読む(全弾集中を組み合わせた攻撃のダメージ)", async () => {
        const gun = { id: "w1", type: "weapon", system: { identificationKey: "", attack: { value: 6, total: 6 } } };
        const focus = { id: "s1", name: "全弾集中", type: "styleSkill", system: { identificationKey: "all_rounds_focus" },
            flags: { "tokyo-nova-axleration": { choices: [{ key: "a", kind: "item", value: ["w1"] }] } } };
        const base = { id: "s0", name: "白兵", type: "generalSkill", system: { identificationKey: "melee" } };
        const items = [gun, focus, base];
        items.get = (id) => items.find(i => i.id === id);
        const actor = { system: {}, items };
        const rows = [{ source: "all_rounds_focus", formula: "@chosen.a.attack.value", origin: { kind: "skill", itemId: "s1" } }];
        // Foundry の Roll の代わり(@ の参照を数に置き換えて足す)
        vi.stubGlobal("Roll", class {
            constructor(formula, data) {
                this.isDeterministic = true;
                this.formula = formula.replace(/@([a-z.0-9_-]+)/gi, (_, path) => String(path.split(".").reduce((o, k) => o?.[k], data)));
            }
            async evaluate() { this.total = Number(this.formula); }
        });
        const { total } = await evaluateBonusRows(rows, actor, null, null, null, base);
        vi.unstubAllGlobals();
        expect(total).toBe(6);
    });
    it("アウトフィットを id で @outfitId.<id>.* と読む(シンクロアタック「選択した武器の攻撃力」を、選んだ武器の今の値で)", () => {
        const sword = { id: "w1", type: "weapon", system: { identificationKey: "", attack: { value: 5, total: 7 }, guardValue: { value: 2, total: 3 } } };
        const d = buildFormulaData({ system: {}, items: [sword] });
        expect(d.outfitId.w1.attack.value).toBe(7);
        expect(d.outfitId.w1.guard.value).toBe(3);
    });
});
