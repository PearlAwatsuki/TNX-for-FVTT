import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { favoriteMenu, hotbarSlots, putSlot } from "../../scripts/ui/hotbar-slots.mjs";
import { SYSTEM_ID } from "../../scripts/constants.mjs";

// マスの中身の組み立ては hotbar-view のテストで見る。ここでは id だけを並べる
vi.mock("../../scripts/ui/hotbar-view.mjs", async () => {
    const { arrangeSlots } = await vi.importActual("../../scripts/rules/hotbar.mjs");
    return {
        comboEntries: actor => actor.combos.map(usageId => ({ usageId })),
        favoriteError: item => (item.usable ? null : "登録できない"),
        buildHotbarSlots: async (actor, tab, saved) => arrangeSlots(saved, tab === "favorites"
            ? [...actor.combos, ...saved.filter(id => actor.items.has(id) && !actor.unusable.has(id))] : [...actor.items.keys()]).map(id => id && { id }),
    };
});

let user, actor, info, warn;
const path = (tab, actorId = "A") => user.flags[SYSTEM_ID].hotbarSlots?.[actorId]?.[tab];
const itemOf = (id, extra = {}) => ({ id, name: id, isOwner: true, pack: null, usable: true, actor, ...extra });
const ids = async tab => (await hotbarSlots(actor, tab)).map(slot => slot?.id ?? null);

beforeEach(() => {
    user = {
        flags: { [SYSTEM_ID]: {} },
        update: vi.fn(async changes => {
            for (const [key, value] of Object.entries(changes)) {
                const keys = key.split("."), last = keys.pop();
                keys.reduce((o, k) => (o[k] ??= {}), user)[last] = value;
            }
        }),
    };
    actor = { id: "A", type: "cast", combos: ["c1"], unusable: new Set(), items: new Map(["a", "b", "c"].map(id => [id, {}])) };
    info = vi.fn();
    warn = vi.fn();
    vi.stubGlobal("game", { user });
    vi.stubGlobal("ui", { notifications: { info, warn } });
});
afterEach(() => vi.unstubAllGlobals());

describe("マスに置く", () => {
    it("置いたときに見えている並びを、まるごと覚える", async () => {
        expect(await ids("general")).toEqual(["a", "b", "c"]);
        expect(await putSlot(actor, "general", "a", () => 4)).toBe(4);
        expect(path("general")).toEqual([null, "b", "c", null, "a"]);
        // あとから増えたものは空きに入り、ほかの位置は動かない
        actor.items.set("d", {});
        expect(await ids("general")).toEqual(["d", "b", "c", null, "a"]);
    });

    it("同じ所に置いたら、書き込まない", async () => {
        expect(await putSlot(actor, "general", "b", () => 1)).toBe(1);
        expect(user.update).not.toHaveBeenCalled();
    });

    it("お気に入りに置くと、登録になる。技能の組み合わせの位置も一緒に覚える", async () => {
        await putSlot(actor, "favorites", "b", () => 0);
        expect(path("favorites")).toEqual(["b", "c1"]);
        expect(await ids("favorites")).toEqual(["b", "c1"]);
    });
});

describe("今は見えていないもの", () => {
    beforeEach(() => { user.flags[SYSTEM_ID].hotbarSlots = { A: { favorites: ["c1", "a", "b", "c"] } }; });

    it("用途が無くなっている間にほかを並べ替えても、戻せば元の位置に出る", async () => {
        actor.unusable.add("a");
        expect(await ids("favorites")).toEqual(["c1", null, "b", "c"]);
        await putSlot(actor, "favorites", "c", () => 5);
        actor.unusable.clear();
        expect(await ids("favorites")).toEqual(["c1", "a", "b", null, null, "c"]);
    });

    it("そのマスにほかのものを置いたら、置いたものが入る", async () => {
        actor.unusable.add("a");
        await putSlot(actor, "favorites", "c", () => 1);
        expect(path("favorites")).toEqual(["c1", "c", "b"]);
    });

    it("同じキャラクターのほかのコマだけが持つものも、消さない", async () => {
        const other = { ...actor, items: new Map([["b", {}]]) };
        await putSlot(other, "favorites", "b", () => 0);
        expect(path("favorites")).toEqual(["b", "a", "c1", "c"]);
    });

    it("見えていないものも、外せる", async () => {
        actor.unusable.add("a");
        const [, remove] = favoriteMenu(target => target);
        await remove.onClick(itemOf("a", { usable: false }));
        expect(path("favorites")).toEqual(["c1", null, "b", "c"]);
    });
});

