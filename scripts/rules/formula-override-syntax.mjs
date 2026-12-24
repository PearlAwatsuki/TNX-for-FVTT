/**
 * @fileoverview 「判定修正」「ダメージ修正」の式に書く上書き(@override.…)を、式から取り出す。
 *
 * 書き方: `@override.<AE のキーから system. を除いた名前>[条件](値)`。条件と値は、要るときだけ書く。
 *   例: `@skill.claws_of_illusion.level * 3 + @override.damage.dealtNoReductionSkill`
 * 上書きは数ではないので、式を計算するときは 0 として扱う。キーの意味は formula-overrides.mjs が読む。
 *
 * 式を計算するところと、式キーの重複を見るところの両方から使うので、ほかのファイルを読み込まない。
 */

const HEAD = /@override\b\.?([A-Za-z0-9_.-]*)/g;
const PAIRS = Object.freeze({ "[": "]", "(": ")" });

/** text[from] の括弧に対応する閉じ括弧の位置。無ければ -1 */
function closingAt(text, from) {
    const open = text[from], close = PAIRS[open];
    let depth = 0;
    for (let i = from; i < text.length; i++) {
        if (text[i] === open) depth++;
        else if (text[i] === close && --depth === 0) return i;
    }
    return -1;
}

/**
 * 式を、数として計算する部分と、上書きに分ける。
 * @param {string} formula
 * @returns {{formula:string, overrides:Array<{key:string, conditions:string, value:?string, broken:boolean, text:string}>}}
 *   formula=上書きを 0 に置き換えた式。conditions=[ ] の中、value=( ) の中(無ければ null)。broken=書き方が崩れている
 */
export function splitFormulaOverrides(formula) {
    const text = String(formula ?? "");
    const overrides = [];
    let out = "", last = 0;
    for (const m of text.matchAll(HEAD)) {
        if (m.index < last) continue; // 上書きの ( ) の中
        const key = m[1].replace(/[.-]+$/, "");
        let end = m.index + m[0].length - (m[1].length - key.length);
        let broken = !key;
        const parts = { "[": null, "(": null };
        for (const open of Object.keys(PAIRS)) {
            const next = end + text.slice(end).search(/\S|$/);
            if (broken || text[next] !== open) continue;
            const close = closingAt(text, next);
            broken = close < 0;
            parts[open] = broken ? null : text.slice(next + 1, close).trim();
            end = broken ? text.length : close + 1;
        }
        overrides.push({ key, conditions: parts["["] ?? "", value: parts["("], broken, text: text.slice(m.index, end) });
        out += `${text.slice(last, m.index)}0`;
        last = end;
    }
    return { formula: out + text.slice(last), overrides };
}
