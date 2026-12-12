/**
 * @fileoverview ダイアログの置き場。
 *
 * **中止の表し方(2026-09-07 統一)**: DialogV2 はボタンのコールバックの戻り値が nullish のとき
 * **ボタンの action 文字列**で解決する(`callback() ?? action`)。したがって
 * `callback: () => null` と書くと、キャンセルが文字列 `"cancel"` として届く——truthy なので
 * `if (!result)` を素通りする。実際に 2026-08-14(参加者の記録が全件削除)と 2026-09-07(KI-056・
 * キャンセルでも使用回数を消費)の 2 度、実機で事故になっている。
 *
 * よってキャンセルは **`callback: () => false`** と書く(`false ?? action` は `false` のまま)。
 * 呼び出し側の契約は次のとおり:
 *   - `false` … キャンセルボタン
 *   - `null`  … × で閉じた(`close: () => null`)
 *   - それ以外 … 確定した値
 * 確定値が **0 や空文字になりうる**場合は falsy 判定では中止と区別できない。
 * `Number.isInteger(res)` のように**確定値の形**で判定すること。
 *
 * action 文字列そのものを戻り値の protocol にしている箇所(カット終了の "scene"/"cut" 等)は
 * 意図的な設計なのでこの限りではない。
 */

import { DISABLED_TRIGGER_CLASS } from "./ui-trigger-disable.mjs";

const { DialogV2 } = foundry.applications.api;

/** 同乗者が操縦者と一緒に退場するか確認する。閉じる場合は退場させない。 */
export class VehicleExitDialog {
    static async prompt({ passengerName, driverName }) {
        const esc = foundry.utils.escapeHTML;
        return await DialogV2.wait({
            window: { title: "同時に退場しますか？" }, classes: ["tokyo-nova", "dialog"],
            content: `<p>${esc(driverName)}の退場に伴い、ヴィークルがシーンから消えます。</p><p>${esc(passengerName)}も同時に退場しますか？</p>`,
            buttons: [
                { action: "exit", label: "同時に退場する", callback: () => true },
                { action: "stay", label: "降車してシーンに残る", callback: () => false },
            ], close: () => false,
        }) === true;
    }
}

/**
 * number-input-spinner の ± ボタン用の共通 DialogV2 アクション。
 * step 後に input イベントを発火する(ライブプレビュー等のリスナーへ変更を伝えるため)。
 */
export const spinnerDialogActions = {
    decrement: (_event, target) => {
        const input = target.closest(".number-input-spinner")?.querySelector("input[type='number']");
        input?.stepDown();
        input?.dispatchEvent(new Event("input", { bubbles: true }));
    },
    increment: (_event, target) => {
        const input = target.closest(".number-input-spinner")?.querySelector("input[type='number']");
        input?.stepUp();
        input?.dispatchEvent(new Event("input", { bubbles: true }));
    },
};

/**
 * 数値を入力させるための汎用ダイアログ。
 * allowOverride(2026-07-14): 「上書き」チェックボックスを表示し、戻り値を
 * `{ value, override }` にする(加減算か上書きかは呼び出し側が解釈する)。
 */
export class AmountInputDialog {
    static async prompt({title, label, initialValue = 1, min = 1, max = 99, okLabel = "ドロー", allowOverride = false, overrideLabel = "上書き（入力値をそのまま新しい値にする）"}) {
        const template = "systems/tokyo-nova-axleration/templates/dialog/amount-input-dialog.hbs";
        const content = await foundry.applications.handlebars.renderTemplate(template, { label, initialValue, min, max, allowOverride, overrideLabel });

        const result = await DialogV2.wait({
            window: { title },
            classes: ["tokyo-nova", "tnx-amount-dialog"],
            position: { width: 480 },
            content,
            actions: spinnerDialogActions,
            buttons: [
                {
                    action: "ok",
                    icon: "fas fa-check",
                    label: okLabel,
                    default: true,
                    callback: (_event, _button, dialog) => ({
                        value: parseInt(dialog.element.querySelector('input[name="amount"]')?.value),
                        override: dialog.element.querySelector('input[name="override"]')?.checked === true,
                    }),
                },
                {
                    action: "cancel",
                    icon: "fas fa-times",
                    label: "キャンセル",
                    callback: () => false,
                },
            ],
            close: () => null,
        });

        // 中止はキャンセル=false / × で閉じる=null。確定のときだけオブジェクトが返る
        if (!result) return null;
        if (isNaN(result.value) || result.value < min) {
            ui.notifications.warn(`入力値は${min}以上である必要があります。`);
            return null;
        }
        return allowOverride ? result : result.value;
    }
}

