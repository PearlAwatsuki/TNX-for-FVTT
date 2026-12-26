/**
 * @fileoverview 購入フロー(正本 Purchase_and_Modification.md「購入判定」)。
 *
 * 起動＝辞典ブラウザのアウトフィットカードの「購入」ボタン(injectは tnx-dictionary-browser)。
 * 実行アクター＝選択トークンのアクター(RL が任意のアクターに購入させる経路)→無ければ
 * 担当キャラクター(PL)。経路は rules/purchase.mjs の decidePurchasePath で3分岐:
 * - unavailable: 購入値「ー」「解説参照」＝手続き自体が存在しない(ボタン側で不能化済みの保険)
 * - always: 目標値が外界実効値以下＝常時入手(確認→複製付与→カード公開)。目標値は、購入値に効果の修正(大盛り)を足したもの
 * - check: 方式選択(縦積みボタン・D&D 準拠)
 *   - カード判定: アクターの購入用途(usage.type="purchase")から選択し、唯一の起動関数
 *     `activateItemCheck` に TN=購入値と完了継続 ctx.purchase を注入(登場判定と同型)。
 *     購入用途が無ければ選択肢をグレーアウトで見せる(designation-response と同じ規約)
 *   - カードなし特例(Check_Rules の信用特例): 判定フローを起動せず本フロー内で
 *     達成値 = 外界実効値 ＋ 消費報酬点(目標値は修正した値)。報酬点は消費時点一元ゲート(口座凍結/信用失墜=
 *     hasBountyBlock)で塞ぎ、使用分は system.bounty から実減算(判定の報酬点と同じ着地)
 *
 * 成功の帰結＝辞典原本(fromUuid で live 解決)の複製をアクターへ付与(1判定=1個)。
 * grantPurchasedItem の modSpec は「改造して入手」(購入用途の任意属性)で使う。
 */

import {
    buyValueOf, decidePurchasePath, computeNoCardPurchase, purchaseUnavailableReason, acquisitionUnavailableReason,
    decidePreActPurchase, preActUnavailableReason,
} from "../rules/purchase.mjs";
import { availableBounty, spendBounty } from "./bounty-spending.mjs";
import { usageDisplayName } from "../rules/usage-types.mjs";
import { DISABLED_TRIGGER_CLASS } from "../ui/ui-trigger-disable.mjs";
import { TnxCheckFlow } from "./tnx-check-flow.mjs";
import { getSessionState } from "../session/session-state.mjs";
import { promptModificationParamSelection } from "./modification-flow.mjs";
import { miracleRewriteVia } from "../rules/miracle.mjs";
import { acquisitionModificationSources, acquisitionFilterOf, craftsToCombine } from "../rules/acquisition-modification.mjs";
import { ChoiceButtonDialog } from "../ui/tnx-dialog.mjs";
import { collectActorEffectBuffs, gatherCheckTargetValueSources, outfitMatchesFilterText } from "../data/item/helpers.mjs";
import { buildFormulaData, createEffectBonusEvaluator, evaluateFormula } from "../rules/tnx-formula.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { receiptPath, requestAuthority, withOwnedActor } from "../core/authority-request.mjs";
import { captureNextCheckEffects, matchNextCheckEffects } from "../rules/next-check-expiry.mjs";
import { expireNextCheckEffects } from "../core/next-check-expiry.mjs";

const { DialogV2 } = foundry.applications.api;

/**
 * アクターの購入用途(usage.type="purchase")を列挙する。
 * @param {Actor} actor
 * @returns {Array<{item: Item, usage: object}>}
 */
export function enumeratePurchaseUsages(actor) {
    const out = [];
    for (const item of actor?.items ?? []) {
        for (const usage of item.system?.actions ?? []) {
            if (usage?.type === "purchase") out.push({ item, usage });
        }
    }
    return out;
}

import { getActingActor } from "../session/vehicle-state.mjs";
import { findUsageById } from "../core/usage-derivation.mjs";

