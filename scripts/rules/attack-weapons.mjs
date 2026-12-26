/**
 * @fileoverview 攻撃の使用武器解決。
 *
 * **一本目の武器はアクターシート戦闘タブの「攻撃で使用」**(用途を持つアイテムが武器ならその武器・system.weaponRefs.attackItemId・
 * 空欄=生身)。**用途の weaponRefs(「使用武器の追加」)は2本目以降**(複数武器合算能力)の追加分。
 * 攻撃フロー・用途シートの表示・射程「武器」の解決はすべてこの解決結果を使う。
 *
 * 生身書き換え(全身義体・生身変更装備)が「攻撃で使用」に選ばれている場合はそれを一本目として
 * 扱い、表記は戦闘タブと同じ「生身（名前）」。
 *
 * 射程: 武器の実効射程=最長(max 優先・max="none" の単一射程は min)。複数武器は最短を採用
 * (「※複数は最短」の既定)。**武器が無い(生身)・射程を持たない場合は至近(close)**
 * (生身であっても生身の射程（当然至近）が読み取られる)。
 * 「近〜遠」等の幅は幅解決(resolveAttackRangeSpan)で読む。単一値解決はその上限と一致する。
 *
 * ヴィークルを武器にする攻撃(〈ライドファイト〉〈マシンインファイト〉)では、上の武器の代わりに、準備しているヴィークルを使う。
 */

import { readFlag, isOutfitDestroyed, isOutfitMalfunctioning, effectiveWeaponRange } from "../data/item/helpers.mjs";
import { preparedVehicle } from "../session/vehicle-state.mjs";
import { combineWeaponAttack } from "./attack-flow.mjs";
import { splitFormulaOverrides } from "./formula-override-syntax.mjs";

/** 射程の物理的な短さ順(rules/usage-autofill.mjs の RANGE_PHYSICAL と同値・複数武器の最短採用に使用)。 */
const RANGE_ORDER = { close: 0, short: 1, middle: 2, long: 3, superLong: 4 };

/**
 * 消費先「使用武器」(用途の consumeTargets の itemId のセンチネル → 表示名)。物理攻撃の用途
 * だけが選べ、攻撃のときにその攻撃に使う武器の残弾へ解決する(flow/usage-consumption.mjs)。
 * 「使用武器（個数）」は、使用武器のうち消費アイテムのもの(使い捨ての武器)の個数を減らす。
 */
export const ATTACK_WEAPON_TARGETS = Object.freeze({
    "@weapons":    "使用武器（通常の射撃）",
    "@weaponsFA":  "使用武器（フルオート射撃）",
    "@weaponsQty": "使用武器（個数）",
});

/** 消費先「使用武器」の資源(個数の行は個数、それ以外は残弾)。 */
export function attackWeaponTargetResource(itemId) {
    return itemId === "@weaponsQty" ? "quantity" : "ammo";
}

/** ヴィークルを武器にする攻撃で、ヴィークルを準備していないときの理由 */
export const NO_VEHICLE_REASON = "準備済みのヴィークルが無いため、この判定は行えません。";

/**
 * ヴィークルを武器とした物理攻撃か。組み合わせた技能か用途の「ダメージ修正」に `@override.check.vehicleAsWeapon` を書いて表す
 * (〈ライドファイト〉「組み合わせた判定で、ヴィークルを武器とした物理攻撃を行なう」)。使う武器は攻撃を始める前に決まる。
 * @param {Actor|null} actor
 * @param {object} usage 用途エントリ
 * @param {Item|null} [parentItem] 用途の親アイテム
 * @returns {boolean}
 */
export function usesVehicleAsWeapon(actor, usage, parentItem = null) {
    if (usage?.type !== "physicalAttack") return false;
    const skills = [parentItem, ...[usage.baseSkillRef, ...(usage.skillRefs ?? [])].map(r => actor?.items?.get?.(r?.itemId))]
        .filter(i => i?.type === "styleSkill" || i?.type === "generalSkill");
    return [usage.damageBonusSelf, ...(usage.damageBonuses ?? []).map(row => row?.formula), ...skills.map(s => s.system.damageBonusSelf)]
        .some(formula => splitFormulaOverrides(formula).overrides.some(o => o.key === "check.vehicleAsWeapon"));
}

