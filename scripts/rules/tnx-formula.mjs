/**
 * @fileoverview 式評価ヘルパー(正本 Check_Rules「差分値」)。
 *
 * 判定結果コンテキストを式に供給し、Foundry Roll の**ダイスなし決定的評価**で解決する
 * (initiative の `@system.combatSpeed.displayTotal` と同じ流儀)。
 * 公開キー: **`@diff`(差分値)・`@achievement`(達成値)**。
 * 数値・算術式・参照キーを含む式は機械適用し、評価不能なもの(自由文・ダイスを含む式・
 * 構文エラー)は null を返して呼び出し側が「表示のみ+手動修正」扱いにする。
 *
 * 消費者: 判定ボーナス・ダメージ修正(式の行/専用欄)、
 * FS 進行判定(`floor(@diff / 10) + 進行修正`)など、式を持つ全機構。
 */

import { resolveItemNameByKey } from "../core/identification.mjs";
import { publicAbilityData } from "./ae-public-keys.mjs";
import { formulaReferenceKeys } from "./formula-duplicates.mjs";
import { OUTFIT_TYPES } from "../data/item/outfit-categories.mjs";
import { targetStyleWorksKeys, targetStateFacts, conditionTextMet, countPreparedOutfits, countSkills, partSlotCount,
    countOthersInCut } from "../data/item/helpers.mjs";
import { isWetActor } from "./conditions.mjs";
import { targetConditionApplies, targetConditionNote } from "./target-condition.mjs";
import { loadSkillChoices, STYLE_PACK, ORGANIZATION_PACK } from "../dictionary/skill-dictionary.mjs";
import { preparedVehicle } from "../session/vehicle-state.mjs";
import { effectiveUnarmedGuardValue } from "./parry-weapons.mjs";

/**
 * 判定結果(checkResult.result)から式評価用のデータオブジェクトを作る(Foundry 非依存)。
 * card=判定に使用したカードの値(N◎VA数字)。カードプレイ後(判定ボーナス評価時)から
 * 参照できる(diff/achievement は判定確定後のみ=それ以前は 0)。
 * consumed=用途の消費行で実際に消費した点数(行の配列番号ごと)。`@consumed.<行番号>` で読む。
 * @param {{diff?: number|null, achievement?: number|null, cardValue?: number|null, consumed?: object}} result
 * @returns {{diff: number, achievement: number, card: number, consumed: object}}
 */
export function buildCheckFormulaData(result) {
    return {
        diff:        Number.isFinite(result?.diff) ? result.diff : 0,
        achievement: Number.isFinite(result?.achievement) ? result.achievement : 0,
        card:        Number.isFinite(result?.cardValue) ? result.cardValue : 0,
        consumed:    { ...(result?.consumed ?? {}) },
    };
}

/**
 * 判定/ダメージの式に供給する評価データを組み立てる(* 「AE で参照できる値は式でも参照できるべき」)。アクターのロールデータ(`getRollData()`)を
 * 基に、判定結果(`@diff`/`@achievement`)と供給元アイテム(`@item.system.*`)を重ねる。
 * ロールデータは AE と同じ `system.*` パスを `@system.*` として公開する(initiative の
 * `@system.combatSpeed.displayTotal` と同じ流儀)。加えて**アクターの全アイテムを識別キーで引ける**
 * よう `@item.<識別キー>.system.*` を公開する(技能レベル `@item.<key>.system.level`・武器攻撃力
 * `@item.<key>.system.attack.value`・危険値等・そのアイテムに AE で乗せられる全キー。例:
 * 「選んだ武器の攻撃力をダメージに加算」＝ダメージ修正の式に `@item.<武器の識別キー>.system.attack.value`)。
 * @param {Actor|null} actor
 * @param {{diff?: number|null, achievement?: number|null}|null} [result] 判定結果(判定前は null)
 * @param {object|null} [bearer] AE 値の相対参照用(効果が乗るアイテム)。判定/ダメージの式では null
 * @param {Actor|null} [target] 攻撃対象(防御側)。**ダメージの式でのみ**供給する。`@target.system.*`
 *   (対象の実効値・AE 込み)と `@target.style.<識別キー>` / `@target.works.<組織キー>`(対象が持てば
 *   1・なければ 0＝欠損キーも 0)を公開する。判定・AE 値では null。
 * @returns {object} evaluateFormula に渡す data
 */
