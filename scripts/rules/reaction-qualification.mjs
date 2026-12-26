import { getComboSuits } from "./tnx-check-engine.mjs";
import { qualifiesForReaction, effectiveReactionQualifications, usableInVehicleState, combinedAsKeys, operateStandIns, REACTION_METHOD_LABELS } from "./action-qualifications.mjs";
import { resolveUsageSkills, comboIgnoreKeys, mandatoryComboNames, matchesComboEntry, unmetCategoryCombo, missingComboSkill } from "./skill-chain-resolution.mjs";
import { resolveComboSkillName } from "../dictionary/skill-dictionary.mjs";
import { timingConflict, timingConflictMessage, comboRefusal } from "./usage-parameters.mjs";
import { asteriskSkillKeys, confrontationSkillRows, confrontationReactionTypes, confrontationHasCannot, isOpposedConfrontation,
    forbiddenReactionSkills } from "./confrontation.mjs";
import { gatherDamageHandlingRows } from "../data/item/helpers.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { executionFormOf, effectiveBaseSkillId } from "./usage-types.mjs";

const levelOk = item => Number(item.system.levelTotal ?? item.system.level) >= 1;
const normalize = item => ({ ...item.system, id: item.id, identificationKey: item.system.identificationKey || item.id });
const matchesKey = (item, key) => item.system.identificationKey === key
    || (item.system.isSubstitute && (item.system.substituteTarget ?? []).includes(key));
/** 技能欄の「ドッジ」「パリー」(その手段の判定と組み合わせる技能)。 */
const comboMethods = skill => (skill.system.comboSkill ?? []).map(r => r?.value).filter(v => v === "dodge" || v === "parry");
/**
 * その手段の判定を前提にする技能か: 技能欄が「ドッジ」「パリー」の技能(〈緊急回避〉〈ダイナミックドッジ〉)と、
 * その技能を技能欄で指定した技能(〈集団退避〉)。ほかの技能でその手段の判定ができなければ使えないので、資格は与えない。
 */
const needsMethod = (skill, method, skills, seen = new Set()) => !seen.has(skill.id) && !!seen.add(skill.id)
    && (comboMethods(skill).includes(method) || mandatoryComboNames(skill.system.comboSkill)
        .some(name => skills.some(s => matchesKey(s, name) && needsMethod(s, method, skills, seen))));

/**
 * リアクションする本人が受けている効果のどれかが、対決不可へのリアクションを許しているか。
 * 〈運命の輪Ⅱ〉〈コールディフェンス〉のように、他のキャラクターがリアクションの直前に使い、その判定を
 * 対決不可にも行えるようにする効果(効果の印 ignoresUnopposable・持続は「次の1回の判定まで」)。
 * 無効化・抑止された効果は数えない(純関数)。
 * @param {Iterable<object>} effects リアクションする本人の効果
 * @returns {boolean}
 */
export function effectsAllowUnopposable(effects) {
    for (const e of (effects ?? [])) {
        if (!e || e.disabled || e.active === false) continue;
        if (e.flags?.[SYSTEM_ID]?.ignoresUnopposable === true) return true;
    }
    return false;
}

/**
 * リアクションする本人が受けている効果のどれかが、攻撃を「対決：不可」として扱わせているなら、対決欄に「不可」を
 * 足した行を返す(〈天命尽きる時〉。効果の印 forcesUnopposable)。対決不可へのリアクションを許す効果・技能は
 * 今までどおり効く。無効化・抑止された効果は数えない(純関数)。
 * @param {Array<object>} rows 攻撃の対決欄
 * @param {Iterable<object>} effects リアクションする本人の効果
 * @returns {Array<object>} 足すものが無ければ rows そのもの
 */
export function reactionRowsFor(rows, effects) {
    const list = rows ?? [];
    if (confrontationHasCannot(list)) return list;
    for (const e of (effects ?? [])) {
        if (!e || e.disabled || e.active === false) continue;
        if (e.flags?.[SYSTEM_ID]?.forcesUnopposable === true) return [...list, { value: "cannot" }];
    }
    return list;
}