/**
 * 複数の選択肢から一つを選ばせるための汎用ダイアログ。
 */
export class TargetSelectionDialog {
    /**
     * @param {object} args
     * @param {Array<{value:string,label:string,selected?:boolean}>} [args.options] 選択肢(群なし)
     * @param {Array<{label:string, options:Array}>} [args.groups] 群に分けた選択肢(指定時は options より優先)
     */
    static async prompt({title, label, options, groups = null, selectLabel = "決定", width = 360}) {
        const template = "systems/tokyo-nova-axleration/templates/dialog/target-selection-dialog.hbs";
        const content = await foundry.applications.handlebars.renderTemplate(template, { label, options, groups });

        return DialogV2.wait({
            window: { title },
            classes: ["tokyo-nova", "tnx-dialog"],
            position: { width },
            content,
            buttons: [
                {
                    action: "select",
                    icon: "fas fa-check",
                    label: selectLabel,
                    default: true,
                    callback: (_event, _button, dialog) => {
                        const form = dialog.element.querySelector("form");
                        return new FormData(form).get("selection");
                    },
                },
                {
                    action: "cancel",
                    icon: "fas fa-times",
                    label: "キャンセル",
                    callback: () => false,
                },
            ],
            close: () => null,
        });
    }
}

/**
 * グリッド表示されたカードから複数を選択させるダイアログ。
 * card-selection-dialog.hbs は label ラップ構造のため JS イベントハンドラ不要。
 */
export class CardSelectionDialog {
    static async prompt({title, content, cards, passLabel = "渡す"}) {
        const template = "systems/tokyo-nova-axleration/templates/dialog/card-selection-dialog.hbs";
        const html = await foundry.applications.handlebars.renderTemplate(template, { content, cards });

        return DialogV2.wait({
            window: { title },
            classes: ["tokyo-nova"],
            content: html,
            buttons: [
                {
                    action: "pass",
                    icon: "fas fa-check",
                    label: passLabel,
                    default: true,
                    callback: (_event, _button, dialog) =>
                        Array.from(dialog.element.querySelectorAll('input[name="cardIds"]:checked')).map(cb => cb.value),
                },
                {
                    action: "cancel",
                    icon: "fas fa-times",
                    label: "キャンセル",
                    callback: () => false,
                },
            ],
            close: () => null,
        });
    }
}

/**
 * 切り札を配布する際に、対象ユーザーとカードを選択させるダイアログ。
 */
