/**
 * @fileoverview 用途データの導出と正規化(2026-09-07 用途シートから移設)。
 *
 * 参加技能からの自動入力・組み合わせ既定値の適用・用途配列の直列書き込みなど、用途の
 * **データそのもの**を作る処理。従来は用途シート(app/tnx-usage-sheet.mjs)に同居していたが、
 * インポート時の正規化はシステム起動側(tnx.mjs)から、自動入力はアイテムシートから呼ばれており、
 * データの導出を得るために 2,328 行のシートを読み込む形になっていた。
 */
import { withUsageHiddenResets, usageEnvOf } from "../rules/usage-hidden-fields.mjs";
import { hasReactionQualification } from "../rules/action-qualifications.mjs";
import { runSerial } from "./serial-queue.mjs";
import { SKILL_STORAGE_MIGRATION } from "./skill-storage-migration.mjs";

import { resolveUsageSkills } from "../rules/skill-chain-resolution.mjs";
import { planAutoConsumeTargets, consumeParticipant } from "../rules/usage-parameters.mjs";
import { resolveAttackWeapons, resolveAttackRangeSpan, resolvePhysicalAttackWeapons } from "../rules/attack-weapons.mjs";
import { buildParryGuardSnapshot } from "../rules/parry-weapons.mjs";
import { loadDictionarySkillItems } from "../dictionary/skill-dictionary.mjs";
import { findItemByIdentificationKey } from "./identification.mjs";
import { isReactionType, executionFormOf, defaultConfrontationForType, effectiveBaseSkillId } from "../rules/usage-types.mjs";
import { normalizeUsageExplanation } from "../rules/usage-autofill.mjs";
import { deriveUsageSettings } from "../rules/usage-skill-sync.mjs";

export const CHAIN_SKILL_TYPES = ["generalSkill", "styleSkill"];

/**
 * 用途の技能参照(ベース・組み合わせ)を解決する「同輩」技能一覧(2026-07-18 ユーザー是正)。
 * アクター所持=アクターの技能・辞典(コンペンディウム)アイテム=同じパックの技能・
 * ワールド直下=ワールドの技能。従来はアクター所持しか見ておらず、辞典/ワールド直下の
 * 用途ではベース技能・組み合わせが解決されなかった。パックは getDocument(キャッシュ優先=
 * 差し替えを起こさない)で個別に読む——getDocuments の一括再取得は開いているシートを
 * 孤児化させるため使わない(KI-026)。
 * @param {Item} item 用途を持つアイテム
 * @returns {Promise<Item[]>} 同輩の技能(generalSkill/styleSkill。item 自身が技能なら含む)
 */
export async function resolveUsageSiblingSkills(item) {
    const isSkill = (t) => CHAIN_SKILL_TYPES.includes(t);
    // アクター内用途(親がアクター)はそのアクターの技能
    const owner = item.documentName === "Actor" ? item : item.actor;
    if (owner) return owner.items.filter(i => isSkill(i.type));
    // アクター非所持(ワールド直下・辞典内を問わず)は**技能辞典**を参照する(2026-07-18 統一)。
    // 旧実装の「辞典=同パック限定／ワールド直下=game.items」という区別を撤去——プルダウンが
    // 辞典を参照する以上、ワールド直下からも辞典を参照できてしかるべき(ユーザー確定)。
    const dict = await loadDictionarySkillItems();
    // 編集中アイテム自身が技能なら live 版で辞典エントリを上書きする(未保存の編集を反映)
    if (isSkill(item.type)) return [item, ...dict.filter(s => s.id !== item.id)];
    return dict;
}

// ─── system.actions の直列書き込み(2026-07-17・直列化は serial-queue へ統合=2026-09-02) ───
// 用途は1フィールドの配列(system.actions)に同居するため、並行する全配列書き込み
// (用途シートの submitOnChange/必須コンボ enforcement と、一覧の追加/削除)が最後勝ちで
// 互いを巻き戻す——削除した用途が in-flight の書き込みで復活する等。アイテムごとに
// 書き込みを直列化し、mutate は**直前の書き込み完了後の最新 actions** を受け取って
// 新しい配列(null=変更なし)を返す。これで stale スナップショットの全配列上書きが消える。

/**
 * system.actions を直列に書き換える(全書き込み経路はこれを通す)。
 * @param {Item} item 用途を持つアイテム
 * @param {(actions: Array<object>) => (Array<object>|null|Promise<Array<object>|null>)} mutate
 *        最新の actions(ディープコピー)を受け取り、新配列を返す(null=変更なし・書き込みしない)
 */
