import { afterEach, describe, it, expect, vi } from "vitest";
import { rewriteSkillSystems, SKILL_STORAGE_MIGRATION } from "../../scripts/core/skill-storage-migration.mjs";
import { MIGRATIONS } from "../../scripts/core/migrations.mjs";
import { registerUsageDerivationHooks } from "../../scripts/core/usage-derivation.mjs";
import { registerTroopNameSync } from "../../scripts/core/troop-name.mjs";

// 技能の旧欄「ダメージ軽減」(damageReductionSelf ほか)は読み込みのたびにダメージ修正の欄へ移すが、
// 保存データに残ると、書き換えたダメージ修正の欄を次の読み込みで上書きする。保存データから消す(版12)
afterEach(() => { vi.unstubAllGlobals(); });

const item = (id, type, system) => ({ id, type, toObject: () => ({ _id: id, type, system: structuredClone(system) }) });

describe("rewriteSkillSystems", () => {
    it("ワールドとアクターの技能の system を、移した後の値で丸ごと置き換える(ほかの種類は触らない)", async () => {
        const worldSkill = item("w1", "styleSkill", { damageBonusSelf: "-(3)", level: 1 });
        const worldOutfit = item("w2", "weapon", { attack: 1 });
        const embedded = item("e1", "generalSkill", { damageBonusSelf: "", level: 2 });
        const updateDocuments = vi.fn(async () => {});
        const updateEmbeddedDocuments = vi.fn(async () => {});
        const game = {
            items: { contents: [worldSkill, worldOutfit], documentClass: { updateDocuments } },
            actors: { contents: [{ items: { contents: [embedded, item("e2", "armor", {})] }, updateEmbeddedDocuments },
                { items: { contents: [] }, updateEmbeddedDocuments: vi.fn() }] },
        };
        const count = await rewriteSkillSystems(game);
        expect(count).toBe(2);
        expect(updateDocuments).toHaveBeenCalledWith([{ _id: "w1", system: { damageBonusSelf: "-(3)", level: 1 } }],
            expect.objectContaining({ diff: false, recursive: false, [SKILL_STORAGE_MIGRATION]: true }));
        expect(updateEmbeddedDocuments).toHaveBeenCalledWith("Item", [{ _id: "e1", system: { damageBonusSelf: "", level: 2 } }],
            expect.objectContaining({ diff: false, recursive: false, [SKILL_STORAGE_MIGRATION]: true }));
        expect(game.actors.contents[1].updateEmbeddedDocuments).not.toHaveBeenCalled();
    });
    it("移行の表の末尾(版12)に載る", () => {
        expect(MIGRATIONS.at(-1)).toMatchObject({ version: 12 });
        expect(MIGRATIONS.at(-1).name).toContain("ダメージ軽減");
    });
});

describe("移行の書き込みでは、技能の更新に連動する処理を動かさない", () => {
    const hooksOf = register => {
        const hooks = {};
        vi.stubGlobal("Hooks", { on: (name, fn) => { (hooks[name] ??= []).push(fn); } });
        vi.stubGlobal("game", { user: { id: "gm" } });
        const flatten = (obj, prefix = "") => Object.entries(obj).reduce((out, [k, v]) => (v && typeof v === "object" && !Array.isArray(v)
            ? Object.assign(out, flatten(v, `${prefix}${k}.`)) : Object.assign(out, { [`${prefix}${k}`]: v })), {});
        foundry.utils.flattenObject ??= flatten;
        register();
        return hooks;
    };
    it("用途の導き直しをしない", async () => {
        const hooks = hooksOf(registerUsageDerivationHooks);
        const actor = { isOwner: true, items: [], system: {} };
        Object.defineProperty(actor, "items", { get: vi.fn(() => []) });
        const skill = { type: "styleSkill", actor, system: {} };
        for (const fn of hooks.updateItem) fn(skill, { system: { timing: [] } }, { [SKILL_STORAGE_MIGRATION]: true }, "gm");
        expect(Object.getOwnPropertyDescriptor(actor, "items").get).not.toHaveBeenCalled();
    });
    it("部隊名を同期し直さない", async () => {
        const hooks = hooksOf(registerTroopNameSync);
        const troop = { type: "troop", name: "x", items: { find: vi.fn(() => null) }, system: {}, update: vi.fn() };
        const skill = { type: "styleSkill", parent: troop, actor: troop, name: "x", system: {} };
        for (const fn of hooks.updateItem) fn(skill, { name: "x", system: { special: { works: "" } } }, { [SKILL_STORAGE_MIGRATION]: true }, "gm");
        expect(troop.items.find).not.toHaveBeenCalled();
    });
});