function toSafeItemRefKey(key) {
    const raw = String(key ?? "").trim();
    if (!raw) return "";
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(raw)) return raw;
    return `item_${raw.replace(/[^A-Za-z0-9_$]/g, "_")}`;
}

export function buildFormulaData(actor, result = null, bearer = null, target = null) {
    const data = { ...(actor?.getRollData?.() ?? {}) };
    // v13 の標準 getRollData は system 自体を返す。公開する @system.* も補う。
    if (actor?.system) data.system ??= actor.system;
    if (result) Object.assign(data, buildCheckFormulaData(result));
    // @item.<識別キー>.system.* : アクターの任意アイテムを識別キーで参照(system 全体)
    // ルール計算で使う `levelTotal` などの派生値も拾えるよう、素の `system` ではなく
    // `getRollData()` に寄せた `system` を優先して供給する。判定バフではこの参照が重要。
    // 既存のルートエイリアスも保持する。Roll の @ 参照は数字・ハイフンを含む
    // ドット区切りのパスを直接読めるため、入力式を JavaScript の bracket 記法には変換しない。
    const items = {};
    for (const it of (actor?.items ?? [])) {
        const key = it?.system?.identificationKey;
        if (!key) continue;
        const rollData = it?.getRollData?.() ?? {};
        const system = rollData.system ?? it.system ?? {};
        items[key] = { system };
        const safeKey = toSafeItemRefKey(key);
        if (safeKey && safeKey !== key) data[safeKey] = { system };
    }
    // AE 値用の相対参照: @item.self=効果が乗るアイテム自身・
    // @item.parent=その親(装備先ホスト・parentItemId)。判定/ダメージの式では bearer なし。
    if (bearer) {
        const bearerSystem = bearer?.getRollData?.()?.system ?? bearer?.system ?? {};
        items.self = { system: bearerSystem };
        const parentId = bearerSystem?.parentItemId ?? bearer?.system?.parentItemId;
        const parent = parentId ? actor?.items?.get(parentId) : null;
        if (parent) {
            const parentRollData = parent?.getRollData?.() ?? {};
            items.parent = { system: parentRollData.system ?? parent.system ?? {} };
        }
    }
    data.item = items;
    if (bearer && OUTFIT_TYPES.has(bearer.type)) {
        for (const [key, value] of Object.entries(outfitFormulaData(bearer.system))) {
            data.item[key] = value && typeof value === "object" && !Array.isArray(value)
                ? { ...data.item[key], ...value } : value;
        }
    }
    if (items.parent) data.parent = outfitFormulaData(items.parent.system);
    data.abilities = publicAbilityData(data.system ?? actor?.system);
    data.check = { achievement: data.achievement ?? 0, margin: data.diff ?? 0, card: data.card ?? 0 };
    data.skill = {};
    data.outfit = {};
    // スタイルレベル: ［SL］＝`@style.<スタイル識別キー>.level`。技能と同じく Item の保存構造
    // (`@item.<key>.system.level`)を式に出さない
    data.style = {};
    for (const it of (actor?.items ?? [])) {
        const key = it?.system?.identificationKey;
        if (!key) continue;
        const system = it.getRollData?.()?.system ?? it.system ?? {};
        if (["generalSkill", "styleSkill"].includes(it.type)) {
            data.skill[key] = { ...system, level: system.levelTotal ?? system.level, base: system.level };
        } else if (it.type === "style") {
            data.style[key] = { level: Number(system.level) || 0 };
        } else if (OUTFIT_TYPES.has(it.type)) {
            data.outfit[key] = outfitFormulaData(system);
        }
    }
    // 準備しているヴィークル(〈アイアンジャック〉「あなたが操縦するヴィークルの防御力が…8を超えて」)。
    // 準備していなければ防御力0(式が評価できなくならないように)
    const vehicle = typeof actor?.items?.find === "function" ? preparedVehicle(actor) : null;
    data.vehicle = vehicle ? outfitFormulaData(vehicle.system) : { defence: { S: 0, P: 0, I: 0 } };
    for (const k of ["S", "P", "I"]) data.vehicle.defence[k] = Number(data.vehicle.defence[k]) || 0;
    // アウトフィットタブの「攻撃で使用」「パリーで使用」の武器(〈堅牢なる盾〉「準備している武器ひとつの受け値」)。
    // 選んでいなければ生身(アウトフィットタブの表示と同じ値)
    const refs = actor?.system?.weaponRefs ?? {};
    const findItem = (id) => (id && typeof actor?.items?.find === "function" ? actor.items.find(i => i.id === id) : null);
    const flesh = {
        attack: { value: (Number(actor?.system?.baseAttack?.value) || 0) + (Number(actor?.system?.baseAttack?.mod) || 0) },
        guard: { value: effectiveUnarmedGuardValue(actor) },
    };
    const weaponData = (item) => {
        if (!item) return flesh;
        const d = outfitFormulaData(item.system);
        d.attack.value = Number(d.attack.value) || 0;
        d.guard.value = Number(d.guard.value) || 0;
        return d;
    };
    data.weapon = weaponData(findItem(refs.attackItemId));
    data["weapon-parry"] = weaponData(findItem(refs.parryItemId));
    // 数: @prepared.<絞り込み>(準備しているアイテム)・@skills.<絞り込み>(取得している技能)・
    // @partSlot.<部位キー>(部位の数)・@cut.others.prepared.<絞り込み>(カット進行に参加するほかの人数)。
    // 条件の self.prepared.* などと同じ数え方
    data.prepared = countReference(segs => countPreparedOutfits(actor, segs));
    data.skills = countReference(segs => countSkills(actor, segs));
    data.partSlot = countReference(segs => partSlotCount(actor, segs.join(".")));
    data.cut = { others: { prepared: countReference(segs => countOthersInCut(actor, segs)) } };
    if (target) data.target = buildTargetData(target);
    if (target) data.target.abilities = publicAbilityData(target.system);
    return data;
}

