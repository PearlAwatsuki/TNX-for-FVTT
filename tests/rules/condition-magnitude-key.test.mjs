import { describe, it, expect } from "vitest";
import "../setup.mjs";

// 与える／受けるBSの強度への加算キー
const { parseEffectTargetKey, checkContextConditionsMet } = await import("../../scripts/data/item/helpers.mjs");
const { replaceConditionMagnitudeFormulas } = await import("../../scripts/rules/grant-replacement.mjs");
const { applyConditionMagnitudeMods, applyConditionGrantContext, conditionAbilityChoices, setConditionAbility } = await import("../../scripts/rules/conditions.mjs");

const SYS = "tokyo-nova-axleration";
const jamming = (magnitude) => ({ name: "電子妨害", statuses: ["interference"],
    flags: { [SYS]: { conditionKind: "interference", conditions: { interference: { magnitude } } } } });
const buff = (name, key, value) => ({ identity: name, name, active: true, changes: [{ key, value: String(value) }] });
const magOf = (data) => data.flags[SYS].conditions.interference.magnitude;

describe("system.condition.dealt / taken.<種別>", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.condition.dealt.interference")).toMatchObject({ scope: "conditionDealt", selector: "interference" });
        expect(parseEffectTargetKey("system.condition.taken.poison")).toMatchObject({ scope: "conditionTaken", selector: "poison" });
        expect(parseEffectTargetKey("system.condition.other.poison")).toBeNull();
    });
    it("与える［BS：電子妨害］の強度が増える", () => {
        const out = applyConditionMagnitudeMods(jamming(2), { dealt: [buff("テクノマンサー", "system.condition.dealt.interference", 1)] });
        expect(magOf(out)).toBe(3);
    });
    it("別の種別のキーは乗らない", () => {
        const out = applyConditionMagnitudeMods(jamming(2), { dealt: [buff("毒", "system.condition.dealt.poison", 1)] });
        expect(magOf(out)).toBe(2);
    });
    it("受ける強度は0未満にならない", () => {
        const out = applyConditionMagnitudeMods(jamming(2), { taken: [buff("コート", "system.condition.taken.interference", -5)] });
        expect(magOf(out)).toBe(0);
    });
    it("与える側と受ける側を合わせる", () => {
        const out = applyConditionMagnitudeMods(jamming(2), {
            dealt: [buff("テクノマンサー", "system.condition.dealt.interference", 2)],
            taken: [buff("コート", "system.condition.taken.interference", -1)] });
        expect(magOf(out)).toBe(3);
    });
    it("元のデータは書き換えない", () => {
        const data = jamming(2);
        applyConditionMagnitudeMods(data, { dealt: [buff("テクノマンサー", "system.condition.dealt.interference", 1)] });
        expect(magOf(data)).toBe(2);
    });
    it("受ける強度のアップグレードは、足した後の強度に効く(PPスキン: 邪毒の強度に－1・最低1)", () => {
        const poison = (magnitude) => ({ name: "邪毒", statuses: ["poison"],
            flags: { [SYS]: { conditionKind: "poison", conditions: { poison: { magnitude } } } } });
        const ppSkin = { identity: "PPスキン", name: "PPスキン", active: true, changes: [
            { key: "system.condition.taken.poison", type: "add", value: "-1" },
            { key: "system.condition.taken.poison", type: "upgrade", value: "1" }] };
        const mag = (data) => data.flags[SYS].conditions.poison.magnitude;
        expect(mag(applyConditionMagnitudeMods(poison(1), { taken: [ppSkin] }))).toBe(1);
        expect(mag(applyConditionMagnitudeMods(poison(3), { taken: [ppSkin] }))).toBe(2);
    });
    it("与える強度のダウングレードも、足した後の強度に効く", () => {
        const cap = { identity: "上限", name: "上限", active: true, changes: [
            { key: "system.condition.dealt.interference", type: "add", value: "3" },
            { key: "system.condition.dealt.interference", type: "downgrade", value: "4" }] };
        expect(magOf(applyConditionMagnitudeMods(jamming(2), { dealt: [cap] }))).toBe(4);
        expect(magOf(applyConditionMagnitudeMods(jamming(5), { dealt: [cap] }))).toBe(4);
    });
    it("数字がまだ決まっていない衰弱(カードで決める)には足さない", () => {
        const weak = { name: "衰弱", statuses: ["weakness"], flags: { [SYS]: { conditionKind: "weakness" } } };
        const out = applyConditionMagnitudeMods(weak, { dealt: [buff("x", "system.condition.dealt.weakness", 1)] });
        expect(out.flags[SYS].conditions?.weakness?.magnitude ?? 0).toBe(0);
    });
});

