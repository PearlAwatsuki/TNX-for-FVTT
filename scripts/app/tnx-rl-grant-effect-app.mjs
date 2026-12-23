/**
 * @fileoverview RL 任意効果付与のダイアログ。
 *
 * 付与元は「所持アイテムの効果」「アクトのプリセット」「その場で新規作成」から選ぶ。
 * 選択値は effectSourceKey で 1 つの文字列へ畳み、resolveEffectSource が付与コピーへ戻す。
 *
 * RL 任意付与の一部。判定を経由せず、RL がギミックや
 * ペナルティとして対象へ与える。対象はダイアログ内の共通の対象選択リスト(target-picker)で
 * 選ぶ——判定要求・報酬点の配布とも同じ形式。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { bindTargetPicker } from "../ui/target-picker.mjs";
import { buildConditionGrantData, rlConditionChoices } from "../rules/rl-grant.mjs";
import { buildGrantedEffectData, buildGrantedEffectDataFrom, grantUsageEffect } from "../flow/usage-effects.mjs";
import { listEffectGrantPresets, presetLabel, effectPresetIsEmpty } from "../session/request-presets.mjs";
import { buildEffectSourceGroups, parseEffectSourceKey, describeEffectData } from "../rules/effect-source.mjs";
import { conditionStatusLabels } from "../rules/conditions.mjs";
import { promptEffectData } from "../core/effect-authoring.mjs";
import { itemDisplayName } from "../core/identification.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * 効果の定義として選べる効果か。
 * 付与コピー(`grantedFrom`)・転送コピー(`transferredFrom`)は既に誰かに乗っている**実体**で
 * あって定義ではないため、付与元には出さない。
 */
function isSelectableEffect(eff) {
    const f = eff.flags?.[SYSTEM_ID] ?? {};
    return !f.grantedFrom && !f.transferredFrom;
}

/** アイテム → 付与元の1件(効果を持たなければ null)。 */
function itemEffectSource(item) {
    const effects = [...item.effects].filter(isSelectableEffect)
        .map(e => ({ id: e.id, name: e.name }));
    return effects.length ? { uuid: item.uuid, name: itemDisplayName(item), effects } : null;
}

/**
 * 効果の付与元プルダウンのグループを集める。
 * アクトのプリセット → アクターの所持アイテム → ワールドのアイテムの順。
 */
function collectEffectSourceGroups() {
    const presetGroups = listEffectGrantPresets().map(g => ({
        label:     g.label,
        journalId: g.journalId,
        presets:   g.presets.map((p, i) => ({
            id: p.id,
            // 名前未入力なら「効果n」より効果そのものの名前の方が選ぶ助けになる
            label: String(p.label ?? "").trim() || p.effect?.name || presetLabel(p, i, "効果"),
            empty: effectPresetIsEmpty(p),
        })),
    }));

    const actorGroups = game.actors.map(actor => ({
        label: actor.name,
        items: actor.items.map(itemEffectSource).filter(Boolean),
    }));

    const worldItems = game.items
        // 下書き置き場は付与元ではない(組み立て中の一時領域)
        .filter(i => i.getFlag(SYSTEM_ID, "effectScratch") !== true)
        .map(itemEffectSource).filter(Boolean);

    return buildEffectSourceGroups({ presetGroups, actorGroups, worldItems });
}

/**
 * 付与元の選択値 → 付与コピーのデータ。
 * @param {string} key `effectSourceKey` で畳んだ値
 * @param {?object} composed 「新規作成」でその場で組んだ効果
 */
async function resolveEffectSource(key, composed) {
    const parsed = parseEffectSourceKey(key);
    if (!parsed) return null;

    if (parsed.kind === "new") {
        return composed ? buildGrantedEffectDataFrom(composed) : null;
    }
    if (parsed.kind === "preset") {
        const presets = game.journal.get(parsed.a)?.getFlag(SYSTEM_ID, "effectGrants") ?? [];
        const preset  = presets.find(p => p.id === parsed.b);
        // プリセットは実体を持つ(供給元ドキュメントが無い＝由来 uuid も無い)
        return preset?.effect ? buildGrantedEffectDataFrom(preset.effect) : null;
    }
    const item = await fromUuid(parsed.a);
    const eff  = item?.effects?.get(parsed.b);
    return eff ? buildGrantedEffectData(eff) : null;
}

/**
 * RL 任意の状態・効果付与のダイアログ。
 *
 * 状態(BS・戦闘不能)は対象アクターへ直接 AE を作る(親＝アクター自身)。効果値の決定
 * (衰弱の数字・重圧の対象能力値)・カスケード・制御判定による無効化は、付与経路を問わない
 * 既存の createActiveEffect フックが担うため、ここでは値を埋めない。
 *
 * 効果は**切り離したコピー**として複製する(供給元の更新・削除に追随しない)。付与元は3通り:
 * アクトのプリセット・アイテムの効果・その場で組む。
 * その場で組む場合は標準の効果シートを開く(`effect-authoring.mjs`)——独自エディタは作らない。
 */