/**
 * 式の @ 参照で、ドットで区切った残りの語を受け取って数を返すもの。Foundry の式は参照を
 * `in` で確かめながら1語ずつたどり、たどり着いたものを文字列にして使うため、どの語にも
 * 「ある」と答えて語をためておき、文字列にするときに数える。読めない絞り込みは 0。
 * @param {(segs:string[]) => number} count
 * @param {string[]} [segs]
 * @returns {object}
 */
function countReference(count, segs = []) {
    const text = () => {
        const n = count(segs);
        return String(Number.isFinite(n) ? n : 0);
    };
    return new Proxy({}, {
        get: (_o, k) => {
            if (k === "toString" || k === "valueOf") return text;
            if (k === Symbol.toPrimitive) return () => Number(text());
            return typeof k === "string" ? countReference(count, [...segs, k]) : undefined;
        },
        has: (_o, k) => typeof k === "string",
    });
}

/** アウトフィット参照の正準値。自身・準備先・識別キー参照で共用する。 */
function outfitFormulaData(system = {}) {
    return {
        ...system,
        attack: { ...system.attack, value: system.attack?.total ?? system.attack?.value, base: system.attack?.value },
        guard: { value: system.guardValue?.total ?? system.guardValue?.value, base: system.guardValue?.value },
        defence: Object.fromEntries(["S", "P", "I"].map(k => [k, system.defence?.[`${k}_total`] ?? system.defence?.[`${k}_defence`]])),
        slot: Object.fromEntries((system.slots ?? []).map(s => [s.kind === "normal" ? "capacity" : s.kind,
            s.kind === "normal" ? s.count?.total ?? s.count?.value : { capacity: s.count?.total ?? s.count?.value }])),
    };
}

