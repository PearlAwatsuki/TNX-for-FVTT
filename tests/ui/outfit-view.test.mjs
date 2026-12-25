/**
 * @fileoverview アウトフィットの閲覧表示(説明タブ・辞典ブラウザ・ツールチップのサマリ行)のテスト。
 *
 * 括弧内の値(「攻：S+2（6）」「隠：12（16）」など)は、ルールブックと同じ書き方で元の値に添える。
 * 切り替わっているあいだは、切り替わった値だけを出す。
 */
import { describe, expect, it } from "vitest";
import { buildOutfitSummaryRows } from "../../scripts/ui/outfit-view.mjs";

const mv = (value, over = {}) => ({ mode: "value", value, ...over });
const none = { mode: "none", value: 0 };
const weapon = (over = {}) => ({
    buy: mv(12), preserveExp: mv(4), hide: mv(10), appearancePenalty: mv(-1), hack: mv(13),
    attack: { damageType: "S", value: 2 }, guardValue: mv(1), range: { min: "close", max: "none" },
    slots: [], part: [], ...over,
});
const vehicle = (over = {}) => ({
    buy: mv(16), preserveExp: mv(9), hide: none, appearancePenalty: mv(-1), hack: mv(14),
    attack: { damageType: "I", value: 3 }, speedFactor: mv(2), controlMod: mv(-2), passenger: mv(4),
    slots: [], part: [], ...over,
});
const tap = (over = {}) => ({
    buy: mv(15), preserveExp: mv(5), hide: none, appearancePenalty: none, hack: mv(16),
    cycle: mv(2), combatSpeedMod: mv(0), slots: [], part: [], ...over,
});
/** 略号の行の値 */
const row = (system, label, type = "weapon") => buildOutfitSummaryRows(system, type).find(r => r.label === label)?.value;
const br = (param, value, over = {}) => ({ brackets: [{ param, value, ...over }] });

describe("サマリ行の射程", () => {
    it("効果で段階の変わった射程を出す(一覧と同じ)", () => {
        expect(row(weapon(), "射")).toBe("至近");
        expect(row(weapon({ range: { min: "short", max: "none", stepTotal: 1 } }), "射")).toBe("中");
    });
});

describe("括弧内の値", () => {
    it("攻撃力・受け値に添える(雷牙「攻：S+2（6）」・雷壁「受：0（10）」)", () => {
        expect(row(weapon(br("attack", 6)), "攻")).toBe("S+2（6）");
        expect(row(weapon({ guardValue: mv(0), ...br("guard", 10) }), "受")).toBe("0（10）");
    });
    it("隠匿値と危険値は、それぞれの値に添える(豪気「12（16）」・プルートー「-1（0）」)", () => {
        expect(row(weapon({ hide: mv(12), ...br("hide", 16) }), "隠")).toBe("12（16）／-1");
        expect(row(weapon({ hide: none, ...br("hide", 7) }), "隠")).toBe("-（7）／-1");
        expect(row(weapon(br("appearancePenalty", 0)), "隠")).toBe("10／-1（0）");
    });
    it("常備化経験点(真銘装備「／50（40）」)・射程(為朝「近～中（遠）」)", () => {
        expect(row(weapon({ preserveExp: mv(50), ...br("preserveExp", 40) }), "購")).toBe("12／50（40）");
        expect(row(weapon({ range: { min: "short", max: "middle" }, ...br("range", 0, { rangeMin: "short", rangeMax: "long" }) }), "射")).toBe("近～中（遠）");
    });
    it("ヴィークルの SF・制御値修正・乗員、タップのサイクル・CS修正", () => {
        expect(row(vehicle(br("speedFactor", 3)), "SF", "vehicle")).toBe("2（3）");
        expect(row(vehicle(br("controlMod", 0)), "制", "vehicle")).toBe("-2（0）");
        expect(row(vehicle(br("passenger", 8)), "乗員", "vehicle")).toBe("4（8）");
        expect(row(tap(br("cycle", 4)), "サ", "tap")).toBe("2（4）");
        expect(row(tap(br("combatSpeedMod", 1)), "CS", "tap")).toBe("0（+1）");
        expect(row(tap(br("combatSpeedMod", -10)), "CS", "tap")).toBe("0（-10）");
    });
    it("切り替わっているあいだは、切り替わった値だけを出す", () => {
        const on = { bracketOn: { attack: true } };
        expect(row(weapon({ attack: { damageType: "S", value: 2, total: 6 }, ...br("attack", 6), ...on }), "攻")).toBe("S+6");
    });
    it("オプションの修正値には、括弧の中にも符号を付ける", () => {
        expect(row(weapon({ isOption: true, guardValue: mv(1), ...br("guard", 3) }), "受")).toBe("+1（+3）");
    });
});

describe("付属するアウトフィットのあるアウトフィットのスロット", () => {
    const slots = value => [{ kind: "normal", count: { mode: "value", value } }];
    const residence = (over = {}) => ({ buy: mv(8), preserveExp: mv(2), hide: none, appearanceTarget: 8, cyberSecurityMode: "value", cyberSecurity: 10,
        analogSecurityMode: "value", analogSecurity: 10, slots: slots(2), part: [], ...over });
    it("全体と、付属するものが使った残りを出す(カフェバー「ス：2（1）」)", () => {
        expect(row(residence({ attachedOutfits: [{ uuid: "a", name: "バーカウンター", slots: 1 }] }), "ス", "residence")).toBe("2（1）");
        expect(row(residence(), "ス", "residence")).toBe("2");
        expect(buildOutfitSummaryRows(residence({ attachedOutfits: [{ slots: 1 }] }), "residence", { areaMods: { slotMod: 1 } }).find(r => r.label === "ス").value).toBe("3（2）");
    });
    it("付属するものがスロットを使わなければ、全体だけ(ネプチューンのヴァジュラ)", () => {
        expect(row(vehicle({ slots: slots(10), attachedOutfits: [{ uuid: "v", name: "ヴァジュラ", slots: 0 }] }), "ス", "vehicle")).toBe("10");
    });
});