/** 購入判定の文脈(効果の条件 kind.purchase・purchase.cat.<分類> が読む)。カードで判定するときは判定の画面が作る。 */
const purchaseContext = (doc) => ({ checkKind: "purchase", purchaseItem: purchaseItemDescriptor(doc) });

/**
 * この購入の経路と目標値。目標値(targetValue)は、購入値(buyValue)に、購入するアクターの効果による目標値への修正
 * (targetMods。大盛り＝フーズを購入する判定の目標値＋5)を足したもの。判定の画面は自分で修正を足すので、そちらへは購入値を渡す。
 */
function planPurchase(actor, doc) {
    const mundane = actor.system.mundane?.total ?? 0;
    const context = purchaseContext(doc);
    const targetMods = gatherCheckTargetValueSources(collectActorEffectBuffs(actor), createEffectBonusEvaluator(actor, { context }), context)
        .filter(r => r.value).map(({ name, value }) => ({ name, value, text: `${value > 0 ? "+" : ""}${value}` }));
    return {
        mundane, targetMods, buyValue: buyValueOf(doc.system?.buy),
        ...decidePurchasePath(doc.system?.buy, mundane, targetMods.reduce((sum, r) => sum + r.value, 0)),
    };
}

/** 目標値の内訳「（購入値 3、大盛り +5）」。修正が無ければ "" */
const targetBreakdown = ({ buyValue, targetMods }) => (targetMods.length
    ? `（購入値 ${buyValue}、${targetMods.map(r => `${foundry.utils.escapeHTML(r.name)} ${r.text}`).join("、")}）` : "");

/** カードを出さない購入で、目標値に足した「次の判定まで」の効果(大盛り)を使い終わりにする。カードの判定では判定の側が消す。 */
async function expireTargetMods(actor, doc) {
    const entries = matchNextCheckEffects(actor, captureNextCheckEffects(actor), { type: "skill", skills: [] }, purchaseContext(doc), "checkTargetValue");
    await expireNextCheckEffects(actor, { actorUuid: actor.uuid, entries });
}

/** 辞典ブラウザの購入ボタンから起動する。uuid=辞典アイテム(コンペンディウム)。 */
export async function startPurchaseFromBrowser(uuid) {
    const sel = getActingActor(canvas.tokens?.controlled?.[0]?.actor);
    const actor = sel ?? game.user.character;
    if (!actor) {
        return void ui.notifications.warn("購入するアクターがいません。トークンを選択するか、担当キャラクターを設定してください。");
    }
    if (!actor.isOwner) {
        return void ui.notifications.warn(`「${actor.name}」の所有権限がないため購入できません。`);
    }
    const doc = await fromUuid(uuid).catch(() => null);
    if (!doc) return void ui.notifications.warn("購入対象の辞典アイテムを解決できませんでした。");

    // アクト未開始はプレアクト購入。技能起点(信用判定経由)は本関数を
    // 通らない(startPurchaseWithUsage)ため、アクト状態にかかわらず通常の購入判定のまま
    if (!getSessionState().actStarted) return preActPurchase(actor, doc, uuid);

    let plan = planPurchase(actor, doc);
    if (plan.path === "unavailable") {
        return void ui.notifications.warn(purchaseUnavailableReason(plan.reason));
    }
    if (plan.path === "always") {
        if (!(await confirmAlways(doc, plan))) return;
        plan = planPurchase(actor, doc);
        if (plan.path === "always") return acquireAlways(actor, doc, uuid, plan);
    }
    return promptPurchaseMethod(actor, doc, uuid, plan);
}

/**
 * プレアクト購入: 成立条件＝購入値・
 * 常備化経験点が値を持ち、**購入値 ≤ そのキャストの外界(実効値)**(正本
 * Purchase_and_Modification.md)。判定・報酬点は使わない取得で、付与する複製に
 * isPre-play を立てる=常備化経験点を支払わずプレアクトで購入して所持している状態
 * (経験点計上は _calcSingleItemCost が isPre-play で免除)。
 * プレアクトは卓の進行外のためチャットカードは出さない(通知＋シートの消費経験点に反映なし)。
 */
