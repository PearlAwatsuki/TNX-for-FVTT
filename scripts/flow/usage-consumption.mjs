/**
 * @fileoverview 用途の消費先設定(consumeTargets)の解決・確認・適用。
 *
 * 消費の原則: 全ての使用回数消費は用途の消費先設定からのみ発生する。
 * 「親アイテムの自動消費」「コンボ参加技能の遠隔消費」(自動スキャン)はない——
 * 使用回数制限のある技能を組み合わせに参加させる場合は、その消費を用途に手動で設定する。
 * UI は D&D 5e の消費先(Consumption)設定を踏襲(行の追加/削除・消費量可変)。
 *
 * 消費先の種別(consumeTargets[].type):
 *   "item"        - アイテムの資源を消費。itemId 空="このアイテム自身"(用途の親)・値=同アクター内 Item ID。
 *                   resource="uses"(使用回数。神業も同じ) / "ammo"(残弾=射撃武器の弾数) /
 *                   "quantity"(個数=消費アイテム)。
 *   "actionRank"  - 実行アクターの AR。パリー等「AR を消費する」能力の
 *                   表現で、パリー専用の自動 AR−1 は無い=AR 消費もこの設定からのみ発生する。
 *                   **カット進行外は AR を消費できないため原則使用不可**(消費要求は進行外でも生きる・
 *                   支払えない=原則ブロック。チェックを外せば卓裁定で実行可)。
 *                   分身でも本体へ差し替えない(AR は実行アクター自身の戦闘リソース)。
 *   **負の量=回復**。リロード用途(タイミング: マイナー+残弾へのマイナス消費)はこれで表現する。
 *   itemId "@weapons"/"@weaponsFA" = その攻撃に使う武器の残弾(物理攻撃の用途)。辞典の技能の
 *   用途からはキャラクターの武器を指せないため、攻撃のときに使用武器へ解決する。通常の射撃では FA 武器の
 *   残弾は減らず、フルオート射撃では FA 武器の残弾だけが減る(FA 武器の残弾はフルオート射撃で0になる)。
 *
 * アイテムの資源は**使用回数・残弾・個数の3つ**。「武器を使用して攻撃する」で
 * 減る弾数と「アウトフィットを使用する」で減る使用回数はルール上まったく別の行為のため、
 * 1つの武器が両方の制限を同時に持ちうる。
 * 個数(消費アイテム)も同じ枠組みで消費する(**自動消費は無い**——消費先として選んだときだけ減る)。保持の形の違い(spent が増える/value が減る)は
 * ITEM_RESOURCES のアダプタに閉じ込め、解決も適用も一本の経路で扱う(分岐を二重に持たない)。
 *
 * カウンター種別(kind): "uses"/"ammo"/"quantity"=当該資源の増減 / "ar"=actionRank.value 減算。
 * 行の識別子(key)は `itemId:resource`——**同じアイテムの別資源が並びうる**ため itemId では
 * 一意にならない(チェックボックスの照合・適用の合流はすべて key 基準)。
 * 行の解決(resolveConsumeRows)は Foundry 非依存の純粋関数。
 * ダイアログ(promptConsumption)と適用(applyConsumptionPlan)のみ Foundry に依存する。
 *
 * 分身の使用回数共有(Troops.md): 分身アクターでの消費は、所有者参照から本体側の同一
 * 識別キーのアイテムへ解決を差し替える(resolveConsumeRows の getItem 差し替えで実現)。
 */

import { usesRemainingOf, usesSpendUpdate, resolveUsesMax } from "../data/item/uses.mjs";
import { buildFormulaData, evaluateFormulaSync, createEffectBonusEvaluator } from "../rules/tnx-formula.mjs";
import { formatSkillName } from "../core/identification.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { withOwnedActor, receiptPath } from "../core/authority-request.mjs";
import { availableBounty } from "./bounty-spending.mjs";
import { ammoMaxTotalOf, readFlag, collectActorEffectBuffs, gatherUsesFreeKeys, gatherBountyCostRows, bountyCostAfter } from "../data/item/helpers.mjs";
import { ATTACK_WEAPON_TARGETS, attackWeaponTargetResource } from "../rules/attack-weapons.mjs";
import { ListSelectionDialog, AmountInputDialog, confirmDialog, noticeDialog } from "../ui/tnx-dialog.mjs";
import { arFloorAllows } from "../rules/combat-progression.mjs";

export { ATTACK_WEAPON_TARGETS };

/** 消費先「この用途の使用回数」(用途が単独で持つ使用回数)。itemId のセンチネル → 表示名 */
export const USAGE_USES_TARGET = Object.freeze({ "@usage": "この用途の使用回数" });

/**
 * 用途の使用回数を消費した用途の配列(その用途の消費済みを 0〜最大値に収める。元の配列は変えない)。
 * @param {Array<object>} actions 用途の配列
 * @param {string} usageId
 * @param {number} amount 正=消費・負=回復
 * @param {number} max 最大値(評価済み)
 * @returns {Array<object>}
 */
export function usageUsesSpendActions(actions, usageId, amount, max) {
    return (actions ?? []).map(usage => usage?._id !== usageId ? usage
        : { ...usage, uses: { ...(usage.uses ?? {}), spent: Math.max(0, Math.min(max, (Number(usage.uses?.spent) || 0) + amount)) } });
}

/** 用途の使用回数の最大値(式は用途を持つ文書のデータで評価。評価できなければ 0)。 */
function usageUsesMax(usage, evaluate) {
    return resolveUsesMax(String(usage?.uses?.max ?? "").trim(), evaluate ?? (() => NaN));
}

/**
 * 消費できるアイテム資源。使用回数・残弾・個数の3つ。
 * 資源ごとに保持の形が違う(使用回数/残弾は消費済み spent が増える・個数は残数 value が減る)ため、
 * **差分を読み書きのアダプタに閉じ込め**、解決も適用も一本の経路で扱う(分岐を二重に持たない)。
 *   enabled   … その資源を管理しているか(オフのアイテムへの消費行は無害な no-op)
 *   remaining … 現在の残量 / max … 表示上の最大値
 *   update    … 消費量 amount(正=消費・負=回復)を適用した後の更新オブジェクト(0〜max でクランプ)
 * @type {Record<string, {label: string, enabled: Function, remaining: Function, max: Function, update: Function}>}
 */
