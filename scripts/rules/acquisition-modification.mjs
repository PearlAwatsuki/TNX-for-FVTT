/** 用途に参加する技能本体(親・ベース・組み合わせ)を、その都度参照する。 */
function participants(parent, usage) {
    const ids = [...new Set([parent.id, usage.baseSkillRef?.itemId,
        ...(usage.skillRefs ?? []).map(r => r.itemId)].filter(Boolean))];
    return ids.map(id => id === parent.id ? parent : parent.actor?.items?.get(id)).filter(Boolean);
}

/** 改造して入手する技能(〈試作品〉〈謎のプレゼント〉)と、その改造値の式。 */
export function acquisitionModificationSources(parent, usage) {
    return participants(parent, usage)
        .map(item => ({ item, formula: item.system.acquisitionModification
            ?? (item.id === parent.id && usage.acquireModified ? "@item.self.system.levelTotal" : "") }))
        .filter(row => String(row.formula).trim());
}

/** 参加した技能の、判定で得られるアウトフィットの欄(acquisitionFilter)。無ければ空 */
const acquisitionText = skills => skills.map(s => String(s.system.acquisitionFilter ?? "").trim()).find(Boolean) ?? "";

/** 対応分類を持つ〈製作〉 */
const crafts = skills => skills.filter(s => s?.type === "generalSkill" && !!s.system?.craftCategory);

/**
 * 「craft」で得るものを選ぶ技能(〈レプリカ〉)に、組み合わせる〈製作〉。用途に組み合わせてあれば空(それを使う)。無ければ、持っている
 * 〈製作〉のうちから、選んだものに合うものを組み合わせる。
 * @param {object} parent 用途の親の技能
 * @param {object} usage
 * @returns {object[]}
 */
export function craftsToCombine(parent, usage) {
    const skills = participants(parent, usage);
    return acquisitionText(skills) !== "craft" || crafts(skills).length ? [] : crafts([...(parent.actor?.items ?? [])]);
}

/**
 * 判定で得る・作り出したアウトフィットを手に入れる相手。用途の対象にほかのキャラクターがいれば、その対象(〈差し入れ〉「「大分類：フーズ」の
 * アウトフィットを作成し、対象に取得させる」)。
 * @param {Array<{uuid:string, name:string}>} targetRefs 用途の対象
 * @param {string} actorUuid 判定する人
 * @returns {?Array<{uuid:string, name:string}>} 対象が無い・自分だけなら null(判定した人が手に入れる)
 */
export function acquisitionRecipients(targetRefs, actorUuid) {
    const refs = (targetRefs ?? []).filter(r => r?.uuid).map(({ uuid, name }) => ({ uuid, name: name ?? "" }));
    return refs.some(r => r.uuid !== actorUuid) ? refs : null;
}

/**
 * 判定で、選んだアウトフィットを得る・作り出す技能の、選べるアウトフィットの絞り込み(技能の acquisitionFilter。書き方は数える条件の
 * 絞り込みと同じ。〈サバイバルサーチ〉＝cat.drug|food、〈瞬間適応〉＝cat.biotech)。購入判定ではないので、購入値が外界以下でも必ず判定する。
 * 「craft」と書くと、組み合わせた〈製作〉の対応分類(〈レプリカ〉「組み合わせた〈製作〉の大分類のアウトフィット」)。用途に〈製作〉を
 * 組み合わせていなければ、持っている〈製作〉の対応分類をまとめたもの。
 * @param {object} parent 用途の親の技能
 * @param {object} usage
 * @returns {?string} 絞り込み。そのような技能が参加していなければ null。〈製作〉の対応分類が決まらなければ ""(どれも選べない)
 */
export function acquisitionFilterOf(parent, usage) {
    const skills = participants(parent, usage);
    const text = acquisitionText(skills);
    if (text !== "craft") return text || null;
    const categories = [...new Set([...crafts(skills), ...craftsToCombine(parent, usage)].map(s => s.system.craftCategory))];
    return categories.length ? `cat.${categories.join("|")}` : "";
}
