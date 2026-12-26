/**
 * @fileoverview 「1回だけ行う処理」(技能・アウトフィットの system.processes)の決まり。
 *
 * 使ったその場で終わる処理を、持続する効果(ActiveEffect)と分けて持つ。残るのは行った結果(［故障］の印・
 * 【AR】の残り・受けたダメージ)だけで、処理そのものはどこにも残らないため、解除や期限切れの相手にならない。
 * 本体は技能・アウトフィットにあり、用途の「適用される効果」に入れたものをカードのボタンから行う。
 * 直前の判定のカードのスートを変える処理は宣言したとき(flow/suit-replay.mjs)、そのダメージだけを増減する処理は
 * ダメージのカード(flow/damage-skill-use.mjs)で行う。
 *
 * ここは DOM・game に触れない部分(名前・画面に出す項目・用途からの参照・書き換えの内容)だけを決める。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { grantConditionsMet, isOutfitItem, isOutfitServiceImmune } from "../data/item/helpers.mjs";
import { usesLimitsOf } from "../data/item/uses.mjs";
import { readChoiceDefs, skillMatchesFilter } from "./item-choices.mjs";
import { OUTFIT_STATUS_GRANTS } from "./outfit-status-grant.mjs";
import { nextBountyValue } from "./bounty-grant.mjs";

/** 処理の種類。 */
export const ONCE_PROCESS_KINDS = Object.freeze({
    outfitStatus: "アウトフィットを［故障］［破壊］にする",
    resource:     "【AR】・報酬点を増減する",
    damage:       "ダメージを与える",
    uses:         "技能の使用回数を1回分回復する",
    suit:         "直前の判定のカードのスートを変える",
    damageModify: "そのダメージだけを増減する",
    appearanceTarget: "今のシーンの登場目標値を増減する",
});

/** 画面のプルダウンの選択肢(項目ごと)。 */
export const ONCE_PROCESS_OPTIONS = Object.freeze({
    kind:     ONCE_PROCESS_KINDS,
    target:   Object.freeze({ target: "対象", self: "自分" }),
    status:   Object.freeze({ malfunction: "［故障］", destroy: "［破壊］" }),
    outfits:  Object.freeze({ "": "使うときに一覧から選ぶ", item: "このアウトフィット", weapon: "使った武器", choice: "選択項目で選んだアウトフィット" }),
    resource: Object.freeze({ ar: "【AR】", bounty: "報酬点" }),
    category: Object.freeze({ physical: "肉体", mental: "精神", social: "社会" }),
});

/** 種類ごとに要る項目(名前と種類は常に持つ)。 */
const PROCESS_FIELDS = Object.freeze({
    outfitStatus: Object.freeze(["target", "status", "outfits", "condition"]),
    resource:     Object.freeze(["target", "resource", "formula", "condition"]),
    damage:       Object.freeze(["target", "category", "formula", "draws", "irreducible", "condition"]),
    uses:         Object.freeze(["target", "skills", "condition"]),
    suit:         Object.freeze([]),
    damageModify: Object.freeze(["categories", "formula", "condition"]),
    appearanceTarget: Object.freeze(["formula"]),
});

/**
 * その処理で画面に出す項目。どのアウトフィットかは、自分のアウトフィットのときだけ決めておける。
 * @param {object} process
 * @returns {string[]}
 */
export const processFields = process =>
    (PROCESS_FIELDS[process?.kind] ?? []).filter(key => key !== "outfits" || process.target === "self");

/**
 * その種類に無い項目を落とす(種類を変えたときに、見えない設定を残さない)。
 * @param {object} process
 * @returns {object}
 */
export const reduceProcess = process => Object.fromEntries(["_id", "name", "kind", ...processFields(process)]
    .filter(key => process[key] !== undefined).map(key => [key, process[key]]));

/** 処理を受ける人をカードで選ばない処理か(自分への処理と、シーンへの処理)。 */
export const processNeedsNoTarget = process => process?.target === "self" || process?.kind === "appearanceTarget";

/** 式の表示。数字はそのまま(符号つきなら ＋/−)、式は［ ］で囲む。 */
function amountText(formula, { signed = false } = {}) {
    const raw = String(formula ?? "").trim();
    const n = Number(raw);
    if (raw === "" || !Number.isFinite(n)) return `［${raw}］`;
    return signed ? `${n < 0 ? "−" : "＋"}${Math.abs(n)}` : String(n);
}

/**
 * 処理の表示名。名前を付けていればそれ、無ければ設定から作る。
 * @param {object} process
 * @returns {string}
 */
export function processLabel(process) {
    if (process?.name) return process.name;
    const self = process?.target === "self";
    const O = ONCE_PROCESS_OPTIONS;
    switch (process?.kind) {
        case "outfitStatus": {
            const what = !self ? "対象のアウトフィット"
                : { item: "このアウトフィット", weapon: "使った武器", choice: "選んだアウトフィット" }[process.outfits] ?? "自分のアウトフィット";
            return `${what}を${O.status[process.status] ?? ""}にする`;
        }
        case "resource": {
            const text = amountText(process.formula, { signed: true });
            return `${self ? "自分" : "対象"}の${O.resource[process.resource] ?? ""}を${text}${text.startsWith("［") ? "増減" : ""}する`;
        }
        case "damage": {
            const draws = Number(process.draws) || 0;
            const formula = String(process.formula ?? "").trim();
            const amount = draws ? `［山札${draws}枚${formula ? `＋${formula}` : ""}］` : amountText(formula);
            return `${self ? "自分" : "対象"}に${amount}点の${O.category[process.category] ?? ""}ダメージを与える`;
        }
        case "uses": return `${self ? "自分" : "対象"}の技能ひとつの使用回数を1回分回復する`;
        case "damageModify": {
            const on = Object.keys(O.category).filter(c => process.categories?.[c] === true);
            const text = amountText(process.formula, { signed: true });
            return `このダメージを${text}${text.startsWith("［") ? "増減" : ""}する`
                + (on.length < Object.keys(O.category).length ? `（${on.map(c => O.category[c]).join("・")}）` : "");
        }
        case "appearanceTarget": {
            const text = amountText(process.formula, { signed: true });
            return `今のシーンの登場目標値を${text}${text.startsWith("［") ? "増減" : ""}する`;
        }
        default: return ONCE_PROCESS_KINDS[process?.kind] ?? "";
    }
}