export async function updateUsageActions(item, mutate) {
    await runSerial(item.uuid ?? item.id, async () => {
        // コンペンディウム文書は、パックの一括再取得(getDocuments)等でコレクションの
        // インスタンスが差し替わり得る——シートが掴んだままの旧インスタンスは以後の更新を
        // 受け取らない「孤児」になる(2026-07-17 特定: 辞典アイテムの用途削除が画面に残る
        // 実因)。書き込み直前に正準(現行キャッシュ)の文書へ解決してから読み書きすることで、
        // 孤児経由の stale 全配列上書き(並行編集の巻き戻し)を封じる
        const doc = (item.pack ? await fromUuid(item.uuid).catch(() => null) : null) ?? item;
        const actions = foundry.utils.deepClone(doc.system.actions ?? []);
        const result = await mutate(actions);
        if (result) {
            // 切り替えで非表示になった項目は初期値へ戻す(ユーザー方針・rules/usage-hidden-fields.mjs)
            const env = usageEnvOf(doc);
            await doc.update({ "system.actions": result.map(usage => withUsageHiddenResets(usage, env)) });
        }
    });
}

/**
 * 使用武器の射程を解決する(射程「武器」の実体解決・2026-07-13 再設計)。
 * 一本目=シートの「攻撃で使用」武器・以降=用途の追加分(resolveAttackWeapons)。
 * 武器が無い(生身)・射程を持たない場合は至近(close)=生身の射程(ユーザー確定)。
 * 2026-07-16: 「近〜遠」等の幅を単一値に潰さず {range, rangeMax} で返す(rangeMax="none"=単点)。
 */
export function resolveWeaponRangeSpan(usage, item, actor) {
    let weapons;
    if (usage.type === "physicalAttack") {
        const selection = resolvePhysicalAttackWeapons(actor, usage, item);
        if (selection.error) return { range: "weapon", rangeMax: "none" };
        weapons = selection.weapons;
    } else if (isReactionType(usage.type)) {
        const selection = buildParryGuardSnapshot(actor, usage, item);
        if (selection.invalid.length) return { range: "weapon", rangeMax: "none" };
        weapons = selection.weapons.map(w => w.itemId === item?.id ? item : actor?.items.get(w.itemId));
    } else {
        weapons = resolveAttackWeapons(actor, usage, item);
    }
    const span = resolveAttackRangeSpan(weapons);
    return { range: span.min, rangeMax: span.max };
}

/**
 * 用途の設定の解決(resolveUsageSettings)に渡す、アクターの文脈が要る解決(2026-11-28)。
 * 射程「武器」を使用武器の実射程へ、対決の無印技能名行の吸収をアクター所持技能の行動資格で
 * 判定する。アクターが無い(辞典・ワールド直下)ときは fallbackSkills(技能辞典等)で吸収を判定し、
 * 射程「武器」は解決しない(「武器」のまま)。
 * @param {?Actor} actor
 * @param {Item} item 用途の親
 * @param {Array<Item>} [fallbackSkills] アクターが無いときの吸収判定の参照先
 * @returns {{resolveWeaponRange?: Function, skillHasReactionQualification: Function}}
 */
export function usageResolutionOptions(actor, item, fallbackSkills = []) {
    const skillHasReactionQualification = (key, method) => {
        const it = (actor ? findItemByIdentificationKey(actor, key) : null)
            ?? fallbackSkills.find(s => s.system?.identificationKey === key);
        return it ? hasReactionQualification(it.system, method) : false;
    };
    if (!actor) return { skillHasReactionQualification };
    return { resolveWeaponRange: usage => resolveWeaponRangeSpan(usage, item, actor), skillHasReactionQualification };
}

/**
 * 用途の実効名(usageDisplayName)で親の名前の位置に置く名前。アクター内用途(親がアクター=技能の
 * 組み合わせ・2026-11-29)は組み合わせた技能の名前を「+」でつないだもの(ベース→組み合わせ技能の順・
 * 同じベースの組み合わせが同じ名前で並ばないように)。技能が未設定ならアクターの名前。
 * 用途名の技能名部分は〈〉で囲わない(2026-07-18)。
 * @param {Item|Actor} parent
 * @param {object} usage
 * @returns {string}
 */