/**
 * `@target.*` のデータを組み立てる。`system.*` は対象の getRollData(AE 込み実効値)、
 * `style` / `works` は「対象が持てば 1・なければ 0」を返す Proxy(**欠損キーも 0**＝未所持スタイルを
 * 式で参照してもエラーにせず 0 として評価させる)。例: `@target.style.ayakashi * 5`。
 * `isWet` は対象がウェットなら 1・でなければ 0(式に修飾子として掛けて
 * 「ウェットが対象なら 0」を表現できる。例: `5 * (1 - @target.isWet)`)。
 * @param {Actor} target
 * @returns {object}
 */
function buildTargetData(target) {
    const td = { ...(target.getRollData?.() ?? {}) };
    const { styles, works } = targetStyleWorksKeys(target);
    const flag = (list) => {
        const set = new Set(list);
        // Foundry の getProperty は値を読む前に `in` で有無を確かめるため、has でもどの名前も「ある」と答える
        return new Proxy({}, {
            get: (_o, k) => (typeof k === "string" && set.has(k)) ? 1 : 0,
            has: (_o, k) => typeof k === "string",
        });
    };
    td.style = flag(styles);
    td.works = flag(works);
    td.isWet = isWetActor(target) ? 1 : 0;
    // 対象の受けているダメージ(条件 target.damage.* と同じ名前。エグゼキューター)
    td.damage = Object.fromEntries(["physical", "mental", "social"]
        .map(c => [c, Number(target.system?.[`${c}Damage`]?.value) || 0]));
    return td;
}

/**
 * 対象条件(target-condition.mjs)の照合コンテキストを対象アクターから解決する。
 * 対象なしは null(=ゲートしない)。
 * @param {Actor|null} target
 * @returns {{isWet: boolean, styles: string[], works: string[]}|null}
 */
function buildConditionContext(target, actor = null) {
    if (!target) return null;
    // 対象条件「条件」: 条件の文を、修正を与える人(self.*)とこの対象(target.*)で読む
    const facts = targetStateFacts(target, actor);
    return { isWet: isWetActor(target), ...targetStyleWorksKeys(target),
        conditionMet: (text) => conditionTextMet(text, { bearer: actor }, { target: facts }) };
}

/**
 * 対象条件の注記に使う表示名を識別キーから逆引きする(生キー表示禁止の規約)。
 * 所持アイテム(対象→行使側)→辞典(スタイル/組織)の順で解決する。
 * @param {{kind?: string, key?: string}} cond
 * @param {Actor|null} target
 * @param {Actor|null} actor
 * @param {Record<string,string>|null} dictNames
 * @returns {Promise<string>}
 */
async function conditionKeyLabel(cond, target, actor, dictNames) {
    if (cond?.kind !== "style" && cond?.kind !== "works") return "";
    const key = cond?.key ?? "";
    const own = resolveItemNameByKey(target, key, null) || resolveItemNameByKey(actor, key, dictNames);
    if (own) return own;
    const pack = cond.kind === "style" ? STYLE_PACK : ORGANIZATION_PACK;
    const names = await loadSkillChoices([pack]).catch(() => null);
    return names?.[key] || "";
}

/**
 * Foundry Roll の参照は JavaScript の式ではなくドット区切りのパス。
 * 数字始まり・ハイフンを含むキーもそのまま渡す(bracket 記法は @item で途切れる)。
 * @param {string} formula
 * @returns {string}
 */
export function normalizeFormulaItemRefs(formula) {
    if (typeof formula !== "string") return formula;
    return formula.trim();
}

/**
 * 式を**同期**で決定的評価する(AE 値の評価用・`prepareDerivedData` は同期のため)。
 * 数値は Roll を介さず即返し、`@…` を含む決定的式は `Roll.evaluateSync` で解く。ダイス・構文エラー・
 * 評価不能は null。
 * @param {string} formula
 * @param {object} data 参照キーのデータ(buildFormulaData の結果等)
 * @returns {number|null}
 */