export class TnxRlGrantEffectApp extends HandlebarsApplicationMixin(ApplicationV2) {

    static DEFAULT_OPTIONS = {
        id: "tnx-rl-grant-effect",
        tag: "form",
        classes: ["tokyo-nova", "tnx-rl-request"],
        window: { title: "状態・効果の付与", resizable: false },
        position: { width: 440 },
        form: {
            handler: TnxRlGrantEffectApp._onSubmit,
            closeOnSubmit: true,
        },
        actions: {
            composeEffect: TnxRlGrantEffectApp._onComposeEffect,
        },
    };

    static PARTS = {
        form: { template: "systems/tokyo-nova-axleration/templates/app/rl-grant-effect.hbs" },
    };

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        return {
            ...context,
            conditionGroups: rlConditionChoices(),
            effectSourceGroups: collectEffectSourceGroups(),
        };
    }

    /** 「新規作成」で標準の効果シートを開き、組み上がった効果を控える。 */
    static async _onComposeEffect(_event, _target) {
        const composed = await promptEffectData(this._composed);
        if (!composed) return;
        this._composed = composed;
        this._renderComposedEffect();
    }

    /** 控えた効果を効果リストの行として反映する(未作成なら初期表示のまま)。 */
    _renderComposedEffect() {
        const el = this.element;
        const effect = this._composed;
        if (!effect) return;

        const name = el.querySelector(".new-effect-name");
        if (name) {
            name.textContent = effect.name;
            name.classList.remove("disabled");
        }
        const img = el.querySelector(".new-effect-image");
        if (img) img.src = effect.img || "icons/svg/aura.svg";

        const summary = el.querySelector(".new-effect-summary");
        if (summary) summary.textContent = describeEffectData(effect, conditionStatusLabels());

        // 作成済みなので操作は「編集」に変わる
        const edit = el.querySelector(".new-effect-edit");
        if (edit) {
            edit.title = "編集";
            const icon = edit.querySelector("i");
            if (icon) icon.className = "fas fa-edit";
        }
    }

    _onRender(context, options) {
        super._onRender(context, options);
        const el = this.element;
        this._picker = bindTargetPicker(el.querySelector(".tnx-target-picker"));

        const kindSelect = el.querySelector("[name=grantKind]");
        const syncSections = () => {
            const isCondition = (kindSelect?.value ?? "condition") === "condition";
            const cond = el.querySelector(".condition-section");
            const eff  = el.querySelector(".effect-section");
            if (cond) cond.hidden = !isCondition;
            if (eff)  eff.hidden  =  isCondition;
        };
        kindSelect?.addEventListener("change", syncSections);
        syncSections();

        // 「新規作成」を選んだときだけ、その場で組む欄を出す
        const sourceSelect = el.querySelector("[name=effectSource]");
        const syncSource = () => {
            el.querySelector(".new-effect-section")
                ?.toggleAttribute("hidden", sourceSelect?.value !== "new");
        };
        sourceSelect?.addEventListener("change", syncSource);
        syncSource();

        // 再描画をまたいでも、組んだ効果は出したままにする
        this._renderComposedEffect();
    }

    static async _onSubmit(event, form, _formData) {
        const targets = this._picker?.getTargets() ?? [];
        if (!targets.length) {
            ui.notifications.warn("対象を1体以上追加してください。");
            return false;
        }
        const grantKind = form.querySelector("[name=grantKind]")?.value ?? "condition";

        let data = null;
        if (grantKind === "condition") {
            const kind = form.querySelector("[name=conditionKind]")?.value ?? "";
            data = buildConditionGrantData(kind);
            if (!data) {
                ui.notifications.warn("付与できる状態を選択してください。");
                return false;
            }
        } else {
            const key = form.querySelector("[name=effectSource]")?.value ?? "";
            data = await resolveEffectSource(key, this._composed);
            if (!data) {
                ui.notifications.warn(key === "new"
                    ? "「組む」から効果を作成してください。"
                    : "付与する効果を選択してください。");
                return false;
            }
        }

        let granted = 0;
        for (const t of targets) {
            const actor = await fromUuid(t.uuid);
            if (!actor) continue;
            if (grantKind === "condition") {
                await actor.createEmbeddedDocuments("ActiveEffect", [foundry.utils.deepClone(data)]);
                granted++;
                continue;
            }
            // 効果は、カードの「効果を適用」と同じ付け方をする(アイテムの値を変える行はアイテムを選んで付け、
            // ［故障］［破壊］の行はアウトフィットのフラグを入れる)。使用者=効果の供給元アイテムの所持者・判定結果は無い
            const entry = { name: data.name, data, self: data.flags?.[SYSTEM_ID]?.grantTarget === "self" };
            if (await grantUsageEffect(actor, entry) === true) granted++;
        }
        if (granted) ui.notifications.info(`「${data.name}」を${granted}体に付与しました。`);
    }
}

/** シーンコントロールから開く(GM のみ)。対象はダイアログ内で選ぶ。 */
export function openRlGrantEffect() {
    new TnxRlGrantEffectApp().render(true);
}
