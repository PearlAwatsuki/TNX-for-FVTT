import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

// 開閉に関わらない、重い読み込みは作り物にする
vi.mock("../../scripts/app/tnx-hotbar.mjs", () => ({ TnxHotbar: class {} }));
vi.mock("../../scripts/cards/tnx-action-handler.mjs", () => ({ TnxActionHandler: {}, buildNeuroCardChatHTML: vi.fn() }));
vi.mock("../../scripts/flow/tnx-check-flow.mjs", () => ({ TnxCheckFlow: {} }));
vi.mock("../../scripts/flow/damage-flow.mjs", () => ({ isDamageCardPending: vi.fn(), executeDamageCardFromHand: vi.fn() }));
vi.mock("../../scripts/flow/info-gathering.mjs", () => ({ startInfoGatheringCheck: vi.fn() }));
vi.mock("../../scripts/session/session-state.mjs", () => ({ getSessionState: vi.fn(), getActiveActJournal: vi.fn() }));
vi.mock("../../scripts/session/appearance-state.mjs", () => ({ isAppearing: vi.fn() }));
vi.mock("../../scripts/session/vehicle-state.mjs", () => ({ crewVehicle: vi.fn() }));
vi.mock("../../scripts/dictionary/skill-dictionary.mjs", () => ({ loadGeneralSkillNameByKey: vi.fn() }));
vi.mock("../../scripts/chat/reference-links.mjs", () => ({ enrichInfoCardData: vi.fn() }));

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const template = read("templates/hud/hud.hbs");
const registered = read("scripts/core/register-settings.mjs");

describe("画面左下の上の段のパネル(参加者・アクセスカード・神業)の開閉", () => {
    let TnxHud, dom, settings;
    const api = foundry.applications.api;
    beforeAll(async () => {
        foundry.applications.api = { ...api, HandlebarsApplicationMixin: Base => Base, ApplicationV2: class {} };
        ({ TnxHud } = await import("../../scripts/app/tnx-hud.mjs"));
    });
    afterAll(() => { foundry.applications.api = api; vi.unstubAllGlobals(); });
    beforeEach(() => {
        settings = {};
        vi.stubGlobal("game", { settings: { set: (_id, key, value) => { settings[key] = value; } } });
        // どれも開いた状態の HUD
        dom = new JSDOM(template.replace(/\{\{!--[\s\S]*?--\}\}/g, "").replace(/\{\{#if [\w.]*\}\} collapsed\{\{\/if\}\}/gi, "").replace(/\{\{[^}]*\}\}/g, ""));
    });

    it("見出しを押すと、そのパネルだけが開閉し、状態を覚える", () => {
        const press = panel => TnxHud.DEFAULT_OPTIONS.actions.togglePanel({ preventDefault() {} }, dom.window.document.querySelector(`[data-panel="${panel}"]`));
        const folded = () => ["participants", "access", "miracle"].filter(panel => dom.window.document.querySelector(`.${panel}-area`).classList.contains("collapsed"));
        press("miracle");
        expect(folded()).toEqual(["miracle"]);
        press("access"); press("participants"); press("miracle");
        expect(folded()).toEqual(["participants", "access"]);
        expect(settings).toEqual({ hudMiracleCollapsed: false, hudAccessCollapsed: true, hudParticipantsCollapsed: true });
    });

    it("覚える設定が登録されていて、神業は折りたたみが初期状態", () => {
        const defaults = Object.fromEntries([...registered.matchAll(/"(hud(?:Participants|Access|Miracle)Collapsed)",\s*\{ \.\.\._hudUiSetting(, default: true)? \}/g)].map(m => [m[1], !!m[2]]));
        expect(defaults).toEqual({ hudAccessCollapsed: true, hudParticipantsCollapsed: false, hudMiracleCollapsed: true });
        for (const panel of ["participants", "access", "miracle"]) expect(template).toContain(`{{#if collapsed.${panel}}} collapsed{{/if}}`);
    });
});
