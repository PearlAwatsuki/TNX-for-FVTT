/**
 * @fileoverview 使用回数(uses)の最大値の解決(2026-08-09 ユーザー要望「最大『レベル』回」)。
 *
 * `uses.max` は**数値も式も受ける StringField**(用途の checkBonusSelf / damageBonusSelf と同じ流儀)。
 * 実効値は派生フィールド `uses.maxTotal`(number)で、消費・表示はすべてこちらを読む。
 *
 * 評価の順序境界(2026-08-09 ユーザー裁定): 式が参照する値は **ActiveEffect 適用前**の実効値。
 * 「レベル回」の使用回数は、AE でレベルが上がっても増えない——これはルールとしての正解であり、
 * 実装順序の都合ではない。技術的にも、AE 適用前に maxTotal を確定させることで
 * AE(`system.uses.max` → `uses.maxTotal`)の追加/上書き/乗算のモード意味論をそのまま活かせる
 * (`actionRank.maxTotal` と同型: 派生で base を置き、その上に AE が乗る)。
 *
 * 端数は切り捨て(TNX の除算の慣例)。負値・評価不能(自由文・ダイス入り・構文エラー)は 0。
 *
 * ※ 旧 `uses.value` → `uses.spent` の移行は helpers.mjs の `migrateUsesValueToSpent`。
 *   本ファイルの `migrateUsesMaxToString` は**その後に**呼ぶこと(前者が max を数値として読むため)。
 */

import { parsePlainNumber, evaluateFormulaSync, buildFormulaData } from "../../rules/tnx-formula.mjs";

/**
 * 使用回数の最大値(数値または式)を実効値へ解決する(Foundry 非依存・評価関数は注入)。
 * @param {string|number|null|undefined} raw `uses.max` の素値
 * @param {(formula: string|number|null|undefined) => number|null} evaluate 式の評価関数
 * @returns {number} 0 以上の整数。評価不能は 0
 */
export function resolveUsesMax(raw, evaluate) {
    const plain = parsePlainNumber(raw);
    const value = plain !== null ? plain : evaluate(raw);
    return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * `uses.max` の NumberField → StringField 移行(2026-08-09)。source を破壊的に書き換える。
 * @param {object} source DataModel の生ソース
 */
export function migrateUsesMaxToString(source) {
    const uses = source?.uses;
    if (uses && typeof uses.max === "number") uses.max = String(uses.max);
}

/**
 * 使用回数の最大値の**実効値を読む**(読み手はすべて本関数を経由する)。
 * 実効値 `maxTotal` があればそれ、無ければ素値を数値として読む(辞典アイテム・派生前の生データ)。
 * 素値が式で実効値が無い場合は 0——式は派生でしか解けないため(`readFlag` と同じ思想)。
 * @param {object|null|undefined} system アイテムの system
 * @returns {number}
 */
export function usesMaxTotalOf(system) {
    const uses = system?.uses;
    if (!uses) return 0;
    if (Number.isFinite(uses.maxTotal)) return uses.maxTotal;
    const plain = parsePlainNumber(uses.max);
    return plain !== null ? Math.max(0, Math.floor(plain)) : 0;
}

/**
 * 第1の制限の期間の**実効値を読む**。効果で上書きされた実効値 `typeTotal` があればそれ、無ければ設定の期間。
 * @param {object|null|undefined} system アイテムの system
 * @returns {string}
 */
export function usesTypeOf(system) {
    const uses = system?.uses;
    if (typeof uses?.typeTotal === "string") return uses.typeTotal;
    return uses?.type ?? "";
}

/**
 * 母数を**機械維持する書き手**(神業の多重取得 ±1・スタイルレベル連動)が使う「土台」の数値。
 * 保存値が数値ならその値(AE で膨らんだ実効値を保存へ焼き込まないため)、式なら実効値。
 * ※式の入ったアイテムでこれを土台に書き戻すと式は数値に置き換わる——神業の母数は連動フックが
 *   機械維持する領分であり、そこに式を入れる運用は想定しない(2026-08-09 ユーザー了承)。
 * @param {object|null|undefined} system アイテムの system
 * @returns {number}
 */
export function usesMaxBaseOf(system) {
    const plain = parsePlainNumber(system?.uses?.max);
    return plain !== null ? Math.max(0, Math.floor(plain)) : usesMaxTotalOf(system);
}

/**
 * 実効値 `uses.maxTotal` を派生算出して system に書き込む(base の `uses.max` は不変)。
 *
 * - **アイテム単体の段**(各 DataModel の prepareDerivedData): actor を渡さず `@item.self` のみ供給。
 *   アクター無所属(辞典・ワールド直下・コンペンディウム)でもシートが値を出せるようにするため。
 * - **アクターの段**(`_applyEffectBuffs` の直前): actor を渡してフル文脈
 *   (`@system.*` / `@item.<識別キー>.*` / `@item.self`)で再評価する。
 *
 * @param {object} system アイテムの system データ(prepareDerivedData の this)
 * @param {Actor|null} [actor] 所有アクター。null ならアイテム単体の段
 */
export function computeUsesMaxTotal(system, actor = null) {
    if (!system?.uses) return;
    const bearer = system.parent ?? null; // DataModel の parent = Item(`@item.self` の供給元)
    const data = buildFormulaData(actor, null, bearer);
    const evaluate = (f) => evaluateFormulaSync(f, data);
    system.uses.maxTotal = resolveUsesMax(system.uses.max, evaluate);
    // 期間の実効値(〈ハヤブサⅢ〉の「〈ハヤブサ〉の使用回数制限を1カットに1回に変更する」)。
    // 設定の期間から作り直し、上書きの効果はこの後の適用パスで乗る(設定の期間は変えない)
    system.uses.typeTotal = system.uses.type ?? "";
    // 追加の制限(2026-12-12)。AE の着地先は第1の制限だけなので、ここで確定した値がそのまま実効値
    for (const row of (Array.isArray(system.uses.extraLimits) ? system.uses.extraLimits : [])) {
        if (row) row.maxTotal = resolveUsesMax(row.max, evaluate);
    }
}

// ─── 複数の制限(2026-12-12 ユーザー指示) ─────────────────────────────────────────
//
// 「1シーンに1回、1アクトに［レベル＋1］回」のように期間の違う制限を複数持つ。第1の制限は従来どおり
// `uses.type`/`uses.max`/`uses.spent`(式の参照 `@skill.<key>.uses.*`・AE の着地先 `uses.maxTotal` は
// こちら)、2つ目以降は `uses.extraLimits` の行(`{type, max, spent}`)。
// **使用は全ての制限で共有する**——1回使うと、どの制限の消費済みも1つ増える。残りは制限ごとの
// (最大値−消費済み)の最も小さいもの。消費済みを制限ごとに持つのは、期間の境界で戻すのがその期間の
// 制限だけだから(シーンの終わりにアクトの制限の消費済みまで戻すと、アクトの上限が効かなくなる)。

/** 追加の制限の空行。 */
export function blankExtraLimit() {
    return { type: "", max: "", spent: 0 };
}

/**
 * 追加の制限の行の実効の最大値(派生前の生データなら素値を数値として読む)。
 * @param {{max?: string|number, maxTotal?: number}|null|undefined} row
 * @returns {number}
 */
function extraLimitMaxOf(row) {
    if (Number.isFinite(row?.maxTotal)) return row.maxTotal;
    const plain = parsePlainNumber(row?.max);
    return plain !== null ? Math.max(0, Math.floor(plain)) : 0;
}

/** 追加の制限のうち、最大値が入っている行(空の行は制限として数えない)。 */
function activeExtraLimits(uses) {
    return (Array.isArray(uses?.extraLimits) ? uses.extraLimits : [])
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => String(row?.max ?? "").trim() !== "");
}

