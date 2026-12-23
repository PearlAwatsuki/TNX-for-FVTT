/**
 * @fileoverview アイテムの選択の欄(rules/item-choices.mjs)を、Foundry の上で選ぶ・保存する。
 *
 * - 取得したとき: 「取得時に選ぶ」「プレアクトに選ぶ」欄でまだ選んでいないものを、ダイアログで尋ねる。
 * - 使うとき: 「使うときに選ぶ」欄を、用途を使う前にダイアログで尋ねる(前に選んだものが既定)。
 * - アイテムのシート: 「説明」タブの先頭に欄を出し、いつでも選び直せる(プレアクトに選ぶ欄)。
 * 選んだら、アイテムのフラグ choices の値と、ひな形を持つ効果の行(changes)をまとめて書き換える。
 */
import { SYSTEM_ID } from "../constants.mjs";
import {
    readChoiceDefs, choiceOptions, choiceCount, choiceEffectUpdates, choiceSystemUpdates, pendingChoices, CHOICE_TIMINGS,
    itemsBrokenAfterCheck, itemsConsumedOnUse,
} from "../rules/item-choices.mjs";
import { formDialog } from "../ui/tnx-dialog.mjs";

const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * 選んだ値を保存し、ひな形を持つ効果の行を書き換える。
 * @param {Item} item
 * @param {Object<string, string[]>} values 欄ごとの選んだ値(渡した欄だけ変える)
 */
export async function setItemChoices(item, values) {
    const defs = item.flags?.[SYSTEM_ID]?.choices ?? [];
    const next = defs.map(d => (Object.hasOwn(values, d.key)
        ? { ...d, value: [].concat(values[d.key] ?? []).map(String).filter(Boolean) } : d));
    const vals = Object.fromEntries(next.map(d => [d.key, [].concat(d.value ?? []).map(String).filter(Boolean)]));
    // 選んだ値で書き換えるアイテム自身の欄(部位)も同じ更新で書く
    const probe = { flags: { ...item.flags, [SYSTEM_ID]: { ...(item.flags?.[SYSTEM_ID] ?? {}), choices: next } }, system: item.system };
    await item.update({ [`flags.${SYSTEM_ID}.choices`]: next, ...choiceSystemUpdates(probe, vals) });
    const updates = choiceEffectUpdates(item, vals).map(u => {
        const e = item.effects.get(u._id);
        const path = Array.isArray(e?._source?.system?.changes) ? "system.changes" : "changes";
        const flags = u.flags ? Object.fromEntries(Object.entries(u.flags).map(([k, v]) => [`flags.${SYSTEM_ID}.${k}`, v])) : {};
        return { _id: u._id, [path]: u.changes, ...flags, ...(u.statuses ? { statuses: u.statuses } : {}) };
    });
    if (updates.length) await item.updateEmbeddedDocuments("ActiveEffect", updates);
}

/**
 * 判定のあとで、判定に使った技能の「判定のあとで［故障］にする」欄で選んだアウトフィットを［故障］にする
 * (全弾集中「選択した武器は判定後、［故障］する」)。
 * @param {Actor} actor
 * @param {string[]} skillIds 判定に使った技能
 */
export async function breakChosenItemsAfterCheck(actor, skillIds) {
    const ids = itemsBrokenAfterCheck((skillIds ?? []).map(id => actor?.items?.get(id)));
    for (const id of ids) {
        const it = actor.items.get(id);
        if (!it || it.system?.isMalfunction === true) continue;
        await it.update({ "system.isMalfunction": true });
        ui.notifications?.info(`「${it.name}」が［故障］しました。`);
    }
}

/**
 * 使った技能・アイテムの「使うときに消費する」欄で選んだアウトフィットを、1つずつ消費する(個数を1減らす。
 * グラスBEE「使用時に携帯しているドラッグひとつを選択し、消費する」)。残っていなければ警告を出す。
 * @param {Actor} actor
 * @param {string[]} itemIds 使った技能・武器
 */
export async function consumeChosenItemsOnUse(actor, itemIds) {
    const users = [...new Set(itemIds ?? [])].map(id => actor?.items?.get(id)).filter(Boolean);
    for (const id of itemsConsumedOnUse(users)) {
        const it = actor.items.get(id);
        if (!it) continue;
        const left = Number(it.system?.quantity?.value) || 0;
        if (left <= 0) {
            ui.notifications?.warn(`「${it.name}」が残っていません（個数 0）。`);
            continue;
        }
        await it.update({ "system.quantity.value": left - 1 });
        const by = users.filter(u => readChoiceDefs(u).some(d => d.consumesOnUse && d.value.includes(id))).map(u => u.name).join("・");
        ui.notifications?.info(`「${it.name}」をひとつ消費しました（${by}。残り ${left - 1}）。`);
    }
}