const ITEM_RESOURCES = {
    // 最大値は**数値も式も受ける**ため、素値でなく実効値を読む。制限は複数ありうる
    //: 残りは制限ごとの残りの最小、表示の最大値はその最小を決めている制限のもの。
    // 使用は全ての制限で共有する(1回の消費でどの制限の消費済みも増える)
    uses: {
        label:     "使用回数",
        enabled:   (sys) => sys?.uses?.isLimit === true,
        remaining: (sys) => usesRemainingOf(sys)?.remaining ?? 0,
        max:       (sys) => usesRemainingOf(sys)?.max ?? 0,
        update:    (sys, amount) => usesSpendUpdate(sys, amount),
    },
    ammo: {
        label:     "残弾",
        enabled:   (sys) => sys?.ammo?.isLimit === true,
        remaining: (sys) => Math.max(0, ammoMaxTotalOf(sys) - (sys?.ammo?.spent ?? 0)),
        max:       (sys) => ammoMaxTotalOf(sys),
        update:    (sys, amount) => ({
            "system.ammo.spent": Math.max(amount >= 0 ? (sys?.ammo?.spent ?? 0) : 0,
                amount < 0 ? (sys?.ammo?.spent ?? 0) + amount : clampCounter((sys?.ammo?.spent ?? 0) + amount, ammoMaxTotalOf(sys))),
        }),
    },
    // 個数(消費アイテム)。使用回数/残弾と違い
    // **残数 value が直接減る**(常備化個数 max が上限)。自動消費は無く、増減はこの設定か手入力のみ。
    quantity: {
        label:     "個数",
        enabled:   (sys) => sys?.isConsumption === true,
        remaining: (sys) => Math.max(0, sys?.quantity?.value ?? 0),
        max:       (sys) => sys?.quantity?.max ?? 0,
        update:    (sys, amount) => ({
            "system.quantity.value": clampCounter((sys?.quantity?.value ?? 0) - amount, sys?.quantity?.max ?? 0),
        }),
    },
};

/** カウンターを 0〜max に収める(負の消費数=回復で max を超えないように)。 */
function clampCounter(next, max) {
    return Math.max(0, Math.min(max, next));
}

/** 消費先行の資源キー(未知の値は使用回数へ倒す)。 */
function resourceKeyOf(resource) {
    return ITEM_RESOURCES[resource] ? resource : "uses";
}

/**
 * 参加技能から消費行を導出する(Foundry 非依存)。
 * 規則: 使用回数制限(isLimit)つきの参加技能それぞれ×1(親は type="parent")。
 * 無条件の「親×1」既定行は置かない——
 * 制限の無い親の行は実行時 no-op の飾りでしかない。
 * これは**設定欄への可視の入力補助**であり、実行時の消費の権威は consumeTargets のまま
 * (「実行時の隠れた自動スキャン」とは別物)。設定失念による消費漏れを防ぐ。
 * @param {string} parentItemId 親アイテムの ID
 * @param {Array<{id:string, system:object}>} skills 参加技能(親を含んでよい)
 * @returns {Array<{type:string, itemId:string, amount:number}>}
 */
export function deriveConsumeTargets(parentItemId, skills) {
    return (skills ?? [])
        .filter(s => s.system?.uses?.isLimit === true)
        .map(s => ({
            type: "item",
            itemId: s.id === parentItemId ? "" : s.id,  // 空="このアイテム自身"
            resource: "uses",
            amount: 1,
        }));
}

/**
 * 本体側の同一能力を照合する(Foundry 非依存)。
 * 識別キー一致(同タイプ)を優先し、キーが無い/一致しない場合は名前一致にフォールバックする
 * (分身は本体とほぼ同一データ＝同じ辞典由来のコピー同士が識別キーで結ばれる規約)。
 * @param {Array<{id:string,type:string,name:string,system:object}>} candidates 本体側アイテム
 * @param {{type:string,name:string,system:object}} item 分身側アイテム
 * @returns {object|null} 一致した本体側アイテム。無ければ null
 */
export function matchSharedItem(candidates, item) {
    const key = item?.system?.identificationKey ?? "";
    if (key) {
        const byKey = (candidates ?? []).find(c => c.type === item.type && (c.system?.identificationKey ?? "") === key);
        if (byKey) return byKey;
    }
    return (candidates ?? []).find(c => c.type === item?.type && c.name === item?.name) ?? null;
}

/**
 * 分身(所有者参照つき)なら本体アクターを返す。それ以外は null(Foundry 依存)。
 * @param {Actor|null} actor
 * @returns {Actor|null}
 */
export function resolveBunshinOwner(actor) {
    if (actor?.type !== "troop" || actor.system?.troopMode !== "bunshin") return null;
    const uuid = actor.system?.ownerActorRef?.uuid ?? "";
    if (!uuid) return null;
    try { return fromUuidSync(uuid) ?? null; } catch { return null; }
}

/**
 * 実行アクターに応じて消費先行を解決する(Foundry 依存)。
 * 分身は使用回数を自分で管理せず**本体側カウンターを唯一の正本として共有**する(Troops.md)——
 * 消費・残数表示とも本体側の同一能力(matchSharedItem)へ差し替え、行に targetActorId=本体を
 * 付与する(適用は buildConsumptionPlan が targetActorId を優先)。照合できない行は
 * 分身ローカルの消費にフォールバックする(共有が成立しない旨はダイアログ表示で分かる)。
 * @param {Actor} actor 実行アクター
 * @param {Item} parentItem 用途を持つアイテム
 * @param {Array<object>} targets 用途の consumeTargets
 * @returns {Array<object>} resolveConsumeRows と同形の行(共有行は shared/targetActorId 付き)
 */
/** 消費先を識別キーで指す接頭辞(〈絶刀：影跳〉「〈絶刀〉の使用回数を1回分消費する」)。辞典の技能はアクターの
 * アイテム ID を持てないため、取得した先のアクターで識別キーから引く。 */
export const CONSUME_SKILL_KEY_PREFIX = "@skill:";

/** 消費先の itemId からアクターのアイテムを引く(ID、または `@skill:<識別キー>`)。 */
export function consumeTargetItem(actor, itemId) {
    if (!itemId) return null;
    if (itemId.startsWith(CONSUME_SKILL_KEY_PREFIX)) {
        const key = itemId.slice(CONSUME_SKILL_KEY_PREFIX.length);
        return Array.from(actor?.items?.values?.() ?? []).find(i => key && i?.system?.identificationKey === key) ?? null;
    }
    return actor?.items?.get?.(itemId) ?? null;
}

/**
 * 識別キーで指した消費先の表示名(用途シート)。取得していればその技能、していなければ辞典の名前。
 * @param {Actor|null} actor
 * @param {string} itemId 消費先の itemId
 * @param {Record<string,string>} dictNames 識別キー → 辞典の技能名
 * @returns {string} 識別キーの指定でなければ空
 */
export function consumeKeyTargetName(actor, itemId, dictNames = {}) {
    const id = String(itemId ?? "");
    if (!id.startsWith(CONSUME_SKILL_KEY_PREFIX)) return "";
    const item = consumeTargetItem(actor, id);
    const key = id.slice(CONSUME_SKILL_KEY_PREFIX.length);
    return formatSkillName(item?.name ?? dictNames?.[key] ?? key);
}

