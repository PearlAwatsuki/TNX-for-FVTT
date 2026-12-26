import { outfitClassifications } from "../data/item/outfit-categories.mjs";

/**
 * 技能の行動資格と対決手段。用途の種類から独立した正本。
 * 物理攻撃へのリアクション: ドッジ・パリーでない物理攻撃へのリアクション(〈元力⑨：生物〉〈撃ち返し〉など)。
 * 攻撃以外の判定へのリアクション: 登場判定や〈社会〉の判定など、攻撃でない判定へのリアクション(〈隠れ家〉
 *   〈キープオフ〉など)。
 * この2つは、物理攻撃への「リアクション」と、判定カードの右クリックメニュー「この判定にリアクションを行う」で照合する
 * (reactionMethodsFor)。どちらも対決欄の選択肢には出さない(CONFRONTATION_REACTION_VALUES)。
 */
export const ACTION_QUALIFICATION_LABELS = Object.freeze({
    dodge: "ドッジ", parry: "パリー", physicalReaction: "物理攻撃へのリアクション",
    mentalReaction: "精神攻撃へのリアクション", socialReaction: "社会攻撃へのリアクション",
    moveBlockReaction: "移動妨害へのリアクション", escapeBlockReaction: "離脱妨害へのリアクション",
    checkReaction: "攻撃以外の判定へのリアクション",
});
export const REACTION_METHOD_LABELS = Object.freeze({ ...ACTION_QUALIFICATION_LABELS, reaction: "リアクション" });

/** すべてのリアクションの手段に使える資格。以前の「空の資格＋リアクション用途」に代わる明示の資格。 */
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
 * ヴィークル準備時で、行う技能が切り替わる行動。移動・離脱は行動、ほかはリアクションの手段。
 * 一般技能は、行動ごとの「ヴィークル準備時」の印(vehicleActions)で、ヴィークルを準備しているときに使うか
 * (〈操縦〉)、準備していないときに使うか(〈運動〉〈回避〉)が決まる。スタイル技能は切り替えない。
 */
export const VEHICLE_SWITCHED_ACTIONS = Object.freeze(["move", "escape", "dodge", "moveBlockReaction", "escapeBlockReaction"]);
/** 切り替わる行動の表示名 */
export const VEHICLE_ACTION_LABELS = Object.freeze({ move: "移動", escape: "離脱",
    ...Object.fromEntries(["dodge", "moveBlockReaction", "escapeBlockReaction"].map(key => [key, ACTION_QUALIFICATION_LABELS[key]])) });

/**
 * 「ヴィークル準備時」の印を付けられる行動(その行動の資格を持つもの)。
 * @param {object} system 技能の system
 * @returns {string[]}
 */
export function vehicleSwitchableActions(system) {
    const qualifications = Array.isArray(system?.actionQualifications) ? system.actionQualifications : [];
    return VEHICLE_SWITCHED_ACTIONS.filter(key => key === "move" ? system?.moves === true
        : key === "escape" ? system?.escapes === true : system?.reacts === true && qualifications.includes(key));
}

/** 「ヴィークル準備時」の印の真偽フラグの置き場(system.vehicleAction.<行動>)。AE のオン/オフは実効値(…Total)へ着地する。 */
export const VEHICLE_ACTION_FLAG_ROOT = "vehicleAction";

/**
 * 「ヴィークル準備時」の印を、行動ごとの真偽フラグにする(素の値)。効果でオン/オフするための着地の元。
 * @param {object} system 技能の system
 * @returns {Record<string, boolean>}
 */
export function vehicleActionFlags(system) {
    const marked = system?.vehicleActions ?? [];
    return Object.fromEntries(VEHICLE_SWITCHED_ACTIONS.map(key => [key, marked.includes(key)]));
}

/** ヴィークルの小分類 → そのヴィークルを操る〈操縦〉の識別キー */
const OPERATE_SKILL_BY_MINOR = Object.freeze({
    groundVehicle: "operate_ground-vehicles", aircraft: "operate_aircraft", ship: "operate_ships",
    walker: "operate_walker", drone: "operate_drone",
});

