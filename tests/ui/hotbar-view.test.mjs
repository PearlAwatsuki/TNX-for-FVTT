import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildHotbarOperations, buildHotbarSlots, buildMiracleSlots, favoriteError, hotbarActor } from "../../scripts/ui/hotbar-view.mjs";

const { blockReason } = vi.hoisted(() => ({ blockReason: vi.fn() }));
vi.mock("../../scripts/flow/tnx-check-flow.mjs", () => ({ TnxCheckFlow: { _conditionBlockReason: blockReason } }));
vi.mock("../../scripts/flow/usage-check-context.mjs", async original => ({
    ...await original(),
    usageValidSuits: (_item, usage) => (usage.type === "check" ? usage.suits ?? [] : null),
    // 用途に書いたスートをそのまま使用可能スートとして返す
    resolveUsageSkillSet: (item, usage) => ({ validSuits: usage.suits ?? [], allSkillIds: [item.id] }),
    detectUsageDefect: (_item, usage) => (usage.type === "check" && !usage.suits?.length ? "スートなし" : null),
}));
vi.mock("../../scripts/actor/outfit-tab.mjs", () => ({
    prepareOutfitGroups: async actor => [{ items: actor.items.filter(i => i.type === "general").map(i => ({ _id: i.id })) }],
}));

const item = (id, type, system = {}) => {
    const doc = { id, name: id, type, img: "", sort: 0, system: { actions: [], ...system }, effects: [] };
    return Object.assign(doc, { toObject: () => ({ _id: id, name: id, type }) });
};
const actorOf = (items, system = {}) => ({
    id: "actor", type: "cast", isOwner: true, effects: [], system,
    items: Object.assign([...items], { get: id => items.find(i => i.id === id), contents: items }),
});
const check = (suits, extra = {}) => ({ _id: "u", type: "check", suits, ...extra });
const names = slots => slots.map(slot => slot?.name ?? null);

beforeEach(() => blockReason.mockReset().mockReturnValue(null));
afterEach(() => vi.unstubAllGlobals());

describe("ホットバーに並べるもの", () => {
    it("選べる用途の無いアイテム(常時の効果だけのもの)は出さない", async () => {
        const actor = actorOf([
            item("常時の技能", "generalSkill"),
            item("隠した用途だけ", "generalSkill", { actions: [check(["spade"], { hideFromUsageSelection: true })] }),
            item("知覚", "generalSkill", { actions: [check(["spade", "heart"])] }),
        ]);
        const slots = await buildHotbarSlots(actor, "general", []);
        expect(names(slots)).toEqual(["知覚"]);
        expect(slots[0].suits.map(s => s.mark)).toEqual(["♠", "♥"]);
    });

    it("使えない状態のものは、消さずに暗くする", async () => {
        const actor = actorOf([
            item("知覚", "generalSkill", { actions: [check(["spade"])] }),
            item("壊れた装備", "general", { actions: [{ _id: "d", type: "declaration" }], isMalfunctioning: true, malfunction: true }),
        ]);
        blockReason.mockReturnValue("負傷により使用できません");
        expect((await buildHotbarSlots(actor, "general", []))[0].blocked).toBe(true);
        expect((await buildHotbarSlots(actor, "outfit", []))[0]).toMatchObject({ name: "壊れた装備", note: "判定なし" });
    });

    it("判定の画面で技能を足せば使えるもの(〈帝王の庭〉と組み合わせる〈天災〉)は、押せば画面が開くので暗くしない", async () => {
        const disaster = item("天災", "generalSkill", { actions: [check(["spade"])] });
        const actor = actorOf([disaster], { actions: [{ ...check(["spade"]), _id: "c", name: "組み合わせ", baseSkillRef: { itemId: "天災" }, skillRefs: [], timing: { value: "blank" } }] });
        blockReason.mockImplementation((_context, _actor, options) => (options?.skillsCanChange ? null : "登場している間は使用できません"));
        expect((await buildHotbarSlots(actor, "general", [])).map(s => s.blocked)).toEqual([false]);
        expect((await buildHotbarSlots(actor, "favorites", [])).map(s => s.blocked)).toEqual([false]);
    });

    it("用途ごとにスートが違っても習得スートを出し、内訳はカーソルを合わせたときに出す", async () => {
        const actor = actorOf([item("心理", "generalSkill", { suits: { spade: true, heart: true },
            actions: [check(["spade"], { name: "判定" }), check(["heart"], { name: "精神攻撃" })] })]);
        const [slot] = await buildHotbarSlots(actor, "general", []);
        expect(slot).toMatchObject({ suits: [{ mark: "♠" }, { mark: "♥" }], note: "",
            breakdown: [{ name: "判定", suits: "♠" }, { name: "精神攻撃", suits: "♥" }] });
    });
});

