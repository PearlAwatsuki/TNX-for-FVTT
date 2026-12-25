/**
 * @fileoverview 付属するアウトフィット(カフェバー「バーカウンターがオプションとして付属する」・タンブーラ「Wアタッチメントが
 * ひとつ付属し、常に準備されている」・阿修羅「準備した場合、自動的にアームユニットを4つ準備したものとする」)。
 *
 * もとのアウトフィットの「付属するアウトフィット」の欄(system.attachedOutfits)に、付属するものと、それが使うスロットの数を
 * 登録する。もとをキャラクターが手に入れると、写しをいっしょに取り込む(core/style-skill-acquisition.mjs)。写しは
 * 付属先(system.attachedTo)を覚えていて、携帯と準備は付属先に合わせる。
 */
import { hasClassification } from "../data/item/outfit-categories.mjs";
import { OUTFIT_NAME_SLOT_KIND } from "../data/item/part-helpers.mjs";
import { isOptionSystem } from "./outfit-hidden-fields.mjs";

const isOptionRow = row => (row?.kind === "reference" ? row.refSubKind : row?.kind) === "option";

/** 付属するものが使うスロットの合計。説明タブの「ス：2（1）」の（ ）は、全体からこれを引いた空き */
export const attachedSlotsUsed = system => (system?.attachedOutfits ?? []).reduce((sum, row) => sum + (Number(row?.slots) || 0), 0);

/**
 * 取り込む写しの system。オプションは付属先に準備した状態で置く。
 * @param {object} system もとのデータ(変えない)
 * @param {{id:string, system:object}} host 付属先
 * @param {number} slots 付属先のスロットをいくつ使うか
 */
export function attachedCopySystem(system, host, slots = 0) {
    const copy = { ...system, isDerivedData: true, isPrepared: true, isCarrying: true, attachedTo: host.id };
    if (!isOptionSystem(system)) return copy;
    const kinds = (host.system?.slots ?? []).filter(s => s?.count?.mode === "value" && Number(s.count.total ?? s.count.value) > 0).map(s => s.kind);
    copy.parentItemId = host.id;
    copy.parentSlotKind = kinds.includes("normal") ? "normal" : kinds[0] ?? OUTFIT_NAME_SLOT_KIND;
    // 住宅アクセサリは、もともとスロットを使わない
    if (!hasClassification(system, "housingAccessory")) copy.part = system.part.map(row => (isOptionRow(row) ? { ...row, slots } : row));
    return copy;
}

/**
 * 付属先のアウトフィット。付属していないもの、付属先を消したもの、オプションを別のアウトフィットに装備し直したものは null
 * (ふつうのアウトフィットとして扱う)。
 * @param {object} item
 * @param {Iterable<object>|Map<string, object>} items 同じキャラクターのアイテム
 */
export function attachedHostOf(item, items) {
    const system = item?.system;
    if (!system?.attachedTo || (system.isOption && system.parentItemId !== system.attachedTo)) return null;
    const host = typeof items?.get === "function" ? items.get(system.attachedTo) : [...(items ?? [])].find(i => i.id === system.attachedTo);
    return host ?? null;
}

/** 付属するものの携帯・準備を、付属先に合わせる(キャラクターの派生計算の最初に呼ぶ。保存してある値は変えない) */
export function followAttachedHosts(items) {
    const byId = new Map(Array.from(items ?? [], item => [item.id, item]));
    const done = new Set();
    const follow = item => {
        if (done.has(item.id)) return;
        done.add(item.id);
        const host = attachedHostOf(item, byId);
        if (!host) return;
        follow(host);
        item.system.isCarrying = host.system.isCarrying === true;
        item.system.isPrepared = host.system.isPrepared === true || host.system.noPrepareRequired === true;
    };
    for (const item of byId.values()) follow(item);
}
