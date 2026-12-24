import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { copyItemSystem } from "../../scripts/item/sheet-system.mjs";

/** Foundry の deepClone と同じく、配列とただの入れ物だけを写し、それ以外(DataModel など)はそのまま返す */
const deepClone = (value) => Array.isArray(value) ? value.map(deepClone)
    : value?.constructor === Object ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepClone(v)])) : value;

/** アイテムのデータ(DataModel)と同じ作り: 欄は自分の値、親は見えない値、計算する値はクラスの側 */
class Weapon {
    constructor() {
        Object.defineProperty(this, "parent", { value: "親のアイテム" });
        this.minorCategory = "mounted";
        this.part = [{ kind: "option", hostMajor: "vehicle" }];
        this.hide = { mode: "none", value: 10 };
    }
    get isMounted() { return this.minorCategory === "mounted"; }
}

describe("シートの表示用に写したアイテムのデータ", () => {
    beforeEach(() => vi.stubGlobal("foundry", { ...foundry, utils: { ...foundry.utils, deepClone } }));
    afterEach(() => vi.unstubAllGlobals());

    it("書き換えても、アイテムそのものの値は変わらない(編集中は、効果で変わる前の分類・部位を出す)", () => {
        const system = new Weapon();
        const copy = copyItemSystem(system);
        copy.minorCategory = "ranged";
        copy.part[0].kind = "bodyPart";
        copy.hide.mode = "value";
        expect(system).toMatchObject({ minorCategory: "mounted", part: [{ kind: "option" }], hide: { mode: "none" } });
        expect(copy.isMounted).toBe(false); // 計算する値も、写しの値で答える
    });
    it("親のアイテムと、計算する値は、そのまま読める", () => {
        const copy = copyItemSystem(new Weapon());
        expect([copy.parent, copy.isMounted, copy instanceof Weapon]).toEqual(["親のアイテム", true, true]);
    });
    it("どのシートも、アイテムのデータをこの写しで受け取る(deepClone は DataModel を写さない)", () => {
        const dir = new URL("../../scripts/item/", import.meta.url);
        for (const file of readdirSync(dir)) expect(readFileSync(new URL(file, dir), "utf8"), file).not.toMatch(/deepClone\((this\.)?item\.system\)/);
    });
});
