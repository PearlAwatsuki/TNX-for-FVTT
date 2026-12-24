/**
 * @fileoverview ダメージ算出の純ロジック(Foundry 非依存・テスト対象)。
 * 正本: Damage_Rules.md「ダメージ算出の共通構造」「算出の適用順序」。
 *
 * 順序(Damage_Rules「算出の適用順序」1〜6):
 *   攻撃側合計 = ダメージカード + 攻撃力 + ダメージ修正（攻撃側の加算=手順2〜3）
 *   → 恒久軽減 = 防御力・受け値を減算（手順4。防御側の減算も「ダメージ算出」の内）
 *   → スタン/説得なら 10 上限（＝**ダメージ算出の一番最後**・恒久軽減の後）
 *   → 事後修正（算出後〜適用前=キャップ後の値に効く）
 *   → 適用時の軽減（手動の状況軽減・社会の報酬点） → 最終ダメージ(下限0)
 *   チャート参照値 = min(最終ダメージ, 21)
 * - 攻撃力は物理のみ(精神・社会は攻撃力を持たない)。
 * - 防御力・受け値は AE を介さず直接引く。21 の頭打ちはチャート参照値のみ。
 * - スタン/説得の10上限は**恒久軽減を引いた後**。「攻撃側合計を先に10上限→軽減」だと
 *   防御力ぶんだけ過小になる(例: 合計18・防御5 → 正 10／先に上限なら 5)。防御力が対象ごとに
 *   違うため、上限は対象ごとの算出に掛かる。
 * - 事後修正は「ダメージ算出後〜ダメージ適用前」＝10上限に含まれない。
 * ※「段」「参照段」は公式の用語ではないため UI に使わない。
 */

import { readFlag } from "../data/item/helpers.mjs";
import { applyChangeOps } from "./ae-change-types.mjs";
import { combinedValueItems } from "./combine-values.mjs";

/**
 * 種別ごとの防御力を集計する(戦闘タブの合計 combatDefenceTotal と同一・Foundry 非依存)。
 * 準備済み(または準備不要)の **armor/cyborg/vehicle** の defence(mode=value)を S/P/I 別に合算する。
 * 搭乗中(準備済み)ヴィークルの防御力も含む。戦闘タブと同じ値を
 * ダメージ算出でも使うため、装備防具から直接ではなくこの合計を用いる。
 * @param {Iterable<{type:string, system:object}>} items アクターのアイテム(配列/Collection)
 * @returns {{S:number, P:number, I:number}}
 */
export function aggregateDefence(items) {
    const out = { S: 0, P: 0, I: 0 };
    // コンバインした2つは、選んだ方の防御力を1つ分だけ足す(準備は見た目の元)
    for (const i of combinedValueItems(items)) {
        if (i.type !== "armor" && i.type !== "cyborg" && i.type !== "vehicle") continue;
        const s = i.system ?? {};
        if (!(s.isPrepared || readFlag(s, "noPrepareRequired"))) continue;
        if (s.defence?.mode !== "value") continue;
        const d = s.defence;
        out.S += d.S_total ?? d.S_defence ?? 0;
        out.P += d.P_total ?? d.P_defence ?? 0;
        out.I += d.I_total ?? d.I_defence ?? 0;
    }
    return out;
}

/**
 * 防具の合計にキャラクターの防御力への加算(system.characterDefence)を足す(純関数)。
 * @param {{S:number,P:number,I:number}} defence aggregateDefence の結果
 * ダウングレード・アップグレード・上書き(system.finalValueRules の characterDefence.<S|P|I>)は、足した後の
 * 防御力に効かせる。
 * @param {{S?:number,P?:number,I?:number}|undefined} characterDefence アクターの system.characterDefence
 * @param {object} [finalRules] アクターの system.finalValueRules
 * @returns {{S:number,P:number,I:number}}
 */
export function addCharacterDefence(defence, characterDefence, finalRules = null) {
    const add = (k) => applyChangeOps((Number(defence?.[k]) || 0) + (Number(characterDefence?.[k]) || 0),
        finalRules?.[`characterDefence.${k}`]);
    return { S: add("S"), P: add("P"), I: add("I") };
}