/**
 * 判定した人の効果で、対決欄を「不可」にする(check.unopposable・〈ジェノサイドモード〉)。対決の無い判定は変えない。
 * 再判定で2度通っても同じになる。
 * @param {Array<object>} rows 判定の対決欄
 * @param {Array<object>} effects 判定した人の効果(collectActorEffectBuffs)
 * @param {?object} context この判定の文脈(TnxCheckFlow._checkContext)
 * @returns {Array<object>} 変えるものが無ければ rows そのもの
 */
export function confrontationWithEffects(rows, effects, context = null) {
    if (!isOpposedConfrontation(rows) || confrontationHasCannot(rows)) return rows;
    return gatherDamageHandlingRows(effects, "unopposable", context).length ? [...rows, { value: "cannot" }] : rows;
}

/**
 * 選んだ手段で資格を問うリアクションの種類(純関数)。
 * - "reaction": 対決欄のドッジ・パリー以外の手段。ドッジかパリーの行があれば(物理攻撃)、物理攻撃への
 *   リアクションを加える(物理攻撃へのリアクションも「リアクション」一つに統一)
 * - "open": 対決欄のすべての手段(物理攻撃なら物理攻撃へのリアクションも)
 * - "check": 攻撃以外の判定へのリアクション(対決でない判定へのリアクション)
 * - それ以外: その手段だけ
 */
export function reactionMethodsFor(mode, rows = []) {
    const types = confrontationReactionTypes(rows);
    const physical = types.includes("dodge") || types.includes("parry") ? ["physicalReaction"] : [];
    if (mode === "open") return [...types, ...physical];
    if (mode === "reaction") return [...types.filter(t => t !== "dodge" && t !== "parry"), ...physical];
    if (mode === "check") return ["checkReaction"];
    return [mode];
}

/**
 * 実際の参加技能だけを使う最終検証。候補の探索も必ずこの関数で検算する。
 * allowsUnopposable = 本人が受けている効果が対決不可へのリアクションを許している(effectsAllowUnopposable)
 * hasVehicle・operateSkillKeys = 準備済みのヴィークルと、それを操れる〈操縦〉の識別キー。ドッジ・移動妨害・離脱妨害への
 * リアクションは、一般技能の「ヴィークル準備時」の印で使える技能が切り替わる(usableInVehicleState)
 */
