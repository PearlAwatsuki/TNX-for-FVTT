/**
 * 購入判定の純ロジックのテスト。
 * 正本: llm-wiki/01_Wiki/Game_Rules/Purchase_and_Modification.md「購入判定」
 */
import { describe, it, expect } from "vitest";
import {
    decidePurchasePath, computeNoCardPurchase, purchaseCardInfo, purchaseUnavailableReason,
    decidePreActPurchase, preActUnavailableReason, addPurchaseEffectsToItemData,
} from "../../scripts/rules/purchase.mjs";

describe("decidePurchasePath()（購入経路の3分岐）", () => {
    it("購入値「解説参照」は unavailable（購入手続き自体が存在しない）", () => {
        expect(decidePurchasePath({ mode: "reference" }, 10))
            .toEqual({ path: "unavailable", reason: "reference" });
    });

    it("購入値「ー」(mode=none)・フィールド欠落は unavailable", () => {
        expect(decidePurchasePath({ mode: "none" }, 10)).toEqual({ path: "unavailable", reason: "none" });
        expect(decidePurchasePath(null, 10)).toEqual({ path: "unavailable", reason: "none" });
        expect(decidePurchasePath(undefined, 10)).toEqual({ path: "unavailable", reason: "none" });
    });

    it("購入値が外界点以下は常時入手（境界=同値も常時入手）", () => {
        expect(decidePurchasePath({ mode: "value", value: 8 }, 10)).toEqual({ path: "always", targetValue: 8 });
        expect(decidePurchasePath({ mode: "value", value: 10 }, 10)).toEqual({ path: "always", targetValue: 10 });
    });

    it("購入値が外界点を超えると判定（TN=購入値）", () => {
        expect(decidePurchasePath({ mode: "value", value: 15 }, 10)).toEqual({ path: "check", targetValue: 15 });
    });

    it("実効値(total)があれば素値(value)より優先する（表示は全箇所実効値の規約と同じ読み）", () => {
        expect(decidePurchasePath({ mode: "value", value: 15, total: 9 }, 10))
            .toEqual({ path: "always", targetValue: 9 });
    });

    it("外界が数値でない場合は 0 として扱う（unavailable にはしない）", () => {
        expect(decidePurchasePath({ mode: "value", value: 5 }, undefined))
            .toEqual({ path: "check", targetValue: 5 });
    });
});

describe("computeNoCardPurchase()（カードなし特例=外界＋消費報酬点）", () => {
    it("達成値 = 外界 ＋ 消費報酬点。目標値以上で成功・差分値つき", () => {
        expect(computeNoCardPurchase({ mundaneTotal: 8, bountySpent: 3, targetValue: 10 }))
            .toEqual({ achievement: 11, success: true, diff: 1 });
    });

    it("境界=達成値が目標値と同値なら成功（diff 0）", () => {
        expect(computeNoCardPurchase({ mundaneTotal: 7, bountySpent: 3, targetValue: 10 }))
            .toEqual({ achievement: 10, success: true, diff: 0 });
    });

    it("届かなければ失敗（報酬点 0 でも計算は成立する=失敗する権利）", () => {
        expect(computeNoCardPurchase({ mundaneTotal: 8, bountySpent: 0, targetValue: 10 }))
            .toEqual({ achievement: 8, success: false, diff: null });
    });
});

describe("purchaseCardInfo()（結果カードの購入ブロック）", () => {
    it("継続文脈が無ければ null（ブロック非表示）", () => {
        expect(purchaseCardInfo(null, { success: true })).toBeNull();
        expect(purchaseCardInfo(undefined, { success: true })).toBeNull();
    });

    it("成功で granted・アイテム名を運ぶ(素の購入は modText なし)", () => {
        expect(purchaseCardInfo({ itemName: "ポケットロン" }, { success: true }))
            .toEqual({ itemName: "ポケットロン", granted: true, modText: null, addedText: "" });
        expect(purchaseCardInfo({ itemName: "ポケットロン" }, { success: false }))
            .toEqual({ itemName: "ポケットロン", granted: false, modText: null, addedText: "" });
    });

    it("「改造して入手」は改造内容を modText で運ぶ", () => {
        expect(purchaseCardInfo({ itemName: "刀", modSpec: { param: "hide", value: 2 } }, { success: true }))
            .toEqual({ itemName: "刀", granted: true, modText: "隠匿値＋2", addedText: "" });
        expect(purchaseCardInfo({ itemName: "住処", modSpec: { param: "appearance", value: -1 } }, { success: true }).modText)
            .toBe("登場判定目標値−1");
    });
});