describe("位置を覚えるようになる前の登録", () => {
    beforeEach(() => { user.flags[SYSTEM_ID].hotbarFavorites = { A: ["b", "a"] }; });
    it("技能の組み合わせのうしろに、登録順で並ぶ", async () => {
        expect(await ids("favorites")).toEqual(["c1", "b", "a"]);
        expect(await ids("general")).toEqual(["a", "b", "c"]);
    });
    it("並べ替えると新しい形で覚え、あとは新しいほうだけを読む", async () => {
        await putSlot(actor, "favorites", "a", () => 0);
        expect(path("favorites")).toEqual(["a", "b", "c1"]);
        expect(await ids("favorites")).toEqual(["a", "b", "c1"]);
    });
});

describe("お気に入りの登録と解除のメニュー", () => {
    const menu = options => {
        const [add, remove] = favoriteMenu(target => target, options);
        return { add, remove, shown: item => [add.visible(item), remove.visible(item)] };
    };

    it("登録すると最初の空きに入り、外すとそのマスが空く(ほかの位置は変わらない)", async () => {
        const { add, remove, shown } = menu();
        expect(shown(itemOf("a"))).toEqual([true, false]);
        for (const id of ["a", "b", "c"]) await add.onClick(itemOf(id));
        expect(path("favorites")).toEqual(["c1", "a", "b", "c"]);
        expect(shown(itemOf("a"))).toEqual([false, true]);
        await remove.onClick(itemOf("a"));
        expect(path("favorites")).toEqual(["c1", null, "b", "c"]);
        await add.onClick(itemOf("a"));
        expect(path("favorites")).toEqual(["c1", "a", "b", "c"]);
        expect(info).not.toHaveBeenCalled();
    });

    it("シートのメニューは、何のお気に入りかを名前に入れ、結果を知らせる", async () => {
        const { add, remove } = menu({ onSheet: true });
        expect([add.label, remove.label]).toEqual(["ホットバーのお気に入りに登録", "ホットバーのお気に入りから外す"]);
        await add.onClick(itemOf("a"));
        await remove.onClick(itemOf("a"));
        expect(info.mock.calls.map(([text]) => text)).toEqual(["「a」をホットバーのお気に入りに登録しました。", "「a」をホットバーのお気に入りから外しました。"]);
    });

    it("登録できないものでも項目は出し、押したら理由を知らせる", async () => {
        const { add, shown } = menu({ onSheet: true });
        expect(shown(itemOf("a", { usable: false }))).toEqual([true, false]);
        await add.onClick(itemOf("a", { usable: false }));
        expect(warn).toHaveBeenCalledWith("登録できない");
        expect([user.update.mock.calls.length, info.mock.calls.length]).toEqual([0, 0]);
    });

    it("操作できないキャラクター・辞典のもの・ホットバーに出ない種類のアクターでは出さない", () => {
        const { shown } = menu();
        expect(shown(itemOf("a", { isOwner: false }))).toEqual([false, false]);
        expect(shown(itemOf("a", { pack: "npc" }))).toEqual([false, false]);
        expect(shown(itemOf("a", { actor: { ...actor, type: "vehicle" } }))).toEqual([false, false]);
        expect(shown(undefined)).toEqual([false, false]);
    });

    it("登録したあとで用途が無くなったものも、外せる", async () => {
        const { add, shown } = menu();
        await add.onClick(itemOf("a"));
        expect(shown(itemOf("a", { usable: false }))).toEqual([false, true]);
    });
});