export function usageParentName(parent, usage) {
    if (parent?.documentName !== "Actor") return parent?.name ?? "";
    const ids = [usage?.baseSkillRef?.itemId, ...(usage?.skillRefs ?? []).map(r => r.itemId)].filter(Boolean);
    const names = [...new Set(ids)].map(id => parent.items.get(id)?.name).filter(Boolean);
    return names.length ? names.join("+") : parent.name;
}

/**
 * 用途を id で探す。親アイテムの用途に無ければ、そのアイテムを持つアクターの用途(アクター内用途)を探す
 * (アクター内用途はベース技能をアイテムとして起動される=起動後に「アイテム＋用途 id」で引き直す箇所用)。
 * @param {Item} item
 * @param {string} usageId
 * @returns {?object}
 */
export function findUsageById(item, usageId) {
    if (!usageId) return null;
    return (item?.system?.actions ?? []).find(u => u._id === usageId)
        ?? (item?.actor?.system?.actions ?? []).find(u => u._id === usageId) ?? null;
}

/** actor 技能アイテムをチェーン解決用に正規化する(モジュール共通・インスタンス版は委譲) */
export function normalizeSkillItemDoc(it) {
    return {
        id: it.id,
        identificationKey: it.system?.identificationKey ?? "",
        isAction: it.system?.isAction === true,
        isSubstitute: it.system?.isSubstitute === true,
        substituteTarget: Array.isArray(it.system?.substituteTarget) ? it.system.substituteTarget : [],
        comboSkill: it.system?.comboSkill ?? [],
        ignoreComboSkills: (it.system?.ignoreComboSkills ?? []).filter(Boolean),
    };
}

/**
 * アイテムの判定系用途に技能チェーンの既定(ベース技能・必須コンボ)を適用する(冪等)。
 * 用途シートを開いたときの _enforceComboRequirements と同じ規則を、**アクターへの
 * インポート(作成)直後に一括適用**する(2026-07-08 修正)。辞典/ワールドで用途を設定してから
 * インポートすると、用途シートを開くまでベース技能の自動設定が効かなかった問題への対処。
 * あわせて、別コレクション時代の解決不能な参照(ベース・コンボの itemId)を掃除する。
 * @param {Item} item アクター直下の generalSkill / styleSkill
 */
export async function enforceUsageChainDefaultsOnImport(item) {
    const actor = item?.actor;
    if (!actor || !(item.system.actions ?? []).length) return;
    // 直列キューの中で**その時点の最新の用途**から計算する(2026-12-05 修正)。作成直後に写し取った
    // 用途を書き戻すと、その間に入った用途の更新(作成直後に用途を書き換えるコード等)を上書きして消していた
    await updateUsageActions(item, current => (applyChainDefaults(item, actor, current) ? current : null));
}

/**
 * enforceUsageChainDefaultsOnImport の本体。actions をその場で書き換え、変更があれば true を返す。
 * @param {Item} item
 * @param {Actor} actor
 * @param {Array<object>} actions 用途(ディープコピー)
 * @returns {boolean}
 */