async function preActPurchase(actor, doc, uuid) {
    const mundane = actor.system.mundane?.total ?? 0;
    const decision = decidePreActPurchase(doc.system?.buy, doc.system?.preserveExp, mundane);
    if (!decision.ok) return void ui.notifications.warn(preActUnavailableReason(decision.reason));
    const esc = foundry.utils.escapeHTML;
    const ok = await DialogV2.confirm({
        window: { title: `プレアクト購入: ${esc(doc.name)}` },
        classes: ["tokyo-nova", "tnx-dialog"],
        content: `<p>購入値 ${decision.targetValue} は外界（${mundane}）以下のため、プレアクト購入できます。「${esc(doc.name)}」を入手しますか？</p>`,
    });
    if (!ok) return;
    const created = await grantPurchasedItem(actor, uuid, null, { preAct: true });
    if (created) ui.notifications.info(`${actor.name} は「${created.name}」をプレアクト購入で入手した。`);
}

/** 常時入手(目標値が外界点以下)の確認。開いている間に目標値を変える効果(大盛り)を使えるので、「はい」のあとで
 *  経路を決め直す(呼び出し側)。
 *  @param {object} plan planPurchase の結果
 *  @returns {Promise<boolean>} 入手すると答えたか */
async function confirmAlways(doc, plan) {
    const esc = foundry.utils.escapeHTML;
    const { mundane, targetValue, targetMods } = plan;
    const goal = targetMods.length ? `目標値 ${targetValue}${targetBreakdown(plan)}` : `購入値 ${targetValue} `;
    return (await DialogV2.confirm({
        window: { title: `購入: ${esc(doc.name)}` },
        classes: ["tokyo-nova", "tnx-dialog"],
        content: `<p>${goal}は外界（${mundane}）以下のため、いつでも入手できます。入手しますか？</p>`,
    })) === true;
}

/** 常時入手: 複製付与→カード公開。判定は行わない。
 *  @param {object} plan planPurchase の結果
 *  @returns {Promise<boolean>} 入手したか(付与失敗は false) */
async function acquireAlways(actor, doc, uuid, { mundane, buyValue, targetValue, targetMods }) {
    const created = await grantPurchasedItem(actor, uuid);
    if (!created) return false;
    await expireTargetMods(actor, doc);
    await postPurchaseCard({ actor, mode: "always", itemName: doc.name, buyValue, targetValue, targetMods, mundane });
    ui.notifications.info(`${actor.name} は「${created.name}」を入手した。`);
    return true;
}

/**
 * 「改造して入手」(購入用途の任意属性): 判定前に改造項目を選択して modSpec を作る。
 * 属性オフは {modSpec: null}(素の購入)。null=中止(選択キャンセル・レベル0)。
 */
async function resolveAcquireModSpec(usage, usageItem, doc) {
    const sources = acquisitionModificationSources(usageItem, usage);
    if (!sources.length) return { modSpec: null };
    const choice = await DialogV2.wait({
        window: { title: "入手時の改造" },
        content: "",
        buttons: [
            { action: "plain", label: "改造しない", callback: () => ({ plain: true }) },
            ...sources.map((source, index) => ({ action: `source${index}`, label: `${source.item.name}で改造する`, callback: () => ({ source }) })),
            { action: "cancel", label: "キャンセル", callback: () => false },
        ], close: () => false,
    });
    if (!choice || typeof choice !== "object") return null;
    if (choice.plain) return { modSpec: null };
    const { item, formula } = choice.source;
    const value = await evaluateFormula(formula, buildFormulaData(usageItem.actor, null, item));
    if (!Number.isFinite(value) || value <= 0) {
        ui.notifications.warn(`「${item.name}」の改造値を正の数値として計算できません。`);
        return null;
    }
    const pick = await promptModificationParamSelection(doc, value);
    if (!pick) return null;
    return { modSpec: { param: pick.param, value: pick.value, note: item.name } };
}