export function evaluateFormulaSync(formula, data = {}) {
    const plain = parsePlainNumber(formula);
    if (plain !== null) return plain;
    const f = normalizeFormulaItemRefs(String(formula ?? "").trim());
    if (!f) return null;
    try {
        const roll = new Roll(f, data);
        if (!roll.isDeterministic) return null; // ダイスを含む式は機械適用しない
        roll.evaluateSync({ strict: false });
        return Number.isFinite(roll.total) ? roll.total : null;
    } catch {
        return null;
    }
}

/**
 * 実行時 AE ボーナスの集計に渡す値評価関数。数値リテラルと式を同じ経路で扱う。
 * 各効果の保持元を使うため、所持アイテム参照に加え @item.self / @item.parent も解決できる。
 * ヘルパー層へ注入し、集計の純ロジックから Foundry Roll への依存を分離する。
 * @param {Actor|null} actor
 * @returns {(value: string, effect: object) => number|null}
 */
export function createEffectBonusEvaluator(actor, { result = null, target = null, withReferences = false } = {}) {
    const evaluate = (value, effect) => {
        const plain = parsePlainNumber(value);
        if (plain !== null) return plain;
        return evaluateFormulaSync(value, buildFormulaData(actor, result, effect?.bearer, target));
    };
    if (withReferences) evaluate.describe = (formula, effect) => ({
        referenceKeys: formulaReferenceKeys(formula, { actor, bearer: effect?.bearer, target }),
        stackable: effect?.stackable === true,
    });
    return evaluate;
}

/**
 * 判定ボーナス/ダメージ修正の**行の配列**を評価し、合計と内訳(供給元名つき)を返す。
 * 各行 = { formula, source(識別キー) }。**source は帰属表示だけ**に使い(式の参照とは独立)、内訳の
 * 表示名は**逆引きしたアイテムの現在名**(生キーは表示しない・供給元なしは "用途")。式は
 * `@system.*`・`@item.<識別キー>.system.*`・(結果があれば)`@diff`/`@achievement` を参照できる。
 * 評価不能・0 は除外。
 * 行の対象条件(targetCondition)は対象が解決済みのときだけゲートし、無効化された行は
 * **0 の行 + 無効化理由(note)** として内訳に残す(黙って落とさない。名前と note の組み立ては表示側)。
 * @param {Array<{formula:string, source:string, targetCondition?:object}>} rows
 * @param {Actor|null} actor
 * @param {{diff?:number|null, achievement?:number|null}|null} [result] 判定結果(判定前は null)
 * @param {Record<string,string>|null} [dictNames] 辞典フォールバック名
 * @param {Actor|null} [target] 攻撃対象(ダメージ修正で `@target.*` を参照する場合。判定では null)
 * @param {object|null} [bearer] 用途の親アイテム(`@item.self` を式で参照可にする)
 * @param {{withReferences?: boolean, when?: (text: string, row: object) => boolean}} [options]
 *   when=行の条件(row.when。武器の欄の「条件」。効果のキーの [ ] の中と同じ書き方)の確かめ方。判定・ダメージの
 *   文脈を持つ呼ぶ側が渡す。渡されなければ、条件のある行は乗らない(文脈の無いところの効果の条件と同じ)
 * @returns {Promise<{total:number, sources:Array<{name:string, value:number, note?:string}>}>}
 *   note=対象条件・行の条件で無効化された理由(あれば。表示側が名前と併せて出す)
 */