export function resolveReactionQualification({ base, participants = [], usage, mode, rows = [], hasVehicle = false,
    operateSkillKeys = [], allowsUnopposable = false }) {
    const fail = reason => ({ ok: false, reason });
    if (!base) return fail("リアクションのベースになる技能が必要です。");
    const skills = [...new Map([base, ...participants].map(s => [s.id, s])).values()];
    // アクション技能を含む組み合わせではそれがベース。含まなければ非アクション技能がベース(Check_Rules「技能の組み合わせ」)
    if (skills.some(s => s.system.isAction && s.id !== base.id))
        return fail("組み合わせにアクション技能があるときは、その技能がベースになります。");
    if (skills.some(s => !levelOk(s))) return fail("参加技能はレベル1以上である必要があります。");
    const refused = comboRefusal(skills);
    if (refused) return fail(refused);
    // リアクションの判定はタイミングがリアクション。参加技能のタイミングがそれを含まなければ組み合わせられない
    const conflict = timingConflict(skills, { reaction: true });
    if (conflict) return fail(timingConflictMessage(conflict));
    if (mode !== "other" && usage?.type !== "reaction") return fail("リアクション用途を選択してください。");
    // 対決不可へのリアクション: 用途か、参加した技能のどれかか、受けている効果が許していればよい
    // (技能の許可へ)
    if (confrontationHasCannot(rows) && !allowsUnopposable && !usage?.ignoresUnopposable
        && !skills.some(s => s.system.ignoresUnopposable === true))
        return fail("この判定は対決不可です。");
    const forbidden = forbiddenReactionSkills(rows);
    const banned = skills.filter(s => forbidden.some(key => matchesKey(s, key)));
    if (banned.length) return fail(`この判定へのリアクションには${banned.map(s => `〈${s.name}〉`).join("")}を組み合わせられません。`);
    const pool = skills.map(normalize);
    // 無視する指定技能: 用途の一覧と参加技能の一覧を合わせ、組み合わせ側だけに適用する
    const ignore = comboIgnoreKeys(usage?.ignoreComboSkills, skills);
    for (const skill of skills) {
        const root = normalize(skill);
        if (skill.id !== base.id && ignore.size)
            root.comboSkill = (root.comboSkill ?? []).filter(row => !ignore.has(row.name));
        const missing = missingComboSkill(root, pool);
        if (missing?.kind === "mandatory") return fail(`必要な組み合わせ技能「${missing.key}」が不足しています。`);
        if (missing?.kind === "alternative") return fail("指定された選択組み合わせ技能が必要です。");
        if (missing) return fail(`〈${skill.name}〉の技能欄で指定された技能（〈${resolveComboSkillName(missing.key)}〉など）が必要です。`);
    }
    if (!Number.isFinite(usage?.fixedResult) && !getComboSuits(skills.map(s => s.system)).length)
        return fail("参加技能に共通スートがありません。");
    if (mode === "other") return { ok: true, reason: null };
    // 技能欄が「ドッジ」「パリー」の技能は、その手段の判定とだけ組み合わせられる(ほかの技能の必須の技能として加わったときも)
    const misplaced = mode === "open" ? null : skills.find(s => comboMethods(s).length && !comboMethods(s).includes(mode));
    if (misplaced) return fail(`〈${misplaced.name}〉は、${comboMethods(misplaced).map(m => REACTION_METHOD_LABELS[m]).join("か")}の判定とだけ組み合わせられます。`);
    const required = asteriskSkillKeys(rows);
    if (required.some(key => !skills.some(s => matchesKey(s, key)))) return fail("対決欄の必須技能が不足しています。");
    if (!required.length && !["reaction", "open", "check"].includes(mode) && rows.length
        && !confrontationReactionTypes(rows).includes(mode))
        return fail("対決欄で許可されていないリアクション手段です。");
    const named = (mode === "reaction" || mode === "open")
        && confrontationSkillRows(rows).some(r => !r.asterisk && skills.some(s => matchesKey(s, r.key)));
    const methods = reactionMethodsFor(mode, rows);
    // ※は指定技能による入口。統合ボタンの無印技能も独立の対決条件。
    // 資格はベースの技能(アクションかどうかを問わない)と、組み合わせた非アクションのスタイル技能から得る。
    // 一般技能は、ヴィークルの状態でその手段に使えるものだけ
    const vehicle = { prepared: hasVehicle, operateSkillKeys, combinedAs: combinedAsKeys(skills) };
    const qualifies = (skill, method) => qualifiesForReaction(skill.system, method) && usableInVehicleState(skill, method, vehicle)
        && !needsMethod(skill, method, skills);
    const qualifiedMethods = methods.filter(method => qualifies(base, method)
        || skills.some(s => s.type === "styleSkill" && !s.system.isAction && qualifies(s, method)));
    const qualified = required.length > 0 || named || qualifiedMethods.length > 0
        || (!methods.length && qualifiesForReaction(base.system, "reaction"));
    if (!qualified) {
        // 資格はあるが、ヴィークルの状態で使えない(〈回避〉でヴィークルを準備している・〈操縦〉で準備していない)
        const blockedByVehicle = methods.some(m => qualifiesForReaction(base.system, m) && !usableInVehicleState(base, m, vehicle));
        return fail(!blockedByVehicle ? "選択したリアクション手段に対応する技能の組み合わせが必要です。"
            : hasVehicle ? "ヴィークルを準備しているため、この技能ではリアクションできません。"
                : "準備済みのヴィークルが無いため、この技能ではリアクションできません。");
    }
    return { ok: true, reason: null };
}