describe("decidePreActPurchase()（プレアクト購入の条件）", () => {
    // 正本: 「プレアクト購入はそのキャストの外界以下の購入値を持つアウトフィットを対象に行えます」
    //       「常備化経験点が「-」のアイテムはプレアクト購入できません」
    const pe = { mode: "value", value: 2 };

    it("購入値 ≤ 外界（かつ常備化経験点あり）なら可（境界=同値も可）", () => {
        expect(decidePreActPurchase({ mode: "value", value: 3 }, pe, 5)).toEqual({ ok: true, targetValue: 3 });
        expect(decidePreActPurchase({ mode: "value", value: 5 }, pe, 5)).toEqual({ ok: true, targetValue: 5 });
    });

    it("購入値が外界を超えると不可（overMundane）", () => {
        expect(decidePreActPurchase({ mode: "value", value: 15 }, pe, 5))
            .toEqual({ ok: false, reason: "overMundane", targetValue: 15 });
        expect(decidePreActPurchase({ mode: "value", value: 1 }, pe, 0))
            .toEqual({ ok: false, reason: "overMundane", targetValue: 1 });
    });

    it("常備化経験点「ー」は不可（preserveNone・外界以下でも）", () => {
        expect(decidePreActPurchase({ mode: "value", value: 3 }, { mode: "none" }, 5))
            .toEqual({ ok: false, reason: "preserveNone" });
        expect(decidePreActPurchase({ mode: "value", value: 3 }, undefined, 5))
            .toEqual({ ok: false, reason: "preserveNone" });
    });

    it("購入値「ー」「解説参照」は不可（購入である以上、購入値が要る）", () => {
        expect(decidePreActPurchase({ mode: "none" }, pe, 5)).toEqual({ ok: false, reason: "none" });
        expect(decidePreActPurchase({ mode: "reference" }, pe, 5)).toEqual({ ok: false, reason: "reference" });
    });

    it("実効値(total)があれば素値(value)より優先する", () => {
        expect(decidePreActPurchase({ mode: "value", value: 15, total: 4 }, pe, 5))
            .toEqual({ ok: true, targetValue: 4 });
    });

    it("理由文言: preserveNone は常備化経験点・overMundane は外界・他は購入値の文言", () => {
        expect(preActUnavailableReason("preserveNone")).toContain("常備化経験点");
        expect(preActUnavailableReason("overMundane")).toContain("外界");
        expect(preActUnavailableReason("reference")).toEqual(purchaseUnavailableReason("reference"));
        expect(preActUnavailableReason("none")).toEqual(purchaseUnavailableReason("none"));
    });
});

describe("purchaseUnavailableReason()（不能化の理由文言）", () => {
    it("reference と none で別の文言を返す", () => {
        expect(purchaseUnavailableReason("reference")).toContain("解説参照");
        expect(purchaseUnavailableReason("none")).toContain("設定されていない");
        expect(purchaseUnavailableReason("reference")).not.toEqual(purchaseUnavailableReason("none"));
    });
});

describe("購入に成功したとき、買ったアイテムに効果を足す(大盛り・特盛り・イワト盛り)", () => {
    const food = () => ({ name: "ドラゴンステーキ", effects: [{ _id: "own", name: "ドラゴンステーキ", transfer: false }],
        system: { actions: [{ _id: "u1", type: "declaration", effects: [{ itemId: "", effectId: "own" }] }] } });
    const extra = { _id: "src", name: "大盛り（アクトの間、受ける精神ダメージ－1）", transfer: true, origin: "x",
        flags: { "tokyo-nova-axleration": { grantTarget: "self", tnxDuration: "act" } }, system: { changes: [{ key: "system.damage.taken.mental", value: "-1" }] } };
    it("効果をアイテムに写し、アイテムの用途で付ける効果に加える(使ったときに一緒に付く)", () => {
        let n = 0;
        const out = addPurchaseEffectsToItemData(food(), [extra], () => `new${++n}`);
        expect(out.effects.map(e => e._id)).toEqual(["own", "new1"]);
        expect(out.effects[1]).toMatchObject({ name: extra.name, transfer: false, origin: null });
        expect(out.system.actions[0].effects).toEqual([{ itemId: "", effectId: "own" }, { itemId: "", effectId: "new1" }]);
    });
    it("足す効果が無ければそのまま", () => {
        const data = food();
        expect(addPurchaseEffectsToItemData(data, [], () => "x")).toEqual(data);
    });
});

describe("purchaseCardInfo() の足す効果", () => {
    it("足す効果の名前を並べる(無ければ空)", () => {
        expect(purchaseCardInfo({ itemName: "ドラゴンステーキ", addEffects: [{ name: "大盛り（アクトの間、受ける精神ダメージ－1）" }] }, { success: true }).addedText)
            .toBe("大盛り（アクトの間、受ける精神ダメージ－1）");
        expect(purchaseCardInfo({ itemName: "ドラゴンステーキ" }, { success: true }).addedText).toBe("");
    });
});