export function resolveConsumeRowsForActor(actor, parentItem, targets, { attackWeapons, usage, anyValues = {}, allowAfter = false,
    formulaResult = null, targetCount = null, checkContext = null } = {}) {
    // 使用回数を消費しない技能(uses.free.<識別キー>・〈霞斬りⅡ〉): その技能の使用回数の行を外す(0でも使える)
    const freeKeys = actor ? gatherUsesFreeKeys(collectActorEffectBuffs(actor), checkContext) : new Set();
    if (freeKeys.size) targets = (targets ?? []).filter(t => {
        // 【AR】を消費しない: 消費する行だけを外し、得る行(負の量)は残す
        if (t.type === "actionRank") return !(freeKeys.has("@ar") && !(Number(t.amount) < 0));
        if (t.type === "bounty" || resourceKeyOf(t.resource) !== "uses") return true;
        const item = t.itemId ? consumeTargetItem(actor, t.itemId) : parentItem;
        return !freeKeys.has(item?.system?.identificationKey);
    });
    // 消費数の式: 実行アクターと用途の親アイテムで評価する。解決後は判定の結果(formulaResult)も入る
    const amountCtx = { anyValues, allowAfter,
        // @targets＝この用途の対象の数(〈非合法セクション〉「［対象の数×5］点の報酬点を消費する」)
        evaluateAmount: (f) => evaluateFormulaSync(f, { ...buildFormulaData(actor, formulaResult, parentItem),
            ...(targetCount !== null ? { targets: targetCount } : {}) }) };
    // その技能の使用で消費する報酬点への修正(uses.bountyCost.<識別キー>・〈調停者〉＝－1・最低1)
    if (actor && (targets ?? []).some(t => t?.type === "bounty")) {
        const buffs = collectActorEffectBuffs(actor);
        targets = targets.map(t => {
            if (t?.type !== "bounty") return t;
            const key = (t.itemId ? consumeTargetItem(actor, t.itemId) : parentItem)?.system?.identificationKey;
            if (!key) return t;
            const rows = gatherBountyCostRows(buffs, key, createEffectBonusEvaluator(actor));
            if (!rows.length) return t;
            const base = typeof t.amount === "number" ? t.amount : Number(amountCtx.evaluateAmount(t.amount));
            return Number.isFinite(base) ? { ...t, amount: bountyCostAfter(base, rows) } : t;
        });
    }
    // 用途の使用回数: 用途を持つ文書(アイテムか、組み合わせならアクター)の上で数える。分身でも差し替えない
    const usageCtx = usage?._id ? (() => {
        const onItem = parentItem?.system?.actions?.some?.(u => u?._id === usage._id);
        const host = onItem ? parentItem : (actor?.system?.actions?.some?.(u => u?._id === usage._id) ? actor : null);
        const stored = host?.system?.actions?.find(u => u?._id === usage._id) ?? usage;
        return { usage: stored, usageHostId: host === actor ? "" : (host?.id ?? parentItem?.id ?? ""),
            evaluate: (f) => evaluateFormulaSync(f, buildFormulaData(actor, null, host === actor ? null : (host ?? parentItem))) };
    })() : {};
    // AR は実行アクター自身の戦闘リソース(分身でも本体へ差し替えない)。メインプロセスの行動者か、
    // このプロセスの終了時に消費が決まっている分(pending)も渡す
    const ar = actor?.system?.actionRank ?? null;
    const state = globalThis.game?.combat?.actorArState?.(actor) ?? null;
    const actionRank = ar ? { inCombat: ar.inCombat, value: ar.value, maxTotal: ar.maxTotal,
        asMain: state?.asMain === true, pending: state?.pending ?? 0 } : null;
    const bountyData = targets?.some(t => t.type === "bounty") && actor
        ? { available: availableBounty(actor) } : null;
    const owner = resolveBunshinOwner(actor);
    if (!owner) {
        return resolveConsumeRows(targets, {
            parentItem,
            getItem: (id) => consumeTargetItem(actor, id),
            actionRank,
            bounty: bountyData,
            attackWeapons,
            ...usageCtx,
            ...amountCtx,
        });
    }
    const ownerItems = owner.items.contents ?? [];
    const redirectedIds = new Set();
    const redirect = (localItem) => {
        if (!localItem) return null;
        const counterpart = matchSharedItem(ownerItems, localItem);
        if (counterpart) {
            redirectedIds.add(counterpart.id);
            return counterpart;
        }
        return localItem; // 本体に同一能力が無い場合はローカル消費にフォールバック
    };
    // 使用武器の残弾は武器ごとの弾数なので、分身でも本体へ差し替えない
    const rows = resolveConsumeRows(targets, {
        parentItem: redirect(parentItem),
        getItem: (id) => redirect(consumeTargetItem(actor, id)),
        actionRank,
        bounty: bountyData,
        attackWeapons,
        ...usageCtx,
        ...amountCtx,
    });
    for (const row of rows) {
        if (row.itemId && redirectedIds.has(row.itemId)) {
            row.targetActorId = owner.id;
            row.shared = true;
            row.sharedOwnerName = owner.name;
        }
    }
    return rows;
}

/**
 * 攻撃の消費先に、使用武器の使用回数を足す(Foundry 非依存)。
 * 「この武器は1アクトに3回使用可能」(龍咆・甲破など)の武器は、攻撃に使うたびに使用回数を1消費する。
 * 攻撃は技能の用途から行うため、用途の消費先には武器の使用回数が無い。武器の「攻撃に使うたびに使用回数を
 * 消費する」(consumeUsesOnAttack)がオンで使用回数のある使用武器ごとに行を足す(用途がすでにその武器の
 * 使用回数を消費する=武器自身の用途なら足さない)。使用回数が攻撃と別の使い方の回数の武器(イージーローダーの
 * 弾倉交換・リスラッシュの［故障］の無効・深化効果の用途など)はオフのまま。足した行は消費先の後ろに並ぶので、
 * 用途の行番号(@consumed.<行番号>)は変わらない
 * @param {Array<object>} targets 用途の consumeTargets
 * @param {Array<{id:string, system:object}>|undefined} attackWeapons その攻撃に使う武器(攻撃のときだけ)
 * @param {{id:string}|null} parentItem 用途を持つアイテム
 * @returns {Array<object>}
 */
export function withAttackWeaponUses(targets, attackWeapons, parentItem) {
    const list = targets ?? [];
    if (!Array.isArray(attackWeapons) || !attackWeapons.length) return list;
    const consumesUsesOf = (id) => list.some(t => (t.type || "item") === "item" && resourceKeyOf(t.resource) === "uses"
        && (t.itemId ? t.itemId === id : parentItem?.id === id));
    const extra = attackWeapons
        .filter(w => w?.system?.consumeUsesOnAttack === true && ITEM_RESOURCES.uses.enabled(w.system)
            && !consumesUsesOf(w.id))
        .map(w => ({ type: "item", itemId: w.id, resource: "uses", amount: 1 }));
    return extra.length ? [...list, ...extra] : list;
}