/**
 * アイテムの処理を ID で引く。
 * @param {?object} host 技能・アウトフィット
 * @param {string} id
 * @returns {?object}
 */
export function findProcess(host, id) {
    return (host?.system?.processes ?? []).find(p => p?._id === id) ?? null;
}

/**
 * 用途の「適用される効果」に入っている処理。行の ID は効果(ActiveEffect)と処理のどちらかを指す。
 * @param {?object} actor 組み合わせた技能・使用武器の持ち主
 * @param {object} parentItem 用途の親
 * @param {object} usage
 * @returns {Array<{host:object, process:object, timing:"hit"|"damage"}>}
 */
export function usageProcesses(actor, parentItem, usage) {
    const out = [];
    for (const [list, timing] of [["effects", "hit"], ["damageEffects", "damage"]]) {
        for (const ref of (usage?.[list] ?? [])) {
            const host = !ref?.itemId || ref.itemId === parentItem?.id ? parentItem : actor?.items?.get(ref.itemId);
            const process = findProcess(host, ref?.effectId);
            if (process) out.push({ host, process, timing });
        }
    }
    return out;
}

/**
 * 処理の条件(効果の「付ける条件」と同じ書き方)に、この攻撃が合うか。
 * @param {object} process
 * @param {object} context 攻撃の記録から読む文脈(attackRecordContext と、攻撃した人)
 * @returns {boolean}
 */
export const processConditionMet = (process, context) =>
    grantConditionsMet({ flags: { [SYSTEM_ID]: { grantConditions: process?.condition ?? "" } } }, context);

/**
 * ［故障］［破壊］にするアウトフィット。決まっていれば ids、決まらなければ一覧(choices)から選ばせる。
 * 故障・破壊しないもの(サービス)は出さない。相手のどれを選んでよいかは、その場の判断に任せる。
 * @param {object} process
 * @param {{items: Iterable<object>, host?: ?object, weaponIds?: string[]}} context items=付ける先のアイテム、
 *   host=処理を持つ技能・アウトフィット、weaponIds=攻撃に使った武器
 * @returns {{ids: string[], choices: ?Array<{id:string, name:string}>}}
 */
export function processOutfits(process, { items, host = null, weaponIds = [] }) {
    const all = [...(items ?? [])].filter(i => isOutfitItem(i) && !isOutfitServiceImmune(i.system));
    const wanted = process.target !== "self" ? []
        : process.outfits === "item" ? [host?.id]
            : process.outfits === "weapon" ? weaponIds
                : process.outfits === "choice" ? readChoiceDefs(host).flatMap(d => d.value) : [];
    const found = all.filter(i => wanted.includes(i.id));
    // 使った武器が2つ以上あるときは、どれかを選ぶ
    if (found.length && !(process.outfits === "weapon" && found.length > 1)) return { ids: found.map(i => i.id), choices: null };
    return { ids: [], choices: (found.length ? found : all).map(i => ({ id: i.id, name: i.name })) };
}

/**
 * 【AR】・報酬点の書き換え。【AR】は0未満にならず、カット進行中でなければ無い。報酬点は持っている分までしか減らない。
 * @param {object} system 付ける先のキャラクターの system
 * @param {"ar"|"bounty"} resource
 * @param {number} amount
 * @returns {?object} Actor.update の形。書き換えられなければ null
 */
export function resourceUpdate(system, resource, amount) {
    const delta = Math.trunc(Number(amount) || 0);
    if (resource === "bounty") {
        return { "system.bounty": nextBountyValue({ bountyBase: system?.bountyBase, bounty: system?.bounty, amount: delta }) };
    }
    if (system?.actionRank?.inCombat !== true) return null;
    return { "system.actionRank.value": Math.max(0, (Number(system.actionRank.value) || 0) + delta) };
}

/**
 * 使用回数を回復できる技能。使っていないものは回復しない。
 * @param {object} process skills=技能の絞り込み(選択項目の絞り込みと同じ書き方)
 * @param {Iterable<object>} items 付ける先のアイテム
 * @returns {object[]}
 */
export const recoverableSkills = (process, items) => [...(items ?? [])]
    .filter(i => usesLimitsOf(i?.system).some(limit => limit.spent > 0) && skillMatchesFilter(i, process?.skills));

/** ［故障］［破壊］の表示名(［ ］つき)。 */
export const outfitStatusLabel = status => OUTFIT_STATUS_GRANTS[status]?.label ?? "";

/**
 * そのダメージだけを増減する処理を、ダメージのカードに積む行(用途のダメージ修正と同じ形)にする。
 * @param {Array<{host:object, process:object}>} entries
 * @returns {Array<{label:string, source:string, formula:string, categories:object}>}
 */
export function processDamageRows(entries) {
    return (entries ?? []).filter(e => e.process.kind === "damageModify").map(({ host, process }) => ({
        label: host.name, source: host.system?.identificationKey ?? "", formula: process.formula, categories: { ...process.categories },
    }));
}
