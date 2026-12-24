import { describe, it, expect } from "vitest";
import { planEffectKeyMigration } from "../../scripts/core/ae-key-migration.mjs";
import { SYSTEM_ID } from "../../scripts/constants.mjs";

describe("AEキー移行の事前計画", () => {
    it("配列番号のスロット容量を実際の種別から移す", () => {
        const bearer = { type: "weapon", system: { slots: [{ kind: "software" }, { kind: "normal" }] } };
        const plan = planEffectKeyMigration({ _id: "e", changes: [{ key: "system.slots.0.count.total[hack>=3]", value: "2" }] }, { bearer });
        expect(plan.issues).toEqual([]);
        expect(plan.data.changes[0].key).toBe("system.slot.software.capacity[hack>=3]");
        expect(planEffectKeyMigration(plan.data, { bearer }).changed).toBe(false);
    });
    it("準備先指定の配列スロットは保持元でなく準備先の種別を読む", () => {
        const bearer = { type: "weapon", system: { parentItemId: "host", slots: [{ kind: "normal" }] } };
        const host = { id: "host", type: "tap", system: { slots: [{ kind: "hardware" }] } };
        const source = { _id: "e", flags: { [SYSTEM_ID]: { applyToParent: true } }, changes: [{ key: "system.slots.0.count.value", value: "1" }] };
        expect(planEffectKeyMigration(source, { bearer, items: [host] }).data.changes[0].key).toBe("system.slot.hardware.capacity");
        expect(planEffectKeyMigration(source, { bearer }).issues).toHaveLength(1);
    });
    it("複数対象になり得る分類指定は単一付与へ変換せず、そのまま残す(今の形=分類の合う品への転送なので未解決にしない)", () => {
        const source = { _id: "e", changes: [{ key: "system.category.weapon.attack", value: "1" }] };
        const plan = planEffectKeyMigration(source);
        expect(plan.issues).toEqual([]);
        expect(plan.data).toEqual(source);
        expect(plan.changed).toBe(false);
    });
    it("選択項目・IDで相手を指すキーは今の書き方なので、変えずに残し、未解決にもしない(ルストシューター・〈未来に約束〉)", () => {
        const skill = { id: "s", type: "styleSkill", system: { identificationKey: "promise_to_future" } };
        const weapon = { id: "w", type: "weapon", system: { identificationKey: "rust_shooter" } };
        const plan = (key, bearer) => planEffectKeyMigration({ _id: "a", transfer: false, system: { changes: [{ key, type: "add", value: "1" }] } }, { items: [bearer], bearer });
        for (const [key, bearer] of [["system.abilities.{choice.t}.value", skill], ["system.abilities.{choice.t}.control[cut.active==1]", skill],
            ["item.#{choice.t}.system.defence.S", weapon], ["item.#Abc123.system.attack.value", weapon], ["item.#Abc123.system.attack.value", skill]]) {
            const result = plan(key, bearer);
            expect(result.issues, key).toEqual([]);
            expect(result.data.system.changes[0].key).toBe(key);
        }
    });
    it("アウトフィットの【CSカレント】のキーはアイテム自身の欄でないので、付与AEへ変換しない", () => {
        const bearer = { type: "general", system: {} };
        const source = { _id: "e", transfer: false, changes: [{ key: "system.combatSpeed.current", type: "override", value: "-1" }] };
        const plan = planEffectKeyMigration(source, { bearer });
        expect(plan.issues).toEqual([]);
        expect(plan.data.type).toBeUndefined();
        expect(plan.changed).toBe(false);
    });
    it("技能の【CSカレント】のキーは技能自身の欄でないので、技能の識別キーのキーへ変えない", () => {
        const bearer = { type: "styleSkill", system: { identificationKey: "overrev" } };
        const source = { _id: "e", transfer: false, changes: [{ key: "system.combatSpeed.current", type: "add", value: "@card" }] };
        const plan = planEffectKeyMigration(source, { bearer });
        expect(plan.issues).toEqual([]);
        expect(plan.data.changes.map(c => c.key)).toEqual(["system.combatSpeed.current"]);
        expect(plan.changed).toBe(false);
    });
    it("自動適用(transfer: true)の品自身の欄の効果は、通常の効果のまま残す(自身に付ける付与AEは自動適用では効かない)", () => {
        const bearer = { type: "weapon", system: {} };
        const source = { _id: "e", type: "base", transfer: true, changes: [{ key: "system.attack.value", type: "add", value: "@skill.melee.level" }] };
        const plan = planEffectKeyMigration(source, { bearer });
        expect(plan.issues).toEqual([]);
        expect(plan.data.type).toBe("base");
        expect(plan.changed).toBe(false);
    });
    it("技能の自己実効レベルも正準キーへ変換する", () => {
        const bearer = { type: "generalSkill", system: { identificationKey: "melee" } };
        const plan = planEffectKeyMigration({ _id: "e", changes: [{ key: "system.levelTotal[hack>=3]", value: "2" }] }, { bearer });
        expect(plan.issues).toEqual([]);
        expect(plan.data.changes[0].key).toBe("system.skill.melee.level[hack>=3]");
        expect(planEffectKeyMigration(plan.data, { bearer }).changed).toBe(false);
    });
    it("通常スロットの旧normal表記を条件を保って除く", () => {
        const plan = planEffectKeyMigration({ _id: "e", changes: [{ key: "system.slot.normal.capacity[hack>=3]", value: "2" }] },
            { bearer: { type: "weapon", system: {} } });
        expect(plan.data.changes[0].key).toBe("system.slot.capacity[hack>=3]");
        expect(plan.data.type).toBe("enchantment");
        expect(planEffectKeyMigration(plan.data, { bearer: { type: "weapon", system: {} } }).changed).toBe(false);
    });
    it("V14のchangesとID・優先度・持続を保持し、準備先指定を付与AEへ変換", () => {
        const source = { _id: "e", transfer: false, system: { changes: [{ key: "system.guardValue", type: "add", value: "3", priority: 7 }] }, flags: { [SYSTEM_ID]: { applyToParent: true, stackable: true, tnxDuration: "act" } } };
        const before = structuredClone(source);
        const plan = planEffectKeyMigration(source);
        expect(source).toEqual(before);
        expect(plan.data).toMatchObject({ _id: "e", type: "enchantment", transfer: false, system: { changes: [{ key: "system.guard.value", type: "add", value: "3", priority: 7 }] }, flags: { [SYSTEM_ID]: { applyToParent: true, applyToSelf: false, effectId: "e", stackable: true, tnxDuration: "act" } } });
        expect(planEffectKeyMigration(plan.data).changed).toBe(false);
    });
    it("技能の旧キーを通常AEの技能キーへ変える", () => {
        const plan = planEffectKeyMigration({ _id: "e", changes: [{ key: "item.melee.system.levelTotal", value: "2" }] }, { items: [{ type: "generalSkill", system: { identificationKey: "melee" } }] });
        expect(plan.data.changes[0].key).toBe("system.skill.melee.level");
        expect(plan.data.type).toBeUndefined();
        expect(plan.destination).toBeNull();
    });
    it("アウトフィット指定は配置変更として返し、元IDを保持", () => {
        const plan = planEffectKeyMigration({ _id: "e", changes: [{ key: "item.sword.system.attack.value", value: "2" }] }, { items: [{ type: "weapon", uuid: "Actor.a.Item.w", system: { identificationKey: "sword" } }] });
        expect(plan.destination).toBe("Actor.a.Item.w");
        expect(plan.data).toMatchObject({ _id: "e", type: "enchantment", changes: [{ key: "system.attack.value" }], flags: { [SYSTEM_ID]: { effectId: "e", applyToSelf: true, applyToParent: false } } });
    });
    it.each([{ items: [] }, { items: [{ type: "weapon", system: { identificationKey: "missing" } }, { type: "weapon", system: { identificationKey: "missing" } }] }])("参照先不明・複数候補なら原文全体を保持", ({ items }) => {
        const source = { _id: "e", changes: [{ key: "check.all", value: "1" }, { key: "item.missing.system.attack", value: "2" }] };
        const plan = planEffectKeyMigration(source, { items });
        expect(plan.issues.length).toBeGreaterThan(0);
        expect(plan.data).toEqual(source);
        expect(plan.changed).toBe(false);
    });
    it("技能が持つ付与の効果は、付ける相手の武器の欄なので、技能自身の欄へ変えない(〈リフォージ〉)", () => {
        const bearer = { type: "styleSkill", system: { identificationKey: "reforge" } };
        const source = { _id: "e", type: "enchantment", transfer: false, flags: { [SYSTEM_ID]: { grantTarget: "target" } }, system: { changes: [{ key: "system.attack.value", type: "add", value: "@skill.reforge.level + 2" }, { key: "system.defence.S", type: "add", value: "1" }] } };
        const plan = planEffectKeyMigration(source, { bearer });
        expect(plan.issues).toEqual([]);
        expect(plan.data.system.changes.map(c => c.key)).toEqual(["system.attack.value", "system.defence.S"]);
    });
    it("ステータスを持つ付与AE候補は削除せず報告", () => {
        const source = { _id: "e", statuses: ["poison"], flags: { [SYSTEM_ID]: { applyToParent: true } } };
        expect(planEffectKeyMigration(source)).toMatchObject({ changed: false, data: source });
    });
});
