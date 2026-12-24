/**
 * @fileoverview アウトフィットシートで、値やフラグの切り替えによって非表示になる項目。
 *
 * 値やフラグを切り替えて非表示になったパラメータは初期値へ戻す。
 * シートの更新はすべて、変更後の状態でこの表を評価して戻す(TokyoNovaItemSheet#_withHiddenResets)。
 *
 * **表示条件の正本はテンプレート**(templates/item/outfit-sheet.hbs と、ヘッダーの状態トグルを
 * 組み立てる TokyoNovaOutfitSheet#_onRender)。ここはそれと同じ条件の写しなので、テンプレートの
 * {{#if}} やトグルの出し分けを変えたらここも合わせる。
 * 対象は「アイテムの中で切り替えられる状態」(分類・フラグ・モード・部位行の種別・合成元)で
 * 隠れる項目。アイテムの型は作成時に決まり変えられないので、型だけで出ない項目(例: 住宅施設の
 * 危険値・電脳制御値)はここでは扱わない。編集モードでだけ出る入力も対象外(状態ではない)。
 *
 * value を持たない項目はスキーマの初期値へ戻す(シート側で解決する。その型に無い項目は飛ばされる)。
 * 行の配列(部位・副分類・スロット)は、行の中を戻した配列を value として返す。
 */

import { selectedPartRows, partIsOptional, partRequirement } from "../data/item/part-helpers.mjs";

/** {mode, value} の値は mode が「数値」のときだけ出る(アウトフィット共通と型ごとの項目) */
const MODE_VALUE_KEYS = ["buy", "preserveExp", "hide", "appearancePenalty", "hack",
    "guardValue", "controlMod", "cycle", "combatSpeedMod", "speedFactor", "passenger"];

/** 部位行の初期値(スキーマの part 要素の初期値) */
const PART_ROW_INITIAL = Object.freeze({
    value: "", partKey: "", slots: 1, refSubKind: "none",
    hostMajor: "", hostMinor: "", hostMinorExclude: false, hostFeature: "", hostKey: "",
});

/** 部位行の実効種別(解説参照は実部位の種別で欄を出し分ける) */
const effectivePartKind = row => (row?.kind === "reference" ? (row.refSubKind ?? "none") : row?.kind);

/**
 * 部位「-」(準備できない)か。データモデルの派生(outfit-base.mjs prepareDerivedData)と同じ判定。
 * @param {object} system
 * @returns {boolean}
 */
export function isPartlessSystem(system) {
    const rows = selectedPartRows(system);
    return !rows.some(r => partIsOptional(r, system.partOptional))
        && !(system.partOptional && !rows.length)
        && !rows.some(r => r?.kind && r.kind !== "none");
}

/**
 * オプション(部位にオプションがある)か。データモデルの派生 isOption と同じ判定。
 * @param {object} system
 * @returns {boolean}
 */
export function isOptionSystem(system) {
    return selectedPartRows(system).some(r => effectivePartKind(r) === "option");
}

/** 部位行の中で、種別で出ない欄を戻した行(変わらなければ同じ行) */
function resetPartRow(row) {
    if (!row || typeof row !== "object") return row;
    const eff = effectivePartKind(row);
    const hidden = [];
    if (row.kind !== "reference") hidden.push("refSubKind");
    if (eff !== "bodyPart" && eff !== "other") hidden.push("value");
    if (eff !== "bodyPart") hidden.push("partKey");
    if (eff !== "bodyPart" && eff !== "option") hidden.push("slots");
    if (eff !== "option") hidden.push("hostMajor", "hostMinor", "hostMinorExclude", "hostFeature", "hostKey");
    const changes = hidden.filter(k => row[k] !== undefined && row[k] !== PART_ROW_INITIAL[k]);
    if (!changes.length) return row;
    return { ...row, ...Object.fromEntries(changes.map(k => [k, PART_ROW_INITIAL[k]])) };
}

/** 配列の各行に fn を当て、どれかが変わったら新しい配列を返す(変わらなければ null) */
function mapRows(list, fn) {
    if (!Array.isArray(list)) return null;
    const next = list.map(fn);
    return next.some((r, i) => r !== list[i]) ? next : null;
}

/**
 * 合成の表示条件に要る情報。
 * @typedef {object} OutfitEnv
 * @property {string} [type] アイテムの型
 * @property {?Set<string>} [combineParamKeys] 合成元が両方そろっているとき、食い違う(選択欄が出る)
 *   パラメータのキー。合成元の中身を引けないときは null(その場合は合成元の有無だけで判断する)
 * @property {boolean} [optionByEffect] 効果で、ほかのアウトフィットに装備するものへ変わっているか(装備先の欄が出る)
 */

/**
 * 変更後のアウトフィットの system で、非表示になっている項目を返す。
 * @param {object} system 変更を反映した後の system(素の値)
 * @param {OutfitEnv} [env]
 * @returns {Array<{path: string, value?: *}>} path は system からの相対パス。value が無い項目はスキーマの初期値へ戻す
 */