/**
 * 消費先設定の行を解決する(Foundry 非依存)。
 * @param {Array<{type?:string, itemId?:string, amount?:number}>} targets 用途の consumeTargets
 * @param {object} ctx
 * @param {{id:string, type:string, name:string, system:object}|null} ctx.parentItem 用途を持つアイテム
 * @param {(itemId:string) => ({id:string, type:string, name:string, system:object}|null|undefined)} ctx.getItem
 *        同アクター内のアイテム解決(分身共有ではここが本体側へ差し替わる)
 * @param {object|null} [ctx.actionRank]
 * @param {object|null} [ctx.bounty]
 * @param {Array<{id:string, name:string, system:object}>} [ctx.attackWeapons] その攻撃に使う武器(攻撃のときだけ)
 * @returns {Array<object>} 解決済み行。消費可能行は kind/remaining/maxDisplay を持つ。
 *          inert=true は無害な no-op(親に制限なし等)、problem は設定不備(消費されない)
 */
export function resolveConsumeRows(targets, { parentItem, getItem, actionRank = null, bounty = null, attackWeapons,
    usage = null, usageHostId = undefined, evaluate = null, evaluateAmount = null, anyValues = {}, allowAfter = false } = {}) {
    const resolveTarget = (t, type, amount) => {
        // AR の消費: 対象アイテムを持たない=実行アクターの AR(行動時に減る)。
        // カット進行外(inCombat でない)は AR を消費できない=残量 0 扱いで原則ブロック。
        // **AR を0未満になるように消費することはできない**(基本原則): 払える量(remaining)は、今の AR から
        // このプロセスの終了時に消費が決まっている分(pending)を引いた残り。メインプロセスの行動者(asMain)は
        // その手番中は AR をコストにする用途を使えない。
        // itemId はチェックボックス識別用のセンチネル(実アイテム ID と衝突しない)
        if (type === "actionRank") {
            const inCombat = actionRank?.inCombat === true;
            const asMain = inCombat && actionRank?.asMain === true;
            const pending = inCombat ? Math.max(0, Number(actionRank?.pending) || 0) : 0;
            const current = Math.max(0, Number(actionRank?.value) || 0);
            return {
                type, kind: "ar", amount, key: "@ar", itemId: "@ar", label: "AR",
                remaining: inCombat && !asMain ? Math.max(0, current - pending) : 0,
                current,
                pending,
                maxDisplay: actionRank?.maxTotal ?? 0,
                outOfCombat: !inCombat,
                asMain,
            };
        }
        // 報酬点の消費: アクターの報酬点(bountyBase + bounty)を消費する。
        // AR と同様にアクター直属のリソース。分身でも本体へ差し替えない。
        if (type === "bounty") {
            const base = Number(bounty?.bountyBase ?? 0);
            const current = Number(bounty?.bounty ?? 0);
            const effective = bounty?.available ?? Math.max(0, base + current);
            return {
                type, kind: "bounty", amount, key: "@bounty", itemId: "@bounty",
                label: "報酬点",
                remaining: effective,
                maxDisplay: effective,
            };
        }
        // 使用武器の残弾: 攻撃に使う武器ごとの行に開く。通常の射撃は FA 不可の武器、
        // フルオート射撃は FA 可能な武器(実効値)。減らす武器が無ければ無消費
        // この用途の使用回数: 用途の uses(max が空なら制限なし=無消費)。行の itemId は用途を持つ
        // アイテム(組み合わせはアクター=空)、usageId で用途を指す
        if (Object.hasOwn(USAGE_USES_TARGET, t.itemId ?? "")) {
            const hostId = usageHostId ?? parentItem?.id ?? "";
            if (!usage?._id || String(usage.uses?.max ?? "").trim() === "") {
                return [{ type, amount, resource: "uses", key: "@usage:uses", itemId: "@usage", label: USAGE_USES_TARGET["@usage"], inert: true }];
            }
            const max = usageUsesMax(usage, evaluate);
            return [{ type, kind: "usageUses", amount, resource: "uses", key: `${hostId || "actor"}:usage:${usage._id}`,
                itemId: hostId, usageId: usage._id, label: parentItem?.name ?? "",
                resourceLabel: USAGE_USES_TARGET["@usage"],
                remaining: Math.max(0, max - (Number(usage.uses?.spent) || 0)), maxDisplay: max }];
        }
        // 使用武器の個数: 使用武器のうち消費アイテムのもの(使い捨ての武器)ごとの行に開く
        if (Object.hasOwn(ATTACK_WEAPON_TARGETS, t.itemId ?? "")) {
            const resource = attackWeaponTargetResource(t.itemId);
            const res = ITEM_RESOURCES[resource];
            const fullAuto = t.itemId === "@weaponsFA";
            const rows = (Array.isArray(attackWeapons) ? attackWeapons : [])
                .filter(w => res.enabled(w?.system) && (resource !== "ammo" || readFlag(w.system, "isFullAuto") === fullAuto))
                .map(w => ({
                    type, kind: resource, amount, resource, key: `${w.id}:${resource}`, itemId: w.id, label: w.name,
                    resourceLabel: res.label,
                    remaining: res.remaining(w.system),
                    maxDisplay: res.max(w.system),
                }));
            return rows.length ? rows : [{ type, amount, resource, key: `${t.itemId}:${resource}`, itemId: t.itemId,
                label: ATTACK_WEAPON_TARGETS[t.itemId], inert: true }];
        }
        // 資源: 使用回数(神業も同じ)/残弾。同型のため field 差し替えで解決する。
        // key は行の識別子——**同じアイテムの別資源が並びうる**ため itemId では一意にならない
        // (例: 射撃武器の攻撃用途が「残弾×1」と「使用回数×1」を同時に消費する)
        const resource = resourceKeyOf(t.resource);
        const res = ITEM_RESOURCES[resource];
        // type="item": itemId 空="このアイテム自身"(用途の親)・値=同アクター内アイテム
        const item = t.itemId ? (getItem?.(t.itemId) ?? null) : parentItem;
        if (!item) {
            return {
                type, amount, resource, key: `${t.itemId ?? ""}:${resource}`, itemId: t.itemId ?? "",
                label: "(対象が見つかりません)", problem: "notFound",
            };
        }
        const key = `${item.id}:${resource}`;
        // その資源を管理していないアイテム(使用回数制限なし・自動給弾・非消費アイテム)への
        // 消費行は無害な no-op として扱う(設定不備の警告は出さない)
        if (!res.enabled(item.system)) {
            return { type, amount, resource, key, itemId: item.id, label: item.name, inert: true };
        }
        return {
            type, kind: resource, amount, resource, key, itemId: item.id, label: item.name,
            resourceLabel: res.label,
            remaining: res.remaining(item.system),
            maxDisplay: res.max(item.system),
        };
    };
    return (targets ?? []).flatMap((t, position) => {
        const type = t.type || "item";
        // 消費数は式: 0/負値(=回復・獲得)も許容。空は 1。
        // 行は配列番号(index)を持つ(@consumed.<行番号> の識別)。@any は使用時に点数を決める(anyValues)。
        // 解決後(after)は判定を行う用途の判定の経路だけ(allowAfter)。それ以外は解決前として扱う
        const index = Number.isInteger(t.index) ? t.index : position;
        const after = allowAfter && t.timing === "after";
        const anyValue = Number.isFinite(anyValues?.[index]) ? anyValues[index] : null;
        // 判定の結果を読む解決後の量は、使用時には決めない(Foundry は判定前の @achievement 等を 0 と評価する)
        const resultBound = after && RESULT_REFERENCE.test(String(t.amount ?? ""));
        const evaluateAt = (v) => resultBound
            ? (/@any\b/.test(String(t.amount)) && v === null ? { amount: null, needsAny: true } : { amount: null })
            : resolveConsumeAmount(t.amount, evaluateAmount, v);
        const resolved = evaluateAt(anyValue);
        return [resolveTarget(t, type, resolved.amount)].flat().map(row => {
            const next = { ...row, index };
            if (after) next.after = true;
            if (anyValue !== null) next.anyValue = anyValue;
            if (resolved.needsAny) {
                next.needsAny = true;
                next.resolveAny = (v) => evaluateAt(v).amount;
            }
            // 解決後の行は判定の結果を参照できる(判定前に評価できなくても設定不備にしない)
            if (resolved.error && !after && !row.inert && !row.problem) next.problem = "amount";
            return next;
        });
    });
}

