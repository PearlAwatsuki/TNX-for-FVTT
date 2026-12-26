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
import { splitFormulaOverrides } from "./formula-override-syntax.mjs";
import { OUTFIT_TYPES } from "../data/item/outfit-categories.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { bracketAttackGain, targetStyleWorksKeys, targetStateFacts, conditionTextMet, countPreparedOutfits, countMatchingOutfits, countSkills, partSlotCount, actorUnderEffectFrom,
    countOthersInCut, checkEffectBuffs, gatherFormulaValueSources } from "../data/item/helpers.mjs";
import { isActorInStartedCombat } from "../data/helpers.mjs";
import { CONDITION_KINDS, getEffectiveConditions, isWetActor } from "./conditions.mjs";
import { targetConditionApplies, targetConditionNote } from "./target-condition.mjs";
import { loadSkillChoices, STYLE_PACK, ORGANIZATION_PACK } from "../dictionary/skill-dictionary.mjs";
import { preparedVehicle } from "../session/vehicle-state.mjs";
import { effectiveUnarmedGuardValue } from "./parry-weapons.mjs";
import { choiceValues, substituteChoiceChanges } from "./item-choices.mjs";

/**
 * 判定結果(checkResult.result)から式評価用のデータオブジェクトを作る(Foundry 非依存)。
 * card=判定に使用したカードの値(N◎VA数字)。カードプレイ後(判定ボーナス評価時)から
 * 参照できる(diff/achievement は判定確定後のみ=それ以前は 0)。
 * consumed=用途の消費行で実際に消費した点数(行の配列番号ごと)。`@consumed.<行番号>` で読む。
 * fumble=判定がファンブルなら1(`@check.fumble`。〈ラッキーストライク〉「ファンブルした場合、逆にダメージに－［カードの数字］」)。
 * @param {{diff?: number|null, achievement?: number|null, cardValue?: number|null, consumed?: object, fumble?: boolean}} result
 * @returns {{diff: number, achievement: number, card: number, consumed: object, fumble: number}}
 */