describe("お気に入り", () => {
    const combo = (id, name, baseId) => ({ _id: id, type: "check", name, suits: ["club"], baseSkillRef: { itemId: baseId }, skillRefs: [], timing: { value: "blank" } });
    const actor = () => actorOf([
        item("a", "generalSkill", { actions: [check(["spade"])] }), item("b", "general", { actions: [check(["spade"])] }),
        item("常時の技能", "generalSkill"), item("神業", "miracle", { uses: { max: "1", spent: 0 } }),
    ], { actions: [combo("c1", "いつもの", "a"), combo("c2", "ベースなし", "消えた技能")] });

    it("技能の組み合わせは、覚えていなくても必ず入る。アイテムの id を持たない(外すメニューが出ない)", async () => {
        const slots = await buildHotbarSlots(actor(), "favorites", []);
        expect(names(slots)).toEqual(["いつもの", "ベースなし"]);
        expect(slots.map(s => s.itemId)).toEqual([undefined, undefined]);
        expect(slots.map(s => s.blocked)).toEqual([false, true]);
    });

    it("登録したものと技能の組み合わせを、覚えている位置に置く。まだ位置の無い組み合わせは空きに入る", async () => {
        const slots = await buildHotbarSlots(actor(), "favorites", ["b", null, "c2", "消えたアイテム", "a"]);
        expect(names(slots)).toEqual(["b", "いつもの", "ベースなし", null, "a"]);
        expect(slots.map(s => s?.id ?? null)).toEqual(["b", "c1", "c2", null, "a"]);
    });

    it("登録できるのは、技能とアウトフィットのうち、選べる用途を持つものだけ", async () => {
        expect(names(await buildHotbarSlots(actor(), "favorites", ["常時の技能", "神業", "a"]))).toEqual(["いつもの", "ベースなし", "a"]);
        const { items } = actor();
        expect(favoriteError(items.get("a"))).toBeNull();
        expect(favoriteError(items.get("b"))).toBeNull();
        expect(favoriteError(items.get("常時の技能"))).toContain("選べる用途が無い");
        expect(favoriteError(items.get("神業"))).toContain("技能とアウトフィットだけ");
    });
});

describe("並べ替えたタブ", () => {
    it("覚えている位置に置き、あとから増えた技能は空きに入る", async () => {
        const skill = id => item(id, "generalSkill", { actions: [check(["spade"])] });
        const actor = actorOf([skill("知覚"), skill("医療"), skill("射撃")]);
        expect(names(await buildHotbarSlots(actor, "general", []))).toEqual(["知覚", "医療", "射撃"]);
        expect(names(await buildHotbarSlots(actor, "general", ["射撃", null, null, "知覚"]))).toEqual(["射撃", "医療", null, "知覚"]);
    });
});

describe("神業のパネル", () => {
    it("神業は用途が無くても出し、使い切ったら使用済みにする", () => {
        const slots = buildMiracleSlots(actorOf([
            item("脱出", "miracle", { uses: { max: "1", spent: 1 } }), item("死の舞踏", "miracle", { uses: { max: "1", spent: 0 } })]));
        expect(names(slots)).toEqual(["脱出", "死の舞踏"]);
        expect(slots.map(s => [!!s.spent, s.note])).toEqual([[true, "使用済み"], [false, ""]]);
    });
});

describe("操作の報酬点", () => {
    it("初期値と修正の合計。0なら減らせず、キャストとゲスト以外には出さない", () => {
        const actor = { ...actorOf([], { bountyBase: 3, bounty: -1 }) };
        expect(buildHotbarOperations(actor).bounty).toEqual({ value: 2, atMin: false });
        expect(buildHotbarOperations({ ...actor, system: { bountyBase: 3, bounty: -3 } }).bounty).toEqual({ value: 0, atMin: true });
        expect(buildHotbarOperations({ ...actor, type: "troop" }).bounty).toBeNull();
    });
});

describe("操作の CSカレントと AR", () => {
    const values = inCombat => buildHotbarOperations(actorOf([], {
        combatSpeed: { value: 8, current: 5 }, actionRank: { value: 2, inCombat },
    })).counters.map(c => [c.label, c.value, !!c.none]);
    it("カット進行中でなければ、値が無いものとして出す", () => {
        expect(values(true)).toEqual([["CS", 8, false], ["CSカレント", 5, false], ["AR", 2, false]]);
        expect(values(false)).toEqual([["CS", 8, false], ["CSカレント", "—", true], ["AR", "—", true]]);
    });
});

describe("スタイル技能のスート", () => {
    const style = suits => item("静音", "styleSkill", { suits: { spade: true, heart: true }, actions: [check(suits)] });
    it("マスには習得スート、内訳にはベース技能との組み合わせで実際に出せるスートを必ず出す", async () => {
        const [same] = await buildHotbarSlots(actorOf([style(["spade", "heart"])]), "style", []);
        expect([same.suits.map(s => s.mark).join(""), same.breakdown[0].suits]).toEqual(["♠♥", "♠♥"]);
        const [narrowed] = await buildHotbarSlots(actorOf([style(["heart"])]), "style", []);
        expect([narrowed.suits.map(s => s.mark).join(""), narrowed.breakdown[0].suits]).toEqual(["♠♥", "♥"]);
    });
});

describe("ホットバーに出すキャラクター", () => {
    const character = { type: "cast", isOwner: true };
    const select = (...actors) => {
        vi.stubGlobal("canvas", { tokens: { controlled: actors.map(actor => ({ actor })) } });
        vi.stubGlobal("game", { user: { character } });
    };
    it("選択中の、自分が操作できるキャラクターのコマ。無ければ担当キャラクター", () => {
        const guest = { type: "guest", isOwner: true };
        select({ type: "vehicle", isOwner: true }, { type: "guest", isOwner: false }, guest);
        expect(hotbarActor()).toBe(guest);
        select({ type: "guest", isOwner: false });
        expect(hotbarActor()).toBe(character);
    });
});
