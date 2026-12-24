import { describe, it, expect } from "vitest";
import { isOptionByEffect, optionHostCandidates, resolvePreparedOutfits } from "../../scripts/rules/option-hosts.mjs";
import { outfit, slots, partOf, bodyPart, car, cannon, weaponOption, specialAmmo, weaponizer, weaponized } from "../helpers/outfit-hosts.mjs";

const pistol = () => outfit("拳銃", "weapon", { majorCategory: "weapon", minorCategory: "ranged", isRangedWeapon: true, part: bodyPart("one-hand", "片手持ち"), slots: slots(1) });
const blade = () => outfit("刀", "weapon", { majorCategory: "weapon", minorCategory: "melee", isMeleeWeapon: true, part: bodyPart("one-hand", "片手持ち"), slots: slots(1) });
const names = (option, items) => optionHostCandidates(option, [option, ...items]).map(i => i.name);

describe("シートの「装備先」に並べるアウトフィット", () => {
    it("武器オプションには、手に持つ武器と、スロットを持つ搭載兵器が並ぶ。ほかの武器オプションは並ばない", () => {
        expect(names(weaponOption("照準器"), [car(), pistol(), blade(), cannon(), weaponOption("ドラムマガジン")])).toEqual(["拳銃", "刀", "砲"]);
    });
    it("特殊弾には、射撃武器が並ぶ(射撃武器の搭載兵器も)", () => {
        expect(names(specialAmmo("粘着弾"), [car(), pistol(), blade(), cannon()])).toEqual(["拳銃", "砲"]);
    });
    it("兵器化には、搭載兵器に変えたあとも、その武器が並ぶ(選んである装備先が消えない)。もともと搭載兵器のものは並ばない", () => {
        expect(names(weaponizer(), [car(), weaponized(), cannon()])).toEqual(["銃"]);
        expect(names(weaponizer(), [car(), weaponized({ slots: [] })])).toEqual(["銃"]);
    });
    it("搭載兵器に変わった武器には、ヴィークルが並ぶ", () => {
        expect(names(weaponized(), [car(), weaponizer(), pistol()])).toEqual(["車"]);
    });
    it("自分に装備しているものは並ばない(仮想タップのハードウェアを、たがいに装備先にできない)", () => {
        const frame = (id, parentItemId) => outfit(id, "general", { majorCategory: "tron", minorCategory: "tap", part: partOf({ hostMajor: "tron", hostMinor: "tap" }), slots: slots(1), parentItemId });
        const outer = frame("外", "");
        expect(names(outer, [frame("内", "外"), frame("別", "")])).toEqual(["別"]);
    });
});

describe("効果で、ほかのアウトフィットに装備するものへ変わったか", () => {
    it("兵器化した武器はそうで、手に持つ武器と、もともとの搭載兵器はちがう", () => {
        expect([weaponized(), pistol(), cannon()].map(isOptionByEffect)).toEqual([true, false, false]);
    });
});

describe("実効の準備(装備先も準備しているか)", () => {
    const prepared = (...items) => [...resolvePreparedOutfits(items)].filter(([, on]) => on).map(([id]) => id);

    it("搭載兵器に準備した特殊弾は、ヴィークルまで準備しているときだけ", () => {
        expect(prepared(car(), cannon(), specialAmmo("粘着弾", { parentItemId: "砲" }))).toEqual(["車", "砲", "粘着弾"]);
        expect(prepared(car({ isPrepared: false }), cannon(), specialAmmo("粘着弾", { parentItemId: "砲" }))).toEqual([]);
    });
    it("兵器化は、武器をヴィークルに準備し直すまでの間も働く(働かないと、武器が手に持つものに戻ってしまう)", () => {
        expect(prepared(weaponized({ isPrepared: false }), weaponizer())).toEqual(["兵器化"]);
    });
    it("たがいに装備先になっているものは、準備していない扱い(終わらない計算にしない)", () => {
        expect(prepared(cannon({ parentItemId: "砲2" }), outfit("砲2", "weapon", { part: partOf({ hostMajor: "weapon" }), parentItemId: "砲", slots: slots(1) }))).toEqual([]);
    });
});