/** 判定の結果を読む参照キー(解決後の量だけが使える) */
const RESULT_REFERENCE = /@(achievement|diff|card|consumed)\b/;

/**
 * 消費行の消費数(式)を評価する。数・数字の文字列はそのまま、空は 1。
 * `@any` を含む式は点数(anyValue)が決まるまで量を持たない(needsAny)。評価できない式は error。端数は切り捨て
 * @param {string|number} formula
 * @param {((formula:string) => number|null)|null} evaluate
 * @param {number|null} [anyValue] 使用時に決めた任意の点数
 * @returns {{amount:number|null, needsAny?:true, error?:true}}
 */
export function resolveConsumeAmount(formula, evaluate, anyValue = null) {
    if (typeof formula === "number") return { amount: Number.isFinite(formula) ? Math.trunc(formula) || 0 : 1 };
    const text = String(formula ?? "").trim();
    if (!text) return { amount: 1 };
    if (/^-?\d+$/.test(text)) return { amount: Number(text) };
    const hasAny = /@any\b/.test(text);
    if (hasAny && !Number.isFinite(anyValue)) return { amount: null, needsAny: true };
    const value = evaluate?.(hasAny ? text.replace(/@any\b/g, `(${Math.trunc(anyValue)})`) : text);
    return Number.isFinite(value) ? { amount: Math.trunc(value) || 0 } : { amount: null, error: true };
}

/**
 * 解決前に消費した点数を、用途の消費行の配列番号ごとに足す(`@consumed.<行番号>`)。
 * 消費しなかった行(チェックを外した・資源を持たない)は 0。使用武器ごとに開いた行は合計する
 * @param {Array<object>} plan 消費の計画(行は index を持つ)
 * @param {number} count 用途の消費行の数
 * @returns {Record<number, number>}
 */
export function consumedAmountsOf(plan, count = 0) {
    const out = {};
    for (let i = 0; i < count; i++) out[i] = 0;
    for (const row of plan ?? []) {
        if (row?.after || !Number.isInteger(row?.index)) continue;
        out[row.index] = (out[row.index] ?? 0) + (Number(row.amount) || 0);
    }
    return out;
}

/**
 * 解決後の消費を行うか。成功したとき。目標値の無い判定(成否が決まらない)は、
 * ファンブルとスート不一致を除いて行う
 * @param {{success?:boolean|null, fumble?:boolean, suitMismatch?:boolean}|null} result
 * @returns {boolean}
 */
export function afterConsumptionApplies(result) {
    if (!result || result.fumble || result.suitMismatch) return false;
    return result.success !== false;
}

/**
 * 解決後の消費の計画。判定の結果で評価し直した行のうち、使用時に同意した行(index と key)だけ。
 * 足りない行・量の決まらない行は消費せずに skipped へ回す(システムは止めない・戻すのは卓)。量 0 は何もしない
 * @param {Array<object>} rows 結果を入れて解決し直した行
 * @param {Array<{index:number, key:string}>} agreed 使用時に同意した解決後の行
 * @param {string} fallbackActorId
 * @returns {{plan: Array<object>, skipped: Array<object>}}
 */
export function buildAfterConsumptionPlan(rows, agreed, fallbackActorId) {
    const keys = new Set((agreed ?? []).map(r => `${r.index}|${r.key}`));
    const plan = [];
    const skipped = [];
    for (const row of rows ?? []) {
        if (row.inert || !row.kind) continue;
        if (!keys.has(`${row.index}|${row.key ?? row.itemId}`)) continue;
        if (row.problem || !Number.isFinite(row.amount) || (row.remaining ?? 0) < row.amount) { skipped.push(row); continue; }
        if (row.amount === 0) continue;
        plan.push({
            actorId: row.targetActorId ?? fallbackActorId,
            itemId:  row.itemId,
            kind:    row.kind,
            ...(row.usageId ? { usageId: row.usageId } : {}),
            amount:  row.amount,
            index:   row.index,
        });
    }
    return { plan, skipped };
}

/**
 * 解決済み行から消費プラン(適用可能な平データ)を組む(Foundry 非依存)。
 * チェック済み(checkedKeys に行の key が含まれる)の消費可能行のみ。残量不足はエラーを返す。
 * **照合は key**(=`itemId:resource`)——同じアイテムの使用回数と残弾が並ぶ場合があり、
 * itemId で照合すると両方まとめてオン/オフされてしまう(残弾の再導入で顕在化)。
 * @param {Array<object>} rows resolveConsumeRows の結果
 * @param {Set<string>} checkedKeys 消費に同意した行の key 集合
 * @param {string} fallbackActorId 行に targetActorId が無い場合のアクター ID
 * @returns {{plan: Array<{actorId:string,itemId:string,kind:string,amount:number}>}|{shortage: object}}
 */
export function buildConsumptionPlan(rows, checkedKeys, fallbackActorId) {
    const plan = [];
    for (const row of rows) {
        if (row.inert || row.problem || !row.kind) continue;
        if (!checkedKeys.has(row.key ?? row.itemId)) continue;
        // 解決後の行は、足りるかどうかを解決後に見る
        if (!row.after && !Number.isFinite(row.amount)) continue;
        if (!row.after && (row.remaining ?? 0) < row.amount) return { shortage: row };
        plan.push({
            actorId: row.targetActorId ?? fallbackActorId,
            itemId:  row.itemId,
            kind:    row.kind,
            ...(row.usageId ? { usageId: row.usageId } : {}),
            amount:  row.amount,
            ...(Number.isInteger(row.index) ? { index: row.index } : {}),
            ...(Number.isFinite(row.anyValue) ? { anyValue: row.anyValue } : {}),
            ...(row.after ? { after: true, key: row.key ?? row.itemId } : {}),
        });
    }
    return { plan };
}