export class DealTrumpDialog {
    /**
     * @param {object} data
     * @param {User[]} data.users - 選択肢となるユーザーの配列。
     * @param {Card[]} data.cards - 選択肢となるカードの配列。
     * @returns {Promise<object|null>} ユーザーが「配布」を押した場合は {userId, cardId} を、キャンセルした場合は null を返す。
     */
    static async prompt({ users, cards }) {
        const template = "systems/tokyo-nova-axleration/templates/dialog/deal-trump-dialog.hbs";
        const cardOptions = cards.map(c => {
            const raw   = c.faces?.[0]?.name ?? c.name ?? "";
            const label = raw.replace(/<[^>]+>/g, '').match(/：(.+?)\s*\//)?.[1] ?? raw;
            return { id: c.id, label };
        });
        const html = await foundry.applications.handlebars.renderTemplate(template, { users, cards: cardOptions });

        return DialogV2.wait({
            window: { title: "配布先とカードを選択" },
            classes: ["tokyo-nova"],
            content: html,
            buttons: [
                {
                    action: "deal",
                    icon: "fas fa-check",
                    label: "配布",
                    default: true,
                    callback: (_event, _button, dialog) => {
                        const form = dialog.element.querySelector("form");
                        return new FormDataExtended(form).object;
                    },
                },
                {
                    action: "cancel",
                    icon: "fas fa-times",
                    label: "キャンセル",
                    callback: () => false,
                },
            ],
            close: () => null,
        });
    }
}

/**
 * 一覧から選ぶダイアログの行 HTML を組む(純粋・テスト対象)。
 *
 * 意匠は使用回数の消費ダイアログで確立した `tnx-uses-*` を共用する。従来この行の組み立てが
 * 修理・改造(対象/ドラッグ)・消費の各フローへコピーされており、`tnx-uses-dialog` という
 * 「使用回数」由来のクラス名まで一緒に運ばれていた(2026-09-07 一本化)。
 *
 * @param {Array<{value:string, label:string, sub?:string, disabled?:string,
 *                checked?:boolean, trailing?:string, trailingWarn?:boolean}>} options
 *   disabled=不可理由(あればグレーアウト＋tooltip＋選択不可)・trailing=右端の補助表示
 * @param {{multi?:boolean, name?:string}} [opts] multi=複数選択(チェックボックス)
 * @returns {string}
 */
export function buildSelectionRowsHtml(options, { multi = false, name = "sel" } = {}) {
    const esc = foundry.utils.escapeHTML;
    const list = options ?? [];
    // 単一選択で誰も指定が無ければ、選べる最初の 1 つを既定にする
    const autoIndex = (!multi && !list.some(o => o?.checked))
        ? list.findIndex(o => o && !o.disabled) : -1;
    return list.map((o, i) => {
        if (!o) return "";
        const off  = !!o.disabled;
        const on   = off ? false : (o.checked === true || i === autoIndex);
        const cls  = `tnx-uses-row${off ? ` ${DISABLED_TRIGGER_CLASS}` : ""}`;
        const tip  = off ? ` title="${esc(o.disabled)}"` : "";
        const sub  = o.sub ? `（${esc(o.sub)}）` : "";
        const tail = o.trailing
            ? `<span class="tnx-uses-count${o.trailingWarn ? " tnx-uses-out" : ""}">${esc(o.trailing)}</span>`
            : "";
        return `<div class="${cls}"${tip}><label>`
            + `<input type="${multi ? "checkbox" : "radio"}" name="${esc(name)}" value="${esc(o.value)}"`
            + `${on ? " checked" : ""}${off ? " disabled" : ""}>`
            + `<span>${esc(o.label)}${sub}</span></label>${tail}</div>`;
    }).join("");
}

/**
 * 一覧から選ぶ汎用ダイアログ(単一=ラジオ / 複数=チェックボックス)。
 *
 * TargetSelectionDialog は `<select>` を出すため、「名前＋分類を並べ、選べないものを理由つきで
 * グレーアウトする」形には合わなかった。合わないからと各フローでその場に DialogV2 を書いた結果、
 * 同じ形が 4 箇所へ複製されていた——**抽象が狭いなら広げる**、が本クラス(2026-09-07)。
 *
 * 中止の判定について: DialogV2 はボタンのコールバックの戻り値が無いとき **action 文字列**を
 * 返す(v13 の公式ドキュメントは「識別子または戻り値」とだけ書いており曖昧だが、実機では
 * キャンセルの `null` が文字列 "cancel" として届くことが観測されている)。加えて × で閉じた
 * ときは `close` の戻り値になる。どちらでも誤らないよう、**確定時だけ包んだオブジェクトを返し、
 * それ以外は全て中止**として扱う。
 *
 * @param {object} opts
 * @param {string} opts.title  ウィンドウタイトル
 * @param {Array} opts.options {@link buildSelectionRowsHtml} の選択肢
 * @param {string} [opts.note] 一覧の上に出す説明
 * @param {boolean} [opts.multi=false]
 * @param {number} [opts.min=0]  複数選択の下限(下回ると理由を出して選び直し)
 * @param {number} [opts.max=0]  複数選択の上限(超えると理由を出して選び直し。0=無制限)
 * @param {string} [opts.minMessage] / @param {string} [opts.maxMessage] 既定文言の差し替え
 * @param {string} [opts.confirmLabel="決定"] / @param {string} [opts.confirmIcon="fas fa-check"]
 * @param {number} [opts.width=420]
 * @param {string} [opts.extraHtml] 一覧の後ろに足す固定の行(選択できない注記など)
 * @returns {Promise<?string|?string[]>} 単一=値 / 複数=値の配列。中止は null
 */
export class ListSelectionDialog {
    static async prompt({
        title, options = [], note = "", multi = false, min = 0, max = 0,
        minMessage = "", maxMessage = "", confirmLabel = "決定",
        confirmIcon = "fas fa-check", width = 420, extraHtml = "",
    }) {
        const name = multi ? "listSelectionMulti" : "listSelectionOne";
        const rows = buildSelectionRowsHtml(options, { multi, name });
        const head = note ? `<p class="tnx-uses-note">${foundry.utils.escapeHTML(note)}</p>` : "";
        const content = `<div class="tnx-uses-consume">${head}${rows}${extraHtml}</div>`;

        // 下限/上限を満たすまで選び直させる
        for (;;) {
            const res = await DialogV2.wait({
                window:   { title },
                classes:  ["tokyo-nova", "tnx-dialog", "tnx-uses-dialog"],
                position: { width },
                content,
                buttons: [
                    { action: "ok", icon: confirmIcon, label: confirmLabel, default: true,
                      // 確定だけを包んで返す(中止の識別を戻り値の形で行うため)
                      callback: (_e, _b, dialog) => ({ picked: multi
                          ? [...dialog.element.querySelectorAll(`input[name="${name}"]:checked`)].map(el => el.value)
                          : (dialog.element.querySelector(`input[name="${name}"]:checked`)?.value ?? null) }) },
                    { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
                ],
                close: () => null,
            });
            if (!res || typeof res !== "object" || !("picked" in res)) return null;  // 中止
            const picked = res.picked;
            if (!multi) return picked ?? null;
            if (min > 0 && picked.length < min) {
                ui.notifications?.warn(minMessage || `${min} つ以上選んでください。`);
                continue;
            }
            if (max > 0 && picked.length > max) {
                ui.notifications?.warn(maxMessage || `選択できるのは最大 ${max} 個です。`);
                continue;
            }
            return picked;
        }
    }
}


/**
 * 選択肢ボタンの HTML(純粋・テスト対象)。ボタンは「印」(普通の大きさ)と「本文」(小さい文字・はみ出しは
 * 末尾を…で省略)からなり、ツールチップに全体を出す(2026-12-12 ユーザー指示=リアクションの組み合わせの一覧)。
 * @param {Array<{label?:string, options:Array<{value:string, prefix?:string, body:string, tooltip?:string}>}>} groups
 *   群(label が空なら見出しを出さない)
 * @returns {string}
 */
export function buildChoiceButtonsHtml(groups) {
    const esc = foundry.utils.escapeHTML;
    return (groups ?? []).filter(g => g?.options?.length).map(group => {
        const head = group.label ? `<div class="tnx-choice-group">${esc(group.label)}</div>` : "";
        const buttons = group.options.map(o => {
            const tip = o.tooltip ?? `${o.prefix ?? ""}${o.body ?? ""}`;
            return `<button type="button" class="tnx-choice-btn" data-value="${esc(o.value)}" data-tooltip="${esc(tip)}"`
                + ` aria-label="${esc(tip)}">`
                + (o.prefix ? `<span class="tnx-choice-btn__prefix">${esc(o.prefix)}</span>` : "")
                + `<span class="tnx-choice-btn__body">${esc(o.body ?? "")}</span></button>`;
        }).join("");
        return `${head}<div class="tnx-choice-list">${buttons}</div>`;
    }).join("");
}

/**
 * 選択肢をボタンで並べ、押したもので決まるダイアログ(2026-12-12 ユーザー指示=リアクションの組み合わせの一覧)。
 * `<select>` では選択肢の中の文字の大きさを変えられず、長い組み合わせが読めなかったため。
 * 中止(キャンセル・×)は null。
 * @param {object} opts
 * @param {string} opts.title
 * @param {Array} opts.groups {@link buildChoiceButtonsHtml} の群
 * @param {number} [opts.width=420]
 * @returns {Promise<?string>} 押したボタンの値
 */
export class ChoiceButtonDialog {
    static async prompt({ title, groups = [], width = 420 }) {
        let picked = null;
        const res = await DialogV2.wait({
            window:   { title },
            classes:  ["tokyo-nova", "tnx-dialog", "tnx-choice-dialog"],
            position: { width },
            content:  `<div class="tnx-choice-body">${buildChoiceButtonsHtml(groups)}</div>`,
            buttons:  [{ action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false }],
            render: (_event, dialog) => {
                for (const btn of dialog.element.querySelectorAll(".tnx-choice-btn")) {
                    btn.addEventListener("click", () => { picked = btn.dataset.value ?? null; dialog.close(); });
                }
            },
            // ボタンで決めたときも閉じる経路を通るので、決めた値はここで返す
            close: () => (picked === null ? null : { picked }),
        });
        return res && typeof res === "object" && "picked" in res ? res.picked : null;
    }
}

/**
 * 行ごとに選択肢を1つ選ぶダイアログ(2026-12-07・攻撃カードの対象ごとの勝敗の修正で作った)。
 * ListSelectionDialog は一覧全体で1つ(または複数)を選ぶ形で、行ごとに別の値を選ぶ形には合わない。
 * 中止の判定は ListSelectionDialog と同じく、確定時だけ包んだオブジェクトを返して識別する。
 * @param {object} opts
 * @param {string} opts.title
 * @param {Array<{key:string, label:string, options:Array<{value:string, label:string}>, value?:string}>} opts.rows
 * @param {number} [opts.width=380]
 * @returns {Promise<?Record<string, string>>} 行の key → 選んだ値。中止は null
 */
export class RowChoiceDialog {
    static async prompt({ title, rows = [], width = 380 }) {
        const esc = foundry.utils.escapeHTML;
        const content = rows.map(r => `<div class="form-group"><label>${esc(r.label)}</label><div class="form-fields">`
            + `<select name="${esc(r.key)}">${r.options.map(o =>
                `<option value="${esc(o.value)}"${o.value === (r.value ?? "") ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`
            + `</div></div>`).join("");
        const res = await DialogV2.wait({
            window: { title },
            classes: ["tokyo-nova", "tnx-dialog"],
            position: { width },
            content,
            buttons: [
                { action: "ok", icon: "fas fa-check", label: "決定", default: true,
                  callback: (_e, _b, dialog) => ({ picked: Object.fromEntries(rows.map(r =>
                      [r.key, dialog.element.querySelector(`[name="${CSS.escape(r.key)}"]`)?.value ?? ""])) }) },
                { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
            ],
            close: () => false,
        });
        return res && typeof res === "object" && "picked" in res ? res.picked : null;
    }
}

/** 行えないことを知らせる(閉じるだけ)。操作を止める場面で使う(2026-11-27 ユーザー指示: 止め方はダイアログ)。 */
export async function noticeDialog({ title, content }) {
    await DialogV2.prompt({ window: { title }, content, ok: { label: "閉じる" }, rejectClose: false });
}

/**
 * 単純な確認。×・キャンセルを必ずfalseに揃える。yes / no でボタンの文言、width で幅を指定できる(省略時は既定)。
 */
export async function confirmDialog({ title, content, yes = null, no = null, width = null }) {
    return await DialogV2.confirm({
        window: { title }, content, rejectClose: false,
        ...(width ? { position: { width } } : {}),
        ...(yes ? { yes: { label: yes } } : {}),
        ...(no ? { no: { label: no } } : {}),
    }) === true;
}

/** Review each saved value; no provenance is inferred from source keys or formulas. */
export class UsageSettingsMigrationDialog {
    static async prompt(usage, fields) {
        const labels = { checkBonusSelf: "用途自身の判定修正", checkBonusSelfStackable: "判定修正の重複可",
            checkBonuses: "判定修正行", damageBonusSelf: "用途自身のダメージ修正",
            damageBonusSelfStackable: "ダメージ修正の重複可", damageBonusSelfCondition: "自身のダメージ修正の対象条件",
            guardBonusSelf: "用途自身の受け値修正", guardBonusSelfStackable: "受け値修正の重複可", guardBonuses: "受け値修正行",
            damageBonuses: "ダメージ修正行", allowRecheck: "再判定の許可", allowSuitChange: "スート変更の許可",
            canStun: "スタンの許可", grantsInterrupt: "割り込みの許可", requiresVehicle: "ヴィークル準備条件",
            interruptConsumesAr: "割り込みのAR消費", damageType: "選択したダメージ種別", damageTypeOptions: "旧ダメージ種別候補" };
        const esc = value => foundry.utils.escapeHTML(String(value ?? "未設定"));
        const display = value => {
            if (value === undefined || value === null) return "未設定";
            if (typeof value === "boolean") return value ? "あり" : "なし";
            if (Array.isArray(value)) return value.join("、") || "なし";
            if (typeof value === "object") {
                if ("formula" in value) return `式: ${value.formula} ／ 供給元: ${value.source || "用途"} ／ 重複: ${value.stackable ? "可" : "不可"}`
                    + (value.targetCondition ? ` ／ 対象条件: ${display(value.targetCondition)}` : "");
                const kind = { none: "条件なし", wet: "ウェット", style: "スタイル", works: "ワークス" }[value.kind];
                return value.kind === "none" ? kind : `${kind ?? "未指定"}${value.key ? `: ${value.key}` : ""} ${value.mode === "only" ? "のみ有効" : "には無効"}`;
            }
            return String(value) || "空欄";
        };
        const entries = fields.flatMap(key => ["checkBonuses", "damageBonuses", "guardBonuses"].includes(key)
            ? (usage[key] ?? []).map((value, index) => ({ key, index, value })) : [{ key, value: usage[key] }]);
        const content = `<p>各保存値の扱いを選択してください。同じ式・供給元でも自動生成とは判定しません。</p>
            <p>「技能から導出」を選ぶと保存値を用途固有の設定から外します。現在の参加技能から改めて導出されます。「保持」を選ぶと、その値と現在の技能由来の値が両方適用されます。元の用途全体を復元用に保存します。</p>`
            + entries.map(({ key, index, value }, i) => `<div><label>${esc(labels[key])}${index === undefined ? "" : ` ${index + 1}`}</label>
                <pre>${esc(display(value))}</pre><select name="choice-${i}" required>
                <option value="">扱いを選択</option>
                <option value="keep">用途固有として保持</option>
                <option value="skill">技能から導出</option>
                </select></div>`).join("");
        return DialogV2.wait({ window: { title: "用途設定の個別移行" }, classes: ["tokyo-nova", "tnx-dialog"], content,
            buttons: [{ action: "migrate", label: "確認内容で移行", callback: (_event, _button, dialog) => {
                const decisions = Object.fromEntries(fields.map(key => [key, { action: "keep" }]));
                for (const key of ["checkBonuses", "damageBonuses", "guardBonuses"]) decisions[key] = { action: "replace", value: [] };
                for (const [i, entry] of entries.entries()) {
                    const choice = dialog.element.querySelector(`[name="choice-${i}"]`).value;
                    if (!["keep", "skill"].includes(choice)) { ui.notifications.warn("すべての設定の扱いを選択してください。"); return false; }
                    if (entry.index !== undefined) {
                        if (choice === "keep") decisions[entry.key].value.push(entry.value);
                    } else if (choice === "skill") {
                        const defaults = { checkBonusSelf: "", damageBonusSelf: "", guardBonusSelf: "", damageType: "", damageTypeOptions: [],
                            interruptConsumesAr: true, damageBonusSelfCondition: { kind: "none", mode: "exclude", key: "" } };
                        decisions[entry.key] = { action: "replace", value: defaults[entry.key] ?? false };
                    }
                }
                return decisions;
            } }, { action: "cancel", label: "中止", callback: () => false }], close: () => false });
    }
    static async confirmRestore() {
        return DialogV2.confirm({ window: { title: "移行前の用途を復元" },
            content: "<p>移行後の編集を含め、用途全体を移行直前の状態に戻します。復元しますか？</p>" });
    }
}
