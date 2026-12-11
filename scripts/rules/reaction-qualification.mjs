import { getComboSuits } from "./tnx-check-engine.mjs";
import { qualifiesForReaction, reactionQualifications, usableInVehicleState } from "./action-qualifications.mjs";
import { resolveUsageSkills, alternativeComboNames, comboIgnoreKeys } from "./skill-chain-resolution.mjs";
import { timingConflict, timingConflictMessage } from "./usage-parameters.mjs";
import { asteriskSkillKeys, confrontationSkillRows, confrontationReactionTypes, confrontationHasCannot } from "./confrontation.mjs";
import { SYSTEM_ID } from "../constants.mjs";

const levelOk = item => Number(item.system.levelTotal ?? item.system.level) >= 1;
const normalize = item => ({ ...item.system, id: item.id, identificationKey: item.system.identificationKey || item.id });
const matchesKey = (item, key) => item.system.identificationKey === key
    || (item.system.isSubstitute && (item.system.substituteTarget ?? []).includes(key));

/**
 * リアクションする本人が受けている効果のどれかが、対決不可へのリアクションを許しているか(2026-12-09)。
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
 * 実際の参加技能だけを使う最終検証。候補の探索も必ずこの関数で検算する。
 * allowsUnopposable = 本人が受けている効果が対決不可へのリアクションを許している(effectsAllowUnopposable)
 * hasVehicle・operateSkillKey = 準備済みのヴィークルと、その操縦技能の識別キー。ドッジ・移動妨害・離脱妨害への
 * リアクションは、一般技能の「ヴィークル準備時」の印で使える技能が切り替わる(usableInVehicleState・2026-12-12)
 */