/**
 * 消費の確認ダイアログの題。行う行の資源を、消費・回復(アイテム)・獲得(AR・報酬点)ごとに
 * まとめる(例: 「残弾の回復」「使用回数・AR の消費・報酬点の獲得」)。行う行が無ければ「消費」。
 * @param {Array<object>} rows resolveConsumeRows の結果
 * @returns {string}
 */
export function consumptionTitle(rows) {
    const groups = { 消費: [], 回復: [], 獲得: [] };
    for (const r of (rows ?? []).filter(r => !r.inert && !r.problem && r.kind)) {
        const actorRes = r.kind === "ar" || r.kind === "bounty";
        const res = r.kind === "ar" ? "AR" : r.kind === "bounty" ? "報酬点" : (r.resourceLabel ?? "使用回数");
        const verb = r.amount < 0 ? (actorRes ? "獲得" : "回復") : "消費";
        if (!groups[verb].includes(res)) groups[verb].push(res);
    }
    const parts = Object.entries(groups).filter(([, list]) => list.length)
        .map(([verb, list]) => `${list.join("・")}${/[A-Za-z]$/.test(list.at(-1)) ? " " : ""}の${verb}`);
    return parts.join("・") || "消費";
}

/**
 * 消費確認ダイアログ(D&D 方式)。消費可能行が無ければダイアログを出さず空プランを返す。
 * 原則ブロック: チェック済みで残量不足の行があれば起動不可(チェックを外せば消費せず実行可)。
 * 題は行う行から組み立て(consumptionTitle)、name を添える。
 * @param {Actor} actor 実行アクター
 * @param {Array<object>} rows resolveConsumeRows の結果
 * @param {{name?: string, majorAction?: boolean, freeArSkills?: Array<string>}} options freeArSkills=組み合わせれば【AR】を
 *   消費しなくなる技能の名前(断るダイアログで案内する)
 * @returns {Promise<Array<object>|null>} 消費プラン(空=消費なし)。null=キャンセル/ブロック
 */
export async function promptConsumption(actor, rows, { name = "", majorAction = false, freeArSkills = [] } = {}) {
    // 任意の点数(@any): 先に行ごとの点数を決める(使用武器ごとに開いた行は同じ点数)
    const anyByIndex = new Map();
    for (const r of (rows ?? []).filter(r => r.needsAny && !r.inert && !r.problem && r.kind)) {
        if (anyByIndex.has(r.index)) continue;
        // 負の量の式(-@any 等)は獲得・回復の行(報酬点を得る品)。1 を入れて負になれば獲得と書く
        const gain = Number(r.resolveAny?.(1)) < 0;
        const label = r.kind === "ar" || r.kind === "bounty" ? `${gain ? "獲得する" : "消費する"}${r.label}`
            : gain ? `回復する「${r.label}」の${r.resourceLabel ?? "使用回数"}`
                : `「${r.label}」から消費する${r.resourceLabel ?? "使用回数"}`;
        const value = await AmountInputDialog.prompt({ title: name ? `${label}: ${name}` : label, label,
            initialValue: 1, min: 0, max: 999, okLabel: "決定" });
        if (value === null) return null;
        anyByIndex.set(r.index, value);
    }
    if (anyByIndex.size) {
        rows = rows.map(r => {
            if (!r.needsAny || !anyByIndex.has(r.index)) return r;
            const { needsAny: _n, resolveAny, ...rest } = r;
            const anyValue = anyByIndex.get(r.index);
            const amount = resolveAny(anyValue);
            return { ...rest, anyValue, amount, ...(amount === null && !r.after ? { problem: "amount" } : {}) };
        });
    }
    const consumable = (rows ?? []).filter(r => !r.inert && !r.problem && r.kind);
    const title = name ? `${consumptionTitle(rows)}: ${name}` : consumptionTitle(rows);
    const problems   = (rows ?? []).filter(r => r.problem);
    // AR の消費は0未満にできない(基本原則)。行えない場合はダイアログを出して止める
    // (消費チェックを外して実行する経路にはしない)。メインプロセスの行動者は、その手番中は AR をコストにする
    // 用途を使えない。メジャーアクション(majorAction)は、その分の AR も合わせて0未満にならないこと。
    const freeArHint = freeArSkills.length ? `<p>用途の「組み合わせ技能」に${foundry.utils.escapeHTML(freeArSkills.map(n => `〈${n}〉`).join("か"))}を加えておくと、【AR】を消費せずに使用できます。</p>` : "";
    const arRow = consumable.find(r => r.kind === "ar" && !r.after && r.amount > 0 && !r.outOfCombat);
    if (arRow?.asMain) {
        await noticeDialog({ title: "AR を消費できません",
            content: "<p>メインプロセス中は、AR を消費する能力を使用できません。</p>" + freeArHint });
        return null;
    }
    if (majorAction && game.combat?.constructor?.canPerformMajorAction?.(actor, { arCost: arRow?.amount ?? 0 }) === false) {
        await noticeDialog({ title: "メジャーアクションを行えません",
            content: `<p>AR が足りないため、メジャーアクションを行えません（現在の AR ${Number(actor?.system?.actionRank?.value) || 0}）。</p>` });
        return null;
    }
    if (arRow && arRow.remaining < arRow.amount) {
        await noticeDialog({ title: "AR を消費できません",
            content: `<p>AR が足りないため、この能力は使用できません（現在の AR ${arRow.current}・必要 ${arRow.amount + arRow.pending}）。</p>${freeArHint}` });
        return null;
    }
    if (!consumable.length && !problems.length) return [];

    const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
    const PROBLEM_LABEL = {
        notFound: "対象が見つかりません",
        amount:   "消費数の式を評価できません",
    };
    // ラベルは**素のテキスト**で組む(エスケープは ListSelectionDialog が行う)
    const options = consumable.map(r => {
        const amountLabel = r.amount > 1 ? `×${r.amount}` : "";
        // 解決後の行: 成否が決まって効果が確定した時に消費する。量は結果で決まることがある
        const afterLabel = r.after ? "（解決後）" : "";
        const sharedLabel = r.shared ? `（本体「${r.sharedOwnerName}」と共有）` : "";
        // AR 行は資源名でなくアクターの AR を消費する文言にする。
        // 資源名は行が持つ(使用回数/残弾)。消費(正)/回復(負=リロード等)で文言を分ける
        const resLabel = r.resourceLabel ?? "使用回数";
        return {
            value:   r.key ?? r.itemId,
            checked: true,
            // 負の量の AR は獲得(確定で AR へ足す・カット進行外は何もしない)
            // 量が判定の結果で決まる解決後の行は、消費か獲得かもまだ決まらない
            label: r.amount === null
                ? `${r.kind === "ar" || r.kind === "bounty" ? r.label : `「${r.label}」の${resLabel}`}（解決後・量は判定の結果で決まる）${sharedLabel}`
                : (r.kind === "ar"
                    ? (r.amount < 0 ? `AR を獲得×${-r.amount}` : `AR を消費×${r.amount}`)
                    : r.kind === "bounty"
                        // 負の量は報酬点の獲得(確定で報酬点へ足す)
                        ? (r.amount < 0 ? `報酬点を獲得×${-r.amount}` : `報酬点を消費×${r.amount}`)
                        : r.amount < 0
                            ? `「${r.label}」の${resLabel}を回復${r.amount < -1 ? `×${-r.amount}` : ""}${sharedLabel}`
                            : `「${r.label}」の${resLabel}を消費${amountLabel}${sharedLabel}`) + afterLabel,
            // カット進行外は消費不可(残量 0 扱い=原則ブロック)である旨を残量欄に示す
            trailing: r.kind === "ar" && r.outOfCombat
                ? (r.amount < 0 ? "カット進行外（獲得しない）" : "カット進行外（消費不可）")
                // AR・報酬点の獲得は残りでなく今の値を示す
                : r.kind === "ar"
                    ? `${r.amount < 0 ? "現在" : "残り"} ${r.current}/${r.maxDisplay}`
                    : r.kind === "bounty" && r.amount < 0
                        ? `現在 ${r.remaining}`
                        : `残り ${r.remaining}/${r.maxDisplay}`,
            trailingWarn: !r.after && r.remaining < r.amount,
        };
    });
    // 消費先を解決できない行は選ばせず、注記として並べる
    const extraHtml = problems.map(r =>
        `<div class="tnx-uses-row tnx-uses-problem"><span>「${esc(r.label)}」: `
        + `${PROBLEM_LABEL[r.problem] ?? "消費先を解決できません"}（消費されません）</span></div>`).join("");

    const picked = await ListSelectionDialog.prompt({
        title, options, extraHtml,
        note:         consumable.some(r => r.amount < 0)
            ? "チェックを外した行は行わずに実行します。" : "チェックを外すと消費せずに実行します。",
        multi:        true,
        width:        400,
        confirmLabel: "実行する",
    });
    // 中止(キャンセル / × で閉じる)は null。`!result` で見ると、DialogV2 は
    // コールバックの戻り値が無いと action 文字列("cancel")を返すため中止と判定されず、
    // `new Set("cancel")` が一致しないまま**消費せずに実行**へ進む恐れがあった
    if (picked === null) return null;

    const built = buildConsumptionPlan(rows, new Set(picked), actor?.id ?? "");
    if (built.shortage) {
        const s = built.shortage;
        ui.notifications.warn(s.kind === "ar"
            ? (s.outOfCombat
                ? "カット進行外のため AR を消費できません（AR を消費する能力はカット進行中にのみ使用できます）。消費チェックを外すと実行できます。"
                : `AR が足りません（残り ${s.current ?? s.remaining}・消費 ${s.amount}）。消費チェックを外すと実行できます。`)
            : s.kind === "bounty"
                ? `報酬点が足りません（残り ${s.remaining}・消費 ${s.amount}）。消費チェックを外すと実行できます。`
                : `「${s.label}」の${s.resourceLabel ?? "使用回数"}が足りません（残り ${s.remaining}・消費 ${s.amount}）。消費チェックを外すと実行できます。`);
        return null;
    }
    const paymentId = foundry.utils.randomID();
    return built.plan.map(row => ({ ...row, paymentId,
        actorUuid: row.actorId === actor.id ? actor.uuid : game.actors.get(row.actorId)?.uuid }));
}