/** 購入方式の選択(縦積みボタン): 購入用途ごとのカード判定＋カードなし特例＋キャンセル。 */
async function promptPurchaseMethod(actor, doc, uuid, plan) {
    const esc = foundry.utils.escapeHTML;
    const candidates = enumeratePurchaseUsages(actor);
    const buttons = candidates.map((c, i) => ({
        action: `usage${i}`,
        icon: "fas fa-clover",
        label: `${usageDisplayName(c.usage, c.item.name)}で判定する`,
        callback: () => ({ kind: "check", index: i }),
    }));
    // 購入用途なし: 選択肢の存在は見せたままグレーアウト(designation-response の規約)
    if (!candidates.length) {
        buttons.push({
            action: "noUsage", icon: "fas fa-clover", label: "カード判定（購入用途を持つ技能がありません）",
            disabled: true, class: DISABLED_TRIGGER_CLASS, callback: () => null,
        });
    }
    buttons.push({
        action: "noCard", icon: "fas fa-coins", label: "カードを出さずに購入（外界＋報酬点）",
        callback: () => ({ kind: "noCard" }),
    });
    buttons.push({ action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false });

    const choice = await DialogV2.wait({
        window: { title: `購入判定: ${esc(doc.name)}` },
        classes: ["tokyo-nova", "tnx-dialog", "tnx-usage-picker"],
        position: { width: 400 },
        content: `<p>${plan.targetMods.length ? "目標値" : "目標値（購入値）"}: <strong>${plan.targetValue}</strong>${targetBreakdown(plan)}</p>`,
        buttons,
        close: () => null,
    });
    if (!choice) return;

    if (choice.kind === "noCard") return noCardPurchase(actor, doc, uuid);

    const picked = candidates[choice.index];
    if (!picked) return;
    // 「改造して入手」属性の購入は判定前に改造項目を選ぶ
    const spec = await resolveAcquireModSpec(picked.usage, picked.item, doc);
    if (!spec) return;
    const { activateItemCheck } = await import("./item-activation.mjs");
    await activateItemCheck(actor, picked.item, {
        usageId: picked.usage._id,
        targetValue: plan.buyValue,
        purchase: {
            actorId: actor.id, uuid, itemName: doc.name, item: purchaseItemDescriptor(doc),
            ...(spec.modSpec ? { modSpec: spec.modSpec } : {}),
        },
    });
}

/** カードなし特例: 達成値 = 外界 ＋ 消費報酬点。報酬点は一元ゲート＋実減算。目標値は、方法を選ぶ間に使った効果も入れて決め直す。 */
async function noCardPurchase(actor, doc, uuid) {
    const { mundane, buyValue, targetValue, targetMods } = planPurchase(actor, doc);
    const requested = await TnxCheckFlow._promptBountyUsage(availableBounty(actor), { baseAchievement: mundane });
    const bountySpent = await spendBounty(actor, requested);
    const result = computeNoCardPurchase({ mundaneTotal: mundane, bountySpent, targetValue });
    let granted = false;
    if (result.success) granted = !!(await grantPurchasedItem(actor, uuid));
    await expireTargetMods(actor, doc);
    await postPurchaseCard({
        actor, mode: "noCard", itemName: doc.name, buyValue, targetValue, targetMods, mundane,
        bountySpent, achievement: result.achievement, success: result.success, diff: result.diff,
        granted,
    });
    if (granted) ui.notifications.info(`${actor.name} は「${doc.name}」を入手した。`);
}

/**
 * 技能起点の購入: 購入用途をアイテムロールから起動した場合、
 * アウトフィットのみの辞典ブラウザ(選択モード)を開く(D&D のドロップエリア起動の絞り込み
 * ブラウザと同型)。対象の購入ボタンで startPurchaseWithUsage に合流する。
 * 判定で得る・作り出す技能(〈サバイバルサーチ〉。acquisitionFilterOf)では、選べるものだけを並べる。
 */
export async function startPurchasePicker(actor, item, usage) {
    const filter = acquisitionFilterOf(item, usage);
    if (filter === "") {
        return void ui.notifications.warn(`〈${item.name}〉に組み合わせた〈製作〉の対応分類が決まっていないため、選べるアウトフィットがありません。`);
    }
    const { TnxDictionaryBrowser } = await import("../app/tnx-dictionary-browser.mjs");
    TnxDictionaryBrowser.openOutfitPicker({ actorId: actor.id, itemId: item.id, usageId: usage._id, ...(filter ? { itemName: item.name, filter } : {}) });
}

