/**
 * @fileoverview NPC取得の純ロジック(Foundry 非依存・テスト対象)。
 * フロー本体(npc-acquisition.mjs)は判定フロー等の Foundry 依存 import を持つため、
 * 対象解決・帰結の規則だけをここに分離する。正本: Troops.md「NPC取得」。
 */

import { checkContextConditionsMet, parseEffectTargetKey } from "../data/item/helpers.mjs";
import { resolveUsesMax } from "../data/item/uses.mjs";
import { evaluateFormulaSync, buildFormulaData } from "./tnx-formula.mjs";

/** 技能が持つ NPC取得の取得類型(エキストラはアウトフィットが持つため技能には無い) */
export const SKILL_ACQUIRE_MODES = Object.freeze(["troop", "enigma", "bunshin"]);

/**
 * 参加技能のうち、NPC取得の取得先を持つトループ取得技能。取得先は技能を取得する
 * ときに決まる(「取得時に選択したスタイルのトループ」)ので、技能が持つ。NPC取得の用途は、
 * これがちょうど1つのときだけ取得先が決まる(2つ以上では、どれを呼び出すか決まらない)。
 * @param {Array<{type?:string, system?:object}>} skills 参加技能(親・ベース・組み合わせ)
 * @returns {object[]}
 */
export function npcAcquireProviders(skills) {
    return (skills ?? []).filter(s => s?.type === "styleSkill" && s.system?.unique === "troopAcquire");
}

/**
 * 小分類「エキストラ」のアウトフィットか(エキストラモードの取得先が自分自身になる)。
 * @param {{type?: string, system?: {minorCategory?: string}}} item
 */
export function isExtraOutfit(item) {
    return item?.type === "general" && item.system?.minorCategory === "extra";
}

/**
 * 分身を作るトループ取得技能の召喚数(`npcAcquisition.count`)の実効値。使用回数の最大値と同じく**数値も式も受ける**
 * (〈分身〉「［レベル］体の“分身”を取得し」＝ `@skill.clone.level`)。式は技能の持ち主の値で計算する。
 * 計算できないもの・1より小さいものは1体。
 * @param {{actor?: object, system?: object}} skill トループ取得技能
 * @returns {number}
 */
export function acquireCountOf(skill) {
    const evaluate = formula => evaluateFormulaSync(formula, buildFormulaData(skill.actor ?? null, null, skill));
    return Math.max(1, resolveUsesMax(skill.system?.npcAcquisition?.count, evaluate));
}

/**
 * 召喚数の NumberField → StringField 移行(式を受けるようにしたため)。source を破壊的に書き換える。
 * @param {object} source DataModel の生ソース
 */
export function migrateAcquireCount(source) {
    const own = source?.npcAcquisition;
    if (typeof own?.count === "number") own.count = String(own.count);
}

// 所有者逆引きによる対象解決はしない——
// 呼び出す対象は用途側の取得アクター参照(acquireActorRef)で明示設定する。
// 所有者参照(ownerActorRef)は経験点計上・分身名導出・使用回数共有の紐づけとして存続する。

/**
 * 分身再同期用の能力値修正の焼き込みを導く(数値は本体と完全一致させる)。
 * troop は成長欄を持たない(能力値=スタイル基本値+トループレベル+修正)ため、本体の成長分を
 * 修正値欄へ畳み込む: 修正値=本体の修正値+成長 / 制御修正値=本体の制御修正値+制御成長。
 * 呼び出し側で troopLevel=0 とあわせて適用すると、スタイル・アウトフィットが同一なら
 * 実効値が本体と一致する。
 * @param {object} ownerSystem 本体(分身元)アクターの system
 * @returns {Record<string, number>} update 用のドットパスマップ
 */
export function buildBunshinAbilityMods(ownerSystem) {
    const out = {};
    for (const key of ["reason", "passion", "life", "mundane"]) {
        const a = ownerSystem?.[key] ?? {};
        out[`system.${key}.mod`]        = (Number(a.mod) || 0) + (Number(a.growth) || 0);
        out[`system.${key}.controlMod`] = (Number(a.controlMod) || 0) + (Number(a.controlGrowth) || 0);
    }
    return out;
}

/**
 * 判定結果から取得の帰結を導く。
 * - トループ/エニグマ: 達成値がそのまま人数/エニグマポイント(0 以下・非数は不成立)。
 * - 分身: 目標値10(達成値10以上で成功=通常判定の成功規約。success は判定側で算出済み)。
 * - ファンブルは全モードで不成立。
 * @param {string} mode "troop" | "enigma" | "bunshin"
 * @param {{achievement:number|null, fumble?:boolean, success?:boolean|null}} result 判定結果
 * @returns {{acquired:boolean, heads?:number, reason?:string}}
 */
export function computeAcquisitionOutcome(mode, result) {
    if (result?.fumble) return { acquired: false, reason: "fumble" };
    if (mode === "bunshin") {
        return result?.success === true
            ? { acquired: true }
            : { acquired: false, reason: "failed" };
    }
    const achievement = Number(result?.achievement);
    if (!Number.isFinite(achievement) || achievement <= 0) {
        return { acquired: false, reason: "zero" };
    }
    return { acquired: true, heads: achievement };
}

/**
 * 取得したトループ・エニグマの人数・エニグマポイントに足す効果(AE `system.npcAcquire.heads`＝足す数)。
 * 幽鬼の灯火「〈分心〉〈多重心〉で呼び出したエニグマのエニグマポイントを常に＋5する」
 * ＝ system.npcAcquire.heads[combined.enigma|multi_enigma==1] に 5。条件は取得の判定の文脈(組み合わせた技能)で読む。
 * @param {Array<{name?:string, active?:boolean, changes?:Array<{key:string, value:*}>}>} buffs 召喚した人の正規形の効果
 * @param {?object} context 取得の判定の文脈({skillKeys})
 * @returns {Array<{name:string, value:number}>}
 */
export function acquisitionHeadsBonuses(buffs, context) {
    const out = [];
    for (const e of (buffs ?? [])) {
        if (e?.active === false) continue;
        for (const c of (e?.changes ?? [])) {
            const value = Math.trunc(Number(c?.value));
            if (parseEffectTargetKey(c?.key)?.scope !== "npcAcquireHeads" || !Number.isFinite(value) || value === 0) continue;
            if (!checkContextConditionsMet(c.key, e, context ?? {})) continue;
            out.push({ name: e.name ?? "", value });
        }
    }
    return out;
}