function applyChainDefaults(item, actor, actions) {
    if (!actions.length) return false;

    // 用途に保存済みの「解説参照」→「その他」の冪等正規化(KI-033・2026-07-19 裁定: 用途において
    // 解説参照は不自然=自己参照。辞典/ワールドで設定済みのデータもアクターへのインポート時に揃える)
    let changed = false;
    for (const usage of actions) changed = normalizeUsageExplanation(usage) || changed;

    // 親が技能でない(アウトフィット等)場合も、ベース技能を持つ用途があれば連鎖を解決する
    // (2026-07-18 ユーザー確定: ベース技能の連鎖も自動解決)。持たなければ正規化分のみ書き込む
    if (!CHAIN_SKILL_TYPES.includes(item.type)
        && !actions.some(a => a.baseSkillRef?.itemId)) {
        return changed;
    }

    const skillItems = actor.items
        .filter(i => CHAIN_SKILL_TYPES.includes(i.type))
        .map(normalizeSkillItemDoc);
    const isActionSkill = (id) => {
        const it = id === item.id ? item : actor.items.get(id);
        return it?.system?.isAction === true;
    };
    const parentIsAction = item.system.isAction === true;

    for (const usage of actions) {
        // 判定を行う用途すべて(攻撃・リアクション・移動等の行動種別タイプを含む・2026-07-17 再編)
        if (executionFormOf(usage) !== "check") continue;

        // 参照の掃除: アクター上で解決できない itemId(辞典/ワールド時代の別コレクション ID)を落とす
        const cleanedRefs = (usage.skillRefs ?? [])
            .map(r => r.itemId)
            .filter(id => id && actor.items.has(id));
        let baseId = usage.baseSkillRef?.itemId ?? "";
        if (baseId && baseId !== item.id && !actor.items.has(baseId)) baseId = "";

        // 用途の「無視する指定技能」を反映(該当技能の指定技能を必須補完で再追加しない)。
        // ベース技能も seed に含める(2026-07-18): ベース技能自身の連鎖の必須参加技能を補完する
        const ignoreKeys = (usage.ignoreComboSkills ?? []).filter(Boolean);
        const previousAuto = new Set(usage.autoRequiredSkillIds ?? []);
        const manualRefs = cleanedRefs.filter(id => !previousAuto.has(id));
        const res = resolveUsageSkills(normalizeSkillItemDoc(item), skillItems, manualRefs, ignoreKeys);
        // 実効ベースを解決して**常に永続化**する(2026-07-18 統一。_enforceComboRequirements と同じ規則)。
        // 自己ベース(親自身)もここで item.id へ張り直す=インポートで親 id が変わっても陳腐化しない
        const parentIsChainSkill = CHAIN_SKILL_TYPES.includes(item.type);
        if (res && !res.defect) {
            const baseCandidates = parentIsAction ? [item.id]
                : (res.baseLocked ? (res.baseCandidateItemIds ?? []) : null);
            if (parentIsAction) baseId = item.id;
            else if (baseCandidates) baseId = baseCandidates.includes(baseId) ? baseId : (res.baseItemId || baseCandidates[0] || "");
            else if (res.manual || usage.baseSkillCleared) { /* 明示的な解除も維持する */ }
            else if (parentIsChainSkill) baseId = baseId || res.baseItemId || item.id;
            // アウトフィット親等: baseId はユーザー設定のまま
        }

        // ベース・アクション技能を除外し、必須コンボ(クロージャ)を補完する
        const refs = manualRefs.filter(id => id !== baseId && !isActionSkill(id));
        const full = resolveUsageSkills(normalizeSkillItemDoc(item), skillItems,
            [...manualRefs, ...(baseId && baseId !== item.id ? [baseId] : [])], ignoreKeys);
        if (full && !full.defect) {
            const have = new Set(refs);
            for (const id of (full.mandatoryItemIds ?? [])) {
                if (id !== baseId && id !== item.id && !have.has(id) && !isActionSkill(id)) {
                    refs.push(id);
                    have.add(id);
                }
            }
        }

        const prevBase = usage.baseSkillRef?.itemId ?? "";
        const prevRefs = (usage.skillRefs ?? []).map(r => r.itemId);
        const automatic = refs.filter(id => !manualRefs.includes(id));
        if (JSON.stringify(automatic) !== JSON.stringify(usage.autoRequiredSkillIds ?? [])) {
            usage.autoRequiredSkillIds = automatic;
            changed = true;
        }
        if (baseId !== prevBase || refs.length !== prevRefs.length || refs.some((id, i) => id !== prevRefs[i])) {
            usage.baseSkillRef = { ...(usage.baseSkillRef ?? {}), itemId: baseId };
            usage.skillRefs = refs.map(id => ({ itemId: id }));
            changed = true;
        }
    }
    // 用途の設定(タイミング・対象・射程・目標値・対決)はここでは導き直さない。導出の契機は
    // 用途シートの更新・技能の更新・判定中の組み合わせの追加(2026-11-29 ユーザー裁定)と使用武器の
    // 変更で、インポートは含まれない(辞典で導いた値をそのまま持ち込む)
    return changed;
}

/**
 * 用途を作るときに、参加技能から発動パラメータと消費行を導出する(11-6 追補・2026-07-06 承認)。
 * 発動パラメータ(タイミング・対象・射程・目標値・対決)は deriveUsageSettings と同じ規則で導く
 * (一意に決まらなければ「-」・2026-11-29 ユーザー裁定)。以後の導出は、供給元が変化したときに
 * 用途シート・技能の更新・使用武器の変更から行う。消費行は消費先の設定へ書き入れる可視の設定で、
 * 実行時の権威は consumeTargets のまま(planAutoConsumeTargets)。
 * @param {Item} item 用途を持つアイテム
 * @param {object} usage 用途エントリ(平データで可)
 * @returns {Promise<object>} 用途へ合わせるパッチ(フィールドの値そのもの)
 */
