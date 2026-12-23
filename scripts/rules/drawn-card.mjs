/**
 * @fileoverview 付けるときに山札から1枚引く効果(flags.drawOnGrant。ニンギョウ焼き「山札から1枚引く。アクトの間、
 * 引いたカードのスートの制御値に＋2」)。引いたカードで効果の行を決める。
 * - 行の条件 `draw.suit.<スート>==1`(「|」で並べられる・==0 は「そのスートでない」): 引いたカードに合う行だけを残し、
 *   この条件は外す(付いた効果には、引いたカードで決まった行だけが残る)
 * - 値の `@draw.value`: 引いたカードの数字(N◎VA 値)
 * 引く処理(山札・捨て札・ジョーカー)は flow/condition-resolution.mjs の drawCardWithJoker。
 */

import { SYSTEM_ID } from "../constants.mjs";

const DRAW_SUIT = /^draw\.suit\.([a-z|]+)\s*(==|!=)\s*([01])$/;

/**
 * 付けるときに山札から1枚引く効果か。
 * @param {object} data 効果のデータ
 * @returns {boolean}
 */
export function drawsOnGrant(data) {
    return data?.flags?.[SYSTEM_ID]?.drawOnGrant === true;
}

/**
 * 引いたカードで行を決めたデータを返す(元のデータは書き換えない)。
 * @param {object} data 効果のデータ
 * @param {{suit:string, value:number}} card 引いたカード
 * @returns {object}
 */
export function applyDrawnCard(data, card) {
    const copy = (globalThis.foundry?.utils?.deepClone ?? structuredClone)(data);
    const holder = Array.isArray(copy.system?.changes) ? copy.system : copy;
    holder.changes = (holder.changes ?? []).flatMap(change => {
        const kept = resolveDrawConditions(String(change?.key ?? ""), card);
        if (kept === null) return [];
        const value = typeof change.value === "string"
            ? change.value.replace(/@draw\.value\b/g, String(Number(card.value) || 0)) : change.value;
        return [{ ...change, key: kept, value }];
    });
    const f = (copy.flags ??= {})[SYSTEM_ID] ??= {};
    delete f.drawOnGrant;
    f.drawnCard = { suit: card.suit, value: Number(card.value) || 0 };
    return copy;
}

/**
 * キーの [ ] の中のカードの条件を引いたカードで決める。合わなければ null、合えば条件を外したキー。
 * @param {string} key
 * @param {{suit:string}} card
 * @returns {?string}
 */
function resolveDrawConditions(key, card) {
    const open = key.indexOf("[");
    if (open < 0) return key;
    const base = key.slice(0, open);
    const inner = key.slice(open + 1).replace(/\].*$/, "");
    const rest = [];
    for (const raw of inner.split(";")) {
        const cond = raw.trim();
        const m = DRAW_SUIT.exec(cond);
        if (!m) { if (cond) rest.push(cond); continue; }
        const has = m[1].split("|").includes(card.suit);
        const want = (m[2] === "==") === (m[3] === "1");
        if (has !== want) return null;
    }
    return rest.length ? `${base}[${rest.join(";")}]` : base;
}