describe("与えるBSの強度への修正の条件(Lポイズン)", () => {
    const poison = (magnitude) => ({ name: "邪毒", statuses: ["poison"],
        flags: { [SYS]: { conditionKind: "poison", conditions: { poison: { magnitude } } } } });
    const mag = (data) => data.flags[SYS].conditions.poison.magnitude;
    // スタイル技能、あるいは［生身］か生体装備による攻撃で邪毒を与える場合、強度＋1(同じ効果の行なので1回だけ)
    const lPoison = { identity: "Lポイズン", name: "Lポイズン", active: true, changes: [
        { key: "system.condition.dealt.poison[grant.styleSkill==1]", type: "add", value: "1" },
        { key: "system.condition.dealt.poison[weapon.flesh==1]", type: "add", value: "1" }] };
    it("スタイル技能で与えると＋1", () => {
        expect(mag(applyConditionMagnitudeMods(poison(3), { dealt: [lPoison], context: { grantFromStyleSkill: true } }))).toBe(4);
    });
    it("［生身］による攻撃で与えると＋1", () => {
        expect(mag(applyConditionMagnitudeMods(poison(3), { dealt: [lPoison], context: { weaponFlesh: true } }))).toBe(4);
    });
    it("両方に当てはまっても＋1", () => {
        expect(mag(applyConditionMagnitudeMods(poison(3), { dealt: [lPoison], context: { grantFromStyleSkill: true, weaponFlesh: true } }))).toBe(4);
    });
    it("どちらでもなければ足さない", () => {
        expect(mag(applyConditionMagnitudeMods(poison(3), { dealt: [lPoison], context: {} }))).toBe(3);
    });
    it("条件 grant.styleSkill", () => {
        const own = { identity: "x", name: "x", active: true, changes: [] };
        expect(checkContextConditionsMet("system.condition.dealt.poison[grant.styleSkill==1]", own, { grantFromStyleSkill: true })).toBe(true);
        expect(checkContextConditionsMet("system.condition.dealt.poison[grant.styleSkill==1]", own, { grantFromStyleSkill: false })).toBe(false);
    });
});

describe("BSの強度を式で決める(猛毒の金貨)", () => {
    const poisonF = (formula) => ({ name: "邪毒", statuses: ["poison"],
        flags: { [SYS]: { conditionKind: "poison", conditions: { poison: { magnitude: 0, magnitudeFormula: formula } } } } });
    const evaluate = (data) => (f) => { const m = /^@consumed\.(\d+)$/.exec(f); return m ? (data.consumed?.[m[1]] ?? 0) : null; };
    it("式の値を強度にし、式は残さない", () => {
        const out = replaceConditionMagnitudeFormulas(poisonF("@consumed.0"), evaluate({ consumed: { 0: 6 } }));
        expect(out.flags[SYS].conditions.poison.magnitude).toBe(6);
        expect(out.flags[SYS].conditions.poison.magnitudeFormula).toBeUndefined();
    });
    it("式の無いBSはそのまま", () => {
        const data = poisonF("");
        expect(replaceConditionMagnitudeFormulas(data, evaluate({}))).toBe(data);
    });
    it("元のデータは書き換えない", () => {
        const data = poisonF("@consumed.0");
        replaceConditionMagnitudeFormulas(data, evaluate({ consumed: { 0: 6 } }));
        expect(data.flags[SYS].conditions.poison.magnitudeFormula).toBe("@consumed.0");
    });
    it("評価できない式は0", () => {
        const out = replaceConditionMagnitudeFormulas(poisonF("@nothing.here"), evaluate({}));
        expect(out.flags[SYS].conditions.poison.magnitude).toBe(0);
    });
});

