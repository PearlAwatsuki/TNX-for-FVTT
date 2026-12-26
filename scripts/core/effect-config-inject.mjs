/**
 * @fileoverview ActiveEffect 設定シートへの TNX 項目の注入。
 *
 * 重複可・準備先・付与先といった本システム固有の設定を、コアの詳細タブへ足す。
 * 注入フィールドは name="flags.<システムID>.*" を与えて**ネイティブ項目と同じフォーム送信で
 * 保存**する(即時 setFlag はドキュメント更新→シート再描画で未保存のフォーム状態(transfer の
 * オン等)を巻き戻すため使わない)。
 */

import { SHIKI_KEYS } from "../rules/shiki-deepening.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { forcedDeletion } from "./forced-deletion.mjs";
import { getSessionState } from "../session/session-state.mjs";
import { TNX_DURATIONS, RECOVERY_NOTES } from "../rules/time-boundary.mjs";
import { CONDITION_KINDS, CONDITION_GROUP_LABELS, getConditionKinds } from "../rules/conditions.mjs";
import { parseEffectTargetKey, AE_FLAG_PARAMS, ITEM_SELF_SCOPES, isOneTimeChange, blockedSkillKeys } from "../data/item/helpers.mjs";
import { BRACKET_PARAMS, isSwitchableBracket } from "../rules/bracket-values.mjs";
import { getPartSlotPreset } from "../app/part-slot-preset-app.mjs";
import { enhanceComboboxes } from "../ui/combobox.mjs";
import { OUTFIT_CATEGORIES, OUTFIT_TYPES } from "../data/item/outfit-categories.mjs";
import { actorEffectKeySuggestions, toPublicEffectKey, toRuntimeEffectKey } from "../rules/ae-public-keys.mjs";
import { isEnchantment } from "../rules/ae-kind.mjs";
import { GRANT_REPLACEMENTS } from "../rules/grant-replacement.mjs";
import { ENCHANTMENT_ATTRIBUTES, enchantmentAttributeKey, parseEnchantmentAttribute } from "../rules/enchantment-attributes.mjs";
import { syncEnchantmentRowEditor } from "../ui/enchantment-rows.mjs";
import { orderSkills } from "../ui/skill-select.mjs";
import { itemDisplayName } from "./identification.mjs";
import { conditionSuggestions } from "../rules/ae-condition-suggestions.mjs";
import { SKILL_PACKS, STYLE_PACK } from "../dictionary/skill-dictionary.mjs";
import { OUTFIT_PACKS } from "../dictionary/outfit-dictionary.mjs";
import { CHECK_KINDS } from "../rules/check-kinds.mjs";

const SKILL_TYPES = ["generalSkill", "styleSkill"];
const MIRACLE_PACK = `${SYSTEM_ID}.miracles`;
/** 辞典から読んだ識別キーの一覧(キーの条件の候補に使う)。一度読めば使い回す */
let dictionaryConditionKeys = null;
let dictionaryConditionKeysLoading = null;

/** 辞典の技能・スタイル・アウトフィット・神業の識別キーを読む(index だけ。文書は開かない) */
function loadDictionaryConditionKeys() {
    if (dictionaryConditionKeys || dictionaryConditionKeysLoading) return;
    const read = async (packName) => {
        const pack = game.packs?.get(packName);
        if (!pack) return [];
        const index = await pack.getIndex({ fields: ["system.identificationKey"] });
        return [...index].map(e => ({ key: String(e.system?.identificationKey ?? "").trim(), name: e.name, type: e.type }))
            .filter(e => e.key);
    };
    dictionaryConditionKeysLoading = (async () => {
        const [skills, styles, outfits, miracles] = await Promise.all([
            Promise.all(Object.values(SKILL_PACKS).map(read)).then(lists => lists.flat()),
            read(STYLE_PACK),
            Promise.all(Object.values(OUTFIT_PACKS).map(read)).then(lists => lists.flat()),
            read(MIRACLE_PACK),
        ]);
        dictionaryConditionKeys = { skills, styles, outfits, miracles };
    })().catch(err => {
        console.warn("TNX | キーの条件の候補: 辞典の識別キーを読めませんでした", err);
        dictionaryConditionKeys = { skills: [], styles: [], outfits: [], miracles: [] };
    });
}

/**
 * キーの条件の候補に出す識別キー。効果を持つキャラクターの技能・アイテムを先に、辞典のものを後に並べる。
 * @param {?Actor} actor
 */
function conditionKeyCatalog(actor) {
    loadDictionaryConditionKeys();
    const dict = dictionaryConditionKeys ?? { skills: [], styles: [], outfits: [], miracles: [] };
    const own = [...(actor?.items ?? [])].map(i => ({ key: String(i.system?.identificationKey ?? "").trim(), name: i.name, type: i.type }))
        .filter(e => e.key);
    const shown = (e) => ({ key: e.key, name: SKILL_TYPES.includes(e.type) ? `〈${e.name}〉` : e.name });
    const unique = (list) => {
        const seen = new Set();
        return list.filter(e => !seen.has(e.key) && seen.add(e.key)).map(shown);
    };
    const ownSkills = own.filter(e => SKILL_TYPES.includes(e.type));
    return {
        skills: unique([...ownSkills, ...dict.skills]),
        styles: unique([...own.filter(e => e.type === "style"), ...dict.styles]),
        effectSources: unique([...own, ...dict.skills, ...dict.outfits, ...dict.miracles]),
        outfits: unique([...own.filter(e => !SKILL_TYPES.includes(e.type) && e.type !== "style"), ...dict.outfits]),
        // 部位(条件 part.<部位キー>)。部位のプリセットの並び
        parts: [...new Map(getPartSlotPreset().filter(r => r?.key).map(r => [r.key, { key: r.key, name: r.value }])).values()],
    };
}