/**
 * 計画ごとの確定値。同じ文書の資源と領収記録を一緒に保存する。確定時点の残量で再確認し、
 * 同意した量を払えなければ例外にする(効果を成立させない)。
 */
export function settleUsageCost({ uuid, id, rows }, user) {
    const path = receiptPath(id);
    return withOwnedActor(uuid, user, async actor => {
        const signature = JSON.stringify(rows.map(r => [r.kind, r.itemId ?? null, r.amount, ...(r.usageId ? [r.usageId] : [])]));
        const previous = actor.getFlag(SYSTEM_ID, "resourceReceipts")?.[id];
        if (previous && (previous.kind !== "cost" || previous.signature !== signature || previous.user !== user.id))
            throw new Error("用途コストの決済IDが一致しません。");
        if (previous?.complete) return;
        const recorded = () => actor.getFlag(SYSTEM_ID, "resourceReceipts")?.[id];
        try {
            const totals = new Map();
            for (const { kind, itemId, amount, usageId } of rows) {
                if (!Number.isSafeInteger(amount) || !(kind === "ar" || kind === "bounty" || kind === "usageUses" || Object.hasOwn(ITEM_RESOURCES, kind)))
                    throw new Error("用途コストが不正です。");
                const key = JSON.stringify(kind === "usageUses" ? [kind, itemId ?? "", usageId ?? ""]
                    : [kind, Object.hasOwn(ITEM_RESOURCES, kind) ? itemId : null]);
                totals.set(key, (totals.get(key) ?? 0) + amount);
            }
            const actorUpdate = {};
            const items = new Map();
            for (const [key, amount] of totals) {
                const [kind, itemId, usageId] = JSON.parse(key);
                if (kind === "usageUses") {
                    // 用途の使用回数: 用途を持つ文書(アイテム、空ならアクター)の system.actions を更新する
                    const host = itemId ? actor.items.get(itemId) : actor;
                    if (itemId && host?.getFlag(SYSTEM_ID, "resourceReceipts")?.[id]?.signature === signature) continue;
                    if (!itemId && previous) continue;
                    const pending = itemId ? items.get(itemId) : actorUpdate;
                    const actions = pending?.["system.actions"] ?? host?.system?.actions;
                    const usage = actions?.find?.(u => u?._id === usageId);
                    const max = usageUsesMax(usage, (f) => evaluateFormulaSync(f, buildFormulaData(actor, null, itemId ? host : null)));
                    if (!usage || String(usage.uses?.max ?? "").trim() === "" || Math.max(0, max - (Number(usage.uses?.spent) || 0)) < amount)
                        throw new Error(`${host?.name ?? itemId}の${USAGE_USES_TARGET["@usage"]}を確定できません。`);
                    const next = usageUsesSpendActions(actions, usageId, amount, max);
                    if (itemId) {
                        const update = items.get(itemId) ?? { _id: itemId, [path]: { signature } };
                        update["system.actions"] = next;
                        items.set(itemId, update);
                    } else actorUpdate["system.actions"] = next;
                    continue;
                }
                if (kind === "ar") {
                    if (previous || amount === 0) continue;
                    // 負の量は獲得(〈リブート〉「【AR】に＋1する」)。カット進行外は AR を持たないので何もしない
                    if (amount < 0) {
                        if (actor.system.actionRank?.inCombat) actorUpdate["system.actionRank.value"] = actor.system.actionRank.value - amount;
                        continue;
                    }
                    // 用途のコストとしての AR は行動時にその場で減らす。AR は0未満にできない:
                    // このプロセスの終了時に消費が決まっている分も合わせて確かめる。メインプロセスの行動者は
                    // その手番中は払えない。確定時点で改めて確かめる
                    const ar = actor.system.actionRank;
                    if (!ar?.inCombat) throw new Error("カット進行が終わったため AR を消費できません。");
                    const state = game.combat?.actorArState?.(actor);
                    if (state?.asMain) throw new Error("メインプロセス中は AR を消費する能力を使用できません。");
                    if (!arFloorAllows({ current: ar.value, pending: state?.pending ?? 0, extra: amount }))
                        throw new Error("AR が足りません。");
                    actorUpdate["system.actionRank.value"] = ar.value - amount;
                } else if (kind === "bounty") {
                    if (previous) continue;
                    if (availableBounty(actor) < amount) throw new Error("同意した報酬点を全額支払えません。");
                    actorUpdate["system.bounty"] = Math.max(-(actor.system.bountyBase ?? 0), (actor.system.bounty ?? 0) - amount);
                } else {
                    const item = actor.items.get(itemId);
                    if (item?.getFlag(SYSTEM_ID, "resourceReceipts")?.[id]?.signature === signature) continue;
                    const resource = ITEM_RESOURCES[kind];
                    if (!item || !resource.enabled(item.system) || resource.remaining(item.system) < amount)
                        throw new Error(`${item?.name ?? itemId}の${resource.label}を確定できません。`);
                    const update = items.get(itemId) ?? { _id: itemId, [path]: { signature } };
                    Object.assign(update, resource.update(item.system, amount));
                    items.set(itemId, update);
                }
            }
            if (!previous) {
                await actor.update({ ...actorUpdate, [path]: { kind: "cost", user: user.id,
                    signature, rows, complete: items.size === 0 } });
                if (recorded()?.signature !== signature) throw new Error("アクターの用途コスト記帳を確認できません。");
            }
            if (items.size) {
                await actor.updateEmbeddedDocuments("Item", [...items.values()]);
                // preUpdate の拒否などで例外なく一部だけ更新される場合も、全件の領収記録を確認する。
                for (const itemId of items.keys()) {
                    if (actor.items.get(itemId)?.getFlag(SYSTEM_ID, "resourceReceipts")?.[id]?.signature !== signature)
                        throw new Error(`${itemId}の用途コスト記帳を確認できません。`);
                }
            }
            if (previous || items.size) await actor.update({ [`${path}.complete`]: true });
            if (recorded()?.complete !== true) throw new Error("用途コストの完了記録を確認できません。");
        } catch (cause) {
            const error = cause instanceof Error ? cause : new Error(String(cause));
            const saved = recorded();
            if (saved?.kind === "cost" && saved.signature === signature && saved.user === user.id)
                error.costPartial = true;
            throw error;
        }
    });
}