describe("付けるときに決まるBSの値", () => {
    const weak = (cond) => ({ name: "衰弱", statuses: ["weakness"], flags: { [SYS]: { conditionKind: "weakness", conditions: { weakness: cond } } } });
    const W = (data) => data.flags[SYS].conditions.weakness;
    it("判定のカードで決める(大音声): スートで制御値、数字で強度", () => {
        const out = applyConditionGrantContext(weak({ cardFrom: "check" }), { result: { suit: "spade", cardValue: 9 } });
        expect(W(out)).toMatchObject({ targetAbility: "reason", magnitude: 9 });
        expect(W(out).cardFrom).toBeUndefined();
    });
    it("判定のカードが分からなければ、そのまま(山札から引く)", () => {
        const data = weak({ cardFrom: "check" });
        expect(W(applyConditionGrantContext(data, { result: null })).targetAbility).toBeUndefined();
    });
    it("治療まで(凶刃): ダメージのカードから付けたら、そのカードを記録する", () => {
        const out = applyConditionGrantContext(weak({ durationNote: "治療まで", magnitude: 3 }), { damageMessageId: "MSG1" });
        expect(out.flags[SYS].untreatedDamage).toBe("MSG1");
        const none = applyConditionGrantContext(weak({ magnitude: 3 }), { damageMessageId: "MSG1" });
        expect(none.flags[SYS].untreatedDamage).toBeUndefined();
        // 持続「与えたダメージを治療するまで」の効果にも記録する(BS でなくても。〈アタッチメント〉)
        const lasting = { name: "x", statuses: [], flags: { [SYS]: { tnxDuration: "damageTreated" } } };
        expect(applyConditionGrantContext(lasting, { damageMessageId: "MSG1" }).flags[SYS].untreatedDamage).toBe("MSG1");
        expect(applyConditionGrantContext(lasting, {}).flags[SYS].untreatedDamage).toBeUndefined();
    });
    it("萎縮・憎悪の対象が決まっていなければ、付けた人にする(触れえざる者「この［BS：萎縮］の対象はあなたとなる」)", () => {
        const bs = (kind, v) => ({ name: "x", statuses: [kind], flags: { [SYS]: { conditions: v ? { [kind]: v } : {} } } });
        for (const kind of ["fear", "hatred"]) {
            const out = applyConditionGrantContext(bs(kind), { granterUuid: "Actor.me" });
            expect(out.flags[SYS].conditions[kind].targetUuid).toBe("Actor.me");
        }
        expect(applyConditionGrantContext(bs("fear", { targetUuid: "Actor.other" }), { granterUuid: "Actor.me" })
            .flags[SYS].conditions.fear.targetUuid).toBe("Actor.other");
        expect(applyConditionGrantContext(bs("fear"), {}).flags[SYS].conditions.fear?.targetUuid).toBeUndefined();
        expect(applyConditionGrantContext(bs("poison"), { granterUuid: "Actor.me" }).flags[SYS].conditions.poison).toBeUndefined();
    });
    it("元のデータは書き換えない", () => {
        const data = weak({ cardFrom: "check" });
        applyConditionGrantContext(data, { result: { suit: "spade", cardValue: 9 } });
        expect(W(data).cardFrom).toBe("check");
    });
    it("制御値を指定するBS(剣気放出・ダーティファイト)と、指定してよい条件", () => {
        expect(conditionAbilityChoices(weak({ abilityChoice: true }))).toEqual([{ kind: "weakness", when: "" }]);
        expect(conditionAbilityChoices(weak({ abilityChoice: true, abilityChoiceWhen: "self.prepared.shikiType.attack|independent>=1" })))
            .toEqual([{ kind: "weakness", when: "self.prepared.shikiType.attack|independent>=1" }]);
        expect(conditionAbilityChoices(weak({ magnitude: 3 }))).toEqual([]);
        expect(conditionAbilityChoices(weak({ abilityChoice: true, targetAbility: "life" }))).toEqual([]);
    });
    it("指定した制御値を入れる", () => {
        const out = setConditionAbility(weak({ abilityChoice: true }), "weakness", "passion");
        expect(W(out)).toMatchObject({ targetAbility: "passion" });
        expect(W(out).abilityChoice).toBeUndefined();
    });
});