/**
 * 起動元の用途が確定している購入(技能起点)。方式選択(用途選択＋カードなし特例)をスキップして
 * 判定ダイアログへ直接合流する(技能から起動した時点で「カードで判定する」意図が確定している)。常時入手(購入値≤外界)と不能化(「ー」「解説参照」)の分岐は
 * 通常経路と同じに生きる。
 * @param {string} uuid 辞典アイテムの uuid
 * @param {{actorId: string, itemId: string, usageId: string, filter?: string}} origin 起動元(filter=判定で得る・作り出す技能の絞り込み)
 * @returns {Promise<boolean>} 購入手続きを開始したか(選択モードのブラウザを閉じてよいか)
 */
export async function startPurchaseWithUsage(uuid, { actorId, itemId, usageId, miracle = false, asOtherUuid = "", rewriteId = "", filter = undefined }) {
    const actor = game.actors.get(actorId);
    const item = actor?.items.get(itemId);
    // 神業の入手(《タイムリー》《買収》): 購入値や外界の条件を問わず、宣言の効果へ再入する
    // (用途は他の神業として使う参照先にあることもあるため、ここでは解決しない)
    if (miracle) {
        if (!actor || !item) { ui.notifications.warn("入手の起動元（神業・用途）を解決できませんでした。"); return false; }
        const doc = await fromUuid(uuid).catch(() => null);
        if (!doc) { ui.notifications.warn("入手するアウトフィットを解決できませんでした。"); return false; }
        let asOther = null;
        if (asOtherUuid) {
            const src = await fromUuid(asOtherUuid).catch(() => null);
            // 神業書き換え技能(rewriteId)なら、効果の出どころは技能自身のこともある(kind=skill)。
            // 書き換えの印(via)はここで組み直す——辞典ブラウザを挟むと文脈が一度切れるため
            const skill = rewriteId ? actor.items.get(rewriteId) : null;
            if (src) {
                asOther = { uuid: asOtherUuid, name: src.name, source: src };
                if (skill) {
                    asOther.kind = src.type === "miracle" ? "miracle" : "skill";
                    asOther.via = miracleRewriteVia(skill);
                }
            }
        }
        const { activateItemCheck } = await import("./item-activation.mjs");
        await activateItemCheck(actor, item, {
            usageId, purchase: { actorId: actor.id, uuid, itemName: doc.name, item: purchaseItemDescriptor(doc) }, ...(asOther ? { asOther } : {}),
        });
        return true;
    }
    const usage = findUsageById(item, usageId);
    if (!actor || !item || !usage) {
        ui.notifications.warn("購入判定の起動元（技能・用途）を解決できませんでした。");
        return false;
    }
    const doc = await fromUuid(uuid).catch(() => null);
    if (!doc) {
        ui.notifications.warn("購入対象の辞典アイテムを解決できませんでした。");
        return false;
    }
    // 判定で得る・作り出す技能(〈サバイバルサーチ〉): 購入判定ではないので、購入値が外界以下でも必ず判定する。目標値は購入値
    const choosable = filter ?? acquisitionFilterOf(item, usage);
    if (choosable !== null) {
        const reason = !outfitMatchesFilterText(doc, choosable) ? `「${doc.name}」は、〈${item.name}〉では得られません。`
            : doc.system?.buy?.mode !== "value" ? acquisitionUnavailableReason(doc.system?.buy?.mode) : "";
        if (reason) { ui.notifications.warn(reason); return false; }
        const combined = await combineCraft(item, usage, doc);
        if (!combined) return false;
        const { activateItemCheck } = await import("./item-activation.mjs");
        await activateItemCheck(actor, item, {
            usageId, targetValue: buyValueOf(doc.system.buy),
            purchase: { actorId: actor.id, uuid, itemName: doc.name, item: purchaseItemDescriptor(doc), acquire: true,
                ...(combined === usage ? {} : { usage: combined }) },
        });
        return true;
    }
    let plan = planPurchase(actor, doc);
    if (plan.path === "unavailable") {
        ui.notifications.warn(purchaseUnavailableReason(plan.reason));
        return false;
    }
    if (plan.path === "always") {
        if (!(await confirmAlways(doc, plan))) return false;
        plan = planPurchase(actor, doc);
        if (plan.path === "always") return acquireAlways(actor, doc, uuid, plan);
    }
    // 「改造して入手」属性の購入は判定前に改造項目を選ぶ
    const spec = await resolveAcquireModSpec(usage, item, doc);
    if (!spec) return false;
    const { activateItemCheck } = await import("./item-activation.mjs");
    await activateItemCheck(actor, item, {
        usageId,
        targetValue: plan.buyValue,
        purchase: {
            actorId: actor.id, uuid, itemName: doc.name, item: purchaseItemDescriptor(doc),
            ...(spec.modSpec ? { modSpec: spec.modSpec } : {}),
        },
    });
    return true;
}