/**
 * 解決後の消費を行う。用途の消費行のうち使用時に同意した解決後の行を、判定の結果を入れて
 * 解決し直して消費する。足りない行は消費せずに知らせる(システムは止めない・戻すのは卓)
 * @param {Actor} actor 用途を使った人
 * @param {{itemId:string, usageId:string, rows:Array<{index:number, key:string, anyValue?:number}>}} after
 * @param {object} result 判定の結果(@achievement・@diff・@card・@consumed の元)
 * @param {{attackWeapons?: Array<Item>}} [opts]
 */
export async function consumeAfterResolution(actor, after, result, { attackWeapons = [] } = {}) {
    if (!actor || !after?.rows?.length) return;
    const item = after.itemId ? (actor.items.get(after.itemId) ?? null) : null;
    const usage = (item?.system?.actions ?? []).find(u => u?._id === after.usageId)
        ?? (actor.system?.actions ?? []).find(u => u?._id === after.usageId) ?? null;
    if (!usage) {
        ui.notifications.warn("用途が見つからないため、解決後の消費を行いませんでした。");
        return;
    }
    const indexes = new Set(after.rows.map(r => r.index));
    const targets = (usage.consumeTargets ?? []).map((t, index) => ({ ...t, index })).filter(t => indexes.has(t.index));
    const anyValues = Object.fromEntries(after.rows.filter(r => Number.isFinite(r.anyValue)).map(r => [r.index, r.anyValue]));
    const rows = resolveConsumeRowsForActor(actor, item, targets, { attackWeapons, usage, anyValues, formulaResult: result });
    const { plan, skipped } = buildAfterConsumptionPlan(rows, after.rows, actor.id);
    for (const s of skipped) {
        const what = s.kind === "ar" || s.kind === "bounty" ? s.label : `「${s.label}」の${s.resourceLabel ?? "使用回数"}`;
        ui.notifications.warn(Number.isFinite(s.amount)
            ? `${what}が足りないため、解決後の消費を行いませんでした（残り ${s.remaining}・消費 ${s.amount}）。`
            : `${what}の消費数の式を評価できないため、解決後の消費を行いませんでした。`);
    }
    if (!plan.length) return;
    const paymentId = foundry.utils.randomID();
    try {
        await applyConsumptionPlan(plan.map(row => ({ ...row, paymentId,
            actorUuid: row.actorId === actor.id ? actor.uuid : game.actors.get(row.actorId)?.uuid })));
    } catch (error) {
        console.error("TNX | 解決後の消費に失敗しました", error);
    }
}

export async function applyConsumptionPlan(plan) {
    if (!plan?.length) return;
    const fallbackId = foundry.utils.randomID();
    const groups = new Map();
    for (const row of plan) {
        const uuid = row.actorUuid ?? `Actor.${row.actorId}`;
        const id = row.paymentId ??= fallbackId;
        const key = JSON.stringify([uuid, id]);
        if (!groups.has(key)) groups.set(key, { uuid, id, rows: [] });
        groups.get(key).rows.push({ kind: row.kind, itemId: row.itemId ?? null, ...(row.usageId ? { usageId: row.usageId } : {}), amount: row.amount });
    }
    // 所有者が自分の Actor・Item へ直接支払う(RL 不要)。同じ計画の再試行は
    // 領収記録で支払い済みの分を飛ばすため、二重に徴収しない。
    for (;;) {
        let paid = 0;
        try {
            for (const group of groups.values()) {
                await settleUsageCost(group, game.user);
                paid++;
            }
            return;
        } catch (error) {
            ui.notifications.warn(`用途コストの確定を中断しました（${error.message}）。`);
            if (!paid && !error.costPartial) throw error;
            // 支払い済みの分は自動で戻さない。未払いの分だけを再試行できる
            if (!await confirmDialog({ title: "用途コストの一部が未払い",
                content: "<p>用途コストの一部が支払い済みです。未払いの分だけを再試行しますか？（支払い済みの分は戻りません）</p>" })) throw error;
        }
    }
}
