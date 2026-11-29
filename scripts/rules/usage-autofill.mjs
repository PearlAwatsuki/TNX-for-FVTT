/**
 * @fileoverview 用途の自動入力(発動パラメータ導出)の純ロジック(Foundry 非依存・テスト対象)。
 * 正本: Check_Rules.md「組み合わせ後の対象」「組み合わせ後の射程」「目標値の選択肢の扱い」。
 *
 * 優先度表(対象・射程)はルール由来。「解説参照」「その他」は表に無いシステム側の値で、
 * KI-033(2026-07-19 ユーザー裁定)により次の扱いに確定した:
 * - 用途において「解説参照」は不自然(用途は解説の実装そのものなので自己参照になる)。
 *   親データが「解説参照」の場合、用途側では「その他」へ自動解決する(対象欄に限らず全欄)。
 * - 「解説参照」「その他」は優先度最下位のフォールバック: 有効値が1つでもあればそちらが勝ち、
 *   有効値が無くそれらだけなら「その他」を書き込む(親が「その他」なら自由記入欄も複写・
 *   「解説参照」なら空)。同じ順位に異なる値が並んだら一意に決まらない=「-」(2026-11-29)。
 */

/** 解説参照/その他のフォールバック優先度(有効値の最下位 1 未満・blank の 0 より上)。 */
const FALLBACK_RANK = 0.5;

/** 対象優先度（高→低）: 自身 > 単体※ > チーム > シーン(選択) > シーン > 範囲(選択) > 範囲 > 単体 */
export function targetRank(target, isFixed) {
    switch (target) {
        case "self":        return 8;
        case "single":      return isFixed ? 7 : 1;
        case "team":        return 6;
        case "sceneSelect": return 5;
        case "scene":       return 4;
        case "areaSelect":  return 3;
        case "area":        return 2;
        case "explanation":
        case "other":       return FALLBACK_RANK;
        default:            return 0; // blank は無視
    }
}

/** 射程の物理的な短さ順（小さいほど近い）。※複数時の「短い方を優先」に使用 */
export const RANGE_PHYSICAL = { close: 0, short: 1, middle: 2, long: 3, superLong: 4, weapon: 5 };

/** 幅(最長射程)を持てる射程値=物理射程。武器/なし/その他/blank は単点のみ */
export const RANGE_SPAN_CAPABLE = new Set(["close", "short", "middle", "long", "superLong"]);

/** 射程優先度（高→低）: 至近※ > 武器 > 超遠 > 遠 > 中 > 近 > 至近 */
export function rangeRank(range, isFixed) {
    if (range === "close" && isFixed) return 7;
    switch (range) {
        case "weapon":    return 6;
        case "superLong": return 5;
        case "long":      return 4;
        case "middle":    return 3;
        case "short":     return 2;
        case "close":     return 1;
        case "explanation":
        case "other":     return FALLBACK_RANK;
        case "none":      return 0.25; // 明示的な「なし」は未設定と区別する
        default:          return 0; // blank は無視
    }
}

// 組み合わせ後の対象・射程・目標値・タイミングの解決(一意に決まらなければ「-」)は
// rules/usage-parameters.mjs の deriveTarget / deriveRange / deriveTargetValue / deriveTiming(2026-11-29)。

/**
 * 用途に保存済みの「解説参照」を「その他」へ正規化する(冪等・KI-033)。
 * 対象・射程・目標値・タイミング(値/アクション種別/プロセス種別)が対象。
 * 自由記入欄は変更しない(目標値の式欄 targetValueOther は両値で共用のため保持される)。
 * @param {object} usage 用途エントリ(平データ・その場で書き換える)
 * @returns {boolean} 変更があったか
 */
export function normalizeUsageExplanation(usage) {
    let changed = false;
    const fix = (obj, key) => {
        if (obj?.[key] === "explanation") { obj[key] = "other"; changed = true; }
    };
    fix(usage, "target");
    fix(usage, "range");
    fix(usage, "targetValue");
    fix(usage?.timing, "value");
    fix(usage?.timing, "actionName");
    fix(usage?.timing, "processName");
    return changed;
}