/**
 * 〈レプリカ〉: 用途に〈製作〉を組み合わせていなければ、選んだアウトフィットに合う〈製作〉を組み合わせた、保存しない用途にする。
 * いくつも合えば、どれを使うかを選ばせる。
 * @returns {Promise<?object>} 組み合わせた用途。足すものが無ければ usage そのもの。選ぶのをやめたら null
 */
async function combineCraft(item, usage, doc) {
    const fits = craftsToCombine(item, usage).filter(s => outfitMatchesFilterText(doc, `cat.${s.system.craftCategory}`));
    if (!fits.length) return usage;
    const id = fits.length === 1 ? fits[0].id : await ChoiceButtonDialog.prompt({ title: `「${doc.name}」を作るのに使う〈製作〉`, width: 360,
        groups: [{ label: "", options: fits.map(s => ({ value: s.id, body: `${s.name}（${s.system.levelTotal ?? s.system.level}レベル）` })) }] });
    return id ? { ...usage, baseSkillRef: { itemId: id } } : null;
}

/**
 * 購入判定で買うアイテムの分類(条件 purchase.cat.<分類> が読む。ファクトリーセル＝ドラッグの購入判定)。
 * @param {Item} doc 買うアイテム(辞典)
 * @returns {{majorCategory:string, minorCategory:string, additionalCategories:Array}}
 */
function purchaseItemDescriptor(doc) {
    const s = doc?.system ?? {};
    return { majorCategory: s.majorCategory ?? "", minorCategory: s.minorCategory ?? "",
        additionalCategories: foundry.utils.deepClone(s.additionalCategories ?? []) };
}

/**
 * カード判定の完了継続(ctx.purchase)。成功で辞典原本の複製を付与する。渡す相手(cc.recipients。〈差し入れ〉)がいれば、相手に取得させる。
 * 再判定は rerunOnSuccessOnly(失敗→成功の遷移でのみ付与・成功→失敗は表示のみ=手動除去)。
 * @param {object} cc 継続文脈
 * @param {{success: ?boolean}} result 判定結果
 * @param {{messageId?: ?string}} [env] 結果のカード(渡す相手がいるときに、渡した記録の目印にする)
 */
export async function resolvePurchaseFromCheck(cc, result, { messageId = null } = {}) {
    if (result?.success !== true) return;
    const actor = game.actors.get(cc?.actorId);
    if (!actor) return;
    if (cc.recipients?.length) return giveAcquiredOutfit(cc, messageId);
    const created = await grantPurchasedItem(actor, cc.uuid, cc.modSpec ?? null);
    if (created) ui.notifications.info(`${actor.name} は「${created.name}」を入手した。`);
}