export async function deriveUsageAutoFill(item, usage) {
    // 親がアクター(アクター内用途)ならそのアクター
    const actor = item.documentName === "Actor" ? item : item.actor;
    // 参照解決は同輩コレクション(2026-07-18 是正: 辞典/ワールド直下でもベース・組み合わせを解決)
    const siblings = await resolveUsageSiblingSkills(item);
    const siblingById = new Map(siblings.map(i => [i.id, i]));
    const getItem = id => siblingById.get(id) ?? null;

    const patch = {};
    if (usage.type === "reaction" && !(usage.weaponRefs ?? []).length) {
        const parryItemId = actor?.system?.weaponRefs?.parryItemId || "";
        if (parryItemId) patch.weaponRefs = [{ itemId: parryItemId }];
    }
    const seeded = { ...usage, ...patch };
    // 吸収の技能参照(2026-07-18 是正): アクター所持ならその実体、未所持なら技能辞典の行動資格で判定する
    const options = usageResolutionOptions(actor, item, actor ? [] : await loadDictionarySkillItems());
    const { usage: derived, applies } = deriveUsageSettings(seeded, item, getItem, options);
    if (applies) {
        for (const key of DERIVED_USAGE_KEYS) patch[key] = derived[key];
    } else if (isReactionType(usage.type) && !(usage.confrontation ?? []).length) {
        // リアクション系タイプの対決は「なし」(2026-07-18 ユーザー裁定)
        patch.confrontation = defaultConfrontationForType(usage.type);
    }

    // 消費行: 組み合わせに合わせて消費先の設定へ書き入れる(2026-11-28・planAutoConsumeTargets。
    // 用途シートで組み合わせを変えたときと同じ規則・書き入れた技能を autoConsumeItemIds に記録する)
    const baseId = effectiveBaseSkillId(usage, item);
    const ids = new Set([item.id, baseId, ...(usage.skillRefs ?? []).map(r => r.itemId)].filter(Boolean));
    const skills = [...ids].map(id => (id === item.id ? item : getItem(id))).filter(Boolean);
    const consumePlan = planAutoConsumeTargets(usage, skills.map(s => consumeParticipant(s, item.id)));
    patch.consumeTargets = consumePlan.consumeTargets;
    patch.autoConsumeItemIds = consumePlan.autoConsumeItemIds;

    return patch;
}

/** 導出が書き入れる用途のフィールド(applyUsageParameters が触れうるもの)。 */
const DERIVED_USAGE_KEYS = ["timing", "target", "isFixedTarget", "targetOther", "range", "rangeMax", "isFixedRange",
    "rangeOther", "targetValue", "targetValueNumber", "targetValueOther", "confrontation", "autoConfrontationRows",
    "effects", "autoEffects", "damageEffects", "autoDamageEffects"];

const DERIVATION_SKILL_PATHS = ["system.timing", "system.ignoresComboTiming", "system.target", "system.isFixedTarget", "system.targetOther",
    "system.range", "system.isFixedRange", "system.rangeOther", "system.targetValue", "system.targetValueNumber",
    "system.targetValueOther", "system.confrontation", "system.grantEffects", "system.grantDamageEffects"];
// 使用武器の実射程(resolveWeaponRangeSpan)が読むもの: 射程・準備(準備不要を含む)・白兵/射撃の区分
const WEAPON_PATHS = ["system.range", "system.isPrepared", "system.noPrepareRequired", "system.isRangedWeapon", "system.isMeleeWeapon"];
const changedAny = (diff, paths) => {
    const flat = Object.keys(foundry.utils.flattenObject(diff ?? {}));
    return flat.some(key => paths.some(path => key === path || key.startsWith(`${path}.`)));
};

/**
 * アクターの用途のうち、条件に合うものを組み合わせた技能から導き直して保存する(変化したときだけ)。
 * @param {Actor} actor
 * @param {(usage: object, item: Item) => boolean} [selects] 導き直す用途(既定=すべて)
 * @param {{consumption?: boolean}} [opts] consumption=組み合わせが変わった(参加技能の削除)ので消費行も
 *        導き直す(planAutoConsumeTargets・外れた技能の自動の行だけ外す)。技能の更新では消費行を変えない
 *        (技能側で後から使用回数の制限を変えても既存の用途の行は変わらない=2026-11-28 ユーザー了承)
 */