const usageVehicle = (actor, usage) => preparedVehicle(actor, usage.vehicleRef?.itemId || "");

/**
 * 一本目の武器。用途を持つアイテムが武器なら、その武器で攻撃する(銃座「あなたがメジャーで使用することで、
 * …物理攻撃を行なう」)。それ以外はアクターシート戦闘タブの「攻撃で使用」(空欄=生身=null)。
 * @param {Actor|null} actor
 * @param {Item|null} [parentItem] 用途の親アイテム
 * @returns {Item|null}
 */
export function firstAttackWeapon(actor, parentItem = null) {
    if (parentItem?.type === "weapon") return parentItem;
    const sheetId = actor?.system?.weaponRefs?.attackItemId || "";
    return sheetId ? (actor?.items.get(sheetId) ?? null) : null;
}

/**
 * 攻撃の使用武器を解決する(一本目=firstAttackWeapon・以降=用途の追加分。ID 重複は除去)。
 * @param {Actor|null} actor
 * @param {object} usage 用途エントリ(weaponRefs=追加分)
 * @param {Item|null} [parentItem] 用途の親アイテム(アクター未所持時の自己参照解決用)
 * @returns {Item[]}
 */
export function resolveAttackWeapons(actor, usage, parentItem = null) {
    const out = [];
    const seen = new Set();
    const push = (w) => {
        if (w && !seen.has(w.id)) { out.push(w); seen.add(w.id); }
    };
    push(firstAttackWeapon(actor, parentItem));
    for (const r of (usage?.weaponRefs ?? [])) {
        if (!r?.itemId) continue;
        push(r.itemId === parentItem?.id ? parentItem : actor?.items.get(r.itemId));
    }
    return out;
}

/**
 * 用途の使用武器(1本目と2本目以降を同じに扱う)。物理攻撃=アウトフィットタブの1本目＋用途の追加分、
 * パリー=用途の使用武器、それ以外=なし。用途の画面の候補・武器の修正欄の転送・消費先「使用武器」が使う。
 * @param {Actor|null} actor
 * @param {object} usage
 * @param {Item|null} [parentItem]
 * @returns {Item[]}
 */
export function usageWeaponItems(actor, usage, parentItem = null) {
    if (usesVehicleAsWeapon(actor, usage, parentItem)) return [usageVehicle(actor, usage)].filter(Boolean);
    // 攻撃の区分(白兵/射撃)に合わない武器は、攻撃に使われない(攻撃のときの解決と同じ)
    if (usage?.type === "physicalAttack") return resolveAttackWeapons(actor, usage, parentItem)
        .filter(w => attackWeaponKindEligible(w, usage.attackWeaponKind));
    if (usage?.type === "reaction") {
        return (usage.weaponRefs ?? [])
            .map(r => (r?.itemId && r.itemId === parentItem?.id ? parentItem : actor?.items.get(r?.itemId)))
            .filter(Boolean);
    }
    return [];
}

/**
 * 使用武器に準備しているオプション。「準備した武器による攻撃」に効くオプションの欄・効果
 * (迷彩処理のドッジ−2・キルナインのチャートの置き換え)を、その武器を使った攻撃で読むために使う。
 * @param {Actor|null} actor
 * @param {Item[]} weapons 使用武器
 * @returns {Item[]}
 */
export function attachedOptionItems(actor, weapons) {
    const ids = new Set((weapons ?? []).map(w => w?.id).filter(Boolean));
    if (!actor || !ids.size) return [];
    return [...(actor.items ?? [])].filter(i => i?.system?.isOption === true && ids.has(i.system.parentItemId)
        && (i.system.isPreparedEffective ?? i.system.isPrepared) === true);
}

/** 用途の使用武器と、それに準備したオプション(resolveUsageSettings の第4引数) */
export function usageWeaponSettingsInput(actor, usage, parentItem = null, weapons = usageWeaponItems(actor, usage, parentItem)) {
    return { weapons, weaponOptions: attachedOptionItems(actor, weapons) };
}

/**
 * 攻撃の記録に入れる、使用武器の値(攻撃力・ダメージ種別・名前と、修正の行の条件 weapon.* が見る性質)。
 * 数値は実効値(total=効果込み)を読む(画面の表示と同じ値)。武器が無ければ生身(value＋mod が実効値)。
 * @param {Actor} actor 攻撃する人
 * @param {Item[]} weapons 使用武器(空=生身)
 * @param {boolean} [asVehicle] ヴィークルを武器にした攻撃(usesVehicleAsWeapon)
 */