/**
 * ヴィークルを操れる〈操縦〉の識別キー。「対応する操縦」を選んでいなければ小分類で決まる。
 * ほかの小分類としても扱うヴィークル(鐙「「小分類：ドローン」としても扱う」)は、その小分類の〈操縦〉でも操れる。
 * 空なら決まっていない(どの〈操縦〉でもよい)。
 * @param {?{system?: object}} vehicle 準備しているヴィークル
 * @returns {string[]}
 */
export function operateSkillKeysOf(vehicle) {
    if (!vehicle?.system) return [];
    const { operateSkillKey, minorCategory } = vehicle.system;
    const others = outfitClassifications(vehicle.system).map(c => c.minor).filter(minor => minor !== minorCategory);
    return [...new Set([operateSkillKey || OPERATE_SKILL_BY_MINOR[minorCategory],
        ...others.map(minor => OPERATE_SKILL_BY_MINOR[minor])].filter(Boolean))];
}

/** 代用技能が代わりになる技能の識別キー(代用技能でなければ空) */
const substituteKeysOf = skill => (skill?.system?.isSubstitute === true ? skill.system.substituteTarget ?? [] : []);

/**
 * 組み合わせた技能のうち代用技能が、代わりになる技能の識別キー。この判定の〈操縦〉は、ほかの種類のヴィークルの〈操縦〉としても
 * 扱う(〈マルチドライバー〉「組み合わせた判定はあらゆる〈操縦〉として使用できる」)。usableInVehicleState の combinedAs に渡す。
 * @param {Array<{system?: object}>} skills 組み合わせた技能
 * @returns {string[]}
 */
export const combinedAsKeys = skills => [...new Set((skills ?? []).flatMap(substituteKeysOf))];

/**
 * 持っている技能のうち、〈操縦〉に組み合わせれば今のヴィークルを動かせるようになるもの(〈マルチドライバー〉)。
 * 技能欄が「単独」の技能は組み合わせられない。
 * @param {Array<{type?: string, system?: object}>} skills
 * @param {{prepared?: boolean, operateSkillKeys?: string[]}} vehicle
 * @returns {Array<object>}
 */
export const operateStandIns = (skills, vehicle) => (vehicle.prepared ? skills ?? [] : []).filter(s => s?.type === "styleSkill"
    && s.system?.isAction !== true && !(s.system?.comboSkill ?? []).some(r => r?.value === "single")
    && substituteKeysOf(s).some(key => vehicle.operateSkillKeys?.includes(key)));

/**
 * 技能を、今のヴィークルの状態でその行動に使えるか。切り替わる行動の一般技能だけを絞る。
 * 印のある行動はヴィークルを準備しているときだけ、印の無い行動は準備していないときだけ使える。
 * 準備しているときは、そのヴィークルを操れる〈操縦〉だけ。準備しているときに使う技能は効果で切り替えられ、
 * 効果が印を付けた技能は〈操縦〉でなくてよい(グライド「〈操縦〉ではなく〈回避〉でドッジを行なう」)。
 * @param {{type?: string, system?: object}} skill
 * @param {string} action 行動(移動・離脱)かリアクションの手段
 * @param {{prepared?: boolean, operateSkillKeys?: string[], combinedAs?: string[]}} [vehicle] combinedAs=この組み合わせの
 *   〈操縦〉を、代わりとして扱う技能の識別キー({@link combinedAsKeys})
 * @returns {boolean}
 */
export function usableInVehicleState(skill, action, vehicle = {}) {
    if (skill?.type !== "generalSkill" || !VEHICLE_SWITCHED_ACTIONS.includes(action)) return true;
    const marked = (skill.system?.vehicleActions ?? []).includes(action);
    if (!vehicle.prepared) return !marked;
    if (!(skill.system?.[VEHICLE_ACTION_FLAG_ROOT]?.[`${action}Total`] ?? marked)) return false;
    return !marked || !vehicle.operateSkillKeys?.length
        || [skill.system?.identificationKey, ...(vehicle.combinedAs ?? [])].some(key => vehicle.operateSkillKeys.includes(key));
}