export async function rederiveActorUsages(actor, selects = () => true, { consumption = false } = {}) {
    if (!actor?.isOwner) return;
    const getItem = id => actor.items.get(id) ?? null;
    // 用途の親: アクターの各アイテムと、アクター自身(アクター内用途=技能の組み合わせ)
    const parents = [...actor.items, ...(Array.isArray(actor.system?.actions) ? [actor] : [])];
    for (const item of parents) {
        const actions = item.system?.actions ?? [];
        if (!actions.some(usage => selects(usage, item))) continue;
        await updateUsageActions(item, current => {
            let changed = false;
            const options = usageResolutionOptions(actor, item);
            const next = current.map(usage => {
                if (!selects(usage, item)) return usage;
                const result = deriveUsageSettings(usage, item, getItem, options);
                changed ||= result.changed;
                if (consumption) changed = planConsumptionInto(result.usage, item, getItem) || changed;
                return result.usage;
            });
            return changed ? next : null;
        });
    }
}

/** 用途の消費行を、いまの参加者(親・ベース・組み合わせ技能)に合わせる(用途シートの _syncAutoConsume と同じ規則)。 */
function planConsumptionInto(usage, item, getItem) {
    if (item.type === "miracle" || Number.isFinite(usage.fixedResult)) return false;
    const baseId = effectiveBaseSkillId(usage, item);
    const ids = [...new Set([item.id, baseId, ...(usage.skillRefs ?? []).map(r => r.itemId)].filter(Boolean))];
    const participants = ids.map(id => (id === item.id ? item : getItem(id))).filter(Boolean);
    const plan = planAutoConsumeTargets(usage, participants.map(it => consumeParticipant(it, item.id)));
    if (!plan.changed) return false;
    usage.consumeTargets = plan.consumeTargets;
    usage.autoConsumeItemIds = plan.autoConsumeItemIds;
    return true;
}

/** 用途がその技能を参加者(親・ベース・組み合わせ)に含むか。 */
function usageUsesSkill(usage, item, skillId) {
    if (item.id === skillId) return true;
    if (effectiveBaseSkillId(usage, item) === skillId) return true;
    return (usage.skillRefs ?? []).some(ref => ref.itemId === skillId);
}

/**
 * 供給元の変化で用途を導き直すフックを登録する(2026-11-29 ユーザー裁定「変化した時にだけ再導出処理を
 * 挟めばいい」)。用途シートの更新はシート側(_patchUsage)、判定中の組み合わせの追加は判定の流れ側
 * (その判定限り)が行う。ここで扱うのは、技能の更新・削除と、使用武器の変更(射程「武器」の実射程)。
 * 書き込むのは変更を起こした利用者の画面だけ。
 */
export function registerUsageDerivationHooks() {
    Hooks.on("updateItem", (item, diff, options, userId) => {
        // 保存データの移行(skill-storage-migration.mjs)は値を変えないので、導き直さない
        if (userId !== game.user.id || options?.[SKILL_STORAGE_MIGRATION]) return;
        if (CHAIN_SKILL_TYPES.includes(item.type) && changedAny(diff, DERIVATION_SKILL_PATHS)) {
            if (item.actor) rederiveActorUsages(item.actor, (usage, parent) => usageUsesSkill(usage, parent, item.id));
            else rederiveItemUsages(item);
            return;
        }
        if (item.actor && changedAny(diff, WEAPON_PATHS)) rederiveActorUsages(item.actor);
    });
    Hooks.on("deleteItem", (item, _options, userId) => {
        if (userId !== game.user.id || !item.actor) return;
        if (CHAIN_SKILL_TYPES.includes(item.type)) {
            rederiveActorUsages(item.actor, (usage, parent) => usageUsesSkill(usage, parent, item.id), { consumption: true });
        } else if (item.system?.range !== undefined) {
            rederiveActorUsages(item.actor);
        }
    });
    Hooks.on("updateActor", (actor, diff, _options, userId) => {
        if (userId !== game.user.id) return;
        if (changedAny(diff, ["system.weaponRefs"])) rederiveActorUsages(actor);
    });
}

/** アクターに属さない技能(辞典・ワールド直下)の自身の用途を導き直す。 */
async function rederiveItemUsages(item) {
    if (!item.isOwner || !(item.system?.actions ?? []).length) return;
    const siblings = await resolveUsageSiblingSkills(item);
    const byId = new Map(siblings.map(i => [i.id, i]));
    const options = usageResolutionOptions(null, item, siblings);
    await updateUsageActions(item, current => {
        let changed = false;
        const next = current.map(usage => {
            const result = deriveUsageSettings(usage, item, id => byId.get(id) ?? null, options);
            changed ||= result.changed;
            return result.usage;
        });
        return changed ? next : null;
    });
}