/**
 * 組み合わせの探索(内部)。start の各構成から、必須の組み合わせ技能と選択の組み合わせ技能を補いながら
 * 合法な構成を探す。all=true なら合法な構成をすべて、でなければ最初の1つだけ返す。
 * @returns {string[][]} 合法な構成(技能 id の配列・ベースが先頭)
 */
function searchCombinations({ base, owned, usage, mode, rows, hasVehicle, operateSkillKeys, allowsUnopposable, starts, all }) {
    const pool = owned.map(normalize);
    const required = mode === "other" ? [] : asteriskSkillKeys(rows);
    const queue = [...starts];
    const seen = new Set();
    const found = [];
    while (queue.length) {
        const ids = new Set(queue.shift());
        let missingChoices = null;
        let invalid = false;
        for (const key of required) {
            if (![...ids].some(id => matchesKey(owned.find(s => s.id === id) ?? { system: {} }, key))) {
                missingChoices = owned.filter(s => matchesKey(s, key)).map(s => s.id);
                break;
            }
        }
        const ignore = comboIgnoreKeys(usage.ignoreComboSkills, [...ids].map(id => pool.find(s => s.id === id)));
        if (!missingChoices) for (const id of ids) {
            const skill = pool.find(s => s.id === id);
            if (!skill) { invalid = true; break; }
            const root = { ...skill };
            if (id !== base.id && ignore.size)
                root.comboSkill = (root.comboSkill ?? []).filter(r => !ignore.has(r.name));
            const chain = resolveUsageSkills(root, pool);
            if (chain.defect) { invalid = true; break; }
            for (const member of chain.mandatoryItemIds) ids.add(member);
            if (chain.alternativeItemIds.length && !chain.alternativeItemIds.some(i => ids.has(i))) {
                missingChoices = chain.alternativeItemIds; break;
            }
            const unmet = unmetCategoryCombo(root, pool.filter(s => s.id !== id && ids.has(s.id)));
            if (unmet) { missingChoices = pool.filter(s => s.id !== id && unmet.some(e => matchesComboEntry(e, s))).map(s => s.id); break; }
        }
        const key = [...ids].sort().join("|");
        if (invalid || seen.has(key)) continue;
        seen.add(key);
        if (missingChoices) { for (const id of missingChoices) queue.push([...ids, id]); continue; }
        const participants = [...ids].map(id => owned.find(s => s.id === id)).filter(Boolean);
        const result = resolveReactionQualification({ base, participants, usage, mode, rows, hasVehicle, operateSkillKeys, allowsUnopposable });
        if (!result.ok) continue;
        found.push(participants.map(s => s.id));
        if (!all) break;
    }
    return found;
}

/**
 * ベースの〈操縦〉が、今のヴィークルではその手段に使えないときに、組み合わせれば使えるようになる技能(〈マルチドライバー〉)。
 * ベースだけで使えるときは空(要らない組み合わせを並べない)。
 */
function vehicleStandIns({ base, owned, mode, rows, hasVehicle, operateSkillKeys }) {
    const vehicle = { prepared: hasVehicle, operateSkillKeys };
    const stuck = reactionMethodsFor(mode, rows).some(m => qualifiesForReaction(base.system, m) && !usableInVehicleState(base, m, vehicle));
    return stuck ? operateStandIns(owned, vehicle) : [];
}

/** 起点の構成: 用途の構成と、対決不可の判定ではそれに対決不可へのリアクションを許す技能を足したもの。 */
function startingSets({ initial, owned, usage, rows, allowsUnopposable }) {
    const unopposable = confrontationHasCannot(rows) && !usage.ignoresUnopposable && !allowsUnopposable
        ? owned.filter(s => s.system.ignoresUnopposable === true) : [];
    return [initial, ...unopposable.map(s => [...initial, s.id])];
}