export function attackWeaponRecord(actor, weapons, asVehicle = false) {
    const base = actor.system.baseAttack ?? {};
    const { weaponAttack, damageType, attackSourceName } = combineWeaponAttack(weapons.map(w => ({
        name:        attackWeaponDisplayName(w),
        attackValue: Number(w.system.attack?.total ?? w.system.attack?.value) || 0,
        damageType:  w.system.attack?.damageTypeTotal || w.system.attack?.damageType || "",
    })), "", { value: (Number(base.value) || 0) + (Number(base.mod) || 0), damageType: base.damageTypeTotal || base.damageType });
    return {
        weaponAttack, weaponDamageType: damageType, attackSourceName,
        // 操縦しているほかの人のヴィークルは、攻撃する人の持ち物から引けないので入れない
        attackWeaponIds: weapons.map(w => w.id).filter(id => actor.items.get(id)),
        attackWeaponLaser: weapons.some(w => readFlag(w.system, "isLaser")),
        // “生身”か(生身を書き換える武器を含む)
        attackWeaponFlesh: !weapons.length || weapons.some(w => readFlag(w.system, "isFleshChange") || w.system.attackAsFlesh === true),
        // 電制があるか(「－」は無い・0 は有る。バーチャルアーマー)
        attackWeaponHack: weapons.some(w => w.system.hack?.mode === "value"),
        weaponCanStun: !weapons.length || weapons.some(w => readFlag(w.system, "canStun")),
        // 白兵武器を使用した攻撃として扱う(条件 weapon.melee)
        attackVehicle: asVehicle,
    };
}

export function weaponUnavailableReason(item) {
    if (!item) return "参照先が見つかりません";
    if (isOutfitDestroyed(item.system)) return "破壊されています";
    if (isOutfitMalfunctioning(item.system)) return "故障しています";
    if (!(item.system.isPreparedEffective ?? item.system.isPrepared) && !readFlag(item.system, "noPrepareRequired")) return "準備されていません";
    return null;
}

/** 射程と攻撃力は同じ実物の武器を使う。参照切れを生身として扱わない。 */
export function resolvePhysicalAttackWeapons(actor, usage, parentItem) {
    if (usesVehicleAsWeapon(actor, usage, parentItem)) {
        const vehicle = usageVehicle(actor, usage);
        return vehicle ? { weapons: [vehicle], error: null } : { weapons: [], error: NO_VEHICLE_REASON };
    }
    const sheetRef = parentItem?.type === "weapon" ? parentItem.id : actor?.system?.weaponRefs?.attackItemId;
    const refs = [sheetRef, ...(usage.weaponRefs ?? []).map(r => r.itemId)].filter(Boolean);
    const items = resolveAttackWeapons(actor, usage, parentItem);
    const missing = refs.find(id => !items.some(item => item.id === id));
    const weapons = items.filter(item => attackWeaponKindEligible(item, usage.attackWeaponKind));
    if (missing) return { weapons, error: "使用武器の参照先が見つかりません。" };
    for (const weapon of weapons) {
        const reason = weaponUnavailableReason(weapon);
        if (reason) return { weapons, error: `「${weapon.name}」は${reason}。` };
    }
    if (usage.attackWeaponKind === "ranged" && !weapons.length) return { weapons, error: "準備している武器が無いため、射撃攻撃を行えません。" };
    return { weapons, error: null };
}

/**
 * 使用武器の表示名(戦闘タブの表記に合わせる: 生身書き換え=「生身（名前）」)。
 * @param {{type?:string, name?:string, system?:object}} item
 * @returns {string}
 */
export function attackWeaponDisplayName(item) {
    const fleshChange = item?.system ? readFlag(item.system, "isFleshChange") : false;
    return (item?.type === "cyborg" || fleshChange) ? `生身（${item.name}）` : (item?.name ?? "");
}