/**
 * 攻撃の修正(攻撃の記録の opposingMods)を加えた、対象の防御力(純関数)。
 * ヴィークルの防御力だけの修正は、ヴィークルの防御力に足して最低0にする(ヴィークルが無ければ乗らない)。
 * 全体の修正は合計に足し、結果は最低0。修正が無ければ通常の防御力(防具の合計＋キャラクターの防御力)。
 * @param {Iterable<object>} items 防御力を出すアイテム(vehicleDefenceItems)
 * @param {{S?:number,P?:number,I?:number}|undefined} characterDefence アクターの system.characterDefence
 * @param {string} damageType
 * @param {{all?:Array<{value:number}>, vehicle?:Array<{value:number}>}} [mods]
 * @param {object} [finalRules] アクターの system.finalValueRules(キャラクターの防御力の上書き等)
 * @returns {number}
 */
export function defenceAgainstAttack(items, characterDefence, damageType, { all = [], vehicle = [] } = {}, finalRules = null) {
    const list = [...(items ?? [])];
    const add = rows => (rows ?? []).reduce((s, r) => s + (Number(r?.value) || 0), 0);
    const vehicles = list.filter(i => i.type === "vehicle");
    const rest = defenceForType(addCharacterDefence(aggregateDefence(list.filter(i => i.type !== "vehicle")), characterDefence, finalRules), damageType);
    if (!["S", "P", "I"].includes(damageType)) return 0;
    let vehicleDefence = defenceForType(aggregateDefence(vehicles), damageType);
    const hasVehicle = vehicles.some(i => i.system?.isPrepared || readFlag(i.system ?? {}, "noPrepareRequired"));
    if (hasVehicle) vehicleDefence = Math.max(0, vehicleDefence + add(vehicle));
    return Math.max(0, rest + vehicleDefence + add(all));
}

/**
 * ダメージ種別に対応する防御力を返す(X は対応防御力が無く軽減なし=0・Damage_Rules)。
 * @param {{S:number,P:number,I:number}} defence
 * @param {string} damageType "S"|"P"|"I"|"X"|""
 * @returns {number}
 */
export function defenceForType(defence, damageType) {
    if (damageType === "S") return defence?.S ?? 0;
    if (damageType === "P") return defence?.P ?? 0;
    if (damageType === "I") return defence?.I ?? 0;
    return 0; // X・未指定は対応防御力なし
}

/**
 * 最終ダメージとチャート参照値を算出する(Foundry 非依存)。
 * @param {object} p
 * @param {number} p.damageCard  ダメージカード(命中判定のカード数字)
 * @param {number} p.attackPower 攻撃力(物理のみ・精神/社会は0)
 * @param {number} p.modifier    ダメージ修正の合計(攻撃側の加算=手順2〜3)
 * @param {number} [p.mitigation] 恒久軽減の合計(防御力・受け値=手順4。10上限の**前**に引く)
 * @param {number} [p.postModifier] 事後修正の合計(算出後〜適用前=10上限の後に乗る)
 * @param {number} [p.applyMitigation] 適用時の軽減の合計(手動の状況軽減・社会の報酬点=最後に引く)
 * @param {boolean} [p.stun]     スタン/説得(算出の一番最後=恒久軽減の後に10上限)
 * @returns {{raw:number, calc:number, attack:number, final:number, stage:number, capped:boolean}}
 *   raw=攻撃側合計(カード+攻撃力+修正)、calc=恒久軽減＋10上限後(=算出の確定値)、
 *   attack=事後修正後、final=適用時軽減後(下限0)、stage=チャート参照値(min(final,21))、
 *   capped=10上限が効いたか(表示用)
 */
export function computeDamage({ damageCard = 0, attackPower = 0, modifier = 0, mitigation = 0, postModifier = 0, applyMitigation = 0, stun = false }) {
    const raw = (Number(damageCard) || 0) + (Number(attackPower) || 0) + (Number(modifier) || 0);
    // 恒久軽減(防御力・受け値)は算出の内(手順4)。スタン/説得の10上限はその後=算出の一番最後
    //。事後修正(算出後〜適用前)・適用時軽減はさらに後
    const afterMitigation = Math.max(0, raw - (Number(mitigation) || 0));
    const capped = stun === true && afterMitigation > 10;
    const calc = capped ? 10 : afterMitigation;
    const attack = calc + (Number(postModifier) || 0);
    const final = Math.max(0, attack - (Number(applyMitigation) || 0));
    return { raw, calc, attack, final, stage: Math.min(final, 21), capped };
}

