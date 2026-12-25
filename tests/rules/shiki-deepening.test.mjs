import { describe, expect, it } from "vitest";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { prepareShiki, shikiPlan, shikiSelectionError, usageDeepeningAllowed } from "../../scripts/rules/shiki-deepening.mjs";
import { computeItemEffectiveValues, effectAutoApplies, parseEffectTargetKey } from "../../scripts/data/item/helpers.mjs";

function setup(count, key, level) {
    const effect = { transfer: true, changes: [{ key: "system.shiki." + key, value: "1" }] };
    const skill = { type: "styleSkill", effects: [effect], system: { level } };
    const actor = { items: [skill], effects: [] };
    const outfits = Array.from({ length: count }, (_, id) => ({
        documentName: "Item", actor, id: "i" + id, type: "vehicle", system: {
            isShiki: true, attack: { value: 5, damageType: "S" },
            defence: { S_defence: 1, P_defence: 2, I_defence: 3 },
        },
    }));
    actor.items.push(...outfits);
    const prepare = () => {
        for (const i of outfits) computeItemEffectiveValues(i.system);
        prepareShiki(actor);
    };
    return { actor, skill, effect, outfits, prepare };
}

describe("式神装備の深化", () => {
    it("1個だけのときは選んだ側だけに加算し、再計算で重ねない", () => {
        const { outfits: [i], prepare, actor } = setup(1, "single", 2);
        prepare();
        prepare();
        expect(i.system.attack).toMatchObject({ total: 7, value: 5 });
        i.system.shikiBonus = "defence";
        prepare();
        expect(i.system.attack.total).toBe(5);
        expect(i.system.defence).toMatchObject({ S_total: 3, P_total: 4, I_total: 5 });
        actor.items.push({ id: "other", system: { isShiki: true } });
        prepare();
        expect(i.system.shikiDeepened).toBe(false);
        expect(i.system.defence.S_total).toBe(1);
    });
    it("派生元と変形先で取得数も選択も共有し、同名の別個体には波及しない", () => {
        const { outfits: [a, b, c], prepare, actor } = setup(3, "limit", 1);
        a.system.shikiSelected = true;
        b.name = c.name = "別形態";
        Object.assign(b.system, { isDerivedData: true, shikiSourceId: a.id });
        prepare();
        expect(b.system.shikiDeepened).toBe(true);
        expect(c.system.shikiDeepened).toBe(false);
        expect(shikiPlan(actor).selected).toEqual([a]);
    });
    it("選択の上限を超えた分は反映しない。全体の一時効果が切れると元に戻る", () => {
        const { actor, outfits: [a, b, c], prepare, skill, effect } = setup(3, "limit", 1);
        expect(shikiSelectionError(a)).toBe("");
        a.system.shikiSelected = b.system.shikiSelected = true;
        expect(shikiSelectionError(c)).toContain("2個");
        c.system.shikiSelected = true;
        prepare();
        expect(c.system.shikiDeepened).toBe(false);
        actor.effects.push({ changes: [{ key: "system.shiki.all", value: true }] });
        prepare();
        expect(c.system.shikiDeepened).toBe(true);
        actor.effects.pop();
        skill.system.level = 0;
        prepare();
        expect(a.system.shikiDeepened).toBe(false);
        skill.system.level = 2;
        effect.disabled = true;
        expect(shikiPlan(actor).limit).toBe(0);
    });
    it("効果、使用時の付与、通常のリロードを区別する", () => {
        const { outfits: [item], prepare } = setup(1, "limit", 1);
        const flags = { deepening: true };
        const e = { parent: item, transfer: true, flags: { [SYSTEM_ID]: flags } };
        expect(effectAutoApplies(e)).toBe(false);
        expect(effectAutoApplies({ ...e, flags: {} })).toBe(true);
        expect(usageDeepeningAllowed(item, { name: "リロード" })).toBe(true);
        expect(usageDeepeningAllowed(item, { deepeningOnly: true })).toBe(false);
        item.system.shikiSelected = true;
        prepare();
        expect(effectAutoApplies(e)).toBe(true);
        e.transfer = false;
        expect(effectAutoApplies(e)).toBe(false);
        item.system.shikiSelected = false;
        flags.grantedFrom = "Item.1.ActiveEffect.2";
        expect(effectAutoApplies(e)).toBe(true);
    });
    it.each(["limit", "single", "all"])("技能のキー %s を識別する", key => {
        expect(parseEffectTargetKey("system.shiki." + key)).toMatchObject({ scope: "shiki", selector: key });
    });
});