/**
 * アイテムの使用回数の制限の一覧(第1の制限＋最大値の入った追加の制限)。
 * 第1の制限は、使用回数の制限があるとき(`isLimit`)に入る。ただし第1の最大値が空で追加の制限だけが
 * あるときは入れない(空の最大値を「0回」と読んで止めないため)。
 * @param {object|null|undefined} system
 * @returns {Array<{index: number, type: string, max: number, spent: number}>} index: 0=第1・n=追加の n 行目+1
 */
export function usesLimitsOf(system) {
    const uses = system?.uses;
    if (!uses || uses.isLimit !== true) return [];
    const extras = activeExtraLimits(uses);
    const out = [];
    if (String(uses.max ?? "").trim() !== "" || !extras.length) {
        out.push({ index: 0, type: usesTypeOf(system), max: usesMaxTotalOf(system), spent: Number(uses.spent) || 0 });
    }
    for (const { row, index } of extras) {
        out.push({ index: index + 1, type: row.type ?? "", max: extraLimitMaxOf(row), spent: Number(row.spent) || 0 });
    }
    return out;
}

/**
 * 残りの使用回数(制限ごとの残りの最小)と、その最小を決めている制限の最大値。制限が無ければ null。
 * @param {object|null|undefined} system
 * @returns {{remaining: number, max: number}|null}
 */
export function usesRemainingOf(system) {
    let best = null;
    for (const limit of usesLimitsOf(system)) {
        const remaining = Math.max(0, limit.max - limit.spent);
        if (!best || remaining < best.remaining) best = { remaining, max: limit.max };
    }
    return best;
}

/**
 * 使用(amount 正=消費・負=回復)を全ての制限に適用する更新(各制限の消費済みを 0〜最大値に収める)。
 * @param {object|null|undefined} system
 * @param {number} amount
 * @returns {Record<string, unknown>} item.update 用
 */