/**
 * 適用したカードに出す「手動の状況軽減」の文。マイナスで入れたとき(ダメージを増やしたとき)は、増えた点数で書く。
 * @param {number} value 画面で入れた点数
 * @returns {string} 0 なら空
 */
export function manualMitigationNote(value) {
    const n = Number(value) || 0;
    if (!n) return "";
    return n > 0 ? `手動軽減 −${n}` : `手動の増加 ＋${-n}`;
}

/**
 * ダメージのカードから足した修正行を、計算に入れる位置で分ける(Damage_Rules「算出の適用順序」)。
 * 技能・アイテムで増やした分(inCalc)は手順3＝防御側の修正と10上限の前、軽減(手順5)と手で直した数字は上限の後。
 * @param {Array<{value:number, inCalc?:boolean}>} mods
 * @returns {{increase:number, after:number}}
 */
export function splitDamageMods(mods) {
    const out = { increase: 0, after: 0 };
    for (const m of (mods ?? [])) out[m?.inCalc === true ? "increase" : "after"] += Number(m?.value) || 0;
    return out;
}

/**
 * 対象ごとのダメージ修正行を「全対象に共通する行」と「その対象だけの行」に分ける
 * (複数対象は対象ごとに評価する)。
 *
 * ダメージ修正は対象ごとに評価されるため、対象条件・`@target.*` の式・`damage.vs*` AE の
 * 有無で対象ごとに違う行が並ぶ。表示では**全対象で同じ行は共有台帳に1回だけ**出し、
 * 対象で異なる行だけ各対象の内訳に出す(単体対象・対象非依存の式では全体で1行に見える)。
 *
 * 行の同一性は「帰属名・注記・値」の組。AE の対象条件つき行は対象により**個数が変わる**ため、
 * 位置ではなく多重集合として突き合わせる(全対象に共通する個数分だけ共有へ取り出す)。
 *
 * @param {Array<Array<{name?:string, value?:number, note?:string}>>} rowsByTarget 対象ごとの行
 * @returns {{shared:Array<object>, extras:Array<Array<object>>}}
 *   shared=共有台帳に出す行(先頭対象の並び順)・extras=対象ごとの残り(元の並び順)
 */
export function splitSharedBonusRows(rowsByTarget) {
    const lists = (rowsByTarget ?? []).map(rows => rows ?? []);
    if (!lists.length) return { shared: [], extras: [] };
    if (lists.length === 1) return { shared: [...lists[0]], extras: [[]] };

    const keyOf = (r) => `${r?.name ?? ""}|${r?.note ?? ""}|${Number(r?.value) || 0}`;
    const counts = lists.map(rows => {
        const m = new Map();
        for (const r of rows) m.set(keyOf(r), (m.get(keyOf(r)) ?? 0) + 1);
        return m;
    });
    // 全対象に共通する個数(最小個数)だけ共有へ。並びは先頭対象の順を保つ
    const quota = new Map();
    for (const [k, n] of counts[0]) {
        const min = Math.min(n, ...counts.slice(1).map(m => m.get(k) ?? 0));
        if (min > 0) quota.set(k, min);
    }
    const shared = [];
    const remain = new Map(quota);
    for (const r of lists[0]) {
        const k = keyOf(r);
        const left = remain.get(k) ?? 0;
        if (left > 0) { shared.push(r); remain.set(k, left - 1); }
    }
    // 各対象の行から共有分を差し引いた残り
    const extras = lists.map(rows => {
        const left = new Map(quota);
        const out = [];
        for (const r of rows) {
            const k = keyOf(r);
            const n = left.get(k) ?? 0;
            if (n > 0) { left.set(k, n - 1); continue; }
            out.push(r);
        }
        return out;
    });
    return { shared, extras };
}