/**
 * 移動・離脱の判定を、今のヴィークルの状態で行えない理由。行えれば null。
 * 参加した技能のどれかが、その行動の資格を持ち、今の状態で使えればよい。資格を持つ技能が一つも無ければ
 * 止めない(行動の資格はリアクションのほかは用途のタイプが決めている)。
 * @param {string} action move | escape
 * @param {Array<{type?: string, system?: object}>} skills 参加した技能
 * @param {{prepared?: boolean, operateSkillKeys?: string[]}} vehicle
 * @returns {?string}
 */
export function vehicleActionBlockReason(action, skills, vehicle = {}) {
    const flag = { move: "moves", escape: "escapes" }[action];
    if (!flag) return null;
    const qualified = (skills ?? []).filter(s => s?.system?.[flag] === true);
    const state = { ...vehicle, combinedAs: combinedAsKeys(skills) };
    if (!qualified.length || qualified.some(s => usableInVehicleState(s, action, state))) return null;
    const label = action === "move" ? "移動" : "離脱";
    return vehicle.prepared
        ? `ヴィークルを準備しているため、この技能では${label}できません。`
        : `準備済みのヴィークルが無いため、この技能では${label}できません。`;
}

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
 * 補わない(補うと用途を書き換えるたびに資格を消していた)。旧タイプ(手段)を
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

/** 資格ごとの真偽フラグの置き場(system.qualification.<資格キー>)。AE のオン/オフはその実効値(…Total)へ着地する。 */
export const QUALIFICATION_FLAG_ROOT = "qualification";

/**
 * 資格ごとの真偽フラグ(素の値)を行動資格の一覧から導く。技能の派生データで作り、
 * AE の特性フラグ(AE_FLAG_PARAMS の qualification.*)の着地の元にする。
 * @param {object} system 技能の system
 * @returns {Record<string, boolean>}
 */
export function qualificationFlags(system) {
    const list = reactionQualifications(system);
    return Object.fromEntries(Object.keys(QUALIFICATION_LABELS).map(key => [key, list.includes(key)]));
}

/**
 * 実効の行動資格。キャラクターの AE が技能の資格フラグをオン/オフしたもの
 * (〈獣の巣〉〈剣圧〉=使うと効果が続く間〈自我〉〈白兵〉が離脱妨害へのリアクションの資格を得る)を足し引きする。
 * AE の着地が無い(辞典・直下のアイテム・素のデータ)ときは素の資格のまま。
 * **照合だけが読む**。設定を書き込む側(技能シート・用途の自動入力・移行)は素の reactionQualifications を読む
 * (AE で付いた資格を保存データへ書き込まないため)。
 * @param {object} system 技能の system
 * @returns {string[]}
 */
export function effectiveReactionQualifications(system) {
    const base = reactionQualifications(system);
    const flags = system?.[QUALIFICATION_FLAG_ROOT];
    if (!flags || typeof flags !== "object") return base;
    const out = new Set(base);
    for (const key of Object.keys(QUALIFICATION_LABELS)) {
        const total = flags[`${key}Total`];
        if (total === true) out.add(key);
        else if (total === false) out.delete(key);
    }
    return [...out];
}

/**
 * 技能の行動資格がその手段を含むか(「リアクション（すべて）」はすべての手段を含む)。アクションかどうかは見ない。
 * 実効の資格(AE で足し引きしたもの)で照合する。
 */
export function qualifiesForReaction(system, method) {
    const qualifications = effectiveReactionQualifications(system);
    return qualifications.includes(ALL_REACTIONS) || qualifications.includes(method);
}

/**
 * アクション技能がその手段のリアクションの資格を持つか。資格は技能の行動資格だけで決まり、
 * リアクション用途の有無は見ない(用途はアイテムから起動する入口)。
 * 用途の対決欄の自動入力(設定の書き込み)が読むので、素の資格で判定する(AE の資格は入れない)。
 */
export function hasReactionQualification(system, method) {
    const qualifications = reactionQualifications(system);
    return system.isAction === true && (qualifications.includes(ALL_REACTIONS) || qualifications.includes(method));
}

/**
 * 「空の資格＋リアクション用途」を持つアクション技能か。以前は汎用の資格だった。また、用途を書き換えると
 * 資格が空になる不具合(migrateReactionUsages)でもこの形になった。ワールドの移行の対象。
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
