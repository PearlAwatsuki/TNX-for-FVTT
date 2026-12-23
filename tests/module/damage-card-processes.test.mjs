import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../setup.mjs";
import { SYSTEM_ID } from "../../scripts/constants.mjs";

vi.mock("../../scripts/flow/attack-flow.mjs", () => ({ applyAttackPatch: vi.fn(async () => {}) }));
const { finalizeDamageRoll } = await import("../../scripts/flow/damage-flow.mjs");

// 攻撃のカードにある「ダメージを与えたとき」の行は、ダメージのカードへ引き継ぐ。
// 〈急所攻撃〉: 「対象に1点でも肉体ダメージを与えた場合、対象の【AR】に－1する」= 効果ではなく1回だけ行う処理
describe("ダメージのカードへ引き継ぐ行", () => {
    const old = {};
    beforeEach(() => {
        old.chat = globalThis.ChatMessage; old.handlebars = foundry.applications.handlebars;
        foundry.applications.handlebars = { renderTemplate: vi.fn(async () => "damage") };
        globalThis.ChatMessage = { getSpeaker: () => ({}), create: vi.fn(async () => {}) };
    });
    afterEach(() => { globalThis.ChatMessage = old.chat; foundry.applications.handlebars = old.handlebars; });

    const process = { _id: "p", kind: "resource", target: "target", resource: "ar", formula: "-1" };
    const carried = async (hitTargets) => {
        const usageEffects = { targets: hitTargets, sourceActorUuid: "Actor.a", effects: [
            { name: "拘束術", data: { name: "重圧" }, timing: "hit" }, { name: "全弾集中", process: { ...process, _id: "h" }, timing: "hit" },
            { name: "封印", data: { name: "重圧" }, timing: "damage" }, { name: "急所攻撃", process, timing: "damage" }] };
        const actor = { uuid: "Actor.a", isOwner: true, effects: new Map(), items: [], deleteEmbeddedDocuments: vi.fn() };
        await finalizeDamageRoll({ attackMessage: { id: "m", getFlag: (_s, key) => key === "usageEffects" ? usageEffects : null },
            f: {}, attacker: actor, category: "physical", attackPower: 3, damageBonusRows: [], damageTargets: [], hitTargets },
        { manualMod: 0 }, { value: 7 });
        return ChatMessage.create.mock.calls[0][0].flags[SYSTEM_ID].usageEffects.effects.map(e => e.name);
    };

    it("ダメージを与えたときの効果と、1回だけ行う処理", async () => {
        expect(await carried([{ uuid: "Actor.b", name: "相手" }])).toEqual(["封印", "急所攻撃"]);
    });

    it("対象を決めていない攻撃では、命中したときの行もここで拾う", async () => {
        expect(await carried([])).toEqual(["拘束術", "全弾集中", "封印", "急所攻撃"]);
    });
});
