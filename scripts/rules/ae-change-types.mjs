/**
 * @fileoverview AE の種類(追加・減算・乗算・ダウングレード・アップグレード・上書き)を、選んだ文言どおりに
 * 効かせる純粋関数(Foundry 非依存)。種類の意味と既定の優先度は Foundry 公式
 * (CONST.ACTIVE_EFFECT_CHANGE_TYPES・記事「Active Effects」)に従う:
 * 優先度の小さい順に効かせ、既定では 追加・減算 → ダウングレード → アップグレード → 上書き。
 * 値に乗せる効果のうち修正の欄に着地するもの(character-base の _applyEffectBuffs)と、
 * 判定・ダメージの修正の合計(helpers の _gatherBonusSources・formula-duplicates)で使う。
 */

/** 種類ごとの既定の優先度(Foundry 公式と同じ値) */
export const CHANGE_TYPE_PRIORITIES = Object.freeze({
  custom: 0, multiply: 10, add: 20, subtract: 20, downgrade: 30, upgrade: 40, override: 50,
});

/** 旧データの数値の mode → 種類 */
const LEGACY_MODES = Object.freeze({ 0: "custom", 1: "multiply", 2: "add", 3: "downgrade", 4: "upgrade", 5: "override" });

/**
 * 変更の種類を文字列で返す(v14 の type。旧データの数値の mode も読む)。不明は "add"。
 * @param {{type?:string, mode?:number}|null} change
 * @returns {string}
 */
export function changeTypeOf(change) {
  if (typeof change?.type === "string" && change.type) return change.type;
  if (typeof change?.mode === "number") return LEGACY_MODES[change.mode] ?? "add";
  return "add";
}

/**
 * 変更の優先度。手で入れた priority があればそれ、無ければ種類の既定値。
 * @param {{type?:string, mode?:number, priority?:number|null}} change
 * @returns {number}
 */
export function changeTypePriority(change) {
  const p = change?.priority;
  if (typeof p === "number" && Number.isFinite(p)) return p;
  return CHANGE_TYPE_PRIORITIES[changeTypeOf(change)] ?? 20;
}

/**
 * 最後の値に効く種類か(ダウングレード・アップグレード・上書き)。追加・減算・乗算は値を足し引き・掛けるだけ。
 * @param {string} type
 * @returns {boolean}
 */
export function isFinalChangeType(type) {
  return type === "downgrade" || type === "upgrade" || type === "override";
}

/**
 * 1つの数値に、変更を優先度の順(同じ優先度なら並べた順)に効かせる。数でない値の変更は飛ばす。
 * @param {number} base 効かせる前の値
 * @param {Array<{type?:string, mode?:number, value:*, priority?:number|null}>} ops
 * @returns {number}
 */
export function applyChangeOps(base, ops) {
  const sorted = (ops ?? []).map((op, index) => ({ op, index, priority: changeTypePriority(op) }))
    .sort((a, b) => (a.priority - b.priority) || (a.index - b.index));
  let value = Number(base) || 0;
  for (const { op } of sorted) {
    const v = typeof op.value === "number" ? op.value : Number(op.value);
    if (!Number.isFinite(v)) continue;
    switch (changeTypeOf(op)) {
      case "add":       value += v; break;
      case "subtract":  value -= v; break;
      case "multiply":  value *= v; break;
      case "downgrade": value = Math.min(value, v); break;
      case "upgrade":   value = Math.max(value, v); break;
      case "override":  value = v; break;
      default: break; // custom: システム・モジュールが別に扱う
    }
  }
  return value;
}

/** 内訳に出す種類の名前(Foundry の日本語表示と同じ) */
export const CHANGE_TYPE_LABELS = Object.freeze({
  add: "追加", subtract: "減算", multiply: "乗算", downgrade: "ダウングレード", upgrade: "アップグレード", override: "上書き",
});

/**
 * 判定・ダメージの修正のうち、合計に効かせる行か(乗算・ダウングレード・アップグレード・上書きと、
 * 優先度を手で 20 より後ろにした行)。それ以外(優先度20以下の追加・減算)はそのまま足す。
 * @param {{type?:string, mode?:number, priority?:number|null}} change
 * @returns {boolean}
 */
export function isModifierRuleChange(change) {
  const type = changeTypeOf(change);
  return type === "multiply" || isFinalChangeType(type) || changeTypePriority(change) > 20;
}

/**
 * 修正の内訳の行のうち、合計に効かせる規則の行(finalRule={type,value,priority})に、ほかの行の合計との差を
 * 入れる。差は最後に効く規則の行に入れ、ほかの規則の行は 0 にする(行の値を全部足すと、規則を効かせた
 * 合計になる)。rows をそのまま書き換えて返す。
 * @param {Array<{value:number, finalRule?:object}>} rows
 * @returns {Array<object>}
 */
export function settleFinalRuleRows(rows) {
  const finals = (rows ?? []).filter(r => r?.finalRule);
  if (!finals.length) return rows;
  const sum = rows.reduce((s, r) => s + (r?.finalRule ? 0 : (Number(r?.value) || 0)), 0);
  const total = applyChangeOps(0, [{ type: "add", value: sum, priority: 20 }, ...finals.map(r => r.finalRule)]);
  const last = finals.map((r, i) => ({ r, i, p: changeTypePriority(r.finalRule) }))
    .sort((a, b) => (a.p - b.p) || (a.i - b.i)).at(-1).r;
  for (const r of finals) r.value = 0;
  last.value = total - sum;
  return rows;
}