export function resolveReactionQualification({ base, participants = [], usage, mode, rows = [], hasVehicle = false,
    operateSkillKey = "", allowsUnopposable = false }) {
    const fail = reason => ({ ok: false, reason });
    if (!base) return fail("リアクションのベースになる技能が必要です。");
    const skills = [...new Map([base, ...participants].map(s => [s.id, s])).values()];
    // アクション技能を含む組み合わせではそれがベース。含まなければ非アクション技能がベース(Check_Rules「技能の組み合わせ」)
    if (skills.some(s => s.system.isAction && s.id !== base.id))
        return fail("組み合わせにアクション技能があるときは、その技能がベースになります。");
    if (skills.some(s => !levelOk(s))) return fail("参加技能はレベル1以上である必要があります。");
    // リアクションの判定はタイミングがリアクション。参加技能のタイミングがそれを含まなければ組み合わせられない
    const conflict = timingConflict(skills, { reaction: true });
    if (conflict) return fail(timingConflictMessage(conflict));
    if (mode !== "other" && usage?.type !== "reaction") return fail("リアクション用途を選択してください。");
    // 対決不可へのリアクション: 用途か、参加した技能のどれかか、受けている効果が許していればよい
    // (2026-12-05 技能の許可へ・2026-12-09 効果の許可を追加)
    if (confrontationHasCannot(rows) && !allowsUnopposable && !usage?.ignoresUnopposable
        && !skills.some(s => s.system.ignoresUnopposable === true))
        return fail("この判定は対決不可です。");
    const pool = skills.map(normalize);
    // 無視する指定技能: 用途の一覧と参加技能の一覧を合わせ、組み合わせ側だけに適用する
    const ignore = comboIgnoreKeys(usage?.ignoreComboSkills, skills);
    for (const skill of skills) {
        const root = normalize(skill);
        if (skill.id !== base.id && ignore.size)
            root.comboSkill = (root.comboSkill ?? []).filter(row => !ignore.has(row.name));
        const chain = resolveUsageSkills(root, pool);
        if (chain.defect) return fail(`必要な組み合わせ技能「${chain.defect}」が不足しています。`);
        if (chain.alternativeItemIds.length && !chain.alternativeItemIds.some(id => skills.some(s => s.id === id)))
            return fail("指定された選択組み合わせ技能が必要です。");
        // 候補が一つも所持されていない選択指定も見落とさない。
        const choices = alternativeComboNames(root.comboSkill);
        if (choices.length && !choices.some(key => skills.some(s => matchesKey(s, key))))
            return fail("指定された選択組み合わせ技能が必要です。");
    }
    if (skills.length > 1 && skills.some(s => s.system.noCombo)) return fail("組み合わせ不可の技能が含まれています。");
    if (!Number.isFinite(usage?.fixedResult) && !getComboSuits(skills.map(s => s.system)).length)
        return fail("参加技能に共通スートがありません。");
    if (mode === "other") return { ok: true, reason: null };
    const required = asteriskSkillKeys(rows);
    if (required.some(key => !skills.some(s => matchesKey(s, key)))) return fail("対決欄の必須技能が不足しています。");
    if (!required.length && !["reaction", "open"].includes(mode) && rows.length
        && !confrontationReactionTypes(rows).includes(mode))
        return fail("対決欄で許可されていないリアクション手段です。");
    const named = (mode === "reaction" || mode === "open")
        && confrontationSkillRows(rows).some(r => !r.asterisk && skills.some(s => matchesKey(s, r.key)));
    const methods = mode === "open" ? confrontationReactionTypes(rows)
        : mode === "reaction" ? confrontationReactionTypes(rows).filter(t => !["dodge", "parry"].includes(t)) : [mode];
    // ※は従来どおり指定技能による入口。統合ボタンの無印技能も独立の対決条件。
    // 資格はベースの技能(アクションかどうかを問わない)と、組み合わせた非アクションのスタイル技能から得る。
    // 一般技能は、ヴィークルの状態でその手段に使えるものだけ(2026-12-12)
    const vehicle = { prepared: hasVehicle, operateSkillKey };
    const qualifies = (skill, method) => qualifiesForReaction(skill.system, method) && usableInVehicleState(skill, method, vehicle);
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

/** 所持技能から合法な構成が存在するかを探索する。保存用途への補完・書込みは行わない。 */
export function findReactionCombination({ base, skills, usage, mode, rows = [], hasVehicle = false, operateSkillKey = "",
    allowsUnopposable = false }) {
    const owned = skills.filter(levelOk);
    const pool = owned.map(normalize);
    const initial = [base.id, ...(usage.skillRefs ?? []).map(r => r.itemId)].filter(Boolean);
    const required = mode === "other" ? [] : asteriskSkillKeys(rows);
    const named = ["reaction", "open"].includes(mode) ? confrontationSkillRows(rows).map(r => r.key) : [];
    const providers = owned.filter(s => (s.type === "styleSkill" && !s.system.isAction && reactionQualifications(s.system).length)
        || named.some(key => matchesKey(s, key)));
    // 対決不可の判定では、対決不可へのリアクションを許す技能を足した構成も探す(資格を与える技能と併せて)
    const unopposable = confrontationHasCannot(rows) && !usage.ignoresUnopposable && !allowsUnopposable
        ? owned.filter(s => s.system.ignoresUnopposable === true) : [];
    const starts = [initial, ...unopposable.map(s => [...initial, s.id])];
    const queue = starts.flatMap(start => [start, ...providers.map(s => [...start, s.id])]);
    const seen = new Set();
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
        }
        const key = [...ids].sort().join("|");
        if (invalid || seen.has(key)) continue;
        seen.add(key);
        if (missingChoices) { for (const id of missingChoices) queue.push([...ids, id]); continue; }
        const participants = [...ids].map(id => owned.find(s => s.id === id)).filter(Boolean);
        const result = resolveReactionQualification({ base, participants, usage, mode, rows, hasVehicle, operateSkillKey, allowsUnopposable });
        if (result.ok) return participants.map(s => s.id);
    }
    return null;
}