/**
 * 白兵/射撃の区分で使用武器として適格か(攻撃フローと用途シート表示の
 * 共通判定=一本化)。射撃=射撃武器フラグの武器のみ(生身では行えない)。白兵=白兵武器フラグ・
 * 生身書き換え装備(cyborg/isFleshChange)。
 * @param {{type?:string, system?:object}} weapon
 * @param {"melee"|"ranged"} kind
 * @returns {boolean}
 */
export function attackWeaponKindEligible(weapon, kind) {
    if (!weapon) return false;
    return kind === "ranged"
        ? weapon.system?.isRangedWeapon === true
        : (weapon.system?.isMeleeWeapon === true || weapon.type === "cyborg"
            || (weapon.system ? readFlag(weapon.system, "isFleshChange") : false));
}

/** RANGE_ORDER の逆引き(短さ順の射程キー配列)。 */
const RANGE_KEYS = Object.entries(RANGE_ORDER).sort((a, b) => a[1] - b[1]).map(([k]) => k);

/**
 * 使用武器群から射程「武器」の実体射程を**幅**({min,max})で解決する(純関数)。
 * 各武器の幅=[range.min, range.max](max="none" は単点)。複数武器は幅の**交差**を採る
 * (下限=各下限の最長・上限=各実効射程の最短=resolveAttackRangeValue と同値)。
 * 交差が成立しない組み合わせは単点(最短実効)へフォールバックする。
 * 射程を持つ武器が無ければ**至近(close)の単点**=生身の射程。
 * @param {Array<{system?:{range?:{min?:string, max?:string}}}>} weapons
 * @returns {{min: string, max: string}} 射程キーの幅。max="none"=単点
 */
export function resolveAttackRangeSpan(weapons) {
    const spans = (weapons ?? [])
        .map(w => {
            // 効果で段階を足した射程
            const rg = w?.system?.range ? effectiveWeaponRange(w.system) : {};
            const hiKey = rg.max && rg.max !== "none" ? rg.max : rg.min;
            if (!hiKey || hiKey === "none" || !(hiKey in RANGE_ORDER)) return null;
            const loKey = (rg.min && rg.min in RANGE_ORDER) ? rg.min : hiKey;
            return { lo: RANGE_ORDER[loKey], hi: RANGE_ORDER[hiKey] };
        })
        .filter(Boolean);
    if (!spans.length) return { min: "close", max: "none" }; // 生身(武器なし・射程なし)=至近
    const lo = Math.max(...spans.map(s => s.lo));
    const hi = Math.min(...spans.map(s => s.hi));
    // lo===hi は単点。lo>hi(交差なし)も単点(最短実効=hi)へフォールバック
    if (lo >= hi) return { min: RANGE_KEYS[hi], max: "none" };
    return { min: RANGE_KEYS[lo], max: RANGE_KEYS[hi] };
}

/**
 * 使用武器群から射程「武器」の実体射程を単一値で解決する(純関数)。
 * 各武器の実効射程=最長(max 優先・max="none" は min)。複数は最短を採用。
 * 射程を持つ武器が無ければ**至近(close)**=生身の射程。
 * 幅表現(resolveAttackRangeSpan)の上限と常に一致する。
 * @param {Array<{system?:{range?:{min?:string, max?:string}}}>} weapons
 * @returns {string} 射程キー(close/short/middle/long/superLong)
 */
export function resolveAttackRangeValue(weapons) {
    const span = resolveAttackRangeSpan(weapons);
    return span.max !== "none" ? span.max : span.min;
}

/**
 * 物理攻撃の用途を足したときの白兵攻撃／射撃攻撃の初期値。〈射撃〉でだけ行える攻撃(一般技能〈射撃〉・「技能：射撃」の
 * スタイル技能)と、射撃武器としてだけ使う武器は射撃攻撃、それ以外は白兵攻撃。
 * @param {{type?:string, system?:object}} item 用途を持つアイテム
 * @returns {"melee"|"ranged"}
 */
export function defaultAttackWeaponKind(item) {
    const s = item?.system ?? {};
    const skills = item?.type === "generalSkill" ? [s.identificationKey]
        : item?.type === "styleSkill" ? (s.comboSkill ?? []).filter(row => row.value === "skillName").map(row => row.name) : [];
    const ranged = skills.length ? skills.includes("ranged") && !skills.includes("melee")
        : s.isRangedWeapon === true && s.isMeleeWeapon !== true;
    return ranged ? "ranged" : "melee";
}
