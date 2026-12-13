/**
 * 用途・技能の「【AR】・【CSカレント】の増減」の行の欄と選択肢(2026-12-13 計画 タスク11)。
 * データの定義から読むため、ほかのモジュールを読み込まない。処理は rules/resource-changes.mjs。
 */

export const RESOURCE_CHANGE_RESOURCES = Object.freeze({ actionRank: "【AR】", combatSpeed: "【CSカレント】" });
export const RESOURCE_CHANGE_RECIPIENTS = Object.freeze({ target: "対象", self: "自分" });
export const RESOURCE_CHANGE_MODES = Object.freeze({ add: "増減する", set: "その値にする" });
export const RESOURCE_CHANGE_WHEN = Object.freeze({ hit: "命中したとき", damage: "1点以上のダメージを与えたとき" });

/** 新しい行の初期値。 */
export function newResourceChangeRow() {
    return { resource: "actionRank", recipient: "target", mode: "add", amount: "", when: "hit" };
}

/**
 * 行の欄(用途・技能で共通)。
 * @param {object} fields foundry.data.fields
 */
export function resourceChangeRowsField(fields) {
    return new fields.ArrayField(new fields.SchemaField({
        resource: new fields.StringField({ initial: "actionRank", choices: Object.keys(RESOURCE_CHANGE_RESOURCES) }),
        recipient: new fields.StringField({ initial: "target", choices: Object.keys(RESOURCE_CHANGE_RECIPIENTS) }),
        mode: new fields.StringField({ initial: "add", choices: Object.keys(RESOURCE_CHANGE_MODES) }),
        amount: new fields.StringField({ initial: "" }),
        when: new fields.StringField({ initial: "hit", choices: Object.keys(RESOURCE_CHANGE_WHEN) }),
    }));
}

