import { describe, it, expect, vi } from "vitest";
import "../setup.mjs";

// 攻撃の目標値になる対象の制御値への修正(ヴォーパル「対象の制御値に-10(最低0)して判定する」)
const { parseEffectTargetKey, gatherOpposingControlSources } = await import("../../scripts/data/item/helpers.mjs");
const { opposingControlValue } = await import("../../scripts/rules/opposing-mods.mjs");

const weapon = { id: "w1", type: "weapon" };
const vorpal = { identity: "ヴォーパル", name: "ヴォーパル", active: true, stackable: false, bearer: weapon,
    changes: [{ key: "system.opposingControl[weapon.self==1;combined.stealth==1]", value: "-10" }] };

describe("system.opposingControl", () => {
    it("キーの解析", () => {
        expect(parseEffectTargetKey("system.opposingControl")).toMatchObject({ scope: "opposingControl" });
        expect(parseEffectTargetKey("system.opposingControl.x")).toBeNull();
    });
    it("この武器で〈隠密〉を組み合わせた攻撃だけ集める", () => {
        expect(gatherOpposingControlSources([vorpal], Number, { weaponIds: ["w1"], skillKeys: ["stealth"] }).map(s => s.value)).toEqual([-10]);
        expect(gatherOpposingControlSources([vorpal], Number, { weaponIds: ["w1"], skillKeys: [] })).toEqual([]);
        expect(gatherOpposingControlSources([vorpal], Number, { weaponIds: ["w2"], skillKeys: ["stealth"] })).toEqual([]);
    });
    it("制御値に足し、最低0", () => {
        expect(opposingControlValue(14, [{ value: -10 }])).toBe(4);
        expect(opposingControlValue(7, [{ value: -10 }])).toBe(0);
        expect(opposingControlValue(7, [])).toBe(7);
        expect(opposingControlValue(7, undefined)).toBe(7);
    });
    it("再判定で制御値を取り直すときも修正を足す", async () => {
        const { rebuildRecheckedTargets } = await import("../../scripts/flow/attack-flow.mjs");
        vi.stubGlobal("fromUuid", vi.fn().mockResolvedValue({ system: { life: { totalControl: 13 } } }));
        const targets = await rebuildRecheckedTargets([{ uuid: "defender", state: "miss", resolution: null, controlValue: 4 }],
            { achievement: 12, suit: "heart", controlOnly: true, isAttack: true, controlMods: [{ name: "ヴォーパル", value: -10 }] });
        expect(targets[0]).toMatchObject({ state: "hit", controlValue: 3, diff: 9 });
    });
    it("再判定で取り直すときも、攻撃した側の技能の条件(against.*)を読む(ブラックリボルバー)", async () => {
        const { rebuildRecheckedTargets } = await import("../../scripts/flow/attack-flow.mjs");
        const defender = { system: { life: { totalControl: 7 } }, items: [], effects: [{ id: "e", name: "ブラックリボルバー", active: true, flags: {},
            changes: [{ key: "system.controlAgainst.all[against.combined.cybertech==1]", type: "add", value: "2" }] }] };
        vi.stubGlobal("fromUuid", vi.fn().mockResolvedValue(defender));
        const next = { achievement: 12, suit: "heart", controlOnly: true, isAttack: true, usageType: "physicalAttack" };
        const control = async record => (await rebuildRecheckedTargets([{ uuid: "d", state: "miss", resolution: null, controlValue: 7 }], { ...next, record }))[0].controlValue;
        expect(await control({ attackSkillKeys: ["cybertech"] })).toBe(9);
        expect(await control({ attackSkillKeys: ["melee"] })).toBe(7);
    });
});