export function buildCheckFormulaData(result) {
    return {
        diff:        Number.isFinite(result?.diff) ? result.diff : 0,
        achievement: Number.isFinite(result?.achievement) ? result.achievement : 0,
        card:        Number.isFinite(result?.cardValue) ? result.cardValue : 0,
        consumed:    { ...(result?.consumed ?? {}) },
        fumble:      result?.fumble === true ? 1 : 0,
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

/** アクトの間にシーンに登場した回数(進行の状態 appearanceCounts。読めなければ 0) */
function appearanceCountOf(actor) {
    try {
        const state = globalThis.game?.settings?.get?.(SYSTEM_ID, "sessionState");
        return Math.max(0, Math.trunc(Number(state?.appearanceCounts?.[actor?.id]) || 0));
    } catch { return 0; }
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
    // 効果を持つ技能・アイテムの選ぶ欄で選んだアイテムの値(全弾集中「＋［選択した搭載兵器の攻撃力］」・
    // 疾き盾「［選択した武器の受け値］か［選択した防具もっとも高い防御力］」)。無い値・選んでいない欄は0
    data.chosen = chosenFormulaData(actor, bearer);
    // アクトの間にシーンに登場した回数(怪盗「＋［アクトの間、あなたがシーンに登場した回数］」)。経験点の登場シーンと同じ記録
    data.appearances = appearanceCountOf(actor);
    data.abilities = publicAbilityData(data.system ?? actor?.system);
    data.check = { achievement: data.achievement ?? 0, margin: data.diff ?? 0, card: data.card ?? 0, fumble: data.fumble ?? 0 };
    data.skill = {};
    data.outfit = {};
    // スタイルレベル: ［SL］＝`@style.<スタイル識別キー>.level`。技能と同じく Item の保存構造
    // (`@item.<key>.system.level`)を式に出さない
    data.style = {};
    // アウトフィットを id で読む(選択の欄で選んだアイテム＝`@outfitId.{choice.a}.attack.value`)
    data.outfitId = {};
    for (const it of (actor?.items ?? [])) {
        if (it?.id && OUTFIT_TYPES.has(it.type)) data.outfitId[it.id] = outfitFormulaData(it.getRollData?.()?.system ?? it.system ?? {});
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
    // 準備していなければ防御力・SF・攻撃力は0(スマグラー「「SF」などヴィークルの値が必要な場合、0とする」)
    data.vehicle = vehicle ? outfitFormulaData(vehicle.system)
        : { defence: { S: 0, P: 0, I: 0 }, speedFactor: { value: 0, total: 0 }, attack: { value: 0, base: 0 } };
    for (const k of ["S", "P", "I"]) data.vehicle.defence[k] = Number(data.vehicle.defence[k]) || 0;
    // 準備しているタップのサイクル(ブーストコード「攻撃力に＋［準備しているタップのサイクル］」)。
    // いくつも準備していれば大きいほう。準備していなければ0
    const taps = [...(actor?.items ?? [])].filter(i => i?.system?.minorCategory === "tap" && i.system?.isPrepared === true
        && i.system?.cycle?.mode !== "none");
    data.tap = { cycle: Math.max(0, ...taps.map(i => Number(i.system.cycle.total ?? i.system.cycle.value) || 0)) };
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
    // @weapons.<絞り込み>(この判定・攻撃に使った武器)。使った武器は判定・ダメージの文脈にあるので、ここでは 0(withUsedThings)
    data.weapons = countReference(() => 0);
    // @combined.<絞り込み>(組み合わせた技能。〈竜の御子〉「他のハイランダーのスタイル技能と組み合わせている場合」)も、同じく文脈から
    data.combined = countReference(() => 0);
    // @kind.<判定の種類>(この判定がその種類なら 1。rules/check-kinds.mjs)。種類も判定の文脈にあるので、ここでは 0
    data.kind = countReference(() => 0);
    // @effect.<識別キー>: その技能・アイテムの効果を受けていれば 1(〈隠された殺意〉＝@effect.trance)。条件の effect.* と同じ見方
    data.effect = countReference(segs => (actorUnderEffectFrom(actor, segs.join(".")) ? 1 : 0));
    data.partSlot = countReference(segs => partSlotCount(actor, segs.join(".")));
    // @cut.active: カット進行に参加していれば 1(〈曲芸式〉「情報収集判定とカット進行中は効果がない」)。条件の cut.active と同じ見方
    data.cut = { active: isActorInStartedCombat(actor) ? 1 : 0, others: { prepared: countReference(segs => countOthersInCut(actor, segs)) } };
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

/**
 * 判定・攻撃に使った武器(@weapons.<絞り込み>)と組み合わせた技能(@combined.<絞り込み>)の数・判定の種類(@kind.<種類>)を、
 * 文脈で読めるようにした評価データ。
 * この攻撃だけ括弧内の値になっている攻撃力(元力剣)は、@weapon.attack.value(〈絶刀〉〈盾打ち〉)にも入れる
 */
const withUsedThings = (data, actor, context) => ({ ...withAttackGain(data, actor, context),
    ...(context?.weaponIds?.length ? { weapons: countReference(segs => countMatchingOutfits(context.weaponIds.map(id => actor?.items?.get?.(id)), segs)) } : {}),
    ...(context?.skillKeys?.length ? { combined: countReference(segs => countSkills(actor, segs, context.skillKeys)) } : {}),
    ...(context?.checkKind ? { kind: countReference(segs => (segs.join(".") === context.checkKind ? 1 : 0)) } : {}) });

function withAttackGain(data, actor, context) {
    const id = actor?.system?.weaponRefs?.attackItemId;
    const gain = id && context?.overrides?.length && context.weaponIds?.includes(id) ? bracketAttackGain(actor.items?.get?.(id), context) : 0;
    return gain ? { ...data, weapon: { ...data.weapon, attack: { ...data.weapon.attack, value: data.weapon.attack.value + gain } } } : data;
}

/**
 * 技能・アイテム(bearer)の選ぶ欄ごとの、選んだアイテム(最初のひとつ)の値。攻撃力・受け値・防御力は無ければ0。
 * @param {?Actor} actor
 * @param {?Item} bearer
 * @returns {Object<string, object>}
 */
function chosenFormulaData(actor, bearer) {
    const defs = bearer?.flags?.[SYSTEM_ID]?.choices;
    if (!Array.isArray(defs)) return {};
    const out = {};
    for (const d of defs) {
        if (!d?.key) continue;
        const ids = [].concat(d.value ?? []);
        // 選んだ能力値(〈離れ業〉「＋［あなたの選択した能力値］」)
        if (d.kind === "ability") { out[d.key] = { value: Number(publicAbilityData(actor?.system)?.[ids[0]]?.value) || 0 }; continue; }
        // 決めた中から選ぶ欄の数(〈伝命〉「対象に選択したものと同じダメージを与える」)。数でなければ0
        if (d.kind === "option") { out[d.key] = { value: Number(ids[0]) || 0 }; continue; }
        // 技能の欄が持つ値は識別キー
        const chosen = ids.map(id => [...(actor?.items ?? [])].find(i => (d.kind === "skill" ? i?.system?.identificationKey : i?.id) === id)).filter(Boolean);
        const sysOf = (it) => it.getRollData?.()?.system ?? it.system ?? {};
        const it = chosen[0];
        const f = it ? outfitFormulaData(sysOf(it)) : {};
        const n = (v) => Number(v) || 0;
        // 選んだもの全部の危険値の合計(「なし」は0。即時換装の「登場判定修正の合計」)
        const penalty = (p) => (p?.mode === "none" ? 0 : n(p?.total ?? p?.value));
        out[d.key] = { ...f, attack: { ...f.attack, value: n(f.attack?.value) }, guard: { ...f.guard, value: n(f.guard?.value) },
            defence: { S: n(f.defence?.S), P: n(f.defence?.P), I: n(f.defence?.I) },
            appearancePenaltySum: chosen.reduce((sum, c) => sum + penalty(sysOf(c).appearancePenalty), 0),
            // 選んだ技能のレベル(〈パトロン〉「［組み合わせた〈コネ〉のレベル＋3］」)
            ...(d.kind === "skill" ? { level: n(it ? sysOf(it).levelTotal ?? sysOf(it).level : 0) } : {}) };
    }
    return out;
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
 * `condition.<種類>.magnitude` は受けているバッドステータスの強度(〈毒術〉＝`@target.condition.poison.magnitude`。
 * 受けていない・効果を無視しているときは0)。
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
    const received = getEffectiveConditions(target).filter(c => c.active && !c.effectIgnored);
    td.condition = Object.fromEntries(Object.entries(CONDITION_KINDS).filter(([, def]) => def.group === "bs")
        .map(([kind]) => [kind, { magnitude: Math.max(0, ...received.filter(c => c.kind === kind).map(c => Number(c.magnitude) || 0)) }]));
    return td;
}

/**
 * 対象条件(target-condition.mjs)の照合コンテキストを対象アクターから解決する。
 * 対象なしは null(=ゲートしない)。
 * @param {Actor|null} target
 * @returns {{isWet: boolean, styles: string[], works: string[]}|null}
 */
function buildConditionContext(target, actor = null, context = null) {
    if (!target) return null;
    // 対象条件「条件」: 条件の文を、修正を与える人(self.*)とこの対象(target.*)で読む
    const facts = targetStateFacts(target, actor);
    return { isWet: isWetActor(target), ...targetStyleWorksKeys(target),
        conditionMet: (text) => conditionTextMet(text, { bearer: actor }, { ...(context ?? {}), targets: null, target: facts }) };
}

/**
 * 対象条件の文の {choice.<欄>} を、その行を出した技能の選択項目で置き換える(〈ハンター〉＝選んだスタイル)。
 * 選んでいなければ、どの対象にも合わない条件にする。
 */
function resolveConditionChoice(cond, item) {
    if (cond?.kind !== "condition" || !/\{choice\./.test(String(cond.key ?? ""))) return cond;
    const [row] = substituteChoiceChanges([{ key: cond.key }], choiceValues(item));
    return row ? { ...cond, key: row.key } : { kind: "condition", mode: "only", key: "kind.none==1" };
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
 * Foundry Roll に渡す式。参照は JavaScript の式ではなくドット区切りのパスなので、数字始まり・ハイフンを含む
 * キーもそのまま渡す(bracket 記法は @item で途切れる)。上書き(@override.…)は数ではないので 0 にする。
 * @param {string} formula
 * @returns {string}
 */
export function normalizeFormulaItemRefs(formula) {
    if (typeof formula !== "string") return formula;
    return splitFormulaOverrides(formula).formula.trim();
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
 * @param {{result?:?object, target?:?Actor, withReferences?:boolean, context?:?object}} [options]
 *   context=この判定・攻撃の文脈(スタイル技能の効果の値を評価するときに、式の値を変える効果の条件と上書きを読む)
 * @returns {(value: string, effect: object) => number|null}
 */
export function createEffectBonusEvaluator(actor, { result = null, target = null, withReferences = false, context = null } = {}) {
    const evaluate = (value, effect) => {
        const plain = parsePlainNumber(value);
        if (plain !== null) return plain;
        const data = withAttackGain(buildFormulaData(actor, result, effect?.bearer, target), actor, context);
        return evaluateFormulaSync(value, effect?.bearer?.type === "styleSkill" ? styleSkillFormulaData(data, actor, context) : data);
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
 *   context=判定・ダメージの文脈(スタイル技能の行の式の値に足す効果の条件 combined.* を読む)
 *   ignoreNote=その行の修正を受けない理由(受けるなら空。〈不屈の盾〉)。受けない行は 0 にして理由を残す
 * @returns {Promise<{total:number, sources:Array<{name:string, value:number, note?:string}>}>}
 *   note=対象条件・行の条件で無効化された理由(あれば。表示側が名前と併せて出す)
 */
export async function evaluateBonusRows(rows, actor, result = null, dictNames = null, target = null, bearer = null, { withReferences = false, when = null, context = null, ignoreNote = null } = {}) {
    let total = 0;
    const sources = [];
    const baseData = withUsedThings(buildFormulaData(actor, result, bearer, target), actor, context); // @item/@target は全行で共通
    // スタイル技能の行は、式の値に足す効果を足した評価データで評価する(ロックンロール・アームドスカル)
    let styleData = null;
    const dataFor = (row) => {
        if (!isStyleSkillRow(row, actor, bearer)) return baseData;
        styleData ??= styleSkillFormulaData(baseData, actor, context);
        return styleData;
    };
    const condCtx = buildConditionContext(target, actor, context);         // 対象条件も全行で共通
    for (const row of (rows ?? [])) {
        // @chosen(選ぶ欄で選んだアイテムの値)は、その行を出した技能・武器の選ぶ欄を読む(全弾集中を組み合わせた攻撃)
        const rowBearer = /@chosen\b/.test(String(row?.formula ?? "")) && row?.origin?.itemId
            ? (actor?.items?.get?.(row.origin.itemId) ?? null) : null;
        const data = dataFor(row);
        const val = await evaluateFormula(row?.formula, rowBearer && rowBearer !== bearer
            ? { ...data, chosen: buildFormulaData(actor, result, rowBearer, target).chosen } : data);
        if (!Number.isFinite(val)) continue;
        // label=そのまま表示する固定ラベル(システム供給の行・例=登場判定の危険値)。
        // source=識別キー(逆引きした現在名で帰属)
        const name = row?.label || resolveItemNameByKey(actor, row?.source, dictNames) || "用途";
        const text = String(row?.when ?? "").trim();
        if (text && !(when?.(text, row) === true)) {
            sources.push({ name, value: 0, note: "条件に合わない" });
            continue;
        }
        const targetCondition = resolveConditionChoice(row?.targetCondition, actor?.items?.get?.(row?.origin?.itemId) ?? bearer);
        if (!targetConditionApplies(targetCondition, condCtx)) {
            // 無効化された行は落とさず 0 で残し、理由を note に添える(表示側が名前と組んで出す)
            const keyLabel = await conditionKeyLabel(targetCondition, target, actor, dictNames);
            sources.push({ name, value: 0, note: targetConditionNote(targetCondition, keyLabel) });
            continue;
        }
        if (val === 0) continue;
        const ignored = ignoreNote?.(val, row);
        if (ignored) {
            sources.push({ name, value: 0, note: ignored });
            continue;
        }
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
export async function evaluateSelfBonus(formula, actor, result = null, target = null, bearer = null, condition = null, { withReferences = false, stackable = false, context = null } = {}) {
    const base = withUsedThings(buildFormulaData(actor, result, bearer, target), actor, context);
    // スタイル技能の欄の式は、式の値に足す効果を足して評価する(ロックンロール・アームドスカル)
    const data = bearer?.type === "styleSkill" ? styleSkillFormulaData(base, actor, context) : base;
    const val = await evaluateFormula(formula, data);
    if (!Number.isFinite(val) || val === 0) return null;
    condition = resolveConditionChoice(condition, bearer);
    if (!targetConditionApplies(condition, buildConditionContext(target, actor, context))) {
        const keyLabel = await conditionKeyLabel(condition, target, actor, null);
        return { name: bearer?.name || "用途", value: 0, note: targetConditionNote(condition, keyLabel) };
    }
    return { name: bearer?.name || "用途", value: val, ...(withReferences ? {
        referenceKeys: formulaReferenceKeys(formula, { actor, bearer, target }), stackable,
    } : {}) };
}

/**
 * 式の値に足す効果(system.formula.<式の値>)を評価データに足したものを返す(元のデータは書き換えない)。
 * 式の値は評価データのパス(card・abilities.life.value など)。card は check.card にも足す。
 * 足す値の式は、足す前の評価データで評価する(足した値どうしを読み合わない)。
 * @param {object} data 評価データ
 * @param {Array<object>} effects 式を評価する人の効果(checkEffectBuffs)
 * @param {?object} context 評価の文脈(formulaStyleSkill・判定の条件 skillKeys など)
 * @param {Function} evaluate 足す値の評価
 * @returns {object}
 */
export function applyFormulaValueMods(data, effects, context, evaluate) {
    const sources = gatherFormulaValueSources(effects, (value) => evaluate(value), context);
    if (!sources.size) return data;
    // 変える値までの道だけを写す(全体を複製すると、数えて返す式キー @prepared.…・@target.style.… が読めなくなる)
    const copy = { ...data };
    const addAt = (path, value) => {
        const segs = path.split(".");
        let node = copy;
        for (const seg of segs.slice(0, -1)) {
            if (!node[seg] || typeof node[seg] !== "object") return;
            node = node[seg] = { ...node[seg] };
        }
        const last = segs.at(-1);
        node[last] = (Number(node[last]) || 0) + value;
    };
    for (const [path, rows] of sources) {
        const value = rows.reduce((sum, r) => sum + (Number(r.value) || 0), 0);
        if (!value) continue;
        addAt(path, value);
        if (path === "card") addAt("check.card", value);
    }
    return copy;
}

/**
 * スタイル技能の式の評価データ。式の値を変える効果(アームドスカル)と、この1回の上書き(〈ロックンロール〉)を足す。
 * @param {object} data 評価データ(buildFormulaData)
 * @param {?Actor} actor 式を評価する人
 * @param {?object} context この判定・攻撃の文脈(overrides・判定の条件)
 * @returns {object}
 */
export function styleSkillFormulaData(data, actor, context) {
    return applyFormulaValueMods(data, checkEffectBuffs(actor, context), { ...(context ?? {}), formulaStyleSkill: true },
        (v) => evaluateFormulaSync(v, data));
}

/** 修正の行がスタイル技能のものか(行を出したアイテム、無ければ用途の親アイテムで見る)。 */
function isStyleSkillRow(row, actor, bearer) {
    const item = (row?.origin?.itemId ? actor?.items?.get?.(row.origin.itemId) : null)
        ?? (row?.source ? [...(actor?.items ?? [])].find(i => i?.system?.identificationKey === row.source) : null)
        ?? bearer;
    return item?.type === "styleSkill";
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
