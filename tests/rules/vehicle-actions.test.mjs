import { describe, it, expect } from "vitest";
import { vehicleSwitchableActions, usableInVehicleState, vehicleActionBlockReason, operateSkillKeysOf } from "../../scripts/rules/action-qualifications.mjs";

// ヴィークル準備時で、行う技能が切り替わる行動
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
    it("準備しているときは、そのヴィークルを操れる〈操縦〉だけに絞る(決まっていなければ絞らない)", () => {
        expect(usableInVehicleState(pilot, "move", { prepared: true, operateSkillKeys: ["operate_ground"] })).toBe(true);
        expect(usableInVehicleState(pilot, "move", { prepared: true, operateSkillKeys: ["operate_drone"] })).toBe(false);
        expect(usableInVehicleState(pilot, "move", { prepared: true, operateSkillKeys: ["operate_drone", "operate_ground"] })).toBe(true);
        expect(usableInVehicleState(pilot, "move", { prepared: true, operateSkillKeys: [] })).toBe(true);
    });
    it("効果で、ヴィークルを準備しているときに使う技能を切り替える(グライド「〈操縦〉ではなく〈回避〉でドッジを行なう」)", () => {
        const evasion = general("evasion", { vehicleAction: { dodge: false, dodgeTotal: true } });
        const board = general("operate_ground", { vehicleActions: ["move", "dodge"], vehicleAction: { move: true, moveTotal: true, dodge: true, dodgeTotal: false } });
        const vehicle = { prepared: true, operateSkillKeys: ["operate_ground"] };
        expect(usableInVehicleState(evasion, "dodge", vehicle)).toBe(true);
        expect(usableInVehicleState(board, "dodge", vehicle)).toBe(false);
        expect(usableInVehicleState(board, "move", vehicle)).toBe(true);
        // 準備していないときの使える・使えないは、技能の印だけで決まる
        expect(usableInVehicleState(evasion, "dodge", { prepared: false })).toBe(true);
        expect(usableInVehicleState(board, "dodge", { prepared: false })).toBe(false);
    });
    it("スタイル技能と、切り替わらない行動は絞らない", () => {
        expect(usableInVehicleState(style("s", { moves: true }), "move", { prepared: true })).toBe(true);
        expect(usableInVehicleState(run, "parry", { prepared: true })).toBe(true);
        expect(usableInVehicleState(run, "treatment", { prepared: true })).toBe(true);
    });
});

describe("ヴィークルを操れる〈操縦〉", () => {
    const vehicle = (minorCategory, extra = {}) => ({ system: { majorCategory: "vehicle", minorCategory, operateSkillKey: "", additionalCategories: [], ...extra } });
    it("ヴィークルの小分類で決まる", () => {
        expect(operateSkillKeysOf(vehicle("groundVehicle"))).toEqual(["operate_ground-vehicles"]);
        expect(operateSkillKeysOf(vehicle("aircraft"))).toEqual(["operate_aircraft"]);
        expect(operateSkillKeysOf(vehicle("ship"))).toEqual(["operate_ships"]);
        expect(operateSkillKeysOf(vehicle("walker"))).toEqual(["operate_walker"]);
        expect(operateSkillKeysOf(vehicle("drone"))).toEqual(["operate_drone"]);
    });
    it("ほかの小分類としても扱うヴィークルは、その〈操縦〉でも操れる(鐙「「小分類：ドローン」としても扱う」)", () => {
        expect(operateSkillKeysOf(vehicle("groundVehicle", { additionalCategories: [{ major: "vehicle", minor: "drone" }] })))
            .toEqual(["operate_ground-vehicles", "operate_drone"]);
    });
    it("「対応する操縦」を選んであれば、小分類の代わりにそれを使う", () => {
        expect(operateSkillKeysOf(vehicle("groundVehicle", { operateSkillKey: "operate_walker" }))).toEqual(["operate_walker"]);
    });
    it("小分類から決まらないヴィークルと、ヴィークルが無いときは空", () => {
        expect(operateSkillKeysOf(vehicle(""))).toEqual([]);
        expect(operateSkillKeysOf(null)).toEqual([]);
    });
});

describe("移動・離脱を行えない理由", () => {
    const run = general("athletics", { moves: true, escapes: true });
    const pilot = general("operate_ground", { moves: true, escapes: true, vehicleActions: ["move", "escape"] });
    it("資格を持つ技能が今の状態で使えなければ止める", () => {
        expect(vehicleActionBlockReason("move", [run], { prepared: true })).toBe("ヴィークルを準備しているため、この技能では移動できません。");
        expect(vehicleActionBlockReason("escape", [pilot], { prepared: false })).toBe("準備済みのヴィークルが無いため、この技能では離脱できません。");
        expect(vehicleActionBlockReason("move", [run], { prepared: false })).toBeNull();
        expect(vehicleActionBlockReason("move", [pilot], { prepared: true, operateSkillKeys: ["operate_ground"] })).toBeNull();
        expect(vehicleActionBlockReason("move", [pilot], { prepared: true, operateSkillKeys: ["operate_air"] })).not.toBeNull();
    });
    it("参加した技能のどれかが使えればよい(資格を持つスタイル技能を組み合わせた判定)", () => {
        expect(vehicleActionBlockReason("move", [run, style("s", { moves: true })], { prepared: true })).toBeNull();
    });
    it("資格を持つ技能が一つも無ければ止めない。移動・離脱のほかは見ない", () => {
        expect(vehicleActionBlockReason("move", [general("x")], { prepared: true })).toBeNull();
        expect(vehicleActionBlockReason("check", [run], { prepared: true })).toBeNull();
    });
});