/** 作ったアウトフィットを、相手それぞれに取得させる(〈差し入れ〉)。相手のシートに書き込めなければ RL に頼む。 */
async function giveAcquiredOutfit(cc, messageId) {
    const given = [];
    for (const { uuid, name } of cc.recipients) {
        try {
            const target = await fromUuid(uuid);
            if (game.user.isGM || target?.isOwner) await settleAcquiredOutfit({ messageId, uuid }, game.user);
            else await requestAuthority("acquiredOutfit", { messageId, uuid }, settleAcquiredOutfit);
            given.push(name);
        } catch (error) {
            ui.notifications.warn(`「${name}」に「${cc.itemName}」を渡せませんでした（${error?.message ?? error}）。`);
        }
    }
    if (given.length) ui.notifications.info(`${given.join("、")} は「${cc.itemName}」を入手した。`);
}

/**
 * 判定で作ったアウトフィットを、相手のシートに入れる(RL の代行の受け口を兼ねる)。何をだれに渡すかは、結果のカードの記録から読む。
 * 渡した印を相手に付けるので、同じカードからはひとり1回だけ。
 * @param {{messageId:string, uuid:string}} data uuid=渡す相手
 */
export async function settleAcquiredOutfit({ messageId, uuid }, _user) {
    const cc = game.messages.get(messageId)?.getFlag(SYSTEM_ID, "checkRecheck")?.purchase;
    if (!cc?.recipients?.some(r => r.uuid === uuid)) throw new Error("渡す相手が、結果のカードの記録にありません。");
    const key = `acquiredOutfit_${messageId}`;
    await withOwnedActor(uuid, game.user, async target => {
        if (target.getFlag(SYSTEM_ID, "resourceReceipts")?.[key]) return; // 渡し済み
        const created = await grantPurchasedItem(target, cc.uuid, cc.modSpec ?? null);
        if (!created) throw new Error("辞典のアウトフィットが見つかりません。");
        await target.update({ [receiptPath(key)]: { kind: "acquiredOutfit", itemId: created.id } });
    });
}

/**
 * 辞典原本の複製をアクターへ付与する(1判定=1個)。
 * 入手区分のフラグを立てる(経験点計上の免除・正本 Outfits.md): 通常(判定経由=カード判定・
 * カードなし特例・常時入手)は isCheckAcquired、プレアクト購入は isPre-play。
 * @param {Actor} actor 付与先
 * @param {string} uuid 辞典アイテムの uuid(live 解決)
 * @param {?object} modSpec 「改造して入手」の改造指定(null なら素の複製)
 * @param {{preAct?: boolean}} [opts] preAct=true でプレアクト購入として付与。
 * @returns {Promise<?Item>}
 */
export async function grantPurchasedItem(actor, uuid, modSpec = null, { preAct = false } = {}) {
    const doc = await fromUuid(uuid).catch(() => null);
    if (!doc) {
        ui.notifications.warn("購入対象の辞典アイテムを解決できず、付与できませんでした。");
        return null;
    }
    const data = doc.toObject();
    delete data._id;
    delete data.folder;
    data.sort = 0;
    if (preAct) data.system["isPre-play"] = true;
    else data.system.isCheckAcquired = true;
    // 「改造して入手」: 判定前に選択した改造項目を複製の改造記録へ書き込む
    if (modSpec?.param) {
        const rows = Array.isArray(data.system.modifications) ? data.system.modifications : [];
        data.system.modifications = [...rows, { param: modSpec.param, value: modSpec.value ?? 0, note: modSpec.note ?? "" }];
    }
    const [created] = await actor.createEmbeddedDocuments("Item", [data]);
    return created ?? null;
}

/** 常時入手・カードなし特例の結果カードを投稿する(カード判定の結果は check-result 側)。 */
async function postPurchaseCard(data) {
    const { actor, ...rest } = data;
    const content = await foundry.applications.handlebars.renderTemplate(
        "systems/tokyo-nova-axleration/templates/chat/purchase-result.hbs",
        {
            ...rest,
            isAlways: rest.mode === "always",
            // 差分値は成功時のみ(既存エンジンの規約=失敗時は算出されない・カード判定の結果カードと同じ)
            diffDisplay: rest.success === true && Number.isFinite(rest.diff)
                ? (rest.diff >= 0 ? `+${rest.diff}` : `${rest.diff}`) : null,
        },
    );
    await ChatMessage.create({ content, speaker: ChatMessage.getSpeaker({ actor }) });
}