/** 欄ひとつの入力の HTML(選ぶ数が1ならプルダウン、2以上ならチェック) */
function fieldHtml(def, item, actor) {
    const opts = choiceOptions(def, actor, item);
    const count = choiceCount(def, item);
    const cur = new Set(def.value);
    const head = `${esc(def.label || "選択項目")}<span class="tnx-choice-timing">（${esc(CHOICE_TIMINGS[def.timing] ?? "")}${count > 1 ? `・${count}つまで` : ""}${def.breaksAfterCheck ? "・判定のあとで［故障］する" : ""}${def.consumesOnUse ? "・使うときにひとつ消費する" : ""}）</span>`;
    if (!opts.length) return `<div class="form-group tnx-choice"><label>${head}</label><span class="hint">選択できるアイテム・技能を持っていません</span></div>`;
    if (count <= 1) {
        const options = [`<option value="">（選んでいない）</option>`,
            ...opts.map(o => `<option value="${esc(o.value)}" ${cur.has(o.value) ? "selected" : ""}>${esc(o.label)}</option>`)].join("");
        return `<div class="form-group tnx-choice"><label>${head}</label><select name="choice-${esc(def.key)}" data-choice-key="${esc(def.key)}">${options}</select></div>`;
    }
    const boxes = opts.map(o => `<label class="checkbox"><input type="checkbox" name="choice-${esc(def.key)}" data-choice-key="${esc(def.key)}" value="${esc(o.value)}" ${cur.has(o.value) ? "checked" : ""}> ${esc(o.label)}</label>`).join("");
    return `<div class="form-group tnx-choice" data-choice-max="${count}"><label>${head}</label><div class="form-fields tnx-choice-boxes">${boxes}</div></div>`;
}

/** フォームの中の、欄ごとの選んだ値 */
function readForm(root, defs, item) {
    const out = {};
    for (const d of defs) {
        const els = [...root.querySelectorAll(`[data-choice-key="${CSS.escape(d.key)}"]`)];
        const vals = els.filter(e => (e.type === "checkbox" ? e.checked : true)).map(e => e.value).filter(Boolean);
        out[d.key] = vals.slice(0, choiceCount(d, item));
    }
    return out;
}

/**
 * 欄をダイアログで尋ねる。
 * @param {Item} item
 * @param {Array<object>} defs 尋ねる欄
 * @param {{title?:string}} [opts]
 * @returns {Promise<?Object<string,string[]>>} やめたら null
 */
export async function promptItemChoices(item, defs, { title } = {}) {
    if (!defs.length) return {};
    const actor = item.actor;
    const content = `<p>「${esc(item.name)}」の選択項目を決めてください。</p>${defs.map(d => fieldHtml(d, item, actor)).join("")}`;
    return await formDialog({ title: title ?? `${item.name}：選択項目`, content, classes: ["tnx-item-choice-dialog"],
        read: (root) => readForm(root, defs, item) });
}

/**
 * 用途を使う前に「使うときに選ぶ」欄を尋ねて保存する。欄が無ければそのまま進む。
 * @param {Item} item
 * @returns {Promise<boolean>} 進めてよければ true(やめたら false)
 */
export async function ensureUseChoices(item) {
    const defs = readChoiceDefs(item).filter(d => d.timing === "use");
    if (!defs.length) return true;
    const values = await promptItemChoices(item, defs);
    if (!values) return false;
    if (defs.some(d => !d.optional && !values[d.key]?.length)) {
        ui.notifications?.warn(`「${item.name}」の選択項目を決めていないため、使うのをやめました。`);
        return false;
    }
    await setItemChoices(item, values);
    return true;
}

/**
 * アイテムのシートの「説明」タブの先頭に、選択の欄を出す。選ぶとすぐ保存する。
 * @param {ItemSheet} sheet
 */
export function renderItemChoicesPanel(sheet) {
    const item = sheet.document;
    const defs = readChoiceDefs(item);
    const root = sheet.element;
    root.querySelector(".tnx-item-choices")?.remove();
    if (!defs.length) return;
    const tab = root.querySelector(".tab[data-tab='description']") ?? root.querySelector(".sheet-body");
    if (!tab) return;
    const box = document.createElement("fieldset");
    box.className = "tnx-item-choices";
    box.innerHTML = `<legend>選択項目</legend>${defs.map(d => fieldHtml(d, item, item.actor)).join("")}`
        + (item.actor ? "" : `<p class="hint">キャラクターが持っているときに選べます。</p>`);
    tab.prepend(box);
    if (!sheet.isEditable || !item.actor) {
        box.querySelectorAll("select, input").forEach(e => { e.disabled = true; });
        return;
    }
    box.addEventListener("change", (ev) => {
        const key = ev.target?.dataset?.choiceKey;
        const def = defs.find(d => d.key === key);
        if (!def) return;
        const values = readForm(box, [def], item);
        void setItemChoices(item, values).catch(err => {
            console.error("TNX | 選択した内容を保存できませんでした", err);
            ui.notifications?.error("選択した内容を保存できませんでした。");
        });
    });
}

/** 取得したときに、まだ選んでいない「取得時に選ぶ」「プレアクトに選ぶ」欄を尋ねる */
export function registerItemChoiceHooks() {
    Hooks.on("createItem", (item, _options, userId) => {
        if (userId !== game.user.id || !item.actor) return;
        const defs = pendingChoices(item, ["acquire", "preact"]);
        if (!defs.length) return;
        void (async () => {
            const values = await promptItemChoices(item, defs, { title: `${item.name}：取得したときの選択項目` });
            if (values) await setItemChoices(item, values);
        })().catch(err => console.error("TNX | 取得したときの選択項目を尋ねられませんでした", err));
    });
}