/** 所持技能から合法な構成が存在するかを探索する。保存用途への補完・書込みは行わない。 */
export function findReactionCombination({ base, skills, usage, mode, rows = [], hasVehicle = false, operateSkillKeys = [],
    allowsUnopposable = false }) {
    const owned = skills.filter(levelOk);
    const named = ["reaction", "open"].includes(mode) ? confrontationSkillRows(rows).map(r => r.key) : [];
    const providers = owned.filter(s => (s.type === "styleSkill" && !s.system.isAction && effectiveReactionQualifications(s.system).length)
        || named.some(key => matchesKey(s, key)));
    // 対決不可の判定では、対決不可へのリアクションを許す技能を足した構成も探す(資格を与える技能と併せて)
    const initial = [base.id, ...(usage.skillRefs ?? []).map(r => r.itemId)].filter(Boolean);
    const starts = startingSets({ initial, owned, usage, rows, allowsUnopposable })
        .flatMap(start => [start, ...[...providers, ...vehicleStandIns({ base, owned, mode, rows, hasVehicle, operateSkillKeys })].map(s => [...start, s.id])]);
    return searchCombinations({ base, owned, usage, mode, rows, hasVehicle, operateSkillKeys, allowsUnopposable,
        starts, all: false })[0] ?? null;
}

/** 技能のタイミングがリアクションを明示しているか(「-」・その他・解説参照は含めない)。 */
const hasReactionTiming = skill => (skill.system.timing ?? [])
    .some(t => t?.value === "action" && t.actionName === "reaction");

/** 技能欄が「単独」(他の技能と組み合わせずに使う技能)。 */
const usedAlone = skill => (skill.system.comboSkill ?? []).some(r => r?.value === "single");

/**
 * リアクションの入口で選べる手段(純関数)。入口は「リアクション」一つで、
 * 一覧に「ドッジ：」「パリー：」の印を付けた組み合わせを並べる。
 * - "attack"(攻撃・対決の対象として)・"open"(対象の無い対決): 対決欄にドッジ・パリーがあればそれぞれと、
 *   「リアクション」(それ以外の手段。物理攻撃なら物理攻撃へのリアクション)
 * - "check"(対決でない判定へ): 攻撃以外の判定へのリアクションだけ
 */
export function reactionModesFor(scope, rows = []) {
    if (scope === "check") return ["check"];
    const types = confrontationReactionTypes(rows);
    return [...["dodge", "parry"].filter(m => types.includes(m)), "reaction"];
}

/** リアクションの判定に使わない欄。移動妨害・離脱妨害・ドッジで用途が分かれていた頃の用途は、ここだけが違う */
const UNUSED_IN_REACTION = new Set(["_id", "confrontation", "autoConfrontationRows", "settingsBackup"]);
/** 名前も設定も同じ用途を1つにまとめる(一覧で見分けが付かず、選んでも同じ判定になる)。 */
function distinctUsages(usages) {
    const seen = new Set();
    return usages.filter(usage => {
        const settings = JSON.stringify(usage, (key, value) => (UNUSED_IN_REACTION.has(key) ? undefined : value));
        return !seen.has(settings) && !!seen.add(settings);
    });
}

/** 用途を持たない技能でリアクションするときの、保存しない用途の形(探索と検証に使う最小限)。 */
export const SYNTHETIC_REACTION_USAGE = Object.freeze({ _id: null, type: "reaction", skillRefs: [], confrontation: [] });