export function usesSpendUpdate(system, amount) {
    const uses = system?.uses ?? {};
    const clamp = (next, max) => Math.max(0, Math.min(max, next));
    const update = { "system.uses.spent": clamp((Number(uses.spent) || 0) + amount, usesMaxTotalOf(system)) };
    const extras = Array.isArray(uses.extraLimits) ? uses.extraLimits : [];
    if (extras.length) {
        update["system.uses.extraLimits"] = extras.map(row => ({
            type: row?.type ?? "", max: String(row?.max ?? ""),
            spent: String(row?.max ?? "").trim() === "" ? (Number(row?.spent) || 0)
                : clamp((Number(row?.spent) || 0) + amount, extraLimitMaxOf(row)),
        }));
    }
    return update;
}

/**
 * 期間の境界で戻す制限の更新。rankOf(type) が 0 でなく boundaryRank 以下の制限の消費済みを 0 にする。
 * 変わらなければ空のオブジェクト。
 * @param {object|null|undefined} system
 * @param {(type: string) => number} rankOf 制限の期間 → 深さ(0=戻さない)
 * @param {number} boundaryRank
 * @returns {Record<string, unknown>}
 */
export function usesResetUpdate(system, rankOf, boundaryRank) {
    const uses = system?.uses ?? {};
    const resets = (type) => { const r = rankOf(type); return !!(boundaryRank && r && r <= boundaryRank); };
    const update = {};
    if (resets(usesTypeOf(system)) && (Number(uses.spent) || 0) > 0) update["system.uses.spent"] = 0;
    const extras = Array.isArray(uses.extraLimits) ? uses.extraLimits : [];
    if (extras.some(row => resets(row?.type ?? "") && (Number(row?.spent) || 0) > 0)) {
        update["system.uses.extraLimits"] = extras.map(row => ({
            type: row?.type ?? "", max: String(row?.max ?? ""),
            spent: resets(row?.type ?? "") ? 0 : (Number(row?.spent) || 0),
        }));
    }
    return update;
}

/**
 * 用途が単独で持つ使用回数(2026-12-13)を、期間の境界で戻した用途の配列(戻すものが無ければ null)。
 * 用途の `uses` は `{type, max, spent}`(max が空なら制限なし)。
 * @param {Array<object>|null|undefined} actions 用途の配列
 * @param {(type: string) => number} rankOf 期間の深さ
 * @param {number} boundaryRank 境界の深さ
 * @returns {Array<object>|null}
 */
export function usageUsesResetActions(actions, rankOf, boundaryRank) {
    if (!Array.isArray(actions) || !boundaryRank) return null;
    let changed = false;
    const next = actions.map(usage => {
        const uses = usage?.uses;
        if (!uses || !(Number(uses.spent) > 0)) return usage;
        const r = rankOf(uses.type ?? "");
        if (!r || r > boundaryRank) return usage;
        changed = true;
        return { ...usage, uses: { ...uses, spent: 0 } };
    });
    return changed ? next : null;
}

/**
 * 所有アイテムすべての `uses.maxTotal` を**アクター文脈込みで**再評価する
 * (`_applyEffectBuffs` の**直前**に呼ぶ)。アイテム単体の段では引けなかった
 * `@system.*` / `@item.<識別キー>.*` がここで解決される。
 * @param {Actor|null} actor
 */
export function computeUsesMaxTotalForActor(actor) {
    for (const item of (actor?.items ?? [])) computeUsesMaxTotal(item.system, actor);
}

/**
 * AE 適用後の `uses.maxTotal` を 0 以上の整数に丸める(`_applyEffectBuffs` の**後**に呼ぶ)。
 * `actionRank.maxTotal` の 0clamp と同じ位置づけ。AE の減算・乗算で負値や端数が生じうる。
 * @param {Actor|null} actor
 */
export function clampUsesMaxTotalForActor(actor) {
    for (const item of (actor?.items ?? [])) {
        const uses = item?.system?.uses;
        if (!uses) continue;
        uses.maxTotal = Number.isFinite(uses.maxTotal) ? Math.max(0, Math.floor(uses.maxTotal)) : 0;
    }
}

/**
 * 使用回数の欄のスキーマ(スタイル技能・アウトフィット共通)。第1の制限＋追加の制限(2026-12-12)。
 * @param {typeof foundry.data.fields} fields
 * @returns {foundry.data.fields.SchemaField}
 */
export function usesSchemaField(fields) {
    return new fields.SchemaField({
        isLimit:  new fields.BooleanField({ initial: false }),
        type:     new fields.StringField({ initial: "" }),
        max:      new fields.StringField({ initial: "" }),
        spent:    new fields.NumberField({ initial: 0 }),
        maxTotal: new fields.NumberField({ required: false, nullable: true }), // V14: AE適用先
        extraLimits: new fields.ArrayField(new fields.SchemaField({
            type:  new fields.StringField({ initial: "" }),
            max:   new fields.StringField({ initial: "" }),
            spent: new fields.NumberField({ initial: 0 }),
        })),
    });
}
