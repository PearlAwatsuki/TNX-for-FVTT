/**
 * @fileoverview アイテムの「選択の欄」。辞典の「取得時に能力値ひとつを選択する」「プレアクトに〈白兵〉か〈射撃〉を
 * 選択する」「選択したヴィークルの「制」に＋1」のように、選んだものによって効く先が変わる効果を表す。
 *
 * - 欄の定義と選んだ値は、アイテムのフラグ `choices` に持つ
 *   (`[{key, label, kind, filter, options, timing, count, value}]`)。
 * - 効果は、選んだ値を入れる前の行(ひな形)をフラグ `choiceTemplate` に持つ。行のキーと値の
 *   `{choice.<欄のkey>}` を選んだ値に置き換えた行を、効果の行(changes)に書く。効果の行には実際の値が
 *   入るので、AE の表記のまま確かめられ、効果を読むどの処理もそのまま使える。
 * - まだ選んでいない欄を使う行は、効果の行に入れない(何も起きない)。
 *
 * 選ぶ時(timing): acquire＝取得時、preact＝プレアクト、use＝使うとき。
 * 選択する対象(kind): ability(能力値)・skill(取得している技能)・item(持っているアウトフィット。値は id)・
 * style(持っているスタイル)・suit(スート)・option(決まった選択肢)。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { outfitMatchesFilterText, readFlag } from "../data/item/helpers.mjs";

/** 選ぶ時 */
export const CHOICE_TIMINGS = Object.freeze({
    acquire: "取得時に選ぶ",
    preact: "プレアクトに選ぶ",
    use: "使うときに選ぶ",
});

const ABILITIES = [["reason", "【理性】"], ["passion", "【感情】"], ["life", "【生命】"], ["mundane", "【外界】"]];
const SUITS = [["spade", "♠ スペード"], ["club", "♣ クラブ"], ["heart", "♥ ハート"], ["diamond", "♦ ダイヤ"]];
const SKILL_TYPES = new Set(["generalSkill", "styleSkill"]);
const ONOMASTIC_TYPES = new Set(["society", "craft", "operate", "art", "contact"]);
// {choice.<欄>}＝選んだ値。{choice.<欄>=<値>}＝その値を選んだときだけ行を入れる(置き換えは空)。
// 選んだアイテムの値は式の @outfitId.{choice.<欄>}.<欄> で読む(シンクロアタック「選択した武器の攻撃力」)
const PLACEHOLDER = /\{choice\.([A-Za-z0-9_]+)(?:=([^}]*))?\}/g;

const asList = (v) => (Array.isArray(v) ? v : (v === undefined || v === null || v === "" ? [] : [v]))
    .map(x => String(x ?? "").trim()).filter(Boolean);

/**
 * アイテムの選択の欄。
 * @param {?object} item
 * @returns {Array<{key:string, label:string, kind:string, filter:string, options:Array<{value:string,label:string}>, timing:string, count:(number|string), value:string[]}>}
 */
export function readChoiceDefs(item) {
    const raw = item?.flags?.[SYSTEM_ID]?.choices;
    if (!Array.isArray(raw)) return [];
    return raw.filter(d => d && d.key).map(d => ({
        key: String(d.key),
        label: String(d.label ?? ""),
        kind: String(d.kind ?? "option"),
        filter: String(d.filter ?? ""),
        options: Array.isArray(d.options) ? d.options.map(o => ({ value: String(o.value), label: String(o.label ?? o.value) })) : [],
        timing: String(d.timing ?? "acquire"),
        count: d.count ?? 1,
        optional: d.optional === true,
        value: asList(d.value),
        // 選んだ部位を、このアイテムの部位の欄に書く(テンタクルウィップ)
        ...(d.setsPart === true ? { setsPart: true } : {}),
        // 使うときに、選んだアウトフィットを1つ消費する(グラスBEE「使用時に携帯しているドラッグひとつを選択し、消費する」)
        ...(d.consumesOnUse === true ? { consumesOnUse: true } : {}),
    }));
}

/**
 * 使ったアイテム・技能のうち「使うときに消費する」欄で選んだアウトフィットの id。
 * @param {Array<?object>} items
 * @returns {string[]}
 */
export function itemsConsumedOnUse(items) {
    return [...new Set((items ?? []).flatMap(i => readChoiceDefs(i).filter(d => d.consumesOnUse).flatMap(d => d.value)))];
}

/**
 * 選んだ値で書き換えるアイテム自身の欄(Item.update の形)。部位を選ぶ欄(setsPart)は、部位の欄の1行目を
 * 選んだ身体部位にする(テンタクルウィップ「「部位」は取得時に片腕、片脚、口腔、頭髪からひとつ選択」)。
 * @param {?object} item
 * @param {Object<string,string[]>} [values]
 * @returns {object}
 */