/**
 * リアクションに使える技能の組み合わせの一覧(純関数)。
 * 手段ごとに、レベル1以上の各技能をベースにして、合法な組み合わせを探す。
 * - 技能の用途: リアクション用途(判定)があればそれ、無ければ保存しない用途(用途を持たない技能でもよい)。
 *   用途のベースは effectiveBaseSkillId(非アクション技能の用途はベースに別の技能を指せる)。
 * - 組み合わせ: ベースと用途の構成、必須・選択の組み合わせ技能を補ったもの、そこへ1つ技能を足したもの。
 *   足す技能は非アクションのスタイル技能で、資格を与えるもの・対決欄の技能名・タイミングがリアクションのもの。ベースの〈操縦〉が
 *   準備しているヴィークルのものでなければ、代わりになる技能(〈マルチドライバー〉)も足す。
 *   技能欄が「ドッジ」「パリー」の技能は、その手段の組み合わせにだけ足す。技能欄が「単独」の技能は足さない。
 *   リアクション用途をすべて一覧から隠した技能は、その技能だけでは並ばない。
 * - 検証は resolveReactionQualification(最終検証と同じ関数)。同じ手段・同じ技能の構成は1件にまとめる。
 * - 保存された技能の組み合わせ(アクター内用途)は、その構成(必須の組み合わせ技能を補う)で別に並べる。
 * @returns {Array<{mode:string, itemId:string, baseId:string, skillIds:string[], usageId:?string, comboId:?string,
 *   usageName:string}>} itemId=起動する技能(用途の持ち主)。skillIds はベースが先頭
 */
export function enumerateReactionOptions({ skills, combos = [], scope, rows = [], hasVehicle = false,
    operateSkillKeys = [], allowsUnopposable = false }) {
    const owned = skills.filter(levelOk);
    const named = scope === "check" ? [] : confrontationSkillRows(rows).map(r => r.key);
    const extrasFor = mode => owned.filter(s => s.type === "styleSkill" && !s.system.isAction && !usedAlone(s)
        && (effectiveReactionQualifications(s.system).length || hasReactionTiming(s) || named.some(key => matchesKey(s, key)))
        && (!comboMethods(s).length || comboMethods(s).includes(mode)));
    const reactionUsage = usage => usage.type === "reaction" && executionFormOf(usage) === "check";
    const listed = usage => reactionUsage(usage) && !usage.hideFromUsageSelection;
    const common = { owned, rows, hasVehicle, operateSkillKeys, allowsUnopposable };
    const options = [];
    const seen = new Set();
    for (const mode of reactionModesFor(scope, rows)) {
        const extras = extrasFor(mode);
        for (const owner of owned) {
            const actions = owner.system.actions ?? [];
            const stored = distinctUsages(actions.filter(listed));
            const usages = stored.length ? stored : actions.some(reactionUsage) ? [] : [SYNTHETIC_REACTION_USAGE];
            for (const usage of usages) {
                const base = owned.find(s => s.id === (usage._id ? effectiveBaseSkillId(usage, owner) : owner.id));
                if (!base) continue;
                const initial = [...new Set([base.id, owner.id, ...(usage.skillRefs ?? []).map(r => r.itemId)])].filter(Boolean);
                const added = [...new Set([...extras, ...vehicleStandIns({ base, mode, ...common })])];
                const starts = startingSets({ initial, owned, usage, rows, allowsUnopposable })
                    .flatMap(start => [start, ...added.filter(s => !start.includes(s.id)).map(s => [...start, s.id])]);
                for (const skillIds of searchCombinations({ ...common, base, usage, mode, starts, all: true })) {
                    const key = `${mode}:${stored.length > 1 ? usage._id : ""}:${[...skillIds].sort().join("|")}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    options.push({ mode, itemId: owner.id, baseId: base.id, skillIds, usageId: usage._id ?? null, comboId: null,
                        usageName: stored.length > 1 ? (usage.name ?? "") : "" });
                }
            }
        }
        for (const combo of combos) {
            if (!listed(combo)) continue;
            const base = owned.find(s => s.id === combo.baseSkillRef?.itemId);
            if (!base) continue;
            const initial = [base.id, ...(combo.skillRefs ?? []).map(r => r.itemId)].filter(Boolean);
            const starts = startingSets({ initial, owned, usage: combo, rows, allowsUnopposable });
            const skillIds = searchCombinations({ ...common, base, usage: combo, mode, starts, all: false })[0];
            if (skillIds) options.push({ mode, itemId: base.id, baseId: base.id, skillIds, usageId: combo._id, comboId: combo._id,
                usageName: "" });
        }
    }
    return options;
}
