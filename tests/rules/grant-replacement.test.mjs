import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyGrantReplacement, GRANT_REPLACEMENTS } from "../../scripts/rules/grant-replacement.mjs";
import { grantCheckResult } from "../../scripts/flow/usage-effects.mjs";

const SCOPE = "tokyo-nova-axleration";

// Foundry 境界(Roll)だけを代替。参照の解決と加算だけを行う
beforeEach(() => vi.stubGlobal("Roll", class {
    constructor(formula, data) {
        this.isDeterministic = !/\d+d\d+/i.test(formula);
        this.formula = formula.replace(/@([a-z.0-9_-]+)/gi, (_, path) => {
            const value = path.split(".").reduce((obj, key) => obj?.[key], data);
            if (typeof value !== "number") throw new Error(`Missing numeric reference: ${path}`);
            return String(value);
        });
    }
    evaluateSync() {
        this.total = this.formula.split("+").reduce((sum, value) => sum + Number(value.trim()), 0);
    }
}));
afterEach(() => vi.unstubAllGlobals());

function actorWith(reason, items = []) {
    const actor = { documentName: "Actor", system: { reason: { total: reason } }, items };
    actor.getRollData = () => actor.system;
    return actor;
}
function skill(key, level, actor = null) {
    const item = { documentName: "Item", id: key, system: { identificationKey: key, level, levelTotal: level }, actor };
    item.getRollData = () => item.system;
    return item;
}
function effect(mode, changes) {
    return { name: "加護", changes, flags: { [SCOPE]: { grantReplacement: mode, grantedFrom: "Item.src.ActiveEffect.e" } } };
}

describe("applyGrantReplacement()（付与時の値の置き換え・D&D 5e 6.0 の Replacement に倣う）", () => {
    it("選択肢は なし／使用者／対象", () => {
        expect(Object.values(GRANT_REPLACEMENTS)).toEqual(["なし", "使用者", "対象"]);
    });

    it("重ねたときの上限の式も、使用者の値で数字にする(破砕剣の［レベル］回)", () => {
        const data = effect("source", [{ key: "check.all", value: "-2" }]);
        data.flags[SCOPE].stackMax = "@system.reason.total + @system.reason.total";
        const out = applyGrantReplacement(data, { sourceActor: actorWith(3), targetActor: actorWith(1) });
        expect(out.flags[SCOPE].stackMax).toBe("6");
    });

    it("なし: 式のまま付与する(受け取った側で評価し続ける)", () => {
        const data = effect("", [{ key: "check.all", value: "@system.reason.total" }]);
        expect(applyGrantReplacement(data, { sourceActor: actorWith(4), targetActor: actorWith(1) })).toBe(data);
    });

    it("使用者: 付与する時点の使用者の値で数値にし、置き換えの設定は残さない", () => {
        const data = effect("source", [{ key: "check.all", value: "@system.reason.total" }]);
        const out = applyGrantReplacement(data, { sourceActor: actorWith(4), targetActor: actorWith(1) });
        expect(out.changes[0].value).toBe("4");
        expect(out.flags[SCOPE].grantReplacement).toBeUndefined();
        expect(data.changes[0].value).toBe("@system.reason.total"); // 元のデータは書き換えない
    });

    it("対象: 付与する時点の受け取る側の値で数値にする", () => {
        const data = effect("target", [{ key: "check.all", value: "@system.reason.total" }]);
        const out = applyGrantReplacement(data, { sourceActor: actorWith(4), targetActor: actorWith(1) });
        expect(out.changes[0].value).toBe("1");
    });

    it("付与したカードの判定結果(@achievement)はどちらの置き換えでもその時点の値になる", () => {
        for (const mode of ["source", "target"]) {
            const data = effect(mode, [{ key: "damage.taken", value: "@achievement" }]);
            const out = applyGrantReplacement(data, { sourceActor: actorWith(4), targetActor: actorWith(1),
                result: { achievement: 17, diff: 3, cardValue: 9 } });
            expect(out.changes[0].value).toBe("17");
        }
    });

    it("使用者: @item.self は効果の供給元アイテム、使用者が渡されなければその所持者", () => {
        const owner = actorWith(6);
        const source = skill("kago", 3, owner);
        vi.stubGlobal("fromUuidSync", uuid => (uuid === "Item.src.ActiveEffect.e" ? { parent: source } : null));
        const data = effect("source", [
            { key: "check.all", value: "@item.self.system.level" },
            { key: "check.dodge", value: "@system.reason.total" },
        ]);
        const out = applyGrantReplacement(data, { targetActor: actorWith(1) });
        expect(out.changes.map(c => c.value)).toEqual(["3", "6"]);
    });

    it("数値・式でない値(ダメージ種別などの文字列)はそのまま", () => {
        const data = effect("source", [
            { key: "check.all", value: "2" },
            { key: "system.attack.damageType", value: "S" },
        ]);
        const out = applyGrantReplacement(data, { sourceActor: actorWith(4) });
        expect(out.changes.map(c => c.value)).toEqual(["2", "S"]);
    });

    it("評価できない式は 0 にする(受け取った側で評価できない式と同じ扱い)", () => {
        const data = effect("source", [{ key: "check.all", value: "@system.nothing" }]);
        expect(applyGrantReplacement(data, { sourceActor: actorWith(4) }).changes[0].value).toBe("0");
    });
});

describe("grantCheckResult()（付与したカードの判定結果を付与先ごとに読む）", () => {
    const message = flags => ({ getFlag: (_scope, key) => flags[key] });

    it("判定結果のカードは結果をそのまま使う", () => {
        expect(grantCheckResult(message({ checkResult: { result: { achievement: 15, diff: 2, cardValue: 8, suit: "heart" } } }), "A"))
            .toEqual({ achievement: 15, diff: 2, cardValue: 8, consumed: {}, suit: "heart" });
    });

    it("攻撃のカードは付与先の行の差分値を使い、カバーした側はカバーされた行の差分値を使う", () => {
        const m = message({ attackCheck: { achievement: 20, cardValue: 10, suit: "club", targets: [
            { uuid: "A", diff: 5 }, { uuid: "B", diff: 1, coveredBy: { uuid: "C" } },
        ] } });
        expect(grantCheckResult(m, "A")).toEqual({ achievement: 20, diff: 5, cardValue: 10, consumed: {}, suit: "club" });
        expect(grantCheckResult(m, "C")).toEqual({ achievement: 20, diff: 1, cardValue: 10, consumed: {}, suit: "club" });
    });

    it("判定の無いカードは null", () => {
        expect(grantCheckResult(message({}), "A")).toBeNull();
    });
});
