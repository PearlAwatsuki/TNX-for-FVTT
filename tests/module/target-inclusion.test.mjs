/**
 * 判定・宣言の対象一覧のチェックボックス(2026-12-12 計画 タスク8)。
 * 効果とダメージは、どちらもチェックの付いた対象から決まる。
 * - 宣言と、対決でない判定では、全対象が命中したのと同じ状態(全対象が付く)。
 * - 対決判定では、失敗した対象(miss)が外れ、成功・リアクション待ちは付く。
 * - 手で付け直した・外した値(included)が優先する。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { targetIncludedOf } from "../../scripts/rules/target-inclusion.mjs";

let Attack, Damage, Effects, Socket;
beforeAll(async () => {
    foundry.utils.deepClone = structuredClone;
    foundry.utils.escapeHTML = s => String(s);
    foundry.applications.api.ApplicationV2 = class {};
    foundry.applications.api.HandlebarsApplicationMixin = Base => Base;
    Attack = await import("../../scripts/flow/attack-flow.mjs");
    Damage = await import("../../scripts/flow/damage-flow.mjs");
    Effects = await import("../../scripts/flow/usage-effects.mjs");
    ({ TnxSocketHandler: Socket } = await import("../../scripts/core/tnx-socket-handler.mjs"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("targetIncludedOf", () => {
    it("対決でない判定・宣言は、全対象が付く", () => {
        for (const state of ["hit", "miss", "pending", undefined]) expect(targetIncludedOf({ state }, { opposed: false })).toBe(true);
    });
    it("対決判定で失敗した対象は外れ、成功・リアクション待ちは付く", () => {
        expect(targetIncludedOf({ state: "miss" }, { opposed: true })).toBe(false);
        expect(targetIncludedOf({ state: "hit" }, { opposed: true })).toBe(true);
        expect(targetIncludedOf({ state: "pending" }, { opposed: true })).toBe(true);
    });
    it("手で付けた失敗の対象は付き、手で外した成功の対象は外れる", () => {
        expect(targetIncludedOf({ state: "miss", included: true }, { opposed: true })).toBe(true);
        expect(targetIncludedOf({ state: "hit", included: false }, { opposed: true })).toBe(false);
        expect(targetIncludedOf({ included: false }, { opposed: false })).toBe(false);
    });
});

const target = (uuid, state, extra = {}) => ({ uuid, name: uuid, state, resolution: "dodge", reactionAchievement: 5, ...extra });
function table() {
    vi.stubGlobal("game", { user: { id: "pl", isGM: false }, users: { activeGM: null }, actors: new Map(), messages: new Map() });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn(), info: vi.fn() } });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("fromUuid", async () => null);
    vi.stubGlobal("fromUuidSync", () => null);
    return vi.spyOn(Socket, "applyMessagePatch").mockResolvedValue(true);
}

describe("攻撃・対決判定のカードの対象の行", () => {
    const render = f => {
        const d = new JSDOM('<div class="tnx-card"><div class="tnx-attack-status"></div></div>');
        vi.stubGlobal("document", d.window.document);
        Attack.renderAttackCard({ id: "atk", content: "", getFlag: (_s, key) => (key === "attackCheck" ? f : undefined) }, document.body);
        return d;
    };
    const boxes = () => [...document.querySelectorAll(".tnx-attack-target input[type=checkbox]")];

    it("各行にチェックボックスを置き、失敗した対象だけ外れている。カバーされた対象の行には置かない", () => {
        table();
        const d = render({ state: "active", achievement: 12, confrontation: [{ value: "dodge" }],
            targets: [target("A", "hit"), target("B", "miss"), target("C", "hit", { coveredBy: { uuid: "D", name: "D" } })] });
        try {
            expect(boxes().map(b => [b.dataset.index, b.checked])).toEqual([["0", true], ["1", false]]);
        } finally { d.window.close(); }
    });

    it("付け直すと included に保存する(行のクリック=リアクションの入口には流さない)", async () => {
        const patch = table();
        const f = { state: "active", achievement: 12, confrontation: [{ value: "dodge" }], targets: [target("A", "hit"), target("B", "miss")] };
        const d = render(f);
        try {
            const box = boxes()[1];
            box.checked = true;
            box.dispatchEvent(new d.window.Event("change", { bubbles: true }));
            await vi.waitFor(() => expect(patch).toHaveBeenCalled());
        } finally { d.window.close(); }
        const data = patch.mock.calls[0][1];
        const targets = data[`flags.${SYSTEM_ID}.attackCheck.targets`] ?? data.targets;
        expect(targets.map(t => t.included)).toEqual([undefined, true]);
    });

    it("ダメージカードを出した後は変えられない", () => {
        table();
        const d = render({ state: "active", achievement: 12, damageRolled: true, confrontation: [{ value: "dodge" }],
            targets: [target("A", "hit"), target("B", "miss")] });
        try {
            expect(boxes().every(b => b.disabled)).toBe(true);
        } finally { d.window.close(); }
    });
});

describe("効果の付与先とダメージカードに載る対象", () => {
    const f = { state: "active", category: "physical", confrontation: [{ value: "dodge" }], attackerUuid: null,
        targets: [target("A", "hit", { included: false }), target("B", "miss", { included: true }), target("C", "hit")] };

    it("効果の付与先はチェックの付いた対象(カバーはカバーした側へ)", () => {
        const withCover = [...f.targets, target("E", "hit", { coveredBy: { uuid: "F", name: "F" } })];
        expect(Effects.includedEffectTargetRefs(withCover, { opposed: true }).map(r => r.uuid)).toEqual(["B", "C", "F"]);
    });

    it("ダメージカードに載る対象も、チェックの付いた対象", async () => {
        table();
        const renderTemplate = vi.fn(async () => "");
        foundry.applications.handlebars = { renderTemplate };
        foundry.applications.api.DialogV2 = { wait: vi.fn(async () => false) };
        await Damage.openDamageRollDialog({ id: "atk", content: "", getFlag: (_s, key) => (key === "attackCheck" ? f : undefined) });
        expect(renderTemplate.mock.calls[0][1].targetName).toBe("「B」・「C」");
    });

    it("付いた対象が0体なら、対象なしのカードにする", async () => {
        table();
        const renderTemplate = vi.fn(async () => "");
        foundry.applications.handlebars = { renderTemplate };
        foundry.applications.api.DialogV2 = { wait: vi.fn(async () => false) };
        const none = { ...f, targets: f.targets.map(t => ({ ...t, included: false })) };
        await Damage.openDamageRollDialog({ id: "atk", content: "", getFlag: (_s, key) => (key === "attackCheck" ? none : undefined) });
        expect(renderTemplate.mock.calls[0][1].targetName).toBe("（対象なし）");
    });
});
