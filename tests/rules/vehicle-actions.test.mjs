import { describe, it, expect } from "vitest";
import { vehicleSwitchableActions, usableInVehicleState, vehicleActionBlockReason } from "../../scripts/rules/action-qualifications.mjs";

// ヴィークル準備時で、行う技能が切り替わる行動(2026-12-12 ユーザー指示)
const general = (id, system = {}) => ({ id, type: "generalSkill", system: { identificationKey: id, ...system } });
const style = (id, system = {}) => ({ id, type: "styleSkill", system: { identificationKey: id, ...system } });

describe("ヴィークル準備時の印を付けられる行動", () => {
    it("移動・離脱は資格、ドッジ・移動妨害・離脱妨害はリアクションの資格があるものだけ", () => {
        expect(vehicleSwitchableActions({ moves: true, escapes: false, reacts: true,
            actionQualifications: ["dodge", "parry", "escapeBlockReaction"] })).toEqual(["move", "dodge", "escapeBlockReaction"]);
        expect(vehicleSwitchableActions({ reacts: false, actionQualifications: ["dodge"] })).toEqual([]);
        expect(vehicleSwitchableActions({})).toEqual([]);
    });
});

describe("今のヴィークルの状態で使えるか", () => {
    const run = general("athletics", { moves: true });
    const pilot = general("operate_ground", { moves: true, vehicleActions: ["move"] });
    it("印の無い一般技能は準備していないときだけ、印のある一般技能は準備しているときだけ", () => {
        expect(usableInVehicleState(run, "move", { prepared: false })).toBe(true);
        expect(usableInVehicleState(run, "move", { prepared: true })).toBe(false);
        expect(usableInVehicleState(pilot, "move", { prepared: false })).toBe(false);
        expect(usableInVehicleState(pilot, "move", { prepared: true })).toBe(true);
    });
    it("準備しているときは、ヴィークルの操縦技能の識別キーで絞る(キーが無ければ絞らない)", () => {
        expect(usableInVehicleState(pilot, "move", { prepared: true, operateSkillKey: "operate_ground" })).toBe(true);
        expect(usableInVehicleState(pilot, "move", { prepared: true, operateSkillKey: "operate_drone" })).toBe(false);
        expect(usableInVehicleState(pilot, "move", { prepared: true, operateSkillKey: "" })).toBe(true);
    });
    it("スタイル技能と、切り替わらない行動は絞らない", () => {
        expect(usableInVehicleState(style("s", { moves: true }), "move", { prepared: true })).toBe(true);
        expect(usableInVehicleState(run, "parry", { prepared: true })).toBe(true);
        expect(usableInVehicleState(run, "treatment", { prepared: true })).toBe(true);
    });
});

describe("移動・離脱を行えない理由", () => {
    const run = general("athletics", { moves: true, escapes: true });
    const pilot = general("operate_ground", { moves: true, escapes: true, vehicleActions: ["move", "escape"] });
    it("資格を持つ技能が今の状態で使えなければ止める", () => {
        expect(vehicleActionBlockReason("move", [run], { prepared: true })).toBe("ヴィークルを準備しているため、この技能では移動できません。");
        expect(vehicleActionBlockReason("escape", [pilot], { prepared: false })).toBe("準備済みのヴィークルが無いため、この技能では離脱できません。");
        expect(vehicleActionBlockReason("move", [run], { prepared: false })).toBeNull();
        expect(vehicleActionBlockReason("move", [pilot], { prepared: true, operateSkillKey: "operate_ground" })).toBeNull();
        expect(vehicleActionBlockReason("move", [pilot], { prepared: true, operateSkillKey: "operate_air" })).not.toBeNull();
    });
    it("参加した技能のどれかが使えればよい(資格を持つスタイル技能を組み合わせた判定)", () => {
        expect(vehicleActionBlockReason("move", [run, style("s", { moves: true })], { prepared: true })).toBeNull();
    });
    it("資格を持つ技能が一つも無ければ止めない。移動・離脱のほかは見ない", () => {
        expect(vehicleActionBlockReason("move", [general("x")], { prepared: true })).toBeNull();
        expect(vehicleActionBlockReason("check", [run], { prepared: true })).toBeNull();
    });
});