/** AE 設定シートへの注入を登録する(init から呼ぶ)。 */
export function registerEffectConfigInjection() {
    Hooks.on("renderActiveEffectConfig", (app, element) => {
        const root = element instanceof HTMLElement ? element : element?.[0];
        if (!root) return;

        // 上書き系キーの値入力を選択式にする(ベタ打ちさせない):
        // - check.cardValue: 判定に使用したカードの数字の上書き(A〜K)
        // - *.attack.damageType: ダメージ種別の上書き(S/P/I/X)
        // - 特性フラグ: オン/オフ(true/false)
        // options は {value,label} 可(未指定は value=label)。
        const opt = (value, label) => ({ value, label: label ?? value });
        const flagKeyParam = (key) => {
            const p = parseEffectTargetKey(key);
            if (!p?.path) return null;
            const base = p.path.replace(/Total$/, "");
            return AE_FLAG_PARAMS.includes(base) ? base : (AE_FLAG_PARAMS.includes(p.path) ? p.path : null);
        };
        const VALUE_CHOICE_RULES = [
            { match: (k) => k === "check.cardValue",
              options: ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"].map(o => opt(o)) },
            { match: (k) => k.endsWith(".attack.damageType") || k === "system.baseAttack.damageType",
              options: ["S", "P", "I", "X"].map(o => opt(o)) },
            // 特性フラグのオン/オフと、括弧内の値への切り替え。値をオン/オフの選択に
            { match: (k) => !!flagKeyParam(k) || parseEffectTargetKey(k)?.scope === "bracket", options: [opt("true", "オン"), opt("false", "オフ")] },
        ];
        const syncChangeValueInputs = () => {
            for (const keyInput of root.querySelectorAll('[name^="changes."][name$=".key"], [name^="system.changes."][name$=".key"]')) {
                const valueName = keyInput.name.replace(/\.key$/, ".value");
                const valueEl = root.querySelector(`[name="${CSS.escape(valueName)}"]`);
                if (!valueEl) continue;
                const key = enchantmentAttributeKey(keyInput.value);
                if (valueEl.dataset.tnxRows && valueEl.dataset.tnxRows !== key) syncEnchantmentRowEditor(valueEl, key);
                const attribute = ENCHANTMENT_ATTRIBUTES[key];
                const rule = attribute?.choices
                    ? { options: Object.entries(attribute.choices).map(([value, label]) => opt(value, label)) }
                    : VALUE_CHOICE_RULES.find(r => r.match(toRuntimeEffectKey(key)));
                const modes = attribute?.modes ?? (rule ? ["override"] : null);
                const modeName = keyInput.name.replace(/\.key$/, keyInput.name.startsWith("system.") ? ".type" : ".mode");
                const modeEl = root.querySelector(`[name="${CSS.escape(modeName)}"]`);
                if (modeEl) {
                    for (const option of modeEl.options ?? []) option.disabled = false;
                    if (modes) {
                        const allowed = modes.map(mode => keyInput.name.startsWith("system.") ? mode : ({ add: "2", override: "5" })[mode]);
                        if (!allowed.includes(modeEl.value)) modeEl.value = allowed[0];
                        for (const option of modeEl.options ?? []) option.disabled = !allowed.includes(option.value);
                    }
                }
                if (rule) {
                    const sig = rule.options.map(o => o.value).join(",");
                    if (valueEl.tagName === "SELECT" && valueEl.dataset.tnxChoices === sig) continue;
                    const cur = valueEl.value;
                    const sel = document.createElement("select");
                    sel.name = valueEl.name;
                    sel.dataset.tnxChoices = sig;
                    // 既存の未解決値も残す。キーを入力しただけで値を黙って消さない。
                    if (!rule.options.some(o => o.value === cur)) sel.add(new Option(cur ? `未対応: ${cur}` : "──", cur));
                    for (const option of rule.options) sel.add(new Option(option.label, option.value));
                    sel.value = cur;
                    valueEl.replaceWith(sel);
                } else if (valueEl.tagName === "SELECT" && valueEl.dataset.tnxChoices) {
                    const inp = document.createElement("input");
                    inp.type = "text";
                    inp.name = valueEl.name;
                    inp.value = valueEl.value;
                    valueEl.replaceWith(inp);
                }
                // 部位行の追加(system.part.<部位キー> 等)の値は and/or[:消費数]。自由入力を保ったまま
                // datalist で補助する(消費数付き and:2 も打てるよう select にはしない)
                const parsed = parseEffectTargetKey((keyInput.value ?? "").trim());
                if (parsed?.scope === "partAdd" && !parsed.relation && valueEl.tagName === "INPUT") {
                    valueEl.setAttribute("list", "tnx-ae-part-relation");
                } else if (valueEl.tagName === "INPUT" && valueEl.getAttribute("list") === "tnx-ae-part-relation") {
                    valueEl.removeAttribute("list");
                }
                const owner = app.document?.parent;
                const actor = owner?.documentName === "Actor" ? owner : owner?.actor;
                syncEnchantmentRowEditor(root.querySelector(`[name="${CSS.escape(valueName)}"]`), key, {
                    actor, item: owner?.documentName === "Item" ? owner : null, partSlots: actor?.system?.partSlotsEffective ?? actor?.system?.partSlots ?? getPartSlotPreset(),
                });
            }
        };
        // キー入力の補助 datalist(変更キーの全キー一覧。正本は wiki Active_Effects §2 と parseEffectTargetKey)。
        // リスト形式の思想＝完全性。**有限の組合せは実キーで全列挙**
        // (分類×パラメータ・アイテム狙い×パラメータも含む)。**`<key>` プレースホルダは識別キーの指定のみ**に使う
        // (技能/スタイル/ワークス/アイテムの識別キー＝唯一の任意入力軸)。候補が多いのでコンボボックス側で
        // 表示上限＋「他N件」を出す(データは全件・絞り込みで到達)。
        if (!root.querySelector("#tnx-ae-key-suggestions")) {
            const partKeys = [...new Set(getPartSlotPreset().map(s => s?.key).filter(Boolean))];
            const abilities = ["reason", "passion", "life", "mundane"]; // 能力値4種(理性/感情/生命/外界)
            const condKinds = Object.keys(CONDITION_KINDS);             // ダメージタグ改変の元タグ候補(全数)
            const bsKinds = condKinds.filter(k => CONDITION_KINDS[k]?.group === "bs"); // 個別BSの無視ゲート
            // 分類キー(§2.4・全数): 大分類＋小分類＋疑似分類(generalSkill/styleSkill)
            const catKeys = [
                ...Object.keys(OUTFIT_CATEGORIES),
                ...Object.values(OUTFIT_CATEGORIES).flatMap(m => Object.keys(m.minors)),
                "generalSkill", "styleSkill", "outfit", // outfit=すべてのアウトフィット
            ];
            // アイテムの着地パラメータ(§2.3 型別全数)＋特性フラグ(§2.3c・AE_FLAG_PARAMS)。素のキー・
            // アイテム狙い・分類狙いで共通の「乗り先アイテムの属性」軸。
            const attrs = [
                "buy", "hide", "appearancePenalty", "hack", "preserveExp",             // 全アウトフィット共通
                "attack", "attack.damageType", "guardValue", "FAValue", "range.step", "range.stepMax", // 武器(射程の段階)
                "defence.S", "defence.P", "defence.I", "controlMod",                    // 防具/義体/ヴィークル/IANUS
                "speedFactor", "passenger",                                            // ヴィークル
                "cycle", "combatSpeedMod",                                             // タップ
                "appearanceTarget", "cyberSecurity", "analogSecurity",                 // 住宅施設
                "level", "ammo.max", "uses.max",                                      // 技能・実効容量
                ...AE_FLAG_PARAMS,                                                     // 特性フラグ(§2.3c)
            ];

            // 判定バフ(§2.7): 固定＋能力値・制御判定は全列挙、識別キー狙いは `<key>`(識別キー)雛形。
            // 社会下位区分は有限4値のため実キーで全列挙(SOCIETY_CLASSES と対応)
            const checkKeys = [
                "check.all", "check.cardValue", "check.suitChange", "check.suitChange.control",
                ...abilities.map(a => `check.${a}`),
                ...abilities.map(a => `controlCheck.${a}`),
                // その能力値の制御判定に自動成功する(ブラックシープ・スタミナシード)
                ...abilities.map(a => `controlCheck.autoSuccess.${a}`),
                // その能力値の制御判定に自動的に失敗する(クロックアッパー)
                ...abilities.map(a => `controlCheck.autoFail.${a}`),
                // あなたの判定・攻撃を「対決：不可」にする(〈ジェノサイドモード〉)
                "check.unopposable",
                ...abilities.map(a => `check.withAbility.${a}`),
                "check.<key>", "check.style.<key>", "check.works.<key>", "check.unique.<key>", "check.comboSkill.single", "check.general.alone",
                "check.society.nation", "check.society.city",
                "check.society.industry", "check.society.organization",
                "check.society.nation.appearance", "check.society.city.appearance",
                "check.society.industry.appearance", "check.society.organization.appearance",
                // 攻撃系・タイミング系の固定判定補正
                "check.physicalAttack", "check.mentalAttack", "check.socialAttack",
                "check.meleeAttack", "check.rangedAttack",
                "check.dodge", "check.parry", "check.reaction",
                // あなたの判定へのリアクションの達成値への修正(メンタリスト)。相手の判定の修正に足す
                "check.reactionAgainst",
                "check.all.appearance", "check.all.information",
            ];
            // 値バフ①キャラクター(§2.1): 能力値/制御値/CS/AR/生身ダメージ種別
            const charValueKeys = [
                ...abilities.map(a => `system.ability.${a}`),
                ...abilities.map(a => `system.control.${a}`),
                "system.cs.base", "system.cs.value", "system.cs.current",
                "system.ar.max",
                // 【CSカレント】そのものを変える(用途で対象に付ける持続「カット中」の上書き)
                "system.combatSpeed.current",
                "system.characterDefence.S", "system.characterDefence.P", "system.characterDefence.I",
                "system.fleshGuard",
                "system.guard.parry",
                // 判定の対象になったときの自分の制御値への修正(護部・〈継承式〉)
                "system.controlAgainst.all", "system.controlAgainst.physical", "system.controlAgainst.mental", "system.controlAgainst.social",
                "system.controlAgainst.identityDetect",
                // プレアクトで獲得する報酬点への修正
                "system.bounty.preact",
                ...Object.entries(CONDITION_KINDS).filter(([, d]) => d.magnitudeField && d.fixedMagnitude === undefined)
                    .flatMap(([k]) => [`system.condition.dealt.${k}`, `system.condition.taken.${k}`]),
                // 受けているBSの修正を変える: 数値の修正を持つBSと狼狽(メジャーへの修正)
                ...Object.entries(CONDITION_KINDS).filter(([, d]) => d.type === "numeric" || d.majorCheckPenalty)
                    .map(([k]) => `system.condition.${k}.modifier`),
                "system.baseAttack.damageType",
                // 式の値に足す(スタイル技能の式を評価するときなど。アームドスカル＝【生命】)
                "system.formula.card", ...abilities.map(a => `system.formula.abilities.${a}.value`), "system.formula.vehicle.speedFactor.value",
            ];
            // 値バフ②乗り先別(§2.2)。素のキー=乗っているアイテム自身 / item.<識別キー>=識別キー狙い(`<key>`) /
            // system.category.<分類>=分類狙い(実キーで全列挙)。属性軸(attrs)は全モード共通。
            // 括弧内の値への切り替えは、乗っているアウトフィット自身だけ
            const bracketLabels = Object.fromEntries(Object.keys(BRACKET_PARAMS).filter(isSwitchableBracket)
                .map(p => [`system.bracket.${p}`, `${BRACKET_PARAMS[p].label}を括弧内の値にする`]));
            const selfKeys = ["name", ...attrs.map(a => `system.${a}`), ...Object.keys(bracketLabels)];
            const itemKeys = [];
            const categoryKeys = catKeys.flatMap(c => attrs.map(a => `system.category.${c}.${a}`));
            // ダメージバフ(§2.8): 与える/受ける固定キー全数＋タグ改変(元タグ全数)＋識別キー狙いは `<key>` 雛形
            const damageKeys = [
                "damage.dealt", "damage.dealt.physical", "damage.dealt.mental", "damage.dealt.social",
                "damage.taken", "damage.taken.physical", "damage.taken.mental", "damage.taken.social",
                "damage.taken.S", "damage.taken.P", "damage.taken.I", "damage.taken.X",
                "damage.vsStyle.<key>", "damage.vsWorks.<key>", "damage.fromStyle.<key>", "damage.fromStyleSkill.<key>", "damage.fromWorks.<key>",
                "damage.vsWet", "damage.vsWet.physical", "damage.vsWet.mental", "damage.vsWet.social",
                "damage.vsNotWet", "damage.vsNotWet.physical", "damage.vsNotWet.mental", "damage.vsNotWet.social",
                ...condKinds.map(k => `damage.dealtReplaceTag.${k}`),
                ...condKinds.map(k => `damage.dealtReplaceTagOption.${k}`),
                ...condKinds.map(k => `damage.dealtAddTag.${k}`),
                // 攻撃手段別ダメージ加算
                "damage.dealt.meleeAttack", "damage.dealt.rangedAttack",
                // ［ダメージ軽減技能］の軽減量
                "damage.reductionSkill", "damage.reductionSkill.physical", "damage.reductionSkill.mental",
                "damage.reductionSkill.social", "damage.reductionSkill.<key>",
                // ダメージの扱いを変える(一覧 B-12・rules/damage-handling.mjs)
                ...["physical", "mental", "social"].flatMap(c => [`damage.dealtApplyAs.${c}`,
                    `damage.takenAsOption.${c}`, `damage.takenChartShiftOption.${c}`]),
                "damage.dealtFinal", "damage.dealtNoReductionSkill", "damage.dealtNoReduction", "damage.dealtControlFail",
                // 使う［ダメージ軽減技能］が無効にされない・その種別のダメージに、別の種別(値)の防御力を使える
                "damage.keepReductionSkill", ...["S", "P", "I", "X"].map(t => `damage.takenType.${t}`),
                ...bsKinds.map(k => `damage.dealtAsCondition.${k}`),
                ...condKinds.map(k => `damage.dealtAsConditionOption.${k}`),
                "damage.dealtAsItem",
                // ほかの技能の効果に連動して付ける(一覧 B-13・rules/linked-grants.mjs)
                ...bsKinds.flatMap(k => [`system.grant.with.${k}`, `system.grant.with.${k}.onDamage`]),
                "system.grant.withItem.self", "system.grant.withItem.target",
                "system.grant.withItem.self.onDamage", "system.grant.withItem.target.onDamage",
            ];
            // 無視ゲート(§2.11): all / 全BS / 個別BS(全数) / ダメージ由来(全・系統別)
            const ignoreKeys = [
                "ignore.all", "ignore.bs", "ignore.damage",
                "ignore.damage.physical", "ignore.damage.mental", "ignore.damage.social",
                ...bsKinds.map(k => `ignore.bs.${k}`),
                // リアクションの判定でだけ無視する
                ...bsKinds.map(k => `ignore.bs.${k}.reaction`),
                // この判定で回復しようとしている状態・判定へのマイナスの修正・スタイル技能やバッドステータスによる判定への修正
                "ignore.recovering", "ignore.check.minus", "ignore.check.styleSkill", "ignore.check.styleSkillMinus", "ignore.check.bs",
            ];

            const escAttr = (v) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
            const keyList = document.createElement("datalist");
            keyList.id = "tnx-ae-key-suggestions";
            // 並びは「よく使う順」→ 分類狙い(件数の大半)を末尾に置く(表示上限の先頭が有用キーになるように)。
            keyList.innerHTML = [
                ...checkKeys,
                ...charValueKeys,
                ...Object.keys(SHIKI_KEYS), "system.opposingDodgeMod", "system.handMaxSizeOverride",
                ...selfKeys,
                ...Object.keys(ENCHANTMENT_ATTRIBUTES),
                ...partKeys.map(k => `system.partSlot.${k}`),
                ...partKeys.flatMap(k => [`system.equip.required.${k}`, `system.equip.alternative.${k}`]),
                ...itemKeys,
                ...damageKeys,
                ...ignoreKeys,
                ...categoryKeys,
            ].filter(v => !v.includes("<key>"))
                .map(toPublicEffectKey)
                .map(v => `<option value="${escAttr(v)}"></option>`).join("");
            const owner = app.document?.parent;
            const actor = owner?.documentName === "Actor" ? owner : owner?.actor ?? owner?.parent;
            for (const { key, label } of actorEffectKeySuggestions(actor)) {
                const option = document.createElement("option");
                option.value = key;
                option.label = label;
                option.dataset.tnxActorKey = "true";
                keyList.appendChild(option);
            }
            for (const option of keyList.options) {
                const label = ENCHANTMENT_ATTRIBUTES[option.value]?.label ?? bracketLabels[option.value];
                if (label) option.label = label;
            }
            for (const kind of ["", "surface.", "deep.", "unconscious.", "software.", "hardware."]) {
                const option = document.createElement("option");
                option.value = `system.slot.${kind}capacity`;
                keyList.appendChild(option);
            }
            root.appendChild(keyList);
            const relList = document.createElement("datalist");
            relList.id = "tnx-ae-part-relation";
            relList.innerHTML = ["and", "or", "and:2", "or:2"].map(v => `<option value="${v}"></option>`).join("");
            root.appendChild(relList);
        }
        // キー入力の候補付けは毎レンダー(変更行の追加にも追従)
        for (const keyInput of root.querySelectorAll('[name^="changes."][name$=".key"], [name^="system.changes."][name$=".key"]')) {
            keyInput.setAttribute("list", "tnx-ae-key-suggestions");
        }
        syncChangeValueInputs();
        // 効果では書けない行(その場で終わること)があるときだけ、どこに書くかを知らせる
        const syncOneTimeNote = () => {
            const keyInputs = [...root.querySelectorAll('[name^="changes."][name$=".key"], [name^="system.changes."][name$=".key"]')];
            const found = keyInputs.some(el => isOneTimeChange(parseEffectTargetKey(toRuntimeEffectKey(el.value.trim()))?.path,
                root.querySelector(`[name="${CSS.escape(el.name.replace(/\.key$/, ".value"))}"]`)?.value));
            const note = root.querySelector(".tnx-one-time-note");
            if (!found) { note?.remove(); return; }
            if (note) return;
            const p = document.createElement("p");
            p.className = "hint tnx-one-time-note";
            p.textContent = "［故障］［破壊］にする行と、【AR】・報酬点・残弾・使用回数・個数を増減する行は、効果では働きません（その場で終わり、続かないため）。"
                + "技能・アウトフィットの「1回だけ行う処理」か、用途の消費で書いてください。";
            root.querySelector('.tab[data-tab="changes"]')?.appendChild(p);
        };
        syncOneTimeNote();
        // ネイティブ datalist を独自コンボボックスへ昇格(スクロール可・▼位置固定・テーマ追従)。
        // キー入力＋ partAdd 値入力(tnx-ae-part-relation)をまとめて拾う。
        enhanceComboboxes(root);
        const syncKeyInput = (ev) => {
            if (typeof ev.target?.name === "string" && ev.target.name.endsWith(".key")) {
                syncChangeValueInputs();
                if (ev.type === "change") enhanceComboboxes(root);
            }
        };
        root.addEventListener("change", syncKeyInput);
        root.addEventListener("input", syncKeyInput);
        root.addEventListener("change", syncOneTimeNote);
        // 選択値・構造行を保存前に検証する。エラーは該当入力欄で表示する。
        const validateAttributeValues = () => {
            for (const keyInput of root.querySelectorAll('[name$=".key"]')) {
                const valueEl = root.querySelector(`[name="${CSS.escape(keyInput.name.replace(/\.key$/, ".value"))}"]`);
                if (!valueEl?.setCustomValidity) continue;
                let error = "";
                if (ENCHANTMENT_ATTRIBUTES[enchantmentAttributeKey(keyInput.value)]) {
                    try { parseEnchantmentAttribute(keyInput.value, valueEl.value); } catch (e) { error = e.message; }
                }
                valueEl.setCustomValidity(valueEl.type === "hidden" ? "" : error);
                if (valueEl.dataset.tnxRows) {
                    const controls = valueEl.nextElementSibling?.querySelectorAll("input, select") ?? [];
                    for (const control of controls) control.setCustomValidity("");
                    controls[0]?.setCustomValidity(error);
                }
            }
        };
        root.addEventListener("input", validateAttributeValues);
        root.addEventListener("change", validateAttributeValues);
        validateAttributeValues();
        root.addEventListener("tnx:combobox-open", (ev) => {
            const list = root.querySelector("#tnx-ae-key-suggestions");
            if (!list) return;
            list.querySelectorAll("[data-tnx-actor-key], [data-tnx-condition]").forEach(option => option.remove());
            const owner = app.document?.parent;
            const actor = owner?.documentName === "Actor" ? owner : owner?.actor ?? owner?.parent;
            for (const { key, label } of actorEffectKeySuggestions(actor)) {
                const option = document.createElement("option");
                option.value = key;
                option.label = label;
                option.dataset.tnxActorKey = "true";
                list.appendChild(option);
            }
            filterKeySuggestions();
            // キーに [ を打ったら、候補を [ ] に書ける条件に切り替える
            const input = ev.target;
            if (typeof input?.name !== "string" || !input.name.endsWith(".key")) return;
            const conditions = conditionSuggestions(input.value, conditionKeyCatalog(actor));
            if (!conditions.length) return;
            for (const option of list.options) option.disabled = true;
            for (const { value, label } of conditions) {
                const option = document.createElement("option");
                option.value = value;
                option.label = label;
                option.dataset.tnxCondition = "true";
                list.appendChild(option);
            }
        });

        function filterKeySuggestions() {
            // アイテムの値のキーは、そのアイテム自身に着地する。付与AEはそれだけ、アイテムの通常AEはほかのキーも、
            // キャラクターに直接書いた通常AEは着地する先が無いので出さない
            const onItem = app.document?.parent?.documentName === "Item";
            for (const option of root.querySelectorAll("#tnx-ae-key-suggestions option")) {
                const itemAttribute = ITEM_SELF_SCOPES.includes(parseEffectTargetKey(option.value)?.scope);
                option.disabled = isEnchmnt ? !itemAttribute : itemAttribute && !onItem;
            }
        }

        if (root.querySelector(".tnx-stackable-field")) return;
        const current = app.document?.getFlag?.(SYSTEM_ID, "stackable") === true;
        const group = document.createElement("div");
        group.classList.add("form-group", "tnx-stackable-field");
        group.innerHTML = `
            <label>重複可</label>
            <div class="form-fields">
                <input type="checkbox" name="flags.${SYSTEM_ID}.stackable" ${current ? "checked" : ""}>
            </div>`;
        const anchor = root.querySelector('[name="transfer"], [name="disabled"]')?.closest(".form-group");
        if (anchor) anchor.after(group);
        else (root.querySelector('.tab[data-tab="details"]') ?? root.querySelector("form"))?.appendChild(group);
        if (app.document?.parent?.system?.isShiki) {
            const field = document.createElement("div");
            field.classList.add("form-group", "tnx-deepening-field");
            field.innerHTML = `<label>深化効果</label><div class="form-fields">
                <input type="checkbox" name="flags.${SYSTEM_ID}.deepening"></div>`;
            field.querySelector("input").checked = app.document.getFlag(SYSTEM_ID, "deepening") === true;
            group.after(field);
        }
        // 重ねたときの上限: 同じ効果を重ねたときの合計の大きさの上限(数字か式。空=上限なし)。
        // 用途で付けるときの置き換えがあれば、式は付けたときの値で数字になる
        const capGroup = document.createElement("div");
        capGroup.classList.add("form-group", "tnx-stack-max-field");
        capGroup.innerHTML = `
            <label>重ねたときの上限</label>
            <div class="form-fields">
                <input type="text" name="flags.${SYSTEM_ID}.stackMax" placeholder="空なら上限なし">
            </div>`;
        capGroup.querySelector("input").value = app.document?.getFlag?.(SYSTEM_ID, "stackMax") ?? "";
        group.after(capGroup);
        // 付ける条件: 用途で付けるとき、攻撃の記録で見る条件(キーの [ ] の中と同じ書き方。空=いつでも付ける)。
        // 合わないと攻撃・ダメージのカードの効果の欄に出さない(〈雷電〉＝weapon.flesh==1)
        const condGroup = document.createElement("div");
        condGroup.classList.add("form-group", "tnx-grant-conditions-field");
        condGroup.innerHTML = `
            <label>付ける条件</label>
            <div class="form-fields">
                <input type="text" name="flags.${SYSTEM_ID}.grantConditions" placeholder="例 weapon.flesh==1（空ならいつでも。|| で区切ると「または」）">
            </div>`;
        condGroup.querySelector("input").value = app.document?.getFlag?.(SYSTEM_ID, "grantConditions") ?? "";
        capGroup.after(condGroup);
        // 付けるときに山札から1枚引く(ニンギョウ焼き): 行の条件 draw.suit.<スート>==1 と値の @draw.value で、
        // 引いたカードに合う行だけが付く(rules/drawn-card.mjs)
        const drawGroup = document.createElement("div");
        drawGroup.classList.add("form-group", "tnx-draw-on-grant-field");
        drawGroup.innerHTML = `
            <label>付けるときに山札から1枚引く</label>
            <div class="form-fields">
                <input type="checkbox" name="flags.${SYSTEM_ID}.drawOnGrant">
            </div>
            <p class="hint">行の条件 draw.suit.heart==1 などで、引いたカードのスートの行だけが付きます。値の @draw.value は引いた数字。</p>`;
        drawGroup.querySelector("input").checked = app.document?.getFlag?.(SYSTEM_ID, "drawOnGrant") === true;
        condGroup.after(drawGroup);

        // 持続時間タブに TNX の持続を注入する。Foundry 標準のラウンド/秒は
        // 本システムでは機能しない——TNX は持続を実時間で測らず、本システムは worldTime に一切
        // 触れないため実時間で減る経路が無い。動かない欄を残す意味が無いので隠して置き換える。
        // 失効の実処理は time-boundary.mjs(境界の購読)。
        const durationTab = root.querySelector('.tab[data-tab="duration"]');
        if (durationTab && !durationTab.querySelector(".tnx-duration-field")) {
            // ネイティブの欄は <fieldset> でまとめられている。中の .form-group だけ隠すと**枠だけが
            // 空で残る**(隔離実機で実測)ため、タブの直接の子ごと隠してから自分の欄を先頭に挿す。
            for (const el of durationTab.children) el.style.display = "none";
            const curDuration = app.document?.getFlag?.(SYSTEM_ID, "tnxDuration") ?? "";
            const durationGroup = document.createElement("div");
            durationGroup.classList.add("form-group", "tnx-duration-field");
            const options = Object.entries(TNX_DURATIONS)
                .map(([v, l]) => `<option value="${v}"${curDuration === v ? " selected" : ""}>${l}</option>`)
                .join("");
            durationGroup.innerHTML = `
                <label>持続</label>
                <div class="form-fields">
                    <select name="flags.${SYSTEM_ID}.tnxDuration">${options}</select>
                </div>`;
            durationTab.prepend(durationGroup);
            const nextCheck = document.createElement("fieldset");
            nextCheck.classList.add("tnx-next-check-settings");
            nextCheck.innerHTML = `
                <legend>次の判定までの効果</legend>
                <div class="form-group">
                    <label>判定しなかった場合の期限</label>
                    <div class="form-fields">
                        <select name="flags.${SYSTEM_ID}.nextCheckLimit">
                            <option value="">アクト終了</option>
                            <option value="mainProcess">メインプロセス終了</option>
                            <option value="cut">カット終了</option>
                            <option value="scene">シーン終了</option>
                        </select>
                    </div>
                </div>
                <div class="form-group">
                    <label>効果が適用されなくても次のメジャーアクションの判定で終了</label>
                    <div class="form-fields">
                        <input type="checkbox" name="flags.${SYSTEM_ID}.nextCheckOnMajor">
                    </div>
                </div>`;
            const limit = app.document?.getFlag?.(SYSTEM_ID, "nextCheckLimit");
            nextCheck.querySelector("select").value = ["mainProcess", "cut", "scene"].includes(limit) ? limit : "";
            nextCheck.querySelector("input").checked = app.document?.getFlag?.(SYSTEM_ID, "nextCheckOnMajor") === true;
            const duration = durationGroup.querySelector("select");
            const showNextCheck = () => {
                nextCheck.hidden = nextCheck.disabled = duration.value !== "nextCheck";
            };
            duration.addEventListener("change", showNextCheck);
            showNextCheck();
            durationGroup.after(nextCheck);
        }

        // 自動適用ゲート: ネイティブ transfer を「効果を対象に自動適用」として使う。
        // 対象はキーが示すもの(キャラ値・アイテムのパラメータ・分類/識別キー該当アイテム)。
        // オンのとき=常時自動適用。オフのとき=使用時付与用ペイロード(用途の「適用される効果」でのみ付与)
        const transferInput = root.querySelector('[name="transfer"]');
        const transferGroup = transferInput?.closest(".form-group");
        if (transferGroup) {
            const label = transferGroup.querySelector("label");
            if (label) {
                label.textContent = "効果を対象に自動適用";
            }
            const hint = transferGroup.querySelector("p.hint");
            if (hint) hint.textContent = "オンなら効果がキーの示す対象へ常時自動で適用されます。";
        }

        // AEの種類は作成時に決まり、シート上では変更しない設計。
        // 読み取り専用ラベルとして表示するのみで、name属性を持たないため送信時に type は含まれない。
        const isEnchmnt = isEnchantment(app.document) || app.document.getFlag?.(SYSTEM_ID, "applyToParent") === true;
        if (app.document?.parent?.documentName === "Item") {
            const typeGroup = document.createElement("div");
            typeGroup.classList.add("form-group", "tnx-effect-kind-field");
            typeGroup.innerHTML = `<label>AEの種類</label><div class="form-fields"><span class="form-readonly">${isEnchmnt ? "付与AE（アウトフィット）" : "通常AE"}</span></div>`;
            (transferGroup ?? anchor)?.before(typeGroup);
        }
        let parentGroup = null;
        let selfGroup = null;
        let equippedGroup = null;
        if (app.document?.parent?.documentName === "Item") {
            const cur = app.document.getFlag?.(SYSTEM_ID, "applyToParent") === true;
            parentGroup = document.createElement("div");
            parentGroup.classList.add("form-group", "tnx-apply-parent-field");
            parentGroup.innerHTML = `
                <label>準備先に適用</label>
                <div class="form-fields">
                    <input type="checkbox" name="flags.${SYSTEM_ID}.applyToParent" ${cur ? "checked" : ""}>
                </div>`;
            (transferGroup ?? anchor)?.after(parentGroup);
            selfGroup = document.createElement("div");
            selfGroup.classList.add("form-group", "tnx-apply-self-field");
            const own = app.document.getFlag?.(SYSTEM_ID, "applyToSelf");
            const self = own === true;
            selfGroup.innerHTML = `<label>このアイテム自身に適用</label><div class="form-fields">
                <input type="checkbox" name="flags.${SYSTEM_ID}.applyToSelf" ${self ? "checked" : ""}></div>`;
            parentGroup.after(selfGroup);
            // 「対象を選択して適用」: 付与AEの適用先として同一アクター内のアウトフィットを選択
            const targetGroup = document.createElement("div");
            targetGroup.classList.add("form-group", "tnx-apply-target-field");
            const applyToTargetFlag = app.document.getFlag?.(SYSTEM_ID, "applyToTarget") === true;
            const targetItemId = app.document.getFlag?.(SYSTEM_ID, "targetItemId") ?? "";
            // 同一アクター内のアウトフィット一覧(enchantment の親アクターから取得)
            const ownerItem = app.document?.parent;
            const ownerActor = ownerItem?.actor;
            const outfitItems = ownerActor ? [...(ownerActor.items ?? [])].filter(i => OUTFIT_TYPES.has(i.type) && i.id !== ownerItem?.id) : [];
            const outfitOpts = `<option value=""${!targetItemId ? " selected" : ""}>（選択してください）</option>`
                + outfitItems.map(i => `<option value="${i.id}"${i.id === targetItemId ? " selected" : ""}>${foundry.utils.escapeHTML(i.name)}</option>`).join("");
            targetGroup.innerHTML = `
                <label>対象を選択して適用</label>
                <div class="form-fields">
                    <input type="checkbox" name="flags.${SYSTEM_ID}.applyToTarget" ${applyToTargetFlag ? "checked" : ""}>
                    <select name="flags.${SYSTEM_ID}.targetItemId" ${applyToTargetFlag ? "" : "disabled"}>
                        ${outfitOpts}
                    </select>
                </div>`;
            selfGroup.after(targetGroup);
            // このアイテムが置き換えた・増やした部位(片手持ち（グリフォン）など)に準備したアウトフィットへ適用。
            // 自動適用のときだけ(rules/part-units.mjs)
            equippedGroup = document.createElement("div");
            equippedGroup.classList.add("form-group", "tnx-apply-equipped-field");
            const equippedCur = app.document.getFlag?.(SYSTEM_ID, "applyToEquipped") === true;
            equippedGroup.innerHTML = `<label>置き換えた・増やした部位に準備したものに適用</label><div class="form-fields">
                <input type="checkbox" name="flags.${SYSTEM_ID}.applyToEquipped" ${equippedCur ? "checked" : ""}></div>
                <p class="hint">このアイテムが置き換えた部位・増やした部位を装備先にしているアウトフィットへ適用します。白兵武器だけなどの絞り込みは、キーの条件（[melee==1] など）で書きます。</p>`;
            targetGroup.after(equippedGroup);
        }

        // 効果種別: 使用時付与でこの効果が果たす役割。通常効果(既定・値 "target")=カードの効果
        // セクションでチェック済みの対象へ付与/代償効果(値 "self")=同じ押下で同時に使用者へ付与。
        // 保存フラグ名は grantTarget のまま(データを移行しないため)。
        // **自動適用とは直交**(用途の適用効果は自動適用オンの効果も
        // 選択できるため、transfer で出し分けると設定に到達できない)。
        // 用途の効果はアイテム由来のみなので、アイテム上の効果で常時表示する
        if (app.document?.parent?.documentName === "Item") {
            const grantCur = app.document.getFlag?.(SYSTEM_ID, "grantTarget") === "self" ? "self" : "target";
            const grantGroup = document.createElement("div");
            grantGroup.classList.add("form-group", "tnx-grant-target-field");
            grantGroup.innerHTML = `
                <label>効果種別</label>
                <div class="form-fields">
                    <select name="flags.${SYSTEM_ID}.grantTarget">
                        <option value="target"${grantCur === "target" ? " selected" : ""}>通常効果</option>
                        <option value="self"${grantCur === "self" ? " selected" : ""}>代償効果</option>
                    </select>
                </div>`;
            (parentGroup ?? transferGroup ?? anchor)?.after(grantGroup);
            // 置き換え(D&D 5e 6.0 の Replacement に倣う): 付与する時点で値の式を誰の値で数値にするか。
            // なし=受け取ったアクターの値で評価し続ける(既定)。実処理は grant-replacement.mjs
            const replacementCur = app.document.getFlag?.(SYSTEM_ID, "grantReplacement") ?? "";
            const replacementGroup = document.createElement("div");
            replacementGroup.classList.add("form-group", "tnx-grant-replacement-field");
            replacementGroup.innerHTML = `
                <label>置き換え</label>
                <div class="form-fields">
                    <select name="flags.${SYSTEM_ID}.grantReplacement">
                        ${Object.entries(GRANT_REPLACEMENTS).map(([value, label]) =>
                            `<option value="${value}"${replacementCur === value ? " selected" : ""}>${label}</option>`).join("")}
                    </select>
                </div>`;
            grantGroup.after(replacementGroup);
            // ※適用タイミング(命中時/ダメージ時)は AE 側に持たせない——
            //   攻撃用途の「適用される効果（ダメージ時）」リスト所属で決まる(usage.damageEffects)
        }

        // 効果に持たせた使用不可。付与AE(アウトフィット)はアイテムに
        // 乗るため関係しない(種類は作成時に決まり切り替わらない)。
        // - アイテム上の効果(付与する側): 付与するときに使用不可にする技能を選ぶ印。選ぶのは付与されたとき
        //   (promptEffectSkillBlock・付与経路を問わない)。
        // - アクター上の効果(付与された側): 使用不可の技能そのもの(付与時の選択の確認・選び直し)。
        // 報酬点を使用できない(〈アタッチメント〉)はどちらにも出す。
        if (!isEnchmnt && !root.querySelector(".tnx-use-block-field")) {
            const onItem = app.document?.parent?.documentName === "Item";
            const onActor = app.document?.parent?.documentName === "Actor";
            const flagsNow = app.document?.flags?.[SYSTEM_ID] ?? {};
            const checkboxGroup = (cls, label, flag) => {
                const g = document.createElement("div");
                g.classList.add("form-group", "tnx-use-block-field", cls);
                g.innerHTML = `<label>${label}</label><div class="form-fields">
                    <input type="checkbox" name="flags.${SYSTEM_ID}.${flag}" ${flagsNow[flag] === true ? "checked" : ""}></div>`;
                return g;
            };
            const blockGroups = [];
            if (onItem) blockGroups.push(checkboxGroup("tnx-pick-blocked-skills-field", "使用不可の技能を選ぶ", "pickBlockedSkills"));
            // 「そのシーンに登場している他のキャラクターにも適用する」(〈秘密基地〉・トロフィー。チームに限るのはスタジアム。
            // collectActorEffectBuffs が読む)。前のデータの印(true)は、登場している全員
            if (onItem) {
                const now = flagsNow.sharedToScene === true ? "all" : (flagsNow.sharedToScene || "");
                const g = document.createElement("div");
                g.classList.add("form-group", "tnx-use-block-field", "tnx-shared-to-scene-field");
                g.innerHTML = `<label>シーンに登場している他のキャラクターにも適用する</label><div class="form-fields">
                    <select name="flags.${SYSTEM_ID}.sharedToScene">${[["", "適用しない"], ["all", "登場している全員"], ["team", "チームを組んでいるキャラクター"]]
                        .map(([value, label]) => `<option value="${value}"${value === now ? " selected" : ""}>${label}</option>`).join("")}</select></div>`;
                blockGroups.push(g);
            }
            if (onActor) {
                const ordered = orderSkills((app.document.parent.items?.contents ?? [])
                    .filter(i => (i.type === "generalSkill" || i.type === "styleSkill") && i.system?.identificationKey));
                // 絞り込み(〈成駒〉＝style.kugutsu)で指定した分も、残せるように並べる
                const current = blockedSkillKeys(flagsNow.blockedSkills);
                const options = ordered.map(i => ({ value: i.system.identificationKey, label: itemDisplayName(i) }));
                for (const key of current) if (!options.some(o => o.value === key)) options.push({ value: key, label: `${key.includes(".") ? "絞り込み" : "未所持"}: ${key}` });
                const g = document.createElement("div");
                g.classList.add("form-group", "tnx-use-block-field", "tnx-blocked-skills-field");
                g.innerHTML = `<label>使用不可の技能</label><div class="form-fields"></div>`;
                try {
                    g.querySelector(".form-fields").appendChild(foundry.applications.fields.createMultiSelectInput({
                        name: `flags.${SYSTEM_ID}.blockedSkills`, type: "multi", options, value: current,
                    }));
                    blockGroups.push(g);
                } catch (e) {
                    console.warn("Tokyo NOVA: 使用不可の技能の欄を作れませんでした。", e);
                }
            }
            // この条件のとき、この効果を持つ技能・武器を使えない(〈八卦〉＝self.wet==0・〈信念の剣〉＝bs.self>=1・
            // タイガーハウル＝self.prepared.cat.cyberware.part.one-arm==0)。
            // 書き方はキーの [ ] の中と同じ。照合は gatherConditionalUseBlocks(技能)・weaponUseBlockNames(武器)
            if (onItem) {
                const g = document.createElement("div");
                g.classList.add("form-group", "tnx-use-block-field", "tnx-unusable-when-field");
                g.innerHTML = `<label>この条件のとき、この技能・武器を使えない</label><div class="form-fields">
                    <input type="text" name="flags.${SYSTEM_ID}.unusableWhen" placeholder="例: self.wet==0（; で区切るとすべて）"></div>`;
                g.querySelector("input").value = flagsNow.unusableWhen ?? "";
                blockGroups.push(g);
                // この条件のとき、このアイテムを準備できない(準備すると警告。蟻心＝self.troop==0)。照合は preparationWarnings
                const pw = document.createElement("div");
                pw.classList.add("form-group", "tnx-use-block-field", "tnx-unpreparable-when-field");
                pw.innerHTML = `<label>この条件のとき、このアイテムを準備できない（準備すると警告）</label><div class="form-fields">
                    <input type="text" name="flags.${SYSTEM_ID}.unpreparableWhen" placeholder="例: self.troop==0（; で区切るとすべて）"></div>`;
                pw.querySelector("input").value = flagsNow.unpreparableWhen ?? "";
                blockGroups.push(pw);
                // この効果を持つ間、効果を受けないアイテム(ディスポーザル「N.I.K.鑑札の効果を受けられない」＝nik_license・
                // 〈血脈③：妖精の一族（魔性）〉「サイバーウェアの効果を受けることができなくなる」＝cat.cyberware。
                // 〈血脈Ⅱ③：妖精の一族〉で選んだものは受ける＝!id.<選んだアイテム>)
                const ig = document.createElement("div");
                ig.classList.add("form-group", "tnx-use-block-field", "tnx-ignored-item-effects-field");
                ig.innerHTML = `<label>この効果を持つ間、効果を受けないアイテム</label><div class="form-fields">
                    <input type="text" name="flags.${SYSTEM_ID}.ignoredItemEffects" placeholder="識別キー（末尾 * で始まりが同じもの）か、cat.分類・part.部位。「,」で区切る。[条件] も付けられる。! を付けると受ける。例: nik_license, cat.cyberware"></div>`;
                ig.querySelector("input").value = flagsNow.ignoredItemEffects ?? "";
                blockGroups.push(ig);
                // 制御判定に自動成功したとき(controlCheck.autoSuccess.*)、そのたびに自分が受ける BS(ブラックシープ＝衰弱)
                const as = document.createElement("div");
                as.classList.add("form-group", "tnx-use-block-field", "tnx-auto-success-status-field");
                as.innerHTML = `<label>制御判定に自動成功したとき、そのたびに受けるBS</label><div class="form-fields">
                    <input type="text" name="flags.${SYSTEM_ID}.autoSuccessStatus" placeholder="BS の種別 例: weakness（衰弱）"></div>`;
                as.querySelector("input").value = flagsNow.autoSuccessStatus ?? "";
                blockGroups.push(as);
                // この効果を持つ間、ほかの技能を使えなくする(カストラート＝〈電脳〉・2MP＝［ダメージ軽減技能］。上の条件を書けば、
                // 当てはまる間だけ)。照合は rules/skill-use-blocks.mjs
                const b = document.createElement("div");
                b.classList.add("form-group", "tnx-use-block-field", "tnx-item-blocked-skills-field");
                b.innerHTML = `<label>この効果を持つ間、使えなくする技能（上の条件を書けば、当てはまる間だけ）</label><div class="form-fields">
                    <input type="text" name="flags.${SYSTEM_ID}.blockedSkills" placeholder="識別キー（末尾 * で始まりが同じもの）か、絞り込み（; で全部に合うもの・! で除く）。「,」で区切る。例: cybertech, style.kugutsu, unique.damageReduction"></div>`;
                const nowBlocked = flagsNow.blockedSkills;
                b.querySelector("input").value = Array.isArray(nowBlocked) ? nowBlocked.join(",") : (nowBlocked ?? "");
                blockGroups.push(b);
                // この効果を持つ間、ほかのアイテムを使えなくする(ロングチューニング＝選んだ武器・〈血脈⑧：巨人の一族（魔性）〉＝防具とヴィークル。
                // 上の条件を書けば、当てはまる間だけ)。準備したときと使うときに警告を出す
                const bi = document.createElement("div");
                bi.classList.add("form-group", "tnx-use-block-field", "tnx-blocked-items-field");
                bi.innerHTML = `<label>この効果を持つ間、使えなくするアイテム（上の条件を書けば、当てはまる間だけ）</label><div class="form-fields">
                    <input type="text" name="flags.${SYSTEM_ID}.blockedItems" placeholder="アイテムの id か、cat.分類・part.部位。「,」で区切る。例: cat.armor, cat.vehicle"></div>`;
                bi.querySelector("input").value = flagsNow.blockedItems ?? "";
                blockGroups.push(bi);
                // 選んだ技能だけ、状態をあるものとして扱う(サイバーアデプト＝self.wet=1・スマグラー＝self.prepared.cat.vehicle=1・
                // ナイトロード＝@styleSkill で target.bs=1)。
                // その技能の効果の条件と、上の「使えない条件」に効く(helpers.mjs の assumedFactValue)
                const assume = document.createElement("div");
                assume.classList.add("form-group", "tnx-use-block-field", "tnx-assume-facts-field");
                assume.innerHTML = `<label>この効果を持つ間、次の技能では状態をあるものとして扱う</label><div class="form-fields">
                    <input type="text" name="flags.${SYSTEM_ID}.assumeSkills" placeholder="技能の識別キー（「,」で区切る。@styleSkill＝すべてのスタイル技能）">
                    <input type="text" name="flags.${SYSTEM_ID}.assumeFacts" placeholder="状態＝値（「;」で区切る）例: self.wet=1・target.bs=1"></div>`;
                const [ask, afa] = assume.querySelectorAll("input");
                ask.value = flagsNow.assumeSkills ?? "";
                afa.value = flagsNow.assumeFacts ?? "";
                blockGroups.push(assume);
            }
            // 選択の欄で選んだ値を入れる前の行(ひな形。rules/item-choices.mjs)。効果の行は選ぶたびにここから書き直す。
            // 読み取り専用で見せる(書き換えた結果は「変更」タブの行)
            const tpl = flagsNow.choiceTemplate;
            const flagTpl = flagsNow.choiceFlags && typeof flagsNow.choiceFlags === "object" ? Object.entries(foundry.utils.flattenObject(flagsNow.choiceFlags)) : [];
            const statusTpl = typeof flagsNow.choiceStatuses === "string" ? flagsNow.choiceStatuses : "";
            // 付けるときに、付ける相手の技能・アイテムから選ぶ(結縁・アジャスト。行の {choice.t} を置き換える)
            const tc = flagsNow.targetChoice && typeof flagsNow.targetChoice === "object" ? flagsNow.targetChoice : null;
            if (tc) {
                const esc = foundry.utils.escapeHTML;
                const g = document.createElement("div");
                g.classList.add("form-group", "tnx-target-choice-field");
                g.innerHTML = `<label>付けるときに、付ける相手の技能・アイテムから選択する（行の {choice.t} は、選択した値に置き換わる）</label>
                    <div class="form-fields"><span>${esc(String(tc.label ?? ""))}（<code>${esc(String(tc.kind ?? ""))}</code>${tc.filter ? `・<code>${esc(String(tc.filter))}</code>` : ""}）</span></div>`;
                blockGroups.push(g);
            }
            if ((Array.isArray(tpl) && tpl.length) || flagTpl.length || statusTpl) {
                const esc = foundry.utils.escapeHTML;
                const g = document.createElement("div");
                g.classList.add("form-group", "tnx-choice-template-field");
                const rows = [
                    ...(Array.isArray(tpl) ? tpl : []).map(c => `<li><code>${esc(String(c?.key ?? ""))}</code> ＝ <code>${esc(String(c?.value ?? ""))}</code></li>`),
                    // 効果のフラグ(禁固術式＝使用不可にする技能)と状態(麻酔針＝与えるバッドステータス)のひな形
                    ...flagTpl.map(([k, v]) => `<li>フラグ <code>${esc(k)}</code> ＝ <code>${esc(String(v ?? ""))}</code></li>`),
                    ...(statusTpl ? [`<li>状態 ＝ <code>${esc(statusTpl)}</code></li>`] : []),
                ];
                g.innerHTML = `<label>選択した値を入れる前の行（アイテムの「選択項目」で選択すると、{choice.〜} を選択した値に置き換えた行が「変更」に入る）</label>
                    <div class="form-fields"><ul class="tnx-choice-template">${rows.join("")}</ul></div>`;
                blockGroups.push(g);
            }
            // 指定技能への応じ方を足す(ミステリアスNo.1＝正体を隠す・変装する判定で〈隠密〉を指定されたら〈電脳〉で応じられる)。
            // 照合は gatherSkillStandIns → 指定技能への応答の選択肢(buildDesignationOptions)
            if (onItem || onActor) {
                const d = flagsNow.skillStandIn ?? {};
                const kindNow = [].concat(d.kinds ?? [])[0] ?? "";
                const esc = foundry.utils.escapeHTML;
                const g = document.createElement("div");
                g.classList.add("form-group", "tnx-skill-stand-in-field");
                g.innerHTML = `<label>指定技能への応じ方を足す</label><div class="form-fields">
                    <select name="flags.${SYSTEM_ID}.skillStandIn.kinds"><option value="">（判定の種類）</option>${
                        Object.entries(CHECK_KINDS).map(([k, label]) => `<option value="${k}"${k === kindNow ? " selected" : ""}>${esc(label)}</option>`).join("")}</select>
                    <input type="text" name="flags.${SYSTEM_ID}.skillStandIn.skill" placeholder="指定技能の識別キー（例: stealth）">
                    <input type="text" name="flags.${SYSTEM_ID}.skillStandIn.as" placeholder="応じる技能の識別キー（例: cybertech）"></div>
                    <p class="hint">この種類の判定で指定技能を求められたとき、応じる技能でも判定できる。</p>`;
                g.querySelector(`[name$="skillStandIn.skill"]`).value = d.skill ?? "";
                g.querySelector(`[name$="skillStandIn.as"]`).value = d.as ?? "";
                blockGroups.push(g);
            }
            if (onItem || onActor) blockGroups.push(checkboxGroup("tnx-bounty-block-field", "報酬点を使用できない", "bountyBlock"));
            // バッドステータスとして数える(〈破砕剣〉): 受けているバッドステータスの数(条件 bs.self)に足す
            if (onItem || onActor) blockGroups.push(checkboxGroup("tnx-counts-as-bs-field", "バッドステータスとして数える", "countsAsBadStatus"));
            // 対決不可へのリアクションの許可(〈運命の輪Ⅱ〉〈コールディフェンス〉): 受けている
            // キャラクターは対決不可にもリアクションできる(技能の同名の欄と同じ意味。照合は effectsAllowUnopposable)
            if (onItem || onActor) blockGroups.push(checkboxGroup("tnx-ignores-unopposable-field", "対決不可にもリアクション可", "ignoresUnopposable"));
            // 攻撃を対決：不可として扱う(〈天命尽きる時〉): 受けているキャラクターはリアクションの対決欄に「不可」が
            // 足される。対決不可へのリアクションを許す効果・技能は効く(照合は reactionRowsFor)
            if (onItem || onActor) blockGroups.push(checkboxGroup("tnx-forces-unopposable-field", "攻撃を対決：不可として扱う", "forcesUnopposable"));
            const after = root.querySelector(".tnx-grant-replacement-field") ?? root.querySelector(".tnx-stack-max-field") ?? root.querySelector(".tnx-stackable-field");
            let prev = after;
            for (const g of blockGroups) {
                if (prev) prev.after(g); else (root.querySelector('.tab[data-tab="details"]') ?? root.querySelector("form"))?.appendChild(g);
                prev = g;
            }
        }

        const parentInput = parentGroup?.querySelector("input");
        const selfInput = selfGroup?.querySelector("input");
        const equippedInput = equippedGroup?.querySelector("input");
        const targetCheckbox = root.querySelector(`[name="flags.${SYSTEM_ID}.applyToTarget"]`);
        const targetSelect = root.querySelector(`[name="flags.${SYSTEM_ID}.targetItemId"]`);
        const targetGroup = root.querySelector(".tnx-apply-target-field");
        const syncModeFields = () => {
            filterKeySuggestions();
            const enchantment = isEnchmnt;
            const auto = transferInput?.checked === true;
            for (const group of [parentGroup, targetGroup]) {
                if (!group) continue;
                group.hidden = !enchantment;
                group.querySelectorAll("input, select").forEach(el => { el.disabled = !enchantment; });
            }
            if (selfGroup) {
                selfGroup.hidden = !enchantment || auto;
                selfGroup.querySelectorAll("input, select").forEach(el => { el.disabled = !enchantment || auto; });
            }
            if (auto && selfInput) selfInput.checked = false;
            if (equippedGroup) {
                equippedGroup.hidden = !enchantment || !auto;
                equippedGroup.querySelectorAll("input").forEach(el => { el.disabled = !enchantment || !auto; });
                if (!auto && equippedInput) equippedInput.checked = false;
            }
            if (targetCheckbox && targetSelect) targetSelect.disabled = !targetCheckbox.checked || !enchantment;
            const invalidAutoDestination = enchantment && auto
                && [parentInput, targetCheckbox, equippedInput].filter(el => el?.checked).length !== 1;
            parentInput?.setCustomValidity(invalidAutoDestination ? "自動適用する付与AEは、準備先・対象アウトフィット・置き換えた部位のうち一つを選択してください。" : "");
            if (targetSelect) targetSelect.setCustomValidity(enchantment && targetCheckbox?.checked && !targetSelect.value ? "対象アウトフィットを選択してください。" : "");
            const status = root.querySelector('[name="statuses"]');
            if (status) {
                const group = status.closest(".form-group");
                if (group) group.hidden = enchantment;
                status.disabled = enchantment;
            }
            for (const group of root.querySelectorAll(".tnx-condition-fieldset, .tnx-grant-target-field, .tnx-grant-replacement-field")) {
                group.hidden = enchantment;
                group.querySelectorAll("input, select, button").forEach(el => { el.disabled = enchantment; });
            }
        };
        const destinationInputs = [parentInput, targetCheckbox, selfInput, equippedInput].filter(Boolean);
        for (const input of destinationInputs) input.addEventListener("change", () => {
            if (input.checked) for (const other of destinationInputs) if (other !== input) other.checked = false;
            syncModeFields();
        });
        targetSelect?.addEventListener("change", syncModeFields);
        syncModeFields();
        transferInput?.addEventListener("change", syncModeFields);
        // typeInput は削除済み(種類は作成時固定)

        // コンディション(BS)の効果値フィールドを詳細タブの**末尾**に注入する。
        // - BS 種別ごとに <fieldset><legend>BS名</legend> で囲む(箇条書きの羅列を避ける)。
        // - 効果値が可変な BS のみ欄を出す(固定値=酩酊 / 効果値なし=恐慌・戦闘不能 は出さない)。
        // - 値は kind 別キー flags.tokyo-nova-axleration.conditions[<kind>] へ setFlag(condition に閉じる)。
        // - ステータス欄を変えたら statuses を即 update して再注入する(保存=シートを閉じる、を避けて
        //   未保存でも効果値欄が出るようにする)。
        const detailsTab = root.querySelector('.tab[data-tab="details"]') ?? root.querySelector("form");
        const statusCtrl = root.querySelector('[name="statuses"]');
        const ABIL = { reason: "理性", passion: "感情", life: "生命", mundane: "外界" };
        const setK = (k, field, v) => app.document?.setFlag(SYSTEM_ID, `conditions.${k}.${field}`, v);

        const injectConditionFieldsets = () => {
            if (!detailsTab) return;
            detailsTab.querySelectorAll(".tnx-condition-fieldset").forEach(el => el.remove());
            if (isEnchmnt) return;
            const perKind = app.document?.getFlag?.(SYSTEM_ID, "conditions") ?? {};
            for (const kind of getConditionKinds(app.document)) {
                const def = CONDITION_KINDS[kind];
                if (!def) continue;
                const v = perKind[kind] ?? {};
                const fields = [];
                if (def.magnitudeField) {
                    const isStrength = def.type === "computed" || def.type === "continuous";
                    fields.push({ label: isStrength ? "強度 n" : "効果量",
                        html: `<input type="number" value="${Number(v.magnitude ?? 0) || 0}" step="1">`,
                        bind: (el) => el.addEventListener("change", (e) => setK(kind, "magnitude", Number(e.currentTarget.value) || 0)) });
                    // 強度を式で決める(付けるときに、使用者の値と付けたカードの判定結果で数にする。猛毒の金貨＝@consumed.0)
                    const formula = foundry.utils.escapeHTML(String(v.magnitudeFormula ?? ""));
                    fields.push({ label: `${isStrength ? "強度" : "効果量"}の式`,
                        html: `<input type="text" value="${formula}" placeholder="空なら上の数（例: @consumed.0）">`,
                        bind: (el) => el.addEventListener("change", (e) => setK(kind, "magnitudeFormula", e.currentTarget.value.trim())) });
                }
                if (def.abilityField) {
                    const cur = v.targetAbility ?? "";
                    const blank = `<option value="" ${cur === "" ? "selected" : ""}>${def.abilityBlankLabel ?? "全制御値"}</option>`;
                    const sel = blank + Object.entries(ABIL).map(([k, l]) =>
                        `<option value="${k}" ${k === cur ? "selected" : ""}>${l}</option>`).join("");
                    fields.push({ label: "対象能力値", html: `<select>${sel}</select>`,
                        bind: (el) => el.addEventListener("change", (e) => setK(kind, "targetAbility", e.currentTarget.value)) });
                }
                if (def.abilityField) {
                    // 付けるときに決める: 付けたカードの判定のカード(大音声)・付ける人の指定(剣気放出・ダーティファイト)
                    const check = (on) => `<input type="checkbox" ${on ? "checked" : ""}>`;
                    fields.push({ label: "判定のカードで決める", html: check(v.cardFrom === "check"),
                        bind: (el) => el.addEventListener("change", (e) => setK(kind, "cardFrom", e.currentTarget.checked ? "check" : "")) });
                    fields.push({ label: "付ける人が制御値を指定する", html: check(v.abilityChoice === true),
                        bind: (el) => el.addEventListener("change", (e) => setK(kind, "abilityChoice", e.currentTarget.checked)) });
                    fields.push({ label: "指定してよい条件", html: `<input type="text" value="${foundry.utils.escapeHTML(String(v.abilityChoiceWhen ?? ""))}" placeholder="空ならいつでも（例: self.prepared.shikiType.attack>=1）">`,
                        bind: (el) => el.addEventListener("change", (e) => setK(kind, "abilityChoiceWhen", e.currentTarget.value.trim())) });
                }
                if (def.group === "bs") {
                    // 付けたダメージのカードの負傷を治療するまで回復しない(凶刃)・この効果が終わるまで回復しない(〈侵蝕暴走〉)
                    const notes = Object.entries(RECOVERY_NOTES).map(([value, label]) =>
                        `<option value="${value}" ${(v.durationNote ?? "") === value ? "selected" : ""}>${label}</option>`).join("");
                    fields.push({ label: "回復", html: `<select>${notes}</select>`,
                        bind: (el) => el.addEventListener("change", (e) => setK(kind, "durationNote", e.currentTarget.value)) });
                }
                if (def.targetField) {
                    fields.push({ label: "対象(UUID)", html: `<input type="text" value="${v.targetUuid ?? ""}" placeholder="Actor UUID">`,
                        bind: (el) => el.addEventListener("change", (e) => setK(kind, "targetUuid", e.currentTarget.value.trim())) });
                }
                if (def.weaponField) {
                    // 対象武器の指定(捕縛): 対象キャラの武器＋生身から選ぶ。空=生身(攻撃の「攻撃で使用」と同型)。
                    // 保存はアイテム ID(生身=空)。効果は対象アクター上の効果なので parent の武器を列挙する。
                    const parentActor = app.document?.parent;
                    const weapons = parentActor?.items?.filter?.(i => i.type === "weapon") ?? [];
                    const cur = v.targetWeapon ?? "";
                    const opts = `<option value="" ${cur === "" ? "selected" : ""}>生身</option>`
                        + weapons.map(i => `<option value="${i.id}" ${i.id === cur ? "selected" : ""}>${foundry.utils.escapeHTML(i.name)}</option>`).join("");
                    fields.push({ label: "対象武器", html: `<select>${opts}</select>`,
                        bind: (el) => el.addEventListener("change", (e) => setK(kind, "targetWeapon", e.currentTarget.value)) });
                }
                if (!fields.length) continue; // 戦闘不能・負傷は欄を出さない(BS は回復の欄を必ず持つ)
                const fs = document.createElement("fieldset");
                fs.classList.add("tnx-condition-fieldset");
                const legend = document.createElement("legend");
                legend.textContent = `${def.label}（効果値・付けるとき・回復）`;
                fs.appendChild(legend);
                for (const f of fields) {
                    const g = document.createElement("div");
                    g.classList.add("form-group");
                    g.innerHTML = `<label>${f.label}</label><div class="form-fields">${f.html}</div>`;
                    f.bind(g.querySelector("input, select"));
                    fs.appendChild(g);
                }
                detailsTab.appendChild(fs);
            }
        };

        injectConditionFieldsets();

        // status 選択を群(BS/戦闘不能/肉体/精神/社会)へグループ化する。
        // 描画後に option を動かすと <multi-select> が壊れる。そこで Foundry の
        // ファクトリ createMultiSelectInput で optgroup 構成済みの要素を作って置換する。
        // 失敗時は既定の選択欄にフォールバック(絶対に壊さない)。変更時は statuses を即永続化(再注入で欄即出)。
        const persist = (el) => async () => {
            if (isEnchmnt) return;
            const v = el.value;
            const ids = Array.isArray(v) ? v : (v ? [v] : []);
            await app.document?.update({ statuses: ids });
        };
        let boundCtrl = statusCtrl;
        if (statusCtrl) {
            try {
                const groups = Object.values(CONDITION_GROUP_LABELS);
                const options = Object.entries(CONDITION_KINDS).map(([id, def]) => ({
                    value: id, label: def.label, group: CONDITION_GROUP_LABELS[def.group] ?? "",
                }));
                const grouped = foundry.applications.fields.createMultiSelectInput({
                    name: statusCtrl.getAttribute("name") || "statuses",
                    type: "multi", options, groups, value: [...(app.document?.statuses ?? [])],
                });
                statusCtrl.replaceWith(grouped);
                boundCtrl = grouped;
            } catch (e) {
                console.warn("Tokyo NOVA: status のグループ化に失敗、既定の選択欄を使用します。", e);
                boundCtrl = statusCtrl;
            }
            boundCtrl.addEventListener("change", persist(boundCtrl));
        }
        syncModeFields();
    });

    // コンディション(BS)のステータスを外したら、その kind の効果値フラグを後始末する。
    // statuses から消えた kind の flags.tokyo-nova-axleration.conditions[<kind>] を削除する。
    // (AE 自体の削除時はフラグごと消えるため対象外。複数状態 AE から1つ外した場合などが対象。)
    Hooks.on("preUpdateActiveEffect", (effect, changes) => {
        if (changes.type === "enchantment" || isEnchantment(effect)) return;
        if (!("statuses" in changes)) return;
        const perKind = effect.flags?.[SYSTEM_ID]?.conditions;
        if (!perKind) return;
        const next = new Set(changes.statuses ?? []);
        for (const kind of Object.keys(perKind)) {
            if (!next.has(kind)) {
                changes.flags ??= {};
                changes.flags[SYSTEM_ID] ??= {};
                changes.flags[SYSTEM_ID].conditions ??= {};
                changes.flags[SYSTEM_ID].conditions[kind] = forcedDeletion();
            }
        }
    });

    // 状態カスケード: inflicts を持つ状態(負傷等)が付与されたら、指定の別状態を自動付与する。
    // 付与する別状態は **状態のみ(changes なし=コンディション)** で、ダメージ/カスケード由来は
    // hideFromList=true で AE 本体をリスト非表示(状態アイコンは出る・供給元が浮かない)。
    // inflicts 先の状態は inflicts を持たないため循環しない。生成は付与した本人(userId)のみが行う。
    // 受けたシーンの刻印(神業の治癒): 状態(コンディション)は「どのアクトの何シーン目に受けたか」を
    // 持つ。《腹心》《人命救助》の「完全死亡・精神崩壊はそのシーンで受けたものしか」・《黄泉還り》の
    // 「そのシーン中に受けたダメージしか」を判定する材料。付与経路(ダメージ・カスケード・RL 任意付与・
    // 手動)を問わず生成時の一点で刻む。アクト外(actId 空)は番号だけになり、比較側は不明を通す
    Hooks.on("preCreateActiveEffect", (effect) => {
        if (!getConditionKinds(effect).length) return;
        if (effect.flags?.[SYSTEM_ID]?.receivedScene) return;
        const st = getSessionState();
        effect.updateSource({ [`flags.${SYSTEM_ID}.receivedScene`]: {
            act: st.actId || null, number: Number.isFinite(st.sceneNumber) ? st.sceneNumber : null,
        } });
    });
}