export async function evaluateBonusRows(rows, actor, result = null, dictNames = null, target = null, bearer = null, { withReferences = false, when = null } = {}) {
    let total = 0;
    const sources = [];
    const data = buildFormulaData(actor, result, bearer, target); // @item/@target は全行で共通
    const condCtx = buildConditionContext(target, actor);         // 対象条件も全行で共通
    for (const row of (rows ?? [])) {
        const val = await evaluateFormula(row?.formula, data);
        if (!Number.isFinite(val)) continue;
        // label=そのまま表示する固定ラベル(システム供給の行・例=登場判定の危険値)。
        // source=識別キー(逆引きした現在名で帰属)
        const name = row?.label || resolveItemNameByKey(actor, row?.source, dictNames) || "用途";
        const text = String(row?.when ?? "").trim();
        if (text && !(when?.(text, row) === true)) {
            sources.push({ name, value: 0, note: "条件に合わない" });
            continue;
        }
        if (!targetConditionApplies(row?.targetCondition, condCtx)) {
            // 無効化された行は落とさず 0 で残し、理由を note に添える(表示側が名前と組んで出す)
            const keyLabel = await conditionKeyLabel(row?.targetCondition, target, actor, dictNames);
            sources.push({ name, value: 0, note: targetConditionNote(row?.targetCondition, keyLabel) });
            continue;
        }
        if (val === 0) continue;
        total += val;
        sources.push({ name, value: val, ...(withReferences ? {
            referenceKeys: formulaReferenceKeys(row.formula, { actor, bearer, target }), stackable: row.stackable === true,
        } : {}) });
    }
    return { total, sources };
}

/**
 * 用途自身の修正値(専用欄・checkBonusSelf / damageBonusSelf)を評価する。供給元つきの
 * 追加行(evaluateBonusRows)とは別枠の、その用途の親アイテムが持つ修正値。式では `@item.self`＝
 * 親アイテムを参照でき、台帳の帰属名は**親アイテム名**(bearer.name・なければ "用途")。
 * 対象条件(condition)は evaluateBonusRows の行条件と同じゲート——対象解決済みで
 * 無効なら**注記つき 0 行**を返す(内訳に「なぜ 0 か」を残す)。
 * @param {string} formula
 * @param {Actor|null} actor
 * @param {{diff?:number|null, achievement?:number|null}|null} [result]
 * @param {Actor|null} [target] 攻撃対象(ダメージ側で `@target.*`)
 * @param {object|null} [bearer] 用途の親アイテム(`@item.self`・帰属名)
 * @param {object|null} [condition] 対象条件(damageBonusSelfCondition・{kind,mode,key})
 * @returns {Promise<{name:string, value:number, note?:string}|null>} 評価不能・0 は null。
 *   対象条件で無効化された場合は value=0 と note(無効化理由)を返す
 */
export async function evaluateSelfBonus(formula, actor, result = null, target = null, bearer = null, condition = null, { withReferences = false, stackable = false } = {}) {
    const data = buildFormulaData(actor, result, bearer, target);
    const val = await evaluateFormula(formula, data);
    if (!Number.isFinite(val) || val === 0) return null;
    if (!targetConditionApplies(condition, buildConditionContext(target, actor))) {
        const keyLabel = await conditionKeyLabel(condition, target, actor, null);
        return { name: bearer?.name || "用途", value: 0, note: targetConditionNote(condition, keyLabel) };
    }
    return { name: bearer?.name || "用途", value: val, ...(withReferences ? {
        referenceKeys: formulaReferenceKeys(formula, { actor, bearer, target }), stackable,
    } : {}) };
}

/**
 * 純数値の速判定(Foundry 非依存)。数値でなければ null。
 * @param {string} formula
 * @returns {number|null}
 */
export function parsePlainNumber(formula) {
    const f = String(formula ?? "").trim();
    if (!f) return null;
    return /^[+-]?\d+(\.\d+)?$/.test(f) ? Number(f) : null;
}

/**
 * 式を決定的に評価する。`@diff` / `@achievement` 等の参照キーは data から解決する。
 * @param {string} formula 式(例: "2 + @diff")
 * @param {object} data    参照キーのデータ(buildCheckFormulaData の結果等)
 * @returns {Promise<number|null>} 評価値。評価不能(自由文・ダイス含み・構文エラー)は null
 */
export async function evaluateFormula(formula, data = {}) {
    const plain = parsePlainNumber(formula);
    if (plain !== null) return plain;
    const f = normalizeFormulaItemRefs(String(formula ?? "").trim());
    if (!f) return null;
    try {
        const roll = new Roll(f, data);
        if (!roll.isDeterministic) return null; // ダイスを含む式は機械適用しない(表示のみ)
        await roll.evaluate();
        return Number.isFinite(roll.total) ? roll.total : null;
    } catch {
        return null;
    }
}