export function hiddenOutfitFields(system, env = {}) {
    const s = system ?? {};
    const out = [];
    const add = (path, value) => out.push(value === undefined ? { path } : { path, value });

    // 見出し・分類
    if (!s.isConsumption) { add("quantity.value"); add("quantity.max"); }
    if (s.majorCategory !== "other") add("majorCategoryOther");
    if (s.minorCategory !== "other") add("minorCategoryOther");
    const categories = mapRows(s.additionalCategories, row => {
        if (!row || typeof row !== "object") return row;
        const majorOther = row.major === "other" ? row.majorOther : "";
        const minorOther = row.minor === "other" ? row.minorOther : "";
        return (majorOther ?? "") === (row.majorOther ?? "") && (minorOther ?? "") === (row.minorOther ?? "")
            ? row : { ...row, majorOther, minorOther };
    });
    if (categories) add("additionalCategories", categories);
    if (env.type === "general" && s.minorCategory !== "extra") add("extraActorRef");

    // ヘッダーの状態トグル(分類と部位で出し分け)
    const isBackground = s.minorCategory === "background";
    if (s.minorCategory === "housingOption" || s.minorCategory === "housingAccessory" || isBackground) add("isCarrying");
    if (isBackground || isPartlessSystem(s)) add("isPrepared");
    if (s.majorCategory === "service") { add("isMalfunction"); add("isDestroyed"); }

    // 特性
    if ((s.derivedDataRefs?.length ?? 0) > 0) add("isDerivedData"); // 派生元は自身が派生データではない
    if (!s.isShiki) add("shikiType");

    // 数値パラメータ: モードが「数値」以外なら値を戻す
    for (const key of MODE_VALUE_KEYS) {
        if (s[key] && typeof s[key] === "object" && s[key].mode !== "value") add(`${key}.value`);
    }
    // 危険値は住宅オプション・住宅アクセサリでは欄ごと出ない
    if (s.minorCategory === "housingOption" || s.minorCategory === "housingAccessory") {
        add("appearancePenalty.mode"); add("appearancePenalty.value");
    }
    if (s.defence && s.defence.mode !== "value") {
        add("defence.S_defence"); add("defence.P_defence"); add("defence.I_defence");
    }
    if (s.attack && s.attack.damageType === "reference") add("attack.value");

    // 武器: 射程の上限・FA値・残弾
    if (s.range && s.range.min === "none") add("range.max");
    if (!s.isFullAuto) add("FAValue");
    if (env.type === "weapon" && !s.isRangedWeapon) add("ammo.isLimit");
    if (env.type === "weapon" && !(s.isRangedWeapon && s.ammo?.isLimit)) { add("ammo.spent"); add("ammo.max"); }
    // 武器のダメージ修正の対象条件: 指定はスタイル・ワークスのとき、「有効・無効」は条件があるとき
    if (s.damageBonusSelfCondition) {
        const kind = s.damageBonusSelfCondition.kind ?? "none";
        if (!["style", "works"].includes(kind)) add("damageBonusSelfCondition.key");
        if (kind === "none") add("damageBonusSelfCondition.mode");
    }

    // 住宅施設: セキュリティはモードが「数値」のときだけ
    if (s.cyberSecurityMode !== undefined && s.cyberSecurityMode !== "value") add("cyberSecurity");
    if (s.analogSecurityMode !== undefined && s.analogSecurityMode !== "value") add("analogSecurity");

    // スロット: 数はモードが「数値」のときだけ
    const slots = mapRows(s.slots, row => (row?.count && row.count.mode !== "value" && (row.count.value ?? 0) !== 0
        ? { ...row, count: { ...row.count, value: 0 } } : row));
    if (slots) add("slots", slots);

    // 使用回数: 回数・種別は「使用回数制限」がオンのときだけ
    if (!s.uses?.isLimit) { add("uses.type"); add("uses.max"); add("uses.spent"); add("uses.extraLimits"); }

    // 部位: 行の中は種別しだい。選択候補は「選択」の行があるときだけ。装備先はオプションのときだけ
    const part = mapRows(s.part, resetPartRow);
    if (part) add("part", part);
    const hasPartChoices = (Array.isArray(s.part) ? s.part : [])
        .some(r => r?.kind !== "none" && partRequirement(r, s.partRelation) === "or");
    if (!hasPartChoices) add("partOrChoice");
    if (!isOptionSystem(s) && !env.optionByEffect) { add("parentItemId"); add("parentSlotKind"); }
    else if (!s.parentItemId) add("parentSlotKind");

    // コンバイナー: 外見の選択は合成元ごと、食い違うパラメータの選択は合成元が両方あって食い違うときだけ
    if (s.combine) {
        const { source1, source2, appearance } = s.combine;
        if (appearance === "2" && !source2) add("combine.appearance");
        for (const key of Object.keys(s.combine.params ?? {})) {
            const shown = !!source1 && !!source2 && (!env.combineParamKeys || env.combineParamKeys.has(key));
            if (!shown) add(`combine.params.${key}`);
        }
    }
    return out;
}
