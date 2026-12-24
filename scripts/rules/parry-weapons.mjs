import { weaponUnavailableReason } from "./attack-weapons.mjs";
import { readFlag } from "../data/item/helpers.mjs";
import { applyChangeOps } from "./ae-change-types.mjs";

/** パリー用途の使用武器と受け値を解決する。実行時の正本は usage.weaponRefs だけ。 */
export function resolveParryWeapons(actor, usage, parentItem = null) {
    const refs = usage?.weaponRefs ?? [];
    // 既存の用途データ規約では空配列が「生身」を表す。通常アイテム参照として検索しない。
    if (!refs.length) return [{ id: "", item: null, unarmed: true }];

    const out = [];
    const seen = new Set();
    for (const ref of refs) {
        const id = ref?.itemId || "";
        if (!id || seen.has(id)) continue;
        const item = id === parentItem?.id ? parentItem : actor?.items?.get?.(id);
        out.push({ id, item: item ?? null, unarmed: false });
        seen.add(id);
    }
    return out;
}

/**
 * 生身の実効受け値。Actor の基礎値+修正値に、効果による加算(system.fleshGuard)を足す。
 * ダウングレード・アップグレード・上書き(system.finalValueRules.fleshGuard)は足した後の値に効かせる。
 */
export function effectiveUnarmedGuardValue(actor) {
    const guard = actor?.system?.baseGuard ?? {};
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const sum = num(guard.value ?? 0) + num(guard.mod ?? 0) + num(actor?.system?.fleshGuard ?? 0);
    return applyChangeOps(sum, actor?.system?.finalValueRules?.fleshGuard);
}

/** “生身”を使用したパリーか(受けの武器が無いか、生身を書き換える武器。条件 parry.flesh) */
export function isFleshParry(actor, weapons) {
    return (weapons ?? []).some(w => w.unarmed === true || readFlag(actor?.items?.get?.(w.itemId)?.system ?? {}, "isFleshChange"));
}

export function effectiveGuardValue(item) {
    const guard = item?.system?.guardValue;
    // mode=none is the displayed "-" and cannot parry. mode=value with value 0 is valid.
    if (!guard || guard.mode !== "value") return null;
    const value = Number(guard.total ?? guard.value);
    return Number.isFinite(value) ? value : null;
}

/** パリーに使える品か。受け値を持つ武器・全身義体と、受け値を持つヴィークル(玄歩)。 */
export function isParryWeaponEligible(item) {
    return ["weapon", "cyborg", "vehicle"].includes(item?.type) && effectiveGuardValue(item) !== null;
}

/** アウトフィットタブで選べる品(実効の準備か、準備不要)。オプション武器は装備先が準備済みのときだけ */
const selectableOutfit = (i) => !!((i.system?.isPreparedEffective ?? i.system?.isPrepared) || readFlag(i.system ?? {}, "noPrepareRequired"));

/** アウトフィットタブの「攻撃で使用」の候補: 準備している武器と全身義体(ヴィークルは攻撃に使えない)。 */
export function attackCandidateItems(items) {
    return [...(items ?? [])].filter(i => selectableOutfit(i) && ["weapon", "cyborg"].includes(i.type));
}

/** アウトフィットタブの「パリーで使用」の候補: 準備している品のうちパリーに使えるもの(受け値「-」は出さない・受け値0は出す)。 */
export function parryCandidateItems(items) {
    return [...(items ?? [])].filter(i => selectableOutfit(i) && isParryWeaponEligible(i));
}

export function buildParryGuardSnapshot(actor, usage, parentItem = null) {
    const refs = resolveParryWeapons(actor, usage, parentItem);
    const invalid = [];
    const weapons = refs.map(({ id, item, unarmed }) => {
        if (unarmed) {
            return { itemId: "", uuid: "", name: "生身", guardValue: effectiveUnarmedGuardValue(actor), unarmed: true };
        }
        const reason = weaponUnavailableReason(item);
        if (reason) { invalid.push({ id, name: item?.name, reason }); return null; }
        const guardValue = effectiveGuardValue(item);
        if (!isParryWeaponEligible(item)) { invalid.push({ id, name: item.name, reason: "パリーに使える受け値を持ちません" }); return null; }
        return { itemId: id, uuid: item.uuid ?? "", name: item.name ?? "?", guardValue, unarmed: false };
    }).filter(Boolean);
    return { weapons, invalid, base: weapons.reduce((sum, w) => sum + w.guardValue, 0) };
}