export function choiceSystemUpdates(item, values = choiceValues(item)) {
    const out = {};
    for (const def of readChoiceDefs(item)) {
        if (!def.setsPart) continue;
        const [partKey] = asList(values?.[def.key]);
        if (!partKey) continue;
        const label = def.options.find(o => o.value === partKey)?.label ?? partKey;
        const rows = Array.isArray(item?.system?.part) ? item.system.part.map(r => ({ ...r })) : [];
        rows[0] = { ...(rows[0] ?? { slots: 1 }), kind: "bodyPart", partKey, value: label };
        out["system.part"] = rows;
    }
    return out;
}

/** 欄ごとの選んだ値 */
export function choiceValues(item) {
    return Object.fromEntries(readChoiceDefs(item).map(d => [d.key, d.value]));
}

/**
 * 選ぶ数。数か「level+N」(アイテムのレベル＋N。〈調停者〉＝［レベル＋1］個)。「skill.<識別キー>」でほかの技能のレベルも足せる。
 * @param {object} def
 * @param {?object} item
 * @returns {number}
 */
export function choiceCount(def, item) {
    const c = def?.count;
    // 「level」「skill.<識別キー>」(その技能のレベル)・数を「+」「-」でつないだもの
    if (typeof c === "string" && /[a-z]/.test(c)) {
        const terms = c.replace(/\s/g, "").match(/[+-]?[^+-]+/g) ?? [];
        let sum = 0;
        for (const t of terms) {
            const sign = t.startsWith("-") ? -1 : 1;
            const body = t.replace(/^[+-]/, "");
            let v;
            if (body === "level") v = Number(item?.system?.level) || 0;
            else if (body.startsWith("skill.")) {
                const s = [...(item?.actor?.items ?? [])].find(i => i?.system?.identificationKey === body.slice(6));
                v = Number(s?.system?.levelTotal ?? s?.system?.level) || 0;
            } else v = Number(body) || 0;
            sum += sign * v;
        }
        return Math.max(1, sum);
    }
    const n = Number(c);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

/**
 * まだ選んでいない欄。
 * @param {?object} item
 * @param {string[]} timings 選ぶ時
 */
export function pendingChoices(item, timings) {
    return readChoiceDefs(item).filter(d => timings.includes(d.timing) && !d.value.length);
}

/**
 * ひな形の行の {choice.<欄>} を選んだ値に置き換える。選んでいない欄を使う行は入れない。
 * 欄でいくつも選んでいれば、選んだ数だけ行を作る。
 * @param {Array<object>} template
 * @param {Object<string, string[]>} values
 * @returns {Array<object>}
 */
export function substituteChoiceChanges(template, values) {
    const out = [];
    for (const change of (template ?? [])) {
        const text = `${change?.key ?? ""}\n${change?.value ?? ""}`;
        const matches = [...text.matchAll(PLACEHOLDER)];
        // その値を選んだときだけの行
        if (matches.some(m => m[2] !== undefined && !asList(values?.[m[1]]).includes(m[2]))) continue;
        const keys = [...new Set(matches.filter(m => m[2] === undefined).map(m => m[1]))];
        if (keys.some(k => !asList(values?.[k]).length)) continue;
        let rows = [{}];
        for (const k of keys) rows = rows.flatMap(r => asList(values[k]).map(v => ({ ...r, [k]: v })));
        for (const r of rows) {
            const put = (s) => String(s ?? "").replace(PLACEHOLDER, (_, k, eq) => (eq !== undefined ? "" : r[k]));
            out.push({ ...change, key: put(change.key), value: typeof change.value === "string" ? put(change.value) : change.value });
        }
    }
    return out;
}

/**
 * 効果のフラグのひな形(flags.choiceFlags)に、選んだ値を入れる。いくつも選べば「,」でつなぐ。
 * 入れ子のフラグ(スクールデイズ＝skillStandIn の skill・as)は、中の値に入れる
 */
const fillChoiceFlags = (template, values) => Object.fromEntries(Object.entries(template).map(([k, t]) => [k,
    t && typeof t === "object" ? fillChoiceFlags(t, values)
        : substituteChoiceChanges([{ key: String(t ?? "") }], values).map(r => r.key).filter(Boolean).join(",")]));

/**
 * ひな形を持つ効果の、選んだ値を入れた行。
 * @param {?object} item
 * @param {Object<string, string[]>} [values] 省略するとアイテムの今の値
 * @returns {Array<{_id:string, changes:Array<object>}>}
 */
export function choiceEffectUpdates(item, values = choiceValues(item)) {
    const out = [];
    for (const e of (item?.effects ?? [])) {
        const tpl = e?.flags?.[SYSTEM_ID]?.choiceTemplate;
        if (!Array.isArray(tpl)) continue;
        // 付ける相手から選ぶ欄({choice.t})は、付けるときに置き換えるので残す(〈グリーンランプ〉)
        const own = e.flags[SYSTEM_ID].targetChoice ? { ...values, t: ["{choice.t}"] } : values;
        const update = { _id: e.id ?? e._id, changes: substituteChoiceChanges(tpl, own) };
        // 効果のフラグのひな形(禁固術式＝blockedSkills "{choice.a}")。いくつも選べば「,」でつなぐ。選んでいなければ空
        const flagTpl = e?.flags?.[SYSTEM_ID]?.choiceFlags;
        if (flagTpl && typeof flagTpl === "object") {
            update.flags = fillChoiceFlags(flagTpl, own);
        }
        // 効果の状態のひな形(麻酔針＝選んだバッドステータスを与える)。選んでいなければ状態なし
        const statusTpl = e?.flags?.[SYSTEM_ID]?.choiceStatuses;
        if (typeof statusTpl === "string") {
            update.statuses = substituteChoiceChanges([{ key: statusTpl }], values).map(r => r.key).filter(Boolean);
        }
        out.push(update);
    }
    return out;
}

/**
 * 効果を付けるときに、付ける相手の技能・アイテムから選ぶ欄(効果のフラグ targetChoice＝{label, kind, filter})。
 * 結縁「対象が取得している〈コネ〉ひとつを選択する」・アジャスト「対象が取得している武器をひとつ選択」。
 * 行の {choice.t} を選んだもので置き換える。
 * @param {?object} data 効果のデータ
 * @returns {?object} 欄(選ぶ欄が無ければ null)
 */
export function targetChoiceDef(data) {
    const t = data?.flags?.[SYSTEM_ID]?.targetChoice;
    if (!t || typeof t !== "object" || !t.kind) return null;
    const [def] = readChoiceDefs({ flags: { [SYSTEM_ID]: { choices: [{ key: "t", timing: "use", ...t }] } } });
    return def ?? null;
}

/**
 * 付けるコピーの行と、効果のフラグ(サイバーシール＝使えなくするアイテム)の {choice.t} を、付ける相手から選んだもので
 * 置き換える。選ぶ欄の設定はコピーに残さない。
 * @param {object} data 効果のデータ(書き換えない)
 * @param {string[]} picked 選んだもの
 * @returns {object}
 */
export function applyTargetChoice(data, picked) {
    const out = structuredClone(data);
    const values = { t: asList(picked) };
    if (Array.isArray(out.system?.changes)) out.system.changes = substituteChoiceChanges(out.system.changes, values);
    else if (Array.isArray(out.changes)) out.changes = substituteChoiceChanges(out.changes, values);
    const own = out.flags?.[SYSTEM_ID];
    if (own) {
        const template = Object.fromEntries(Object.entries(own.choiceFlags ?? {}).filter(([, t]) => String(t).includes("{choice.t}")));
        Object.assign(own, fillChoiceFlags(template, values));
        delete own.targetChoice;
    }
    return out;
}

/** 技能の絞り込み(「;」で区切る。全部に合うもの) */
function skillMatches(item, token) {
    const s = item.system ?? {};
    const neg = token.startsWith("!");
    const t = neg ? token.slice(1) : token;
    const [head, ...rest] = t.split(".");
    const arg = rest.join(".").split("|").filter(Boolean);
    const onomastic = String(s.onomasticType || (String(s.identificationKey ?? "").split("_")[0]));
    let hit;
    if (t === "general") hit = item.type === "generalSkill";
    else if (head === "style" && !arg.length) hit = item.type === "styleSkill";
    else if (head === "style") hit = item.type === "styleSkill" && arg.includes(s.style);
    else if (head === "key") hit = arg.some(p => new RegExp(`^${p.split("*").map(x => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(String(s.identificationKey ?? "")));
    else if (head === "society") hit = item.type === "generalSkill" && onomastic === "society" && (!arg.length || arg.includes(s.societyClass));
    // スタイル技能の種類(special＝特技・secret＝秘技・mystery＝奥義・performance＝演出特技)
    else if (head === "category") hit = item.type === "styleSkill" && arg.includes(String(s.styleSkillCategory ?? "special"));
    // 使用回数の制限の単位(cut・scene・act。〈黄龍〉「1カットにn回使用可能」「1シーンにn回使用可能」)。
    // 期間の違う制限を2つ持つ技能は、どちらかが合えばよい(〈スケルトンキー〉)
    else if (head === "uses") hit = [s.uses, ...(s.uses?.extraLimits ?? [])].some(limit => arg.includes(String(limit?.type ?? "")));
    // タイミング(値か、アクション・プロセスの名前。〈オートバリア〉「「タイミング：解説参照」のスタイル技能」＝timing.explanation)
    else if (head === "timing") hit = (s.timing ?? []).some(row => [row?.value, row?.actionName, row?.processName].some(v => arg.includes(String(v ?? ""))));
    // 技能の種類(［ダメージ軽減技能］＝unique.damageReduction)
    else if (head === "unique") hit = arg.includes(String(s.unique ?? "none"));
    else if (head === "contact") hit = item.type === "generalSkill" && onomastic === "contact";
    // 固有名詞技能(社会・製作・操縦・芸術・コネ)
    else if (t === "onomastic") hit = item.type === "generalSkill" && ONOMASTIC_TYPES.has(onomastic);
    else hit = false;
    return neg ? !hit : hit;
}

/**
 * 技能が絞り込みに合うか。
 * @param {object} item
 * @param {string} filter 「;」で区切る。空ならすべての技能
 * @returns {boolean}
 */
export const skillMatchesFilter = (item, filter) => SKILL_TYPES.has(item?.type)
    && String(filter ?? "").split(";").map(t => t.trim()).filter(Boolean).every(t => skillMatches(item, t));

/** buyMax の上限: 数か「level*N」(その技能のレベル×N) */
function buyLimit(text, item) {
    const m = /^level\*(\d+)$/.exec(String(text).replace(/\s/g, ""));
    if (m) return (Number(item?.system?.levelTotal ?? item?.system?.level) || 0) * Number(m[1]);
    const n = Number(text);
    return Number.isFinite(n) ? n : -Infinity;
}

/**
 * 欄で選べるもの。
 * @param {object} def 欄
 * @param {?object} actor 選ぶキャラクター
 * @param {?object} [item] 欄を持つ技能・アイテム(buyMax.level*N のレベル)
 * @returns {Array<{value:string, label:string}>}
 */
export function choiceOptions(def, actor, item = null) {
    const tokens = String(def?.filter ?? "").split(";").map(t => t.trim()).filter(Boolean);
    const items = [...(actor?.items ?? [])];
    switch (def?.kind) {
        case "ability":
            return ABILITIES.filter(([k]) => !tokens.includes(`!${k}`)).map(([value, label]) => ({ value, label }));
        case "suit":
            return SUITS.map(([value, label]) => ({ value, label }));
        case "skill":
            return items.filter(i => SKILL_TYPES.has(i?.type) && i.system?.identificationKey && tokens.every(t => skillMatches(i, t)))
                .map(i => ({ value: i.system.identificationKey, label: i.name }));
        case "style":
            return items.filter(i => i?.type === "style" && i.system?.identificationKey
                && tokens.every(t => (t.startsWith("!") ? i.system.identificationKey !== t.slice(1) : t.split("|").includes(i.system.identificationKey))))
                .map(i => ({ value: i.system.identificationKey, label: i.name }));
        case "item":
            return items.filter(i => tokens.every(t => {
                if (t === "prepared") return i.system?.isPrepared === true || readFlag(i.system, "noPrepareRequired");
                if (t === "!prepared") return i.system?.isPrepared !== true && !readFlag(i.system, "noPrepareRequired");
                if (t === "!consumption") return i.system?.isConsumption !== true;
                // 携帯している(グラスBEE「携帯しているドラッグ」)
                if (t === "carried") return i.system?.isCarrying === true;
                // 購入目標値がその値以下(〈宴の味〉「購入目標値が［レベル×7］以下」＝buyMax.level*7)。購入できないものは選べない
                if (t.startsWith("buyMax.")) {
                    const buy = i.system?.buy;
                    return buy?.mode === "value" && Number(buy.value) <= buyLimit(t.slice("buyMax.".length), item);
                }
                // ダメージ種別(刃研石＝ダメージ種別がSの白兵武器)
                if (t.startsWith("damageType.")) return t.slice("damageType.".length).split("|").includes(i.system?.attack?.damageType);
                return outfitMatchesFilterText(i, t);
            }) && outfitMatchesFilterText(i, ""))
                .map(i => ({ value: i.id, label: i.name }));
        case "option":
            return (def.options ?? []).map(o => ({ value: String(o.value), label: String(o.label ?? o.value) }));
        default:
            return [];
    }
}
