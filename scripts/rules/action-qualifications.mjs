/** 技能の行動資格と対決手段。用途の種類から独立した正本。 */
export const ACTION_QUALIFICATION_LABELS = Object.freeze({
    dodge: "ドッジ", parry: "パリー",
    mentalReaction: "精神攻撃へのリアクション", socialReaction: "社会攻撃へのリアクション",
    moveBlockReaction: "移動妨害へのリアクション", escapeBlockReaction: "離脱妨害へのリアクション",
});
export const REACTION_METHOD_LABELS = Object.freeze({ ...ACTION_QUALIFICATION_LABELS, reaction: "リアクション" });

/** すべてのリアクションの手段に使える資格(2026-12-05)。以前の「空の資格＋リアクション用途」に代わる明示の資格。 */
export const ALL_REACTIONS = "reaction";
/** 技能シートに並べる行動資格(すべて → 手段ごと)。 */
export const QUALIFICATION_LABELS = Object.freeze({ [ALL_REACTIONS]: "リアクション（すべて）", ...ACTION_QUALIFICATION_LABELS });

/**
 * 技能シートの行動資格の並び(グループ → 資格キー)。資格を増やすときはここに足す。
 * グループは設定タブ「行動」の行動ごとのまとまりに対応する(key でテンプレートから引く)。
 * 表示ラベルは ACTION_QUALIFICATION_LABELS が正本。
 */
export const ACTION_QUALIFICATION_GROUPS = Object.freeze([
    { key: "reaction", label: "リアクション", keys: Object.freeze(Object.keys(QUALIFICATION_LABELS)) },
]);

/**
 * 資格を持たない旧用途(タイプが手段)から資格を取り出す。旧タイプ「リアクション」(汎用)は、
 * アクション技能なら「リアクション（すべて）」。非アクション技能の汎用用途は資格を与えていなかったので空。
 */
function legacyQualifications(source, types) {
    if (types.includes("reaction")) return source.isAction === true ? [ALL_REACTIONS] : [];
    return [...new Set(types)];
}

/**
 * タイプのみ変換し、用途エントリやバックアップの内容は変更しない。資格未設定時だけ抽出する。
 * Foundry は更新の差分(例: system.actions だけ)にも migrateData をかける。差分には資格の欄が無いので
 * 「未設定」に見えるが、用途がすでにタイプ「リアクション」なら旧データではない。そのときは資格を
 * 補わない(補うと用途を書き換えるたびに資格を消していた・2026-12-05 修正)。旧タイプ(手段)を
 * 持つか、技能そのもの(isAction を持つ)のときだけ取り出す。
 */
export function migrateReactionUsages(source) {
    const usages = Array.isArray(source.actions) ? source.actions : [];
    const old = usages.filter(u => Object.hasOwn(REACTION_METHOD_LABELS, u.type));
    const types = old.map(u => u.type);
    const isLegacy = types.some(type => type !== "reaction") || Object.hasOwn(source, "isAction");
    if (source.actionQualifications === undefined && old.length && isLegacy) {
        source.actionQualifications = legacyQualifications(source, types);
    }
    for (const usage of old) usage.type = "reaction";
    return source;
}

/** 未移行の辞典索引にも同じ規則を適用する。元のデータは変更しない。 */
export function reactionQualifications(system) {
    if (system.actionQualifications !== undefined) return system.actionQualifications;
    const types = (system.actions ?? []).map(u => u.type).filter(t => Object.hasOwn(REACTION_METHOD_LABELS, t));
    return types.length ? legacyQualifications(system, types) : [];
}

export function hasReactionUsage(system) {
    return (system.actions ?? []).some(u => Object.hasOwn(REACTION_METHOD_LABELS, u.type));
}

/** 技能の行動資格がその手段を含むか(「リアクション（すべて）」はすべての手段を含む)。アクションかどうかは見ない。 */
export function qualifiesForReaction(system, method) {
    const qualifications = reactionQualifications(system);
    return qualifications.includes(ALL_REACTIONS) || qualifications.includes(method);
}

/**
 * アクション技能がその手段のリアクションの資格を持つか。資格は技能の行動資格だけで決まり、
 * リアクション用途の有無は見ない(2026-12-05。用途はアイテムから起動する入口)。
 */
export function hasReactionQualification(system, method) {
    return system.isAction === true && qualifiesForReaction(system, method);
}

/**
 * 「空の資格＋リアクション用途」を持つアクション技能か。以前は汎用の資格だった。また、用途を書き換えると
 * 資格が空になる不具合(migrateReactionUsages・2026-12-05 修正)でもこの形になった。ワールドの移行の対象。
 */
export function hasLegacyGenericQualification(system) {
    return system.isAction === true && Array.isArray(system.actionQualifications)
        && system.actionQualifications.length === 0 && hasReactionUsage(system);
}

/** UIの入口や用途タイプと独立した判定分類。能動側の行動と選択済み手段を併せて照合する。 */
export function reactionCheckTypes(reaction) {
    if (!reaction) return [];
    const byAction = { mentalAttack: "mentalReaction", socialAttack: "socialReaction",
        move: "moveBlockReaction", escape: "escapeBlockReaction" };
    const activeType = reaction.activeUsageType || (reaction.activeAttackCategory ? `${reaction.activeAttackCategory}Attack` : "");
    return [...new Set(["reaction", byAction[activeType],
        Object.hasOwn(ACTION_QUALIFICATION_LABELS, reaction.mode) ? reaction.mode : null].filter(Boolean))];
}
