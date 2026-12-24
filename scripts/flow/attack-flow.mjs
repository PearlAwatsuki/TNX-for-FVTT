/**
 * @fileoverview 攻撃フロー(正本 Damage_Rules.md / Check_Rules.md「差分値」)。
 *
 * attack 用途の起動→命中判定(達成値まで算出・成否保留)→攻撃カード→系統別リアクション→
 * 対決解決→命中確定、までを担う。ダメージ算出は damage-flow.mjsへ続く。
 *
 * - 起動: アイテムロール(アクターシート)と使用ボタンの両対応。
 * - 対象: Foundry のターゲット指定を優先→選択ダイアログ→「対象なし」も許容(RL 手動運用)。
 *   参照は UUID(トークンの合成アクターにも命中するように)。
 * - 攻撃カード: 成否保留で投稿し、リアクション導線を系統別に表示(物理=ドッジ/パリー/
 *   リアクションしない・精神/社会=リアクション/リアクションしない)。**解決後はボタン領域を
 *   丸ごと成否表示に置換**(フラグ+renderChatMessageHTML のライブ書き換え=checkRequest と同型)。
 * - パリー: 判定成立なら敗北でも受け値をダメージ軽減へ(parryGuard)。AR−1 の専用の自動化は
 *   ない——AR 消費は用途の消費先設定(consumeTargets の
 *   type="actionRank")で行い、パリー技能の用途に「AR を消費」を設定して表す。
 * - 対決: 受動有利=攻撃達成値がリアクション達成値を上回れば命中・同値/未満は攻撃側敗北(攻撃終了)。
 * - リアクションの宣言タイミング・回数の進行管理はここでは強制しない(戦闘トラッカー側の役割)。
 *
 * 既知の制限: リアクション判定の実行アクターはワールドアクター前提(リンクなしトークンの
 * 合成アクターによるリアクションは未対応)。
 */

import { REACTION_METHOD_LABELS, operateSkillKeysOf } from "../rules/action-qualifications.mjs";
import { enumerateReactionOptions, effectsAllowUnopposable, reactionRowsFor } from "../rules/reaction-qualification.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { TnxCheckFlow } from "./tnx-check-flow.mjs";
import { SUIT_TO_ABILITY } from "../rules/tnx-check-engine.mjs";
import { buildUsageCheckContext } from "./usage-check-context.mjs";
import { resolveUsageTargetRefs, currentTargetRefs } from "./target-resolution.mjs";
import { preparedVehicle, getActingActor } from "../session/vehicle-state.mjs";
import { ListSelectionDialog, ChoiceButtonDialog } from "../ui/tnx-dialog.mjs";
import { TnxSocketHandler } from "../core/tnx-socket-handler.mjs";
import { resolveNoReaction, resolveOpposed, formatAttackLabel, combineWeaponAttack, resolveAttackRecheckState } from "../rules/attack-flow.mjs";
import { resolveTargetDefense, resolveOpenReactions } from "../rules/reaction.mjs";
import { evaluateBonusRows, evaluateSelfBonus, createEffectBonusEvaluator } from "../rules/tnx-formula.mjs";
import { selectFormulaContributions } from "../rules/formula-duplicates.mjs";
import { buildCheckCardContext, suitSymbolOf } from "../chat/check-card-context.mjs";
import { resolvePhysicalAttackWeapons, attackWeaponDisplayName } from "../rules/attack-weapons.mjs";
import { readFlag, gatherParryGuardSources, collectActorEffectBuffs, checkEffectBuffs, attackRecordContext, againstContext, gatherControlAgainstSources } from "../data/item/helpers.mjs";
import { overrideBuffs } from "../rules/formula-overrides.mjs";
import { keepsReductionSkill } from "../rules/damage-handling.mjs";
import { isFleshParry } from "../rules/parry-weapons.mjs";
import { formatSkillCombination } from "../ui/skill-select.mjs";
import { usageParentName, deriveUsageAutoFill } from "../core/usage-derivation.mjs";
import { movementStagesFromAchievement } from "../rules/vehicle-move.mjs";
import { resolveUsageSettings } from "../rules/usage-skill-sync.mjs";
import { USAGE_TYPE_LABELS, USAGE_TYPE_DEFS, attackCategoryOf, usageDisplayName, effectiveBaseSkillId,
    defaultConfrontationForType } from "../rules/usage-types.mjs";
import {
    confrontationHasCannot, isOpposedConfrontation,
} from "../rules/confrontation.mjs";

import { keepTogether, nowrap } from "../chat/chat-text.mjs";
import { cardField, cardResult } from "../chat/chat-card.mjs";


// 攻撃系統の明示表記(判定カードで物理/精神/社会攻撃を明示)。
// ※物理攻撃が与えるのは肉体ダメージ(攻撃名とダメージ名がずれるのは物理のみ)。
import { restoreReactionDefense, reactionEffectPatch } from "../rules/reaction-effects.mjs";
import { targetIncludedOf } from "../rules/target-inclusion.mjs";
import { opposingParryGuard, opposingControlValue } from "../rules/opposing-mods.mjs";
import { filterRowsByCategory, buildDamageModifyRows, reductionSkillBonus } from "../rules/damage-skill-use-logic.mjs";

export const ATTACK_CATEGORY_LABELS = Object.freeze({
    physical: "物理攻撃",
    mental:   "精神攻撃",
    social:   "社会攻撃",
});

// リアクションの解決(resolution)の保存値ごとの表示ラベル。入口は「リアクション」1ボタンで、
// resolution は "reaction" で保存される。"other" と系統タイプキーは旧カードの表示互換。
// none=リアクションしない(スキップ=制御値受け・旧カード互換の表示にも使う)
const MODE_LABELS = Object.freeze({
    ...Object.fromEntries(["dodge", "parry", "mentalReaction", "socialReaction",
        "moveBlockReaction", "escapeBlockReaction"].map(k => [k, REACTION_METHOD_LABELS[k]])),
    reaction: "リアクション",
    other:    "リアクション（その他）",
    none:     "リアクションしない",
});

// ─── 起動(attack 用途の使用) ─────────────────────────────────────────────────

/**
 * attack 用途の使用(エントリポイント)。
 * @param {Item} item 用途を持つアイテム(技能・武器等)
 * @param {object} usage attack 用途エントリ
 */
export async function useAttack(item, usage) {
    const actor = item.actor;
    if (!actor) {
        ui.notifications.warn("攻撃はアクターが所持しているアイテムからのみ使用できます。");
        return;
    }
    const category = attackCategoryOf(usage.type) || "physical";

    // 武器解決(物理のみ): **一本目=戦闘タブの「攻撃で使用」**
    // (actor.system.weaponRefs.attackItemId・空欄=生身)・用途の weaponRefs は2本目以降の追加分。
    // どちらも無ければ生身(baseAttack)フォールバック。複数武器は攻撃力を合算する
    // (合算能力の表現・純ロジックは combineWeaponAttack)。
    // FA(フルオート)の自動加算はしない——FA 値は用途のダメージボーナス式で
    // 手動参照(@item.<識別キー>.system.FAValueTotal)する。弾数の消費は用途の消費設定のみ。
    let weaponAttack = 0, damageType = "", attackSourceName = "", stunCapable = false, weaponDamageType = "";
    let attackWeaponIds = [];
    let attackWeaponItems = [];
    let weaponCanStun = false;
    if (category === "physical") {
        // 白兵/射撃の区分フラグで使用武器を絞る。生身(生身書き換え装備・
        // cyborg 含む)は白兵武器として扱う。射撃攻撃は純粋な生身では行えない=射撃武器フラグの
        // 武器を準備していなければ「準備している武器が無い」扱いで判定不可
        const { weapons: usedWeapons, error } = resolvePhysicalAttackWeapons(actor, usage, item);
        if (error) {
            ui.notifications.warn(error);
            return;
        }
        const referenceWeapon = usedWeapons.find(w => (w.system.attack?.damageTypeTotal || w.system.attack?.damageType) === "reference");
        if (referenceWeapon) {
            ui.notifications.warn(`「${referenceWeapon.name}」の攻撃力は解説参照です。解説に従って攻撃属性と数値を設定してください。`);
            return;
        }
        // 数値は実効値(total=AE込み)を読む(UI 表示と同じ値・素値 value は編集用ベース)
        const weapons = usedWeapons
            .map(w => ({
                itemId:      w.id,
                name:        attackWeaponDisplayName(w),
                attackValue: Number(w.system.attack?.total ?? w.system.attack?.value) || 0,
                damageType:  w.system.attack?.damageTypeTotal || w.system.attack?.damageType || "",
            }));
        attackWeaponIds = weapons.map(w => w.itemId);
        attackWeaponItems = usedWeapons;
        // 武器の「使うときに選ぶ」欄(グラスBEE「使用時に携帯しているドラッグひとつを選択」)。やめたら攻撃しない
        const { ensureUseChoices } = await import("./item-choices-flow.mjs");
        for (const w of usedWeapons) if (!(await ensureUseChoices(w))) return;
        weaponCanStun = !usedWeapons.length || usedWeapons.some(w => readFlag(w.system, "canStun"));
        stunCapable = weaponCanStun || usage.canStun === true;
        // 生身は value+mod が実効(AE はネイティブに value/mod へ乗る・UI 表示も value+mod)
        const baseAtk = actor.system.baseAttack ?? {};
        weaponDamageType = combineWeaponAttack(weapons, "", {
            value: (Number(baseAtk.value) || 0) + (Number(baseAtk.mod) || 0),
            damageType: baseAtk.damageTypeTotal || baseAtk.damageType,
        }).damageType;
        ({ weaponAttack, damageType, attackSourceName } =
            combineWeaponAttack(weapons, usage.damageType, {
                value: (Number(baseAtk.value) || 0) + (Number(baseAtk.mod) || 0),
                damageType: baseAtk.damageTypeTotal || baseAtk.damageType,
            }));
    }

    // 対象決定(決定表駆動): 用途の「対決」×「対象」で解決する(レティクル全件・
    // 対象数の自動化はしない)。対象なし群(-/解説参照/その他)は対象のない対決判定へのリアクションへ。
    // 未ターゲット時のダイアログ/自動セルフは target-resolution が担う
    const targets = await resolveUsageTargetRefs(actor, usage);
    if (targets === null) return; // 選択ダイアログのキャンセル

    // 参加技能・報酬点・消費・適用効果は判定起動の共通前段で解決する(報酬点ブロック(口座凍結/信用失墜)も
    // ここで読む)。攻撃対象の決定(上)を先に済ませて
    // から呼ぶ=適用効果のターゲット解決が攻撃対象と一致する
    // 消費先「使用武器」はこの攻撃に使う武器の残弾へ解決する
    const base = await buildUsageCheckContext(actor, item, usage, { attackWeapons: attackWeaponItems });
    if (!base) return;

    // 弾数の自動消費はしない: 通常射撃・FA射撃を問わず、弾数の消費は
    // 用途の消費設定(残弾・使用武器の残弾)からのみ発生する(buildUsageCheckContext 内で処理済み)。

    await TnxCheckFlow.open({
        ...base,
        // 用途タイプ・武器種別を上書き: usageCheck/timingCheck バフの照合に使う
        usageType:        usage.type,
        usageKind:        "attack",
        attackWeaponKind: category === "physical" ? (usage.attackWeaponKind === "ranged" ? "ranged" : "melee") : null,
        targetValue:  null, // 成否は対決判定カード上で確定(リアクションなし=制御値/対決=相手の達成値)
        targetValueFromUsage: false,
        // 固定の達成値(銃座「攻撃の達成値は12」): カードを出さずにこの達成値で攻撃する
        ...(Number.isFinite(usage.fixedResult) ? { fixedAchievement: usage.fixedResult } : {}),
        usageEffects: null, // 適用効果は攻撃ペイロードで運ぶ(攻撃カード→ダメージカードの順に引き継ぐ)
        attack: {
            attackerUuid: actor.uuid,
            attackerName: actor.name,
            targets,   // 命中判定は全対象で共有・postAttackCard が対象ごとの状態へ展開
            isAttack: true,                    // 対決判定カードの攻撃項目を出す
            usageType: usage.type,
            attackWeaponKind: category === "physical" ? (usage.attackWeaponKind === "ranged" ? "ranged" : "melee") : null,
            // 対決欄: リアクション導線の正本(手段行・技能名行・不可マスク)
            confrontation: foundry.utils.deepClone(usage.confrontation ?? []),
            category, damageType, weaponDamageType, weaponAttack, attackSourceName,
            damageTypeOptions: usage.damageTypeOptions ?? [],
            damageBonuses: usage.damageBonuses ?? [],
            damageBonusSelf: usage.damageBonusSelf ?? "",
            damageBonusSelfStackable: usage.damageBonusSelfStackable === true,
            // 対象条件: 自身の修正値の条件と「ウェットの対象には効果がない」
            // (行の条件は damageBonuses の各行が運ぶ)
            damageBonusSelfCondition: usage.damageBonusSelfCondition ?? null,
            // 攻撃の相手への修正: 参加した技能・使用武器の欄の行(rules/opposing-mods.mjs)
            opposingParryGuardBonuses: usage.opposingParryGuardBonuses ?? [],
            opposingDodgeBonuses: usage.opposingDodgeBonuses ?? [],
            targetDefenceBonuses: usage.targetDefenceBonuses ?? [],
            noEffectVsWet: usage.noEffectVsWet === true,
            sourceItemId: item.id,
            attackWeaponIds,
            // 修正の行の条件: 攻撃に使った武器がレーザー武器か・“生身”か(生身を書き換える武器を含む)
            attackWeaponLaser: attackWeaponItems.some(w => readFlag(w.system, "isLaser")),
            attackWeaponFlesh: category === "physical"
                && (!attackWeaponItems.length || attackWeaponItems.some(w => readFlag(w.system, "isFleshChange") || w.system?.attackAsFlesh === true)),
            // 修正の行の条件 weapon.hack: 攻撃に使った武器に電制がある(「－」は無い・0 は有る。バーチャルアーマー)
            attackWeaponHack: attackWeaponItems.some(w => w.system?.hack?.mode === "value"),
            weaponCanStun,
            stunCapable,
            stunDeclared: false,               // 判定ダイアログのトグルで宣言される
            // 修正の行の条件 attack.thrown: 武器を投射した攻撃(判定ダイアログのチェックで決める。貫威)
            attackThrown: false,
            // 修正の行の条件 attack.single: この攻撃の用途の「対象」(〈ファイアファイター〉)
            attackTarget: usage.target ?? "",
            // 修正の行の条件 attack.fullAuto: 消費先に「使用武器（フルオート射撃）」がある用途の攻撃(ラトルスネーク)
            attackFullAuto: (usage.consumeTargets ?? []).some(c => c?.itemId === "@weaponsFA"),
            skillLabel: base.skillLabel,
            usageName: usageDisplayName(usage, item.name),
            usageEffects: base.usageEffects,   // 付与効果ペイロード(null=効果なし)。攻撃カードのフラグへ
        },
    });
}

/**
 * 非攻撃の対決判定を起動する。対決欄に有効行のある判定タイプ
 * (判定/移動/離脱)が対象で、攻撃カードを一般化した対決判定カード(成否保留・対決欄由来の
 * リアクション導線)へ乗せる。攻撃専用項目(武器・ダメージ)は出さない。
 * 移動文脈(openExtra.movement)は対決判定カードに畳み込む(達成値÷10 段階を条件表示)。
 * @param {Item} item 用途を持つアイテム
 * @param {object} usage 対決欄に有効行のある判定系用途
 * @param {object} [openExtra] 起動元の追加文脈(TnxCheckFlow.open へ合流)
 */
export async function useOpposedCheck(item, usage, openExtra = {}) {
    const actor = item.actor;
    if (!actor) {
        ui.notifications.warn("対決判定はアクターが所持しているアイテムからのみ使用できます。");
        return;
    }
    // 対象: 攻撃と同じ決定表駆動。対象なし群(移動・離脱の既定=対象「-」等)は
    // 対象要求をせず、カード上のオープンなリアクション導線で受ける
    const targets = await resolveUsageTargetRefs(actor, usage);
    if (targets === null) return;

    const base = await buildUsageCheckContext(actor, item, usage);
    if (!base) return;

    // 移動文脈は対決判定カードのペイロードへ畳み込む(ctx.movement のままだと _execute が
    // 移動カード側の分岐に入るため。非対決の移動は移動カード)
    const { movement, ...restExtra } = openExtra;

    await TnxCheckFlow.open({
        ...base,
        targetValue:  null, // 成否は対決判定カード上で確定(対決=相手の達成値)
        targetValueFromUsage: false,
        usageEffects: null, // 適用効果はペイロードで運ぶ(攻撃カードと同じ)
        attack: {
            attackerUuid: actor.uuid,
            attackerName: actor.name,
            targets,
            isAttack: false,                   // 攻撃専用項目(武器・ダメージ)は出さない
            usageType: usage.type,
            confrontation: foundry.utils.deepClone(usage.confrontation ?? []),
            category: "", damageType: "", weaponAttack: 0, attackSourceName: "",
            damageBonuses: [], damageBonusSelf: "",
            sourceItemId: item.id,
            stunCapable: false, stunDeclared: false,
            skillLabel: base.skillLabel,
            usageName: usageDisplayName(usage, item.name),
            usageEffects: base.usageEffects,
            ...(movement ? { movement } : {}),
        },
        ...restExtra,
    });
}

// ─── 攻撃カードの投稿(判定完了時・TnxCheckFlow._execute から) ─────────────────

/**
 * 命中判定完了後に攻撃カードを投稿する(通常の結果カードの代わり)。
 * 成否は保留(state=pending)し、リアクション導線をカード上で提供する。
 * recheckCtx: 再判定用スナップショット(あればカードに「再判定」ボタンが出る)。
 */
export async function postAttackCard({ payload, result, suit, cardCheckValue = null, card, fromDeck, trumpUsed, suitMismatch, checkSources = [], recheckCtx = null, isRecheck = false }) {
    const attacker = await fromUuid(payload.attackerUuid).catch(() => null);

    // 全体の状態(命中判定は全対象で共有・複数対象一括): ファンブル/スート不一致は
    // 判定全体が失敗。対象なしは open。それ以外は対象ごとに解決(active)
    let state;
    if (result.fumble) state = "fumble";
    else if (suitMismatch) state = "miss";
    else if (!(payload.targets?.length)) state = "open";
    else state = "active";

    // 移動: 達成値が10に満たない(=0段階)場合はその時点で**移動失敗=
    // 判定失敗扱い**(移動を妨害するまでもないため)。リアクション導線も出さない
    const movementFailed = !!payload.movement && !result.fumble && !suitMismatch
        && movementStagesFromAchievement(Number(result.achievement) || 0) === 0;
    if (movementFailed) state = "failed";

    // リアクション導線の有無は対決欄が正。「-」「なし」だけの攻撃は
    // 対決判定にならない=対象は制御値で確定する(リアクション不能)
    const opposed = isOpposedConfrontation(payload.confrontation);

    // 対象ごとの状態。controlValue=リアクションしなければ目標値になる対象の制御値(攻撃スート対応・
    // 攻撃のみ)。fumble/miss(スート不一致)は全対象を miss とし、リアクション導線を出さない
    const isAttack = payload.isAttack !== false;
    const targets = [];
    for (const t of (payload.targets ?? [])) {
        targets.push(await initialTargetEntry(t, { state, suit, isAttack, opposed,
            achievement: result.achievement, insensibleBy: result.insensibleBy, controlMods: payload.opposingMods?.control,
            usageType: payload.usageType, record: payload }));
    }

    // ダメージカードは命中判定のカードとは別に出す(Damage_Rules)ため、攻撃カードは
    // ダメージ値を持たない(damageRolled=ダメージ・カードを出したかのみ)
    const flags = {
        ...payload,
        targets,        // 対象ごとの状態(payload.targets の素の {uuid,name} を上書き)
        state,
        achievement: result.achievement,
        // 判定に使用したカードの値(N◎VA数字・式の @card 用。21固定は A の数字=11)
        cardValue: cardCheckValue === "FIXED_21" ? 11 : (Number.isFinite(cardCheckValue) ? cardCheckValue : 0),
        suit,
        damageRolled: false,
        // 《不可知》: この行動には神業以外のリアクション(カバー含む)ができない。ダメージカードへも運ぶ
        ...(result.insensibleBy ? { insensibleBy: result.insensibleBy } : {}),
        // 移動失敗(達成値10未満): 成否バナーの文言判別用
        ...(movementFailed ? { failedReason: "movement" } : {}),
        // 対象なしの対決(移動・離脱・「判定」の対決等・任意・複数化): カード上の
        // 「リアクション」ボタンを任意のキャラクターがクリックする(キャラごとに1回)。
        // 結果=成立したリアクションの最高達成値1件のみ。明示の確定操作は無い(ライブ成否)。
        // 判定の結果(ファンブル・スート不一致・移動失敗)によらず器を敷く
        ...(opposed && !(payload.targets?.length) && !result.insensibleBy
            ? { openReactions: [] } : {}),
    };

    const content = await buildAttackCardContent({ payload, result, suit, card, fromDeck, trumpUsed, suitMismatch, checkSources, isRecheck });

    // リアクションカードの事前一括投稿はしない: 入口は対象リストの名前クリック
    // (本人/代理ダイアログ)・オープンは「リアクション」ボタン。カードはリアクションすると決めた
    // キャラクターの分だけ、シークレット(GM＋本人)で都度作成される(createReactionCard)。
    return ChatMessage.create({
        content,
        speaker: attacker ? ChatMessage.getSpeaker({ actor: attacker }) : undefined,
        flags: {
            [SYSTEM_ID]: {
                // 対決読み取り等の互換のため通常判定と同じ checkResult も持たせる
                checkResult: { actorId: attacker?.id ?? "", result },
                attackCheck: flags,
                // 用途の適用効果(あれば)。攻撃カードに「効果を適用」ボタンを出す
                ...(payload.usageEffects ? { usageEffects: payload.usageEffects } : {}),
                // 再判定(あれば)。攻撃カードに「再判定」ボタンを出す
                ...(recheckCtx ? { checkRecheck: recheckCtx } : {}),
            },
        },
    });
}

/** 個別リアクションカード(未解決=シークレット)の本文を構築する(新規作成と再判定後のリフレッシュで共用)。 */
async function buildReactionCardContent({ attackerName, targetName, category, suit, achievement,
    isAttack = true, usageType = "", reactorName = "", isSelf = true }) {
    return foundry.applications.handlebars.renderTemplate(
        "systems/tokyo-nova-axleration/templates/chat/reaction-card.hbs",
        {
            resolved: false,
            attackerName, targetName,
            categoryLabel: isAttack
                ? (ATTACK_CATEGORY_LABELS[category] ?? category)
                : (USAGE_TYPE_LABELS[usageType] ?? "判定"),
            isAttack,
            suit, suitSymbol: suitSymbolOf(suit),
            achievement,
            // 代理リアクション: リアクターを明示(本人のときは自明なので出さない)
            reactorName: isSelf ? "" : reactorName,
        }
    );
}

/**
 * 解決済みリアクションカード(=リアクション判定の結果カード)の本文を構築する。
 * 判定結果カードの基底(buildCheckCardContext=カード値・能力値・報酬点・判定ボーナス等の内訳)に
 * 対決情報(攻撃者→対象・攻撃達成値・リアクション手段)を足す。初回解決(completeReactionFromCheck)と
 * 再判定の置き換え着地(_applyRecheckReplacement)で共用。差分値・成否バナーは flags からのライブ描画。
 */
export async function buildReactionResultContent({ reactionFlags, mode, skillLabel, card, suit, result,
    fromDeck = false, trumpUsed = false, suitMismatch = false, checkSources = [], isRecheck = false }) {
    const r = reactionFlags ?? {};
    return foundry.applications.handlebars.renderTemplate(
        "systems/tokyo-nova-axleration/templates/chat/reaction-card.hbs",
        {
            resolved: true,
            ...buildCheckCardContext({
                skillLabel, typeLabel: "リアクション",
                card, suit, result, fromDeck, trumpUsed, suitMismatch, checkSources, isRecheck,
            }),
            isAttack: r.isAttack !== false,
            attackerName: r.attackerName ?? "",
            targetName: r.targetName ?? "",
            // 代理のときだけリアクターを明示(本人は自明)
            reactorName: r.isSelf === true ? "" : (r.reactorName ?? ""),
            attackSuit: r.suit ?? "",
            attackSuitSymbol: suitSymbolOf(r.suit),
            attackAchievement: r.achievement ?? 0,
            modeLabel: MODE_LABELS[mode] ?? "対決",
        }
    );
}

/**
 * シークレットリアクションカードを作成する(対象ありの対決・新フロー)。クリックした
 * ユーザーと GM のみに whisper され、解決時に結果カード化して全体公開される。リアクター(実行
 * アクター)は作成時に固定する。対象のない対決判定へのリアクションはカードを挟まず直接起動する
 * (handleOpenReactionClick)。
 * @param {ChatMessage} attackMsg 対決判定カード
 * @param {number} targetIndex attackCheck.targets のインデックス
 * @param {Actor} reactor リアクター
 * @param {boolean} isSelf 攻撃対象本人のリアクションか
 */
export async function createReactionCard(attackMsg, targetIndex, reactor, isSelf) {
    const f = attackMsg.getFlag(SYSTEM_ID, "attackCheck");
    const t = f?.targets?.[targetIndex];
    if (!t) return;
    // 同一リアクターの未解決カードの二重作成を防ぐ(やり直しは既存カードで行う)
    const pending = game.messages.find(m => {
        const rf = m.getFlag(SYSTEM_ID, "attackReaction");
        return rf && rf.attackMessageId === attackMsg.id && rf.resolved !== true
            && rf.reactorUuid === reactor.uuid && rf.targetIndex === targetIndex;
    });
    if (pending) {
        ui.notifications.info(`「${reactor.name}」のリアクション選択中のカードがあります。`);
        return;
    }
    const content = await buildReactionCardContent({
        attackerName: f.attackerName, targetName: t.name,
        category: f.category, suit: f.suit, achievement: f.achievement,
        isAttack: f.isAttack !== false, usageType: f.usageType ?? "",
        reactorName: reactor.name, isSelf,
    });
    const gmIds = game.users.filter(u => u.isGM).map(u => u.id);
    await ChatMessage.create({
        content,
        speaker: ChatMessage.getSpeaker({ actor: reactor }),
        // シークレット(GM＋クリックしたユーザー)。解決時に whisper 解除で公開
        whisper: [...new Set([...gmIds, game.user.id])],
        flags: { [SYSTEM_ID]: { attackReaction: {
            attackMessageId: attackMsg.id, targetIndex,
            attackerName: f.attackerName ?? "",
            targetUuid: t.uuid, targetName: t.name,
            reactorUuid: reactor.uuid, reactorName: reactor.name, isSelf,
            category: f.category, suit: f.suit, achievement: f.achievement,
            isAttack: f.isAttack !== false, usageType: f.usageType ?? "",
            resolved: false,
        } } },
    });
}

/**
 * 対決判定カードの本文を構築する(新規投稿と再判定の置き換え着地で共用)。
 * 判定結果カードの基底(buildCheckCardContext)に攻撃情報を足す形式(カード値・能力値・報酬点・判定ボーナス等の内訳を含む)。
 * 状態領域(成否・ボタン群)は flags からのライブ描画(renderAttackCard)のため本文には含まれない。
 */
export async function buildAttackCardContent({ payload, result, suit, card, fromDeck, trumpUsed, suitMismatch, checkSources = [], isRecheck = false }) {
    return foundry.applications.handlebars.renderTemplate(
        "systems/tokyo-nova-axleration/templates/chat/attack-card.hbs",
        {
            ...buildCheckCardContext({
                skillLabel: payload.skillLabel,
                // 攻撃=系統表記・非攻撃の対決判定=用途タイプのラベル(移動/離脱/判定)
                typeLabel: payload.isAttack === false
                    ? (USAGE_TYPE_LABELS[payload.usageType] ?? "判定")
                    : (ATTACK_CATEGORY_LABELS[payload.category] ?? payload.category),
                card, suit, result, fromDeck, trumpUsed, suitMismatch, checkSources, isRecheck,
            }),
            // 攻撃固有の追加情報
            isPhysical:    payload.category === "physical",
            attackSourceName: payload.attackSourceName,
            attackLabel:   formatAttackLabel(payload.damageType, payload.weaponAttack),
            // 移動固有の追加情報: 使用ヴィークル=攻撃力と同じ計算行スロット。
            // 段階数は renderAttackCard が達成値の直下へライブ挿入(事後修正・再判定に追随)
            vehicleName: payload.movement?.vehicleName ?? "",
        }
    );
}

/**
 * 再判定(置き換え着地)で、共有された攻撃達成値の再ロールを対象リスト全体へ反映する
 * (複数対象一括)。命中判定は全対象で共有のため、対象ごとに保存済みの相手値で
 * 成否・差分を再解決する(リアクションのやり直しはしない=resolveAttackRecheckState)。
 * 仕切り直し(pending へ戻る)対象は、対決系の保存値を初期化し、新スートの制御値を取り直す。
 * @param {Array<object>} prevTargets 元の attackCheck.targets
 * @param {{achievement:number, fumble:boolean, suitMismatch:boolean, suit:string, controlMods?:Array}} next 再判定結果
 *   (controlMods=攻撃の記録の opposingMods.control。取り直した制御値に足す。usageType=攻撃の用途のタイプ。
 *   攻撃される側の制御値への修正 system.controlAgainst の系統を決める。record=攻撃の記録。その修正の条件 against.* が読む)
 * @returns {Promise<Array<object>>} 置き換え後の targets
 */
export async function rebuildRecheckedTargets(prevTargets, next) {
    const ability = SUIT_TO_ABILITY[next.suit];
    const wholeFail = next.fumble === true || next.suitMismatch === true;
    const out = [];
    for (const original of (prevTargets ?? [])) {
        const t = restoreReactionDefense(original);
        // 新形式(複数リアクション併存): 解決の進んだ対象(決断済み or リアクションあり)は
        // リアクションをやり直さず、保存済みの防御要素で新しい攻撃値に対して再合成する
        const hasComposite = Array.isArray(t.reactions) && (t.reactions.length || t.selfDecision);
        if (!wholeFail && hasComposite) {
            const nt = { ...t };
            Object.assign(nt, resolveTargetDefense(next.achievement, {
                controlValue: t.controlValue, selfDecision: t.selfDecision ?? null, reactions: t.reactions,
            }));
            out.push(nt);
            continue;
        }
        const st = resolveAttackRecheckState(
            { state: t.state, resolution: t.resolution, targetValue: t.controlValue,
                reactionAchievement: t.reactionAchievement, targetUuid: t.uuid },
            { achievement: next.achievement, fumble: next.fumble === true, suitMismatch: next.suitMismatch === true }
        );
        const nt = { ...t, state: st.state, resolution: st.resolution, diff: st.diff };
        if (next.suitMismatch) {
            nt.parryGuard = 0;
            nt.damageReduction = 0;
            nt.reactionEstablished = false;
            nt.reactionAchievement = null;
        }
        if (st.targetValue !== undefined) {
            // 仕切り直し(リアクション未実施へ戻る): 対決系の保存値を初期化し、新スートの制御値を取り直す
            const actor = await fromUuid(t.uuid).catch(() => null);
            nt.controlValue = actor ? targetControlValue(actor, ability, next.controlMods, next.usageType, next.record) : (t.controlValue ?? 0);
            nt.reactionAchievement = null;
            nt.parryGuard = 0;
            nt.damageReduction = 0;
            nt.reactionEstablished = false; // リアクション自体をやり直すため成立も初期化
            nt.selfDecision = null;         // 本人の決断・併存リアクションも仕切り直す
            nt.reactions = [];
            if (next.controlOnly) Object.assign(nt, noReactionOutcome(next.achievement, nt.controlValue, next.isAttack));
        }
        out.push(nt);
    }
    return out;
}

/**
 * 攻撃カードの対象の行を作る(投稿時と、対象の変更で加えた対象で共用)。
 * @param {{uuid:string, name:string, vehicleRoute?:object}} t 対象の参照
 * @param {{state:string, suit:string, isAttack:boolean, opposed:boolean, achievement:number, insensibleBy?:object}} ctx
 * @returns {Promise<object>}
 */
async function initialTargetEntry(t, { state, suit, isAttack, opposed, achievement, insensibleBy = null, controlMods = [], usageType = "", record = null }) {
    const targetActor = await fromUuid(t.uuid).catch(() => null);
    const ability = SUIT_TO_ABILITY[suit];
    const entry = {
        uuid: t.uuid, name: t.name,
        ...(t.vehicleRoute ? { vehicleRoute: t.vehicleRoute } : {}),
        // 攻撃する側の修正(opposingMods.control・ヴォーパル)と、攻撃される側の修正(controlAgainst・護部)を足す。最低0
        controlValue: isAttack ? targetControlValue(targetActor, ability, controlMods, usageType, record) : 0,
        state: (state === "fumble" || state === "miss") ? "miss" : "pending",
        resolution: null, reactionAchievement: null, diff: null, parryGuard: 0,
        // リアクション判定の成立(一般定義=ファンブル/スート不一致でなければ成立・勝敗不問・
        // Check_Rules「判定の成立」)。社会ダメージの報酬点軽減の起動条件
        // (代理の成立でも開く=resolveTargetDefense が導出)
        reactionEstablished: false,
        // 複数リアクション併存: 本人の決断(null=未決断/reacted/skipped)と
        // 本人＋代理のリアクション要素。state 等の既存フィールドは resolveTargetDefense の導出値
        selfDecision: null,
        reactions: [],
    };
    // 非対決(対決欄なし)の攻撃: リアクション不能=制御値で即確定。
    // 非攻撃の対決判定は useOpposedCheck が対決欄ありのときだけ通すためここには来ない。
    // 《不可知》の行動も同じ=「制御値のみが有効」(神業の回避は確定後もカードの回避で行える)
    if (entry.state === "pending" && (!opposed || insensibleBy)) {
        Object.assign(entry, noReactionOutcome(achievement, entry.controlValue, isAttack));
    }
    return entry;
}

/**
 * リアクションしなければ攻撃の目標値になる、対象の制御値。攻撃する側の修正(攻撃の記録の opposingMods.control)と、
 * 攻撃される側の効果の system.controlAgainst.<攻撃の系統>・system.controlAgainst.all(護部・〈継承式〉)を足す。最低0。
 * @param {?Actor} targetActor
 * @param {string} ability 攻撃のスートの能力値
 * @param {?Array<{value:number}>} controlMods
 * @param {string} usageType 攻撃の用途のタイプ
 * @param {?object} [record] 攻撃の記録。修正の条件 against.*(攻撃した側が組み合わせた技能・スタイル・タイミング)を読む(ブラックリボルバー)
 * @returns {number}
 */
function targetControlValue(targetActor, ability, controlMods, usageType, record = null) {
    const own = targetActor
        ? gatherControlAgainstSources(collectActorEffectBuffs(targetActor), attackCategoryOf(usageType), createEffectBonusEvaluator(targetActor),
            againstContext(attackRecordContext(record)))
        : [];
    return opposingControlValue(targetActor?.system?.[ability]?.totalControl, [...(controlMods ?? []), ...own]);
}

function noReactionOutcome(achievement, controlValue, isAttack) {
    const r = isAttack ? resolveNoReaction(achievement ?? 0, controlValue) : { hit: true, diff: null };
    return { state: r.hit ? "hit" : "miss", resolution: "none", diff: r.diff };
}

/**
 * 再判定後、未解決(pending)の個別リアクションカードを新しい攻撃値へ追従させる。
 * 攻撃全体が失敗(ファンブル/スート不一致)へ転じたときはリアクションの余地がないため未解決カードを
 * 削除する。解決済みカードは公開済みのため触らない。攻撃カードの author(=攻撃者)か GM が呼ぶ。
 * @param {ChatMessage} attackMessage 攻撃カード
 * @param {{achievement:number, suit:string, wholeFail:boolean}} next
 */
export async function refreshReactionCardsAfterRecheck(attackMessage, next) {
    const af = attackMessage.getFlag(SYSTEM_ID, "attackCheck");
    const cards = game.messages.filter(m => {
        const rf = m.getFlag(SYSTEM_ID, "attackReaction");
        return rf && rf.attackMessageId === attackMessage.id && rf.resolved !== true;
    });
    for (const rc of cards) {
        if (next.wholeFail) { await rc.delete(); continue; }
        const rf = rc.getFlag(SYSTEM_ID, "attackReaction");
        const content = await buildReactionCardContent({
            attackerName: af?.attackerName, targetName: rf.targetName,
            category: rf.category, suit: next.suit, achievement: next.achievement,
            isAttack: rf.isAttack !== false, usageType: rf.usageType ?? "",
            reactorName: rf.reactorName ?? "", isSelf: rf.isSelf !== false,
        });
        await rc.update({
            content,
            [`flags.${SYSTEM_ID}.attackReaction.achievement`]: next.achievement,
            [`flags.${SYSTEM_ID}.attackReaction.suit`]: next.suit,
        });
    }
}

// ─── 攻撃カードのライブ描画(renderChatMessageHTML・tnx.mjs から登録) ─────────────

/** 対決判定カード(攻撃カード)の状態領域を flags から描画する(未解決=ボタン群/解決後=成否表示に置換)。 */
export function renderAttackCard(message, html) {
    const f = message.getFlag(SYSTEM_ID, "attackCheck");
    if (!f) return;
    const area = html.querySelector(".tnx-attack-status");
    if (!area) return;
    area.replaceChildren();

    const esc = foundry.utils.escapeHTML;
    // 攻撃でしか必要のない項目は攻撃時のみ表示(旧カードはフラグ無し=攻撃)
    const isAttack = f.isAttack !== false;
    // RL 任意ダメージの「ダメージ算出前」中間カード: 判定を経由しないため制御値等の
    // 判定由来表示を出さない。対象リスト・カバー導線・ダメージボタンは通常の攻撃カードと同じ描画。
    const isRl = !!f.rlGrant;
    const failWord = isAttack ? "攻撃失敗" : "判定失敗";
    const addLine = (cls, inner) => {
        const div = document.createElement("div");
        div.className = cls;
        div.innerHTML = keepTogether(inner);
        area.appendChild(div);
    };
    const addVerdict = (cls, icon, label) =>
        area.appendChild(cardResult(`<i class="fas ${icon}"></i> ${label}`, { modifier: cls }));

    // 移動: 段階数=主情報を**達成値の直下**へ総計行と同じ強調でライブ挿入する
    // (f.achievement 由来のため事後修正・再判定に追随。使用ヴィークル行は本文=基底へ焼き込み済み)。
    // 全体失敗(移動失敗・対決敗北)は 0 段階。ファンブルは計算セクション自体が無いため挿入なし
    if (f.movement) {
        const totalRow = html.querySelector(".tnx-card__section .tnx-card__field--total");
        if (totalRow) {
            const failedState = ["fumble", "miss", "failed"].includes(f.state);
            const stages = failedState ? 0 : movementStagesFromAchievement(Number(f.achievement) || 0);
            totalRow.after(cardField("移動", `${stages}<span class="tnx-card__field-unit"> 段階</span>`,
                { modifier: "tnx-card__field--total", valueModifier: "tnx-card__field-value--total" }));
        }
    }

    // 理由は注記の段に分ける(成否の語に括弧書きで繋ぐと、狭いカードで括弧の途中から折れる)
    const reason = (t) => `<span class="tnx-card__result-note">${t}</span>`;
    // ファンブル・スート不一致でも、対象の一覧とボタンは続けて出す
    if (f.state === "fumble") addVerdict("tnx-card__result--fumble", "fa-skull", `ファンブル！${reason(failWord)}`);
    if (f.state === "miss") {
        addVerdict("tnx-card__result--failure", "fa-times",
            `${failWord}${reason(`${nowrap("スート不一致")}・${nowrap("判定不成立")}`)}`);
    }
    // 全体失敗: 移動失敗(達成値10未満=0段階)／攻撃を失敗させる・対決敗北(リアクション成功)。
    // 対象一覧は下に続けて表示する
    if (f.state === "failed") {
        // 理由は**注記の段**に分ける(成否の語に括弧書きで繋ぐと、狭いカードで括弧の途中から折れる)。
        // 神業による打ち消しは打ち消した神業の名前で帰属を示す
        addVerdict("tnx-card__result--failure", "fa-times",
            f.failedReason === "movement" ? "移動失敗"
                : f.failedReason === "negated"
                    ? `${failWord}${reason(`《${foundry.utils.escapeHTML(f.negatedBy?.name ?? "神業")}》${nowrap("で打ち消された")}`)}`
                    : f.movement ? `移動失敗${reason("リアクションによる")}`
                        : `${failWord}${reason("リアクションによる")}`);
    }
    // 移動は妨害されないこともある=能動側の判定が成功した時点で移動成功が既定。
    // リアクション確定前でも「移動成功」を表示し、妨害が勝ったときだけ失敗へ覆す(離脱は対象外)
    if (f.movement && f.state === "open") {
        addVerdict("tnx-card__result--success", "fa-check", "移動成功");
    }

    // 目標リスト(D&D 風・複数対象一括): 各対象の防御値と解決結果を
    // 表示する。**対象の名前クリックがリアクションの入口**(本人=決定/スキップのダイアログ・
    // 他者=代理確認ダイアログ→シークレットリアクションカード)。複数リアクションはサブ行で列挙し、
    // メイン行には適用(最高達成値)の1件を表示する。
    const targets = f.targets ?? [];
    if (targets.length) {
        const list = document.createElement("div");
        list.className = "tnx-attack-targets";
        list.innerHTML = `<div class="tnx-attack-targets__head"><i class="fas fa-crosshairs"></i> 目標</div>`;
        for (let ti = 0; ti < targets.length; ti++) {
            const t = targets[ti];
            const row = document.createElement("div");
            // カバー済み: この対象は誰かにカバーされた(ダメージはカバーした側へ・ダメージカードで展開)
            if (t.coveredBy) {
                // カバー行は情報を1つに絞る(固定幅要素を2つ並べると狭い幅で内部折り返しするため)。
                // 「ダメージなし」はシールドアイコン＋「がカバー」で自明なので verdict には出さない
                row.className = "tnx-attack-target tnx-attack-target--miss";
                row.innerHTML = `<span class="tnx-attack-target__icon"><i class="fas fa-user-shield"></i></span>`
                    + `<span class="tnx-attack-target__name">${esc(t.name || "?")}</span>`
                    + `<span class="tnx-attack-target__verdict">${esc(t.coveredBy.name)}がカバー</span>`;
                list.appendChild(row);
                continue;
            }
            row.className = `tnx-attack-target tnx-attack-target--${t.state}`;
            const icon = t.state === "hit" ? "fa-burst" : (t.state === "miss" ? "fa-shield-halved" : "fa-hourglass-half");
            const verdictBase = t.state === "hit" ? (isAttack ? "命中" : "成功")
                : (t.state === "miss" ? (isAttack ? "回避/失敗" : "失敗") : "リアクション待ち");
            const verdict = verdictBase;
            // 制御値は出さない(結果が出れば自明)
            const noneText = (isRl || isAttack) ? "" : "リアクションなし";
            // 解決の手段が無い対象(リアクション待ち・ファンブル/スート不一致の攻撃の対象)は値を出さない
            const valueText = t.state === "pending" || !t.resolution
                ? ""
                : (t.resolution === "areaCover"
                    ? "範囲攻撃へのリアクション"
                    // 神業による回避(《脱出》): 由来の神業名で示す(達成値を持たない)
                    : t.resolution === "miracleEvade"
                        ? `${t.evadedBy?.name ?? "神業"}による回避`
                        : t.resolution === "none"
                            ? noneText
                            : `${MODE_LABELS[t.resolution] ?? "対決"} 達成値 ${t.reactionAchievement}`);
            row.innerHTML = keepTogether(`<span class="tnx-attack-target__icon"><i class="fas ${icon}"></i></span>`
                + `<span class="tnx-attack-target__name">${esc(t.name || "?")}</span>`
                + `<span class="tnx-attack-target__val">${esc(valueText)}</span>`
                + `<span class="tnx-attack-target__verdict">${verdict}</span>`);
            row.prepend(targetIncludeBox(message, f, ti));
            list.appendChild(row);
            // 回避(神業《脱出》): 回避待ち中は対象行クリックが回避の発動点。モードの判定は同期で
            // 行い、既存のリアクション入口(下のクリック)へ流さない。モード外は素通り
            row.addEventListener("click", (ev) => {
                if (!TnxCheckFlow.peekAchievementAction("evade")) return;
                ev.stopImmediatePropagation();
                import("./miracle-flow.mjs").then(({ handleAttackEvadeClick }) => handleAttackEvadeClick(message, ti));
            }, { capture: true });

            // 併存リアクションのサブ行: 2件以上、または代理1件のとき、各リアクションを
            // 「手段（リアクター名） 達成値N/不成立」で列挙(対象名は繰り返さない)。
            // 本人スキップ＋代理ありのときは放棄(制御値受け)もサブ行で明示する
            const reactions = t.reactions ?? [];
            const needSubRows = reactions.length >= 2 || reactions.some(r => !r.isSelf);
            if (needSubRows) {
                for (const r of reactions) {
                    const sub = document.createElement("div");
                    sub.className = "tnx-attack-target-sub";
                    const label = `${MODE_LABELS[r.mode] ?? "対決"}（${r.reactorName || "?"}）`;
                    const val = r.established ? `達成値 ${Number(r.achievement) || 0}` : "不成立";
                    sub.innerHTML = `<span class="tnx-attack-target-sub__label">${esc(label)}</span>`
                        + `<span class="tnx-attack-target-sub__val">${esc(val)}</span>`;
                    list.appendChild(sub);
                }
                if (t.selfDecision === "skipped" && isAttack) {
                    const sub = document.createElement("div");
                    sub.className = "tnx-attack-target-sub";
                    sub.innerHTML = `<span class="tnx-attack-target-sub__label">リアクション放棄</span>`
                        + `<span class="tnx-attack-target-sub__val">${esc(`制御値 ${t.controlValue}`)}</span>`;
                    list.appendChild(sub);
                }
            }

            // 対象行クリック=リアクションの入口。締切=ダメージカード。非対決(制御値即確定)は
            // 入口なし。判定の結果では閉じない。カバーは「カバーリング」ボタン
            // 《不可知》: 神業以外のリアクションの入口を出さない(回避の神業は上の捕捉で生きる)
            if (!f.damageRolled && isOpposedConfrontation(f.confrontation) && !f.insensibleBy) {
                row.classList.add("tnx-attack-clickable");
                row.addEventListener("click", () => handleTargetRowReactionClick(message, ti));
            }
        }
        area.appendChild(list);
        if (f.insensibleBy) addLine("tnx-attack-pending-note", `《${f.insensibleBy.name}》: 神業以外ではリアクションできない`);
    } else if (f.state === "open" && !f.openReactions && !f.openReaction) {
        if (isAttack) addLine("tnx-attack-pending-note", "対象なし（ダメージ算出は対象を選択して行います）");
    }

    // 対象のない対決判定へのリアクション(任意・複数化): 「リアクション」ボタンを
    // 任意のキャラクターがクリックする(キャラごとに1回)。結果=成立の最高達成値1件のみを
    // 「最終的な目標値」として表示し、成否はライブ導出(明示の確定操作は無い)。
    // 自分(識別アクター)が未リアクションなら結果とボタンを併置・リアクション済みなら結果のみ
    if (f.openReactions) {
        const list = f.openReactions;
        const { effective } = resolveOpenReactions(f.achievement, list);
        if (effective) {
            const calc = html.querySelector(".tnx-card__section") ?? area;
            const addRow = (label, value) => calc.appendChild(cardField(esc(label), esc(String(value))));
            addRow("リアクション", `${MODE_LABELS[effective.mode] ?? "対決"}（${effective.reactorName ?? "?"}）`);
            addRow("リアクション達成値", effective.achievement ?? 0);
            // 移動は上の「移動成功」バナーが常設のため対決勝利の重複表示はしない
            if (!["failed", "fumble", "miss"].includes(f.state) && !f.movement) addVerdict("tnx-card__result--success", "fa-check", `判定成功${reason("対決勝利")}`);
        }
    } else if (f.openReaction) {
        // 旧形式(先着1件)の解決済みカードの表示互換
        const o = f.openReaction;
        if (o.resolved && o.mode) {
            const calc = html.querySelector(".tnx-card__section") ?? area;
            const addRow = (label, value) => calc.appendChild(cardField(esc(label), esc(String(value))));
            addRow("リアクション", `${MODE_LABELS[o.mode] ?? "対決"}（${o.reactorName ?? "?"}）`);
            addRow("リアクション達成値", o.reactionAchievement ?? 0);
            if (f.state !== "failed") addVerdict("tnx-card__result--success", "fa-check", `判定成功${reason("対決勝利")}`);
        }
    }

    // 「リアクション」(対決判定のカード): 対象の有無・判定の結果によらず、ダメージカードを出す前まで出す
    //。右クリックメニュー「この判定にリアクションを行う」も同じ条件・同じ処理
    if (canShowCardReaction(f)) {
        const wrap = document.createElement("div");
        wrap.className = "tnx-reaction-actions";
        if (confrontationHasCannot(f.confrontation ?? [])) {
            const note = document.createElement("div");
            note.className = "tnx-attack-pending-note";
            note.textContent = "対決不可";
            wrap.appendChild(note);
        }
        const btnRow = document.createElement("div");
        btnRow.className = "tnx-attack-btn-row";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tnx-chat-btn";
        btn.textContent = MODE_LABELS.reaction;
        btn.addEventListener("click", () => handleCardReactionClick(message));
        btnRow.appendChild(btn);
        wrap.appendChild(btnRow);
        area.appendChild(wrap);
    }

    // カバーリング(攻撃のみ): ダメージカードを出す前なら常に出し、誰でも押せる。
    // 《不可知》の行動はカバーもできないので出さない
    if (isAttack && !f.damageRolled && !f.insensibleBy) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tnx-chat-btn";
        btn.innerHTML = '<i class="fas fa-user-shield"></i> カバーリング';
        btn.addEventListener("click", () => handleCoverButtonClick(message));
        area.appendChild(btn);
    }

    // ダメージカードを出す(攻撃のみ): 判定の結果・対象の有無によらず、出す前なら出す
    if (isAttack) {
        if (!f.damageRolled) {
            // 誰でも押せる。カードは押した人の手札か山札から出す
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "tnx-chat-btn tnx-attack-damage-btn";
            // RL 固定モードはカードを出さず値を算出する＝文言を分ける(カードモード・通常攻撃は別の文言)
            btn.innerHTML = isRl && f.rlGrant?.mode === "fixed"
                ? '<i class="fas fa-burst"></i> ダメージを算出'
                : '<i class="fas fa-clone"></i> ダメージカードを出す';
            btn.addEventListener("click", async () => {
                const { openDamageRollDialog } = await import("./damage-flow.mjs");
                openDamageRollDialog(message);
            });
            area.appendChild(btn);
        } else {
            addLine("tnx-card__result-note", "（ダメージカードを出しました）");
        }
    }
}

/**
 * 対象の行のチェックボックス。チェックの付いた対象が、効果の適用先と
 * ダメージカードに載る対象になる。誰でも付け直せ、外せる(値は対象の included に保存・カードを
 * 書き換えられなければ RL へ依頼)。ダメージカードを出した後は変えない。
 */
function targetIncludeBox(message, f, index) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "tnx-attack-target__include";
    box.dataset.index = String(index);
    box.checked = targetIncludedOf(f.targets[index], { opposed: true });
    box.disabled = f.damageRolled === true;
    box.title = "効果とダメージの対象にする";
    // 行のクリック(リアクション・カバー・回避の入口)には流さない
    box.addEventListener("click", ev => ev.stopPropagation());
    box.addEventListener("change", () => applyAttackTargetPatch(message, index, { included: box.checked }));
    return box;
}

/**
 * シークレットリアクションカードのボタン列(「リアクション」1ボタンに統一)。
 * ドッジ・パリーを含むすべての手段は、押した後の一覧から組み合わせ(「ドッジ：〈回避〉」など)で選ぶ
 * (selectReactionSkill)。資格を持つ組み合わせが無ければ押したときに知らせる。
 * 「リアクションしない」ボタンはない(スキップは対象行クリックのダイアログが担う)。
 */
function buildReactionButtonRow(attackFlags, { onReact }) {
    const wrap = document.createElement("div");
    wrap.className = "tnx-reaction-actions";
    if (confrontationHasCannot(attackFlags.confrontation ?? [])) {
        const note = document.createElement("div");
        note.className = "tnx-attack-pending-note";
        note.textContent = "対決不可";
        wrap.appendChild(note);
    }
    const btnRow = document.createElement("div");
    btnRow.className = "tnx-attack-btn-row";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tnx-chat-btn";
    btn.textContent = MODE_LABELS.reaction;
    btn.addEventListener("click", onReact);
    btnRow.appendChild(btn);
    wrap.appendChild(btnRow);
    return wrap;
}

/**
 * 個別リアクションカードの状態領域を flags から描画する(renderChatMessageHTML・tnx.mjs から登録)。
 * 未解決=リアクションボタン、解決後=判定結果カード様の表示(制御値/達成値・被弾/回避)。
 * カードは常に全体公開(単体対象でも他者が代行できるため)。
 */
export function renderReactionCard(message, html) {
    const f = message.getFlag(SYSTEM_ID, "attackReaction");
    if (!f) return;
    const area = html.querySelector(".tnx-reaction-status");
    if (!area) return;
    area.replaceChildren();
    const esc = foundry.utils.escapeHTML;
    const isAttack = f.isAttack !== false;

    if (f.resolved) {
        // 目標値/差分は計算セクションへ足し、成否はフルバナーで表示(check-result と同型・
        // 余白は tnx-card__section / tnx-card__result 既定に載せる)
        const calc = html.querySelector(".tnx-card__section") ?? area;
        const hit = f.hit === true;
        const without = (cls, base) => String(cls).split(/\s+/).filter(c => c && c !== base).join(" ");
        const addRow = (label, value, rowCls = "", valCls = "") =>
            calc.appendChild(cardField(label, esc(String(value)), {
                modifier: without(rowCls, "tnx-card__field"), valueModifier: without(valCls, "tnx-card__field-value"),
            }));
        // 本文が結果カード化済み(カード値・能力値等の内訳とリアクション行は
        // buildReactionResultContent が焼き込み済み)ならライブ描画は差分値・成否バナーのみ。
        // 旧カード(contentResolved なし)は全行をライブで足す(表示互換)
        if (!f.contentResolved) {
            const modeLabel = MODE_LABELS[f.resolution] ?? "";
            // 別人が代行したときだけ実行者名を添える(自分のリアクションは名前が自明なので繰り返さない)
            const isCover = f.reactorName && f.reactorName !== f.targetName;
            if (f.resolution === "none") {
                // リアクションしない=攻撃は制御値で受けた(制御値と成否で十分)。非攻撃は制御値を持たない
                if (isAttack) addRow("制御値", f.control ?? 0);
            } else {
                // カードをプレイしたリアクション: モード＋達成値。達成値の総計行を renderRecheckButton が
                // 再判定/修正の対象として拾う(このカードが結果カードそのもの)
                addRow("リアクション", isCover ? `${modeLabel}（${f.reactorName}）` : modeLabel);
                addRow("達成値", f.reactionAchievement ?? 0, "tnx-card__field tnx-card__field--total", "tnx-card__field-value--total");
            }
        }
        if (Number.isFinite(f.diff)) addRow("差分値", f.diff >= 0 ? `+${f.diff}` : `${f.diff}`);
        // 成否表記: ルールに無い言い換え(「受け」等)は使わない。リアクション成功=
        // 攻撃無効。リアクションしないで被弾しなかった場合はリアクションしていないため「攻撃無効」(ルール語)。
        // 非攻撃の対決: 被弾/攻撃無効の語は使えないため「相手の判定成立/リアクション成功」
        const hitLabel = isAttack ? "被弾" : "相手の判定成立";
        const notHitLabel = f.resolution === "none"
            ? (isAttack ? "攻撃無効" : "判定不成立")
            : "リアクション成功";
        area.appendChild(cardResult(
            `<i class="fas ${hit ? "fa-burst" : "fa-shield-halved"}"></i> ${hit ? hitLabel : notHitLabel}`,
            { modifier: hit ? "tnx-card__result--failure" : "tnx-card__result--success" }));
        return;
    }

    // 未解決(シークレット): 「リアクション」ボタンを表示する。
    // リアクターはカード作成時に固定済み(f.reactorUuid)。資格は押下時の一覧で判定する
    const attackF = game.messages.get(f.attackMessageId)?.getFlag(SYSTEM_ID, "attackCheck");
    const wrap = buildReactionButtonRow(attackF ?? { confrontation: [] }, {
        onReact: () => startReaction(message),
    });
    const note = document.createElement("div");
    note.className = "tnx-attack-pending-note";
    note.textContent = `${isAttack ? "攻撃達成値" : "相手の達成値"} ${f.achievement} — リアクションを選択してください`;
    wrap.prepend(note);
    area.appendChild(wrap);
}

/**
 * ユーザーの「自分のアクター」を解決する。
 * **選択中トークンのアクターを所有していればそれ**(GM の包括所有を含む——GM は他ユーザーに
 * 割り当てられた PC を選択中にリアクションを押さないよう注意する運用)、**でなければ割り当て
 * キャラクター**。対象行クリックの本人/代理の判別と、リアクター(実行アクター)の決定に使う。
 * @param {{warn?: boolean}} [opts] warn=解決できないとき警告を出すか
 * @returns {Actor|null}
 */
export function resolveUserIdentityActor({ warn = true } = {}) {
    let sel = canvas?.tokens?.controlled?.[0]?.actor ?? null;
    sel = getActingActor(sel);
    if (sel?.isOwner) return sel;

    const assigned = game.user.character ?? null;
    if (assigned) return assigned;
    if (warn) {
        ui.notifications.warn("操作しているキャラクターがありません（トークンを選択するか、ユーザーにキャラクターを割り当ててください）。");
    }
    return null;
}

/**
 * 範囲攻撃へのリアクション/攻撃を失敗させるで攻撃が解決したとき、まだ未解決の他対象リアクションカードを
 * 閉じる(削除)。削除権限(GM か作者=攻撃者)がある場合のみ実行し、無ければ残す——その場合も
 * startReaction/handleNoReaction 側の「解決済み」ガードで誤った再解決は防がれる。
 */

// ─── 命中確定(リアクションなし/対決) ─────────────────────────────────────────

/**
 * 対象行クリック=リアクションの入口。
 * - 本人(クリック対象=自分のアクター): 「リアクションを行いますか？」(決定/スキップ・✖=やり直し)。
 *   スキップ=リアクションを放棄して制御値で受ける(即時確定・シークレットカードは出さない)。
 * - 他者: 「他者への攻撃に対してリアクションを行なおうとしています。よろしいですか？」(確認/キャンセル)。
 * 決定/確認でシークレットリアクションカードを作成する。締切=ダメージカード。
 */
async function handleTargetRowReactionClick(attackMessage, targetIndex) {
    const f = attackMessage.getFlag(SYSTEM_ID, "attackCheck");
    const t = f?.targets?.[targetIndex];
    if (!t || t.coveredBy) return;
    if (f.damageRolled) { ui.notifications.info("ダメージカードを出した後はリアクションできません。"); return; }
    if (f.insensibleBy) { ui.notifications.info(`《${f.insensibleBy.name}》により、神業以外ではリアクションできません。`); return; }
    // 判定の結果(ファンブル・スート不一致・失敗・回避済み)では閉じない
    if (!isOpposedConfrontation(f.confrontation)) return;        // 非対決(制御値即確定)は導線なし
    const identity = resolveUserIdentityActor();
    if (!identity) return;

    if (identity.uuid === t.uuid) {
        // 本人フロー。旧形式(単一解決)で解決済みの対象も決断済みとして扱う
        const legacyDecided = !Array.isArray(t.reactions)
            && (t.state === "hit" || t.state === "miss") && !!t.resolution;
        if (t.selfDecision || legacyDecided) { ui.notifications.info("既にリアクションを選択済みです。"); return; }
        const isAttack = f.isAttack !== false;
        const skipNote = isAttack
            ? "スキップするとリアクションを放棄し、制御値で受けます。"
            : "スキップすると相手の判定がそのまま成立します。";
        const choice = await foundry.applications.api.DialogV2.wait({
            window: { title: "リアクション" },
            classes: ["tokyo-nova", "tnx-dialog", "tnx-usage-picker"],
            position: { width: 320 },
            content: `<p>リアクションを行いますか？</p><p>${skipNote}</p>`,
            buttons: [
                { action: "act",  icon: "fas fa-shield-halved", label: "決定", default: true, callback: () => "act" },
                { action: "skip", icon: "fas fa-forward",       label: "スキップ", callback: () => "skip" },
            ],
            close: () => null, // ✖=やり直し(何もしない)
        });
        if (choice === "act") await createReactionCard(attackMessage, targetIndex, identity, true);
        else if (choice === "skip") await applySelfSkip(attackMessage, targetIndex);
        return;
    }

    // 代理フロー
    if ((t.reactions ?? []).some(r => r.reactorUuid === identity.uuid)) {
        ui.notifications.info(`「${identity.name}」は既にこの対象へリアクションしています。`);
        return;
    }
    const ok = await foundry.applications.api.DialogV2.wait({
        window: { title: "リアクション" },
        classes: ["tokyo-nova", "tnx-dialog", "tnx-usage-picker"],
        position: { width: 320 },
        content: `<p>他者への攻撃に対してリアクションを行なおうとしています。よろしいですか？</p>`
            + `<p>リアクター: ${foundry.utils.escapeHTML(identity.name)}</p>`,
        buttons: [
            { action: "confirm", icon: "fas fa-check", label: "確認", default: true, callback: () => true },
            { action: "cancel",  icon: "fas fa-times", label: "キャンセル", callback: () => false },
        ],
        close: () => false,
    });
    if (ok) await createReactionCard(attackMessage, targetIndex, identity, false);
}

/**
 * 対決判定のカードに「リアクション」を出すか(10)。対決欄のあるカードで、ダメージカードを
 * 出す前まで。判定の結果・対象の有無では出し分けない。《不可知》の行動と旧形式(先着1件)のカードには出さない。
 * 対象のないカードは、押す人が操作しているキャラクターがリアクション済みなら出さない(キャラごとに1回)。
 * カードのボタンと右クリックメニュー「この判定にリアクションを行う」の共通の条件。
 * @param {object|null} f attackCheck フラグ
 * @returns {boolean}
 */
export function canShowCardReaction(f) {
    if (!f || !isOpposedConfrontation(f.confrontation) || f.damageRolled || f.insensibleBy || f.openReaction) return false;
    if ((f.targets ?? []).length) return true;
    const identity = resolveUserIdentityActor({ warn: false });
    return !(identity && (f.openReactions ?? []).some(r => r.reactorUuid === identity.uuid));
}

/**
 * 対決判定のカードの「リアクション」。対象のないカードは対象のない対決判定へのリアクション。
 * 対象のあるカードは、押した人が操作しているキャラクターが対象にいればその対象の行のクリックと同じ。
 * いなければ、リアクションする対象(代理)を選んでから、その対象の行のクリックと同じ流れに入る。
 * @param {ChatMessage} message 対決判定のカード
 */
export async function handleCardReactionClick(message) {
    const f = message.getFlag(SYSTEM_ID, "attackCheck");
    if (!f) return;
    const targets = f.targets ?? [];
    if (!targets.length) return handleOpenReactionClick(message);
    if (f.damageRolled) { ui.notifications.info("ダメージカードを出した後はリアクションできません。"); return; }
    const identity = resolveUserIdentityActor();
    if (!identity) return;
    const own = targets.findIndex(t => !t.coveredBy && t.uuid === identity.uuid);
    if (own >= 0) return handleTargetRowReactionClick(message, own);
    const candidates = targets.flatMap((t, i) => (t.coveredBy ? [] : [{ t, i }]));
    if (!candidates.length) { ui.notifications.info("リアクションできる対象がありません。"); return; }
    const index = await pickTargetIndex("リアクション: 対象の選択", candidates);
    if (index !== null) await handleTargetRowReactionClick(message, index);
}

/**
 * 攻撃のカードの対象から1つを選ばせる(リアクション・カバーリングの対象)。中止は null。
 * @param {string} title
 * @param {Array<{t:object, i:number}>} candidates 選べる対象と行番号
 * @returns {Promise<number|null>} 行番号
 */
async function pickTargetIndex(title, candidates) {
    const picked = await ChoiceButtonDialog.prompt({
        title, width: 320,
        groups: [{ label: "", options: candidates.map(({ t, i }) => ({ value: String(i), body: t.name || "?" })) }],
    });
    const index = picked === null ? NaN : Number(picked);
    return candidates.some(c => c.i === index) ? index : null;
}

/**
 * 本人スキップ=リアクションを放棄して制御値で受ける。シークレットカードは出さず、
 * 対象行を即時に解決する(既に付いている代理リアクションとの合成は resolveTargetDefense)。
 */
async function applySelfSkip(attackMessage, targetIndex) {
    const f = attackMessage.getFlag(SYSTEM_ID, "attackCheck");
    const targets = foundry.utils.deepClone(f?.targets ?? []);
    const t = targets[targetIndex];
    if (!t || t.selfDecision) return;
    seedLegacyTarget(t);
    t.selfDecision = "skipped";
    if (!targetStateLocked(f, t)) {
        Object.assign(t, resolveTargetDefense(f.achievement, {
            controlValue: t.controlValue, selfDecision: "skipped", reactions: t.reactions,
        }));
    }
    await applyAttackPatch(attackMessage, { targets });
}

/**
 * 判定そのものの失敗(ファンブル・スート不一致・移動失敗・打ち消し)。リアクションやスキップで覆さない。
 * @param {object} f attackCheck フラグ
 * @returns {boolean}
 */
function wholeCheckFailed(f) {
    return ["fumble", "miss"].includes(f?.state) || (f?.state === "failed" && !!f.failedReason);
}

/**
 * 対象の状態をリアクション・スキップで書き換えないか。判定そのものの失敗と、神業で回避した対象は、
 * 決断やリアクションを記録するだけにする(入口は結果で閉じない)。
 * @param {object} f attackCheck フラグ
 * @param {object} t 対象の行
 * @returns {boolean}
 */
function targetStateLocked(f, t) {
    return wholeCheckFailed(f) || !!t?.evadedBy;
}

/**
 * 旧形式(単一解決)の対象エントリに複数リアクションのフィールドを敷く(表示互換)。
 * 解決済みの旧対象は保存値から本人のリアクション/スキップを復元し、以後の合成に含める。
 * 対象は deepClone 済みの前提(このまま書き換えてよい)。
 */
function seedLegacyTarget(t) {
    if (Array.isArray(t.reactions)) {
        t.selfDecision = t.selfDecision ?? null;
        return;
    }
    t.reactions = [];
    t.selfDecision = t.selfDecision ?? null;
    if (t.state === "hit" || t.state === "miss") {
        if (t.resolution === "none") {
            t.selfDecision = "skipped";
        } else if (t.resolution && t.resolution !== "areaCover") {
            t.reactions.push({
                reactorUuid: "", reactorName: "", isSelf: true, mode: t.resolution,
                achievement: t.reactionAchievement ?? 0, established: t.reactionEstablished === true,
                parryGuard: t.parryGuard ?? 0, messageId: null,
            });
            t.selfDecision = "reacted";
        }
    }
}

/** 一覧の手段の印(「リアクション」と判定へのリアクションは印を付けない)。 */
const REACTION_OPTION_PREFIX = Object.freeze({ dodge: "ドッジ：", parry: "パリー：" });

/**
 * リアクションに使う組み合わせを一覧から選ぶ。
 * 一覧は enumerateReactionOptions(純関数)が作り、最終検証と同じ関数で確かめた組み合わせだけが並ぶ。
 * 表示は「ドッジ：〈電脳〉+〈ドミネート〉」「〈自我〉+〈元力⑨：生物〉」の形。保存された技能の組み合わせ
 * (アクター内用途)は別の群に並べる。選べるものが無ければ知らせて null。
 * @param {Actor} reactor リアクションするキャラクター
 * @param {Array} confrontationRows 相手の判定の対決欄
 * @param {"attack"|"open"|"check"} scope 攻撃・対決の対象として/対象の無い対決/対決でない判定
 * @returns {Promise<?{item:Item, mode:string, usageId:?string, usage:?object, rows:Array}>}
 *   usage=一覧の組み合わせが用途の構成と違うときの、保存しない用途(起動はこれで行う)
 */
export async function selectReactionSkill(reactor, confrontationRows, scope) {
    const vehicle = preparedVehicle(reactor);
    // 受けている効果が攻撃を対決：不可として扱わせていれば「不可」を足す(〈天命尽きる時〉)
    const rows = reactionRowsFor(confrontationRows ?? [], reactor.effects);
    const skills = reactor.items.filter(i => ["generalSkill", "styleSkill"].includes(i.type));
    // 受けている効果が対決不可へのリアクションを許していれば、対決不可でも候補に出す(〈運命の輪Ⅱ〉など)
    const allowsUnopposable = effectsAllowUnopposable(reactor.effects);
    const options = enumerateReactionOptions({ skills, combos: reactor.system.actions ?? [], scope, rows,
        hasVehicle: !!vehicle, operateSkillKeys: operateSkillKeysOf(vehicle), allowsUnopposable });
    if (!options.length) {
        ui.notifications.warn(confrontationHasCannot(rows) && !allowsUnopposable
            ? "この判定は対決不可のため、リアクションできません。"
            : "リアクションが可能な技能が存在しません。");
        return null;
    }
    // ボタンの表示: 「ドッジ：」などの印は普通の大きさ、技能の組み合わせは小さい文字(はみ出しは…で省略)。
    // ツールチップに全体を出す。保存した技能の組み合わせは名前と、その技能を出す
    const toOption = (option, index) => {
        const combo = option.comboId ? (reactor.system.actions ?? []).find(u => u._id === option.comboId) : null;
        const skillsText = formatSkillCombination(option.skillIds.map(id => reactor.items.get(id)).filter(Boolean));
        const prefix = REACTION_OPTION_PREFIX[option.mode] ?? "";
        const body = (combo ? usageDisplayName(combo, usageParentName(reactor, combo)) : skillsText)
            + (option.usageName ? `（${option.usageName}）` : "");
        return { value: String(index), prefix, body, tooltip: combo ? `${prefix}${body}（${skillsText}）` : `${prefix}${body}` };
    };
    const skillOptions = options.map(toOption).filter((_, i) => !options[i].comboId);
    const comboOptions = options.map(toOption).filter((_, i) => options[i].comboId);
    const picked = await ChoiceButtonDialog.prompt({
        title: "リアクション: 使用技能の選択",
        groups: comboOptions.length
            ? [{ label: skillOptions.length ? "技能" : "", options: skillOptions }, { label: "技能の組み合わせ", options: comboOptions }]
            : [{ label: "", options: skillOptions }],
        width: 360,
    });
    if (!picked) return null;
    const option = options[Number(picked)];
    const item = option ? reactor.items.get(option.itemId) : null;
    if (!item) return null;
    return { item, mode: option.mode, rows, ...(await reactionUsageFor(reactor, item, option)) };
}

/**
 * 一覧で選んだ組み合わせで起動する用途。用途の構成どおりならその用途 id、違えば(資格を与える技能を足した・
 * 用途を持たない技能でリアクションする)構成を書き入れた保存しない用途を作る。作り方は技能の組み合わせの
 * 作成(createComboUsage)と同じで、消費・効果は deriveUsageAutoFill で参加技能から導く。
 */
async function reactionUsageFor(reactor, item, option) {
    const combo = option.comboId ? (reactor.system.actions ?? []).find(u => u._id === option.comboId) : null;
    const stored = combo ?? (option.usageId ? (item.system.actions ?? []).find(u => u._id === option.usageId) : null);
    const own = stored ? [effectiveBaseSkillId(stored, combo ? reactor : item), item.id,
        ...(stored.skillRefs ?? []).map(r => r.itemId)].filter(Boolean) : [item.id];
    const same = new Set(own).size === option.skillIds.length && option.skillIds.every(id => own.includes(id));
    if (stored && same) return { usageId: stored._id, usage: null };
    const skillRefs = option.skillIds.filter(id => id !== option.baseId && id !== item.id).map(itemId => ({ itemId }));
    const entry = stored
        ? { ...foundry.utils.deepClone(stored), _id: foundry.utils.randomID(), skillRefs }
        : {
            _id: foundry.utils.randomID(), settingsVersion: 1, type: "reaction", name: "", description: "",
            timing: { value: "blank", actionName: "blank", processName: "blank", timingOther: "" },
            target: "blank", effects: [], baseSkillRef: { itemId: option.baseId }, skillRefs, weaponRefs: [],
            damageType: "", checkBonuses: [], damageBonuses: [], confrontation: defaultConfrontationForType("reaction"),
            requiresVehicle: false, consumeTargets: [],
            ...(USAGE_TYPE_DEFS.reaction?.selectableForm ? { executionForm: "check" } : {}),
        };
    foundry.utils.mergeObject(entry, await deriveUsageAutoFill(combo ? reactor : item, entry));
    return { usageId: null, usage: entry };
}

/**
 * リアクションを開始する(シークレットリアクションカードの「リアクション」ボタンから)。
 * 手段(ドッジ/パリー/リアクション)は一覧で選んだ組み合わせが決める。リアクター(実行アクター)の既定は
 * カード作成時に固定したもの(attackReaction.reactorUuid)。判定は通常の技能判定フローで行い、
 * 完了時に completeReactionFromCheck が防御合成を再解決する。
 */
export async function startReaction(reactionMsg) {
    const r = reactionMsg.getFlag(SYSTEM_ID, "attackReaction");
    if (!r || r.resolved) return;
    const attackMsg = game.messages.get(r.attackMessageId);
    const attackF = attackMsg?.getFlag(SYSTEM_ID, "attackCheck");
    if (!attackF) { ui.notifications.warn("対決判定カードが見つかりません。"); return; }
    if (attackF.damageRolled) { ui.notifications.info("ダメージカードを出した後はリアクションできません。"); return; }
    // 判定の結果(失敗・回避済み)では止めない。対象の状態は完了時に守る
    // 対象の変更で攻撃から外された対象へのリアクションは行わない
    if (r.targetIndex === null) { ui.notifications.info("このリアクションの対象は、対象の変更で攻撃から外されました。"); return; }

    // 誰でも押せる。カード作成時に固定したリアクターが既定の候補で、押した人が
    // それを操作できなければ、押した人が操作しているキャラクター(選択中所有→割り当て)で行う
    const fixedDoc = r.reactorUuid ? await fromUuid(r.reactorUuid).catch(() => null) : null;
    const fixed = fixedDoc?.actor ?? fixedDoc;
    const reactor = fixed && (game.user.isGM || fixed.isOwner) ? fixed : resolveUserIdentityActor();
    if (!reactor) return;

    const sel = await selectReactionSkill(reactor, attackF.confrontation ?? [], "attack");
    if (!sel) return;

    // 受け値は用途確定後に item-activation が usage.weaponRefs だけから解決する。
    // 起動は唯一の起動関数へ集約。用途・コンボ・消費・判定ボーナス・適用効果は
    // シートの技能クリックと全く同じ処理で解決し、ここではリアクション文脈だけを注入する
    const { activateItemCheck } = await import("./item-activation.mjs");
    await activateItemCheck(reactor, sel.item, {
        ...(sel.usageId ? { usageId: sel.usageId } : {}),
        reaction: {
            reactionMessageId: reactionMsg.id, attackMessageId: r.attackMessageId,
            targetIndex: r.targetIndex, open: false, mode: sel.mode, confrontation: sel.rows,
            ...(sel.usage ? { usage: sel.usage } : {}),
            activeUsageType: attackF.usageType ?? "", activeAttackCategory: attackF.category ?? "",
            reactorUuid: reactor.uuid, reactorName: reactor.name, isSelf: r.isSelf === true,
        },
    });
}

/**
 * 対象のない対決判定へのリアクションの「リアクション」ボタン(対決判定カード上・任意・複数化)。
 * **押下で直接リアクションを起動する**(シークレットカードを挟まない)。
 * 識別アクター(選択中所有→割り当て)を解決し、組み合わせの一覧→判定へ直行する(キャラごとに1回)。
 * 結果はリアクターごとの**通常の判定結果カード**(カード値・能力値等の計算内訳つき・公開)として
 * TnxCheckFlow が投稿し、対決の帰結はこの対決判定カードにライブ表示される。
 */
export async function handleOpenReactionClick(attackMsg) {
    const f = attackMsg.getFlag(SYSTEM_ID, "attackCheck");
    if (!f) return;
    // 旧形式(先着1件)のカードへの新規追記はしない。判定の結果では閉じない
    if (f.openReaction) {
        ui.notifications.info("この判定は既に解決済みです。");
        return;
    }
    if (f.damageRolled) { ui.notifications.info("ダメージカードを出した後はリアクションできません。"); return; }
    if (f.insensibleBy) { ui.notifications.info(`《${f.insensibleBy.name}》により、神業以外ではリアクションできません。`); return; }
    const identity = resolveUserIdentityActor();
    if (!identity) return;
    if ((f.openReactions ?? []).some(r => r.reactorUuid === identity.uuid)) {
        ui.notifications.info(`「${identity.name}」は既にリアクションしています。`);
        return;
    }
    const sel = await selectReactionSkill(identity, f.confrontation ?? [], "open");
    if (!sel) return;
    const { activateItemCheck } = await import("./item-activation.mjs");
    await activateItemCheck(identity, sel.item, {
        ...(sel.usageId ? { usageId: sel.usageId } : {}),
        reaction: {
            reactionMessageId: null, attackMessageId: attackMsg.id, targetIndex: null,
            // 対象の無い対決は受け値を使わない(mode は「リアクション」)。資格は選んだ手段で確かめる
            open: true, mode: "reaction", selectionMode: sel.mode, confrontation: sel.rows, parryGuard: 0,
            ...(sel.usage ? { usage: sel.usage } : {}),
            activeUsageType: f.usageType ?? "", activeAttackCategory: f.category ?? "",
            reactorUuid: identity.uuid, reactorName: identity.name, isSelf: false,
        },
    });
}

/**
 * 受けるダメージの軽減の行(リアクション・カバーの用途の damageReductions)を、判定の結果で評価する。値は正＝軽減。
 * @returns {Promise<{total:number, sources:Array<{name:string, value:number}>}>}
 */
async function evaluateReductionRows(rows, actor, result, sourceItemId, context) {
    const bearer = actor?.items?.get?.(sourceItemId) ?? null;
    const { sources } = await evaluateBonusRows(rows, actor, result, null, null, bearer, { withReferences: true, context });
    return selectFormulaContributions(sources);
}

/**
 * リアクション判定完了時の対決解決(TnxCheckFlow._execute から)。
 * **受動有利**: 攻撃達成値がリアクション達成値を**上回れば**命中・**同値はリアクション側勝利=攻撃回避**。
 * リアクション不成立(ファンブル/スート不一致)は達成値 0 として扱う。
 * パリーは判定成立なら敗北でも受け値をダメージ軽減へ(parryGuard)。
 */
export async function completeReactionFromCheck(payload, result, { suitMismatch = result.suitMismatch, allowResolved = false, recheckCtx = null, render = null } = {}) {
    const attackMsg = game.messages.get(payload.attackMessageId);
    const reactionMsg = payload.reactionMessageId ? game.messages.get(payload.reactionMessageId) : null;
    if (!attackMsg) return;
    const f = attackMsg.getFlag(SYSTEM_ID, "attackCheck");
    if (!f) {
        // 判定へのリアクション: 攻撃・対決でない判定のカードへのリアクション
        if (payload.open === true && attackMsg.getFlag(SYSTEM_ID, "checkReaction")) {
            const { completeCheckReaction } = await import("./check-reaction-flow.mjs");
            await completeCheckReaction(attackMsg, payload, result, { suitMismatch, allowResolved });
        }
        return;
    }
    // 対象の行番号はリアクションのカードの今の値を正とする(対象の変更で行が詰まるため、判定中に
    // 持ち回った番号は古いことがある)。番号が外された(null=行が外された)ときは解決しない
    let targetIndex = payload.targetIndex;
    const cardFlag = payload.open !== true ? reactionMsg?.getFlag(SYSTEM_ID, "attackReaction") : null;
    if (cardFlag && "targetIndex" in cardFlag) {
        targetIndex = cardFlag.targetIndex;
        if (targetIndex === null) {
            ui.notifications.warn("このリアクションの対象は、対象の変更で攻撃から外されました。");
            return;
        }
    }

    // リアクションの判定がさらにリアクションを受けて失敗したときも不成立
    const ok = !result.fumble && !suitMismatch && !result.forcedFailure && !result.reactionFailed;
    const reactAch = ok ? (result.achievement ?? 0) : 0;
    // このリアクション自身の勝敗(特性フラグの発火・リアクションカードの成否表示用)
    const { hit, diff } = suitMismatch ? { hit: true, diff: f.achievement ?? 0 } : resolveOpposed(f.achievement, reactAch);
    let resolvedParryGuard = 0;
    let parryGuardBonusSources = [];
    const reductionRows = f.isAttack === false ? [] : filterRowsByCategory(payload.damageReductions, f.category);
    const reactorDoc = ok && (payload.mode === "parry" || reductionRows.length) && payload.reactorUuid
        ? await fromUuid(payload.reactorUuid).catch(() => null) : null;
    const reactor = reactorDoc?.actor ?? reactorDoc;
    // リアクションに組み合わせた技能(式の値に足す効果の条件 combined.*)と、パリーに使った武器
    const reactionContext = { ...attackRecordContext(f), skillKeys: payload.skillKeys ?? [], overrides: overrideBuffs(result.overrideRows, reactor),
        weaponIds: (payload.parryWeapons ?? []).map(w => w.itemId).filter(Boolean), parryFlesh: isFleshParry(reactor, payload.parryWeapons) };
    if (payload.mode === "parry" && ok) {
        const bearer = reactor?.items?.get?.(payload.guardBonusSourceItemId) ?? null;
        const rows = [];
        const self = await evaluateSelfBonus(payload.guardBonusSelf, reactor, result, null, bearer, null,
            { withReferences: true, stackable: payload.guardBonusSelfStackable === true, context: reactionContext });
        if (self) rows.push(self);
        const extra = await evaluateBonusRows(payload.guardBonuses, reactor, result, null, null, bearer, { withReferences: true, context: reactionContext });
        rows.push(...extra.sources);
        // 受け手の効果の受け値への加算(system.guard.parry)。パリーが成立したときだけ
        // 条件: weapon.self・parry.flesh=パリーに使った武器 / weapon.laser・flesh=相手の攻撃に使った武器
        if (reactor) rows.push(...gatherParryGuardSources(collectActorEffectBuffs(reactor),
            createEffectBonusEvaluator(reactor, { result, withReferences: true, context: reactionContext }), reactionContext));
        const selected = selectFormulaContributions(rows);
        // 攻撃する側からの受け値の修正(攻撃の記録で数値になったもの)。結果は最低0
        const opposing = f.opposingMods?.parryGuard ?? [];
        parryGuardBonusSources = [...selected.sources, ...opposing];
        resolvedParryGuard = opposingParryGuard(Math.max(0, (Number(payload.parryGuardBase) || 0) + selected.total), opposing);
    }
    // 受けるダメージの軽減(技能の設定・攻撃の系統で絞る)。受け値と同じく判定の成立で効く
    let damageReduction = 0;
    let damageReductionSources = [];
    if (ok && reductionRows.length) {
        const selected = await evaluateReductionRows(reductionRows, reactor, result, payload.damageReductionSourceItemId, reactionContext);
        damageReductionSources = selected.sources;
        damageReduction = Math.max(0, selected.total);
    }
    const entry = {
        reactorUuid: payload.reactorUuid ?? "",
        reactorName: payload.reactorName ?? "?",
        isSelf: payload.isSelf === true,
        mode: payload.mode,
        achievement: result.achievement ?? 0,
        established: ok,
        suitMismatch: suitMismatch === true,
        protectedTargetUuids: [...(payload.protectedTargetUuids ?? [])],
        failsAttack: payload.failsAttack === true,
        // 受け値はパリー成立時のみ有効(実効値は resolveTargetDefense が成立パリーの最大1つを採る)
        parryWeapons: payload.parryWeapons ?? [],
        // リアクションに組み合わせた技能(受けるダメージの条件 reaction.combined.*。スタントスタッフ)
        skillKeys: payload.skillKeys ?? [],
        parryGuardBase: Number(payload.parryGuardBase) || 0,
        parryGuardBonusSources,
        parryGuard: resolvedParryGuard,
        damageReductionSources,
        damageReduction,
        messageId: payload.reactionMessageId ?? null,
    };


    if (payload.open === true) {
        // 対象のない対決判定へのリアクション(任意・複数化・直接起動): キャラごとに
        // 1回追記し、成立の最高達成値1件で成否をライブ導出(受動有利)。個別の結果カードは通常の
        // 判定結果カードとして TnxCheckFlow._execute が投稿する(計算内訳つき・公開)。
        // 再判定/修正の再解決(allowResolved)は同一リアクターの要素を置き換える
        if (f.openReaction) return; // 旧形式(先着1件)のカードへの新規追記はしない
        const list = foundry.utils.deepClone(f.openReactions ?? []);
        const idx = list.findIndex(r => r.reactorUuid && r.reactorUuid === entry.reactorUuid);
        if (idx >= 0) {
            if (!allowResolved) return; // キャラごとに1回
            list[idx] = entry;
        } else {
            if (allowResolved) return; // 再解決対象が見つからない
            list.push(entry);
        }
        const { failed } = resolveOpenReactions(f.achievement, list);
        // 判定そのものの失敗(ファンブル・スート不一致・移動失敗・打ち消し)はリアクションで覆さない
        const keepState = wholeCheckFailed(f);
        await applyAttackPatch(attackMsg, { ...(keepState ? {} : { state: failed ? "failed" : "open" }), openReactions: list });
        return;
    }
    {
        const targets = foundry.utils.deepClone(f.targets ?? []).map(restoreReactionDefense);
        const t = targets[targetIndex];
        if (!t) return;
        seedLegacyTarget(t);
        const list = t.reactions;
        const idx = list.findIndex(r => r.messageId && r.messageId === entry.messageId);
        if (idx >= 0) {
            if (!allowResolved) return;
            list[idx] = entry;
        } else {
            if (allowResolved) return; // 再解決対象が見つからない
            if (entry.reactorUuid && list.some(r => r.reactorUuid === entry.reactorUuid)) return;
            list.push(entry);
        }
        if (entry.isSelf) t.selfDecision = "reacted";

        // 防御合成: 制御値(本人スキップ時)＋本人・代理の各リアクション(独立対決・
        // 受動有利)の全要素を破って命中。表示=最高達成値の適用1件・受け値=成立パリー最大1つ・
        // 成立ゲート(社会軽減)=代理でも成立で開く。判定の失敗・神業の回避は記録だけにする
        if (!targetStateLocked(f, t)) {
            Object.assign(t, resolveTargetDefense(f.achievement, {
                controlValue: t.controlValue, selfDecision: t.selfDecision ?? null, reactions: list,
            }));
        }

        // 複数対象: 選んだ他の対象それぞれへのリアクションとしても扱う。勝てば回避、負けても
        // パリーの受け値・ダメージ軽減はその対象に効く(通常のリアクションと同じ防御合成)
        for (const uuid of entry.protectedTargetUuids) {
            const other = targets.find((x, i) => i !== targetIndex && x.uuid === uuid);
            if (!other) continue;
            seedLegacyTarget(other);
            const copy = { ...entry, protectedTargetUuids: [],
                isSelf: !!entry.reactorUuid && entry.reactorUuid === other.uuid };
            const at = other.reactions.findIndex(r => r.messageId && r.messageId === entry.messageId);
            if (at >= 0) other.reactions[at] = copy;
            else if (entry.reactorUuid && other.reactions.some(r => r.reactorUuid === entry.reactorUuid)) continue;
            else other.reactions.push(copy);
            if (copy.isSelf) other.selfDecision = "reacted";
            if (targetStateLocked(f, other)) continue;
            Object.assign(other, resolveTargetDefense(f.achievement, {
                controlValue: other.controlValue, selfDecision: other.selfDecision ?? null, reactions: other.reactions,
            }));
        }
        const patch = { targets };
        await applyAttackPatch(attackMsg, patch);
    }

    if (reactionMsg) {
        // 解決時: リアクションカードを「リアクション判定の結果カード」化(本文=基底＋対決情報・
        // カード値・能力値等の計算内訳つき)し、**whisper を解除して全体公開**する。
        // 再判定/修正が読む checkResult/checkRecheck をリアクションカードに保存(再解決時は recheckCtx なし=触らない)
        const extraFlags = { whisper: [] };
        if (recheckCtx) {
            extraFlags[`flags.${SYSTEM_ID}.checkResult`] = { actorId: recheckCtx.actorId, result };
            extraFlags[`flags.${SYSTEM_ID}.checkRecheck`] = recheckCtx;
            // リアクション用途の適用効果(あれば)。リアクションカードに「効果を適用」ボタンを出す
            // (renderUsageEffectButton は usageEffects フラグで発火)
            if (recheckCtx.usageEffects) extraFlags[`flags.${SYSTEM_ID}.usageEffects`] = recheckCtx.usageEffects;
        }
        if (render) {
            extraFlags.content = await buildReactionResultContent({
                reactionFlags: reactionMsg.getFlag(SYSTEM_ID, "attackReaction"),
                mode: payload.mode,
                skillLabel: render.skillLabel, card: render.card, suit: render.suit,
                result, fromDeck: render.fromDeck, trumpUsed: render.trumpUsed,
                suitMismatch, checkSources: render.checkSources ?? [],
            });
        }
        await applyReactionPatch(reactionMsg,
            { resolved: true, resolution: payload.mode, reactionAchievement: reactAch, hit, diff,
                ...(render ? { contentResolved: true } : {}),
                ...(payload.reactorName ? { reactorName: payload.reactorName } : {}) }, extraFlags);
    }

    // 全対象回避の場合、まだ未解決の他対象リアクションカードは不要になるので閉じる(権限のある側のみ)
}

// ─── カバー(ダメージ算出の直前に、他者への予定ダメージを自身へ付け替える) ──

const COVER_CATEGORY_LABELS = { physical: "物理", mental: "精神", social: "社会" };

/**
 * 攻撃のカードの「カバーリング」。ダメージ算出の直前=ダメージカードを出す前のみ。
 * 押した人が操作しているキャラクターのカバーリング用途(技能の組み合わせを含む)を選び、カバーする対象を選んで、
 * その対象を文脈にカバーの判定(唯一の起動関数 `activateItemCheck`・covering 文脈)を起動する。
 * 選べる対象は、カバーされていない全対象から、そのキャラクター自身を除いたもの(命中かどうかは問わない)。
 * 成功で completeCoveringFromCheck が攻撃カードへ印を付ける。
 * @param {ChatMessage} attackMessage 攻撃カード
 */
export async function handleCoverButtonClick(attackMessage) {
    const f = attackMessage.getFlag(SYSTEM_ID, "attackCheck");
    if (!f) return;
    if (f.damageRolled) { ui.notifications.warn("ダメージカードを出した後はカバーできません。"); return; }
    const actor = resolveUserIdentityActor();
    if (!actor) return;
    const options = coveringUsageOptions(actor);
    if (!options.length) { ui.notifications.warn("カバーに使える技能がありません。"); return; }
    // カバーはリアクションの解決の後・ダメージ算出の直前に行う。選べるのは命中した対象だけ
    const candidates = (f.targets ?? []).flatMap((t, i) => (t.state !== "hit" || t.coveredBy || t.uuid === actor.uuid ? [] : [{ t, i }]));
    if (!candidates.length) { ui.notifications.warn("カバーできる対象がありません。"); return; }
    const option = options.length === 1 ? options[0] : await pickCoveringUsage(options);
    if (!option) return;
    // カバーできる系統(技能の記載): 合わない攻撃はカバーしない
    const category = f.category || "physical";
    const effective = resolveUsageSettings(option.usage, option.combo ? actor : option.item, id => actor.items.get(id)).effective;
    if (effective?.coverCategories?.[category] === false) {
        ui.notifications.warn(`「${option.item.name}」では${COVER_CATEGORY_LABELS[category] ?? ""}攻撃をカバーできません。`);
        return;
    }
    const targetIndex = await pickTargetIndex("カバーリング: 対象の選択", candidates);
    if (targetIndex === null) return;
    const { activateItemCheck } = await import("./item-activation.mjs");
    await activateItemCheck(actor, option.item, {
        covering: { attackMessageId: attackMessage.id, targetIndex, usageId: option.usage._id },
    });
}

/**
 * キャラクターのカバーリング用途(技能などのアイテムの用途と、アクターの技能の組み合わせ)。
 * @param {Actor} actor
 * @returns {Array<{item:Item, usage:object, combo:boolean, label:string}>}
 */
function coveringUsageOptions(actor) {
    const options = [];
    for (const item of actor.items ?? []) {
        for (const usage of item.system?.actions ?? []) {
            if (usage?.type === "covering") options.push({ item, usage, combo: false, label: usageDisplayName(usage, item.name) });
        }
    }
    for (const usage of actor.system?.actions ?? []) {
        if (usage?.type !== "covering") continue;
        const item = actor.items.get(usage.baseSkillRef?.itemId);
        if (item) options.push({ item, usage, combo: true, label: usageDisplayName(usage, usageParentName(actor, usage)) });
    }
    return options;
}

/** カバーリング用途が複数あれば選ばせる。 */
async function pickCoveringUsage(options) {
    const picked = await ChoiceButtonDialog.prompt({
        title: "カバーリング: 使用技能の選択",
        groups: [{ label: "", options: options.map((o, i) => ({ value: String(i), body: o.label, tooltip: o.label })) }],
        width: 360,
    });
    return picked === null ? null : options[Number(picked)] ?? null;
}

/**
 * カバーの判定に組み合わせた技能の「ダメージ修正」による、代わりに受けるダメージの軽減。カバーの印に残し、
 * buildDamageTargets がダメージのカードの行へ入れる。
 * - ［ダメージ軽減技能］(〈最後の砦〉): ダメージのカードから使ったときと同じく、10の上限のあとに引く修正の行(mods)。
 *   軽減量を増やす効果も足す。
 * - それ以外(〈女神の慈愛〉): リアクションの軽減と同じ(damageReduction。10の上限の前)。
 * @returns {Promise<{damageReduction?:number, mods?:Array<{label:string, value:number}>}>} 軽減が無ければ空
 */
async function coverReduction(payload, result, coverer, f) {
    const category = f.category || "physical";
    const rows = filterRowsByCategory(payload.damageReductions, category);
    if (!rows.length) return {};
    const context = { ...attackRecordContext(f), skillKeys: payload.skillKeys ?? [], overrides: overrideBuffs(result.overrideRows, coverer), parryFlesh: false };
    const evaluate = list => evaluateReductionRows(list, coverer, result, payload.damageReductionSourceItemId, context);
    const reductionSkills = rows.filter(row => row.skillKind === "reduction");
    const other = await evaluate(rows.filter(row => row.skillKind !== "reduction"));
    const skill = await evaluate(reductionSkills);
    const mods = skill.total > 0 ? buildDamageModifyRows({ sources: skill.sources.map(s => ({ ...s, value: -s.value })),
        ...reductionSkillBonus(coverer, { category, skillKeys: reductionSkills.map(row => row.source), self: true, result, context }) }) : [];
    // reductionSkill=［ダメージ軽減技能］による軽減の印(軽減できないダメージと、ダメージのカードで〈戦女神Ⅱ〉を使われたときに外す)。
    // 無効にされないもの(〈アイアンヒーロー〉の効果中)には付けない
    const keep = keepsReductionSkill(checkEffectBuffs(coverer, context), context);
    return { ...(other.total > 0 ? { damageReduction: other.total } : {}),
        ...(mods.length ? { mods: keep ? mods : mods.map(m => ({ ...m, reductionSkill: true })) } : {}) };
}

/**
 * カバーの完了継続(判定成功で攻撃カードの対象にカバーの印を付ける)。目標値「なし」運用ではスート一致
 * (不成立でない)で成功(result.success は null=未比較のため false 以外で成立)。成功なら対象に coveredBy
 * を付ける——ダメージカードを出すとき buildDamageTargets がこれを展開し、元対象は被弾なし・カバーした側
 * (受け値なし)へ付け替える。カバーした側が元々命中対象なら自分の行(受け値あり)は別に残る。
 * @param {{attackMessageId:string, targetIndex:number}} payload
 * @param {object} result 判定結果
 * @param {{suitMismatch?:boolean, coverer:Actor|null}} [opts]
 */
export async function completeCoveringFromCheck(payload, result, { suitMismatch = result.suitMismatch, coverer = null } = {}) {
    const attackMsg = game.messages.get(payload.attackMessageId);
    if (!attackMsg) return;
    const f = attackMsg.getFlag(SYSTEM_ID, "attackCheck");
    if (!f) return;
    if (f.damageRolled) { ui.notifications.warn("ダメージカードを出した後はカバーできません。"); return; }
    // 命中した対象だけ(判定の間に回避などで変わっていればカバーしない)。カバー済みの対象と自分自身はカバーしない
    const t = (f.targets ?? [])[payload.targetIndex];
    if (!t || t.state !== "hit" || t.coveredBy || !coverer || t.uuid === coverer.uuid) { ui.notifications.warn("この対象はカバーできません。"); return; }
    const ok = !result.fumble && !suitMismatch && result.success !== false;
    if (!ok) { ui.notifications.info(`「${coverer.name}」のカバーは成立しませんでした。`); return; }
    await applyAttackTargetPatch(attackMsg, payload.targetIndex, { coveredBy: { uuid: coverer.uuid, name: coverer.name,
        ...await coverReduction(payload, result, coverer, f) } });
    ui.notifications.info(`「${coverer.name}」が「${t.name}」をカバーしました。`);
}

// ─── フラグ更新(権限がなければ GM へソケット委譲=applyMessagePatch で行う) ──

/** 攻撃カードのフラグを更新する(全クライアントでライブ書き換え)。 */
export async function applyAttackPatch(message, patch) {
    const current = message.getFlag(SYSTEM_ID, "attackCheck") ?? {};
    const resolved = reactionEffectPatch(current, patch);
    // 対象ごとの勝敗の手動修正はない。保存済みの manualState は読まずに捨てる
    if (Array.isArray(resolved.targets)) resolved.targets = resolved.targets.map(dropManualState);
    await TnxSocketHandler.applyMessagePatch(message, resolved, "attackCheck");
}

/**
 * 対象を変更できる攻撃カードか。ダメージを算出する前なら、判定の結果・対象の有無によらず変えられる
 * (算出後は「ダメージ算出ボタンを再表示」で戻してから使う)。
 * @param {object} f attackCheck フラグ
 * @returns {boolean}
 */
export function canEditAttackTargets(f) {
    return !!f && f.damageRolled !== true;
}

/**
 * 残す行と加える対象から、新しい対象の並びと行番号の付け替えを決める(純粋な組み立て)。
 * @param {Array<object>} targets 今の対象の行
 * @param {Set<number>} keep 残す行の番号
 * @param {Array<object>} added 加える行(作成済み)
 * @returns {{targets:Array<object>, remap:Map<number, number|null>}} remap=旧番号→新番号(外した行は null)
 */
export function planTargetChange(targets, keep, added) {
    const next = [];
    const remap = new Map();
    (targets ?? []).forEach((t, i) => {
        if (keep.has(i)) { remap.set(i, next.length); next.push(t); }
        else remap.set(i, null);
    });
    return { targets: [...next, ...added], remap };
}

/**
 * 攻撃の対象を変更する(RL の右クリックメニュー)。
 * 今の対象から外す行を選び、今ターゲットしているキャラクターを加える(〈ハイドインクラウド〉=外す、
 * 〈デコイ〉〈タイタンフォール〉〈挑発Ⅱ〉・アウトフィットのセルフゴート=外して自分を加える、〈空ろなる中心〉=攻撃者を
 * 加える)。加えた対象はリアクション待ちから始める(リアクションのやり直し)。残した行はそのまま。
 * リアクションのカードは行番号を付け替え、外した行のカードは番号を外す(そのリアクションは解決しない)。
 * @param {ChatMessage} message 攻撃カード
 */
export async function editAttackTargets(message) {
    const f = message?.getFlag(SYSTEM_ID, "attackCheck");
    if (!canEditAttackTargets(f)) return;
    const present = new Set((f.targets ?? []).map(t => t.uuid));
    const candidates = currentTargetRefs().filter(r => !present.has(r.uuid));
    if (!present.size && !candidates.length) { ui.notifications.warn("ターゲットしているキャラクターがいません。"); return; }
    const values = await ListSelectionDialog.prompt({
        title: "対象を変更",
        multi: true,
        options: [
            ...(f.targets ?? []).map((t, i) => ({ value: `keep:${i}`, label: t.name || "?", checked: true })),
            ...candidates.map((r, i) => ({ value: `add:${i}`, label: r.name || "?", sub: "加える", checked: true })),
        ],
    });
    if (!values) return;
    const picked = {
        keep: values.filter(v => v.startsWith("keep:")).map(v => Number(v.slice(5))),
        add: values.filter(v => v.startsWith("add:")).map(v => candidates[Number(v.slice(4))]),
    };
    const latest = message.getFlag(SYSTEM_ID, "attackCheck");
    if (!canEditAttackTargets(latest)) return;
    const current = latest.targets ?? [];
    const keep = new Set(picked.keep.filter(i => i < current.length));
    if (!keep.size && !picked.add.length) {
        ui.notifications.warn("対象が1体もいなくなるようには変更できません。");
        return;
    }
    if (keep.size === current.length && !picked.add.length) return;
    const added = [];
    for (const ref of picked.add.filter(Boolean)) {
        added.push(await initialTargetEntry(ref, {
            state: latest.state, suit: latest.suit, isAttack: latest.isAttack !== false,
            opposed: isOpposedConfrontation(latest.confrontation),
            achievement: latest.achievement, insensibleBy: latest.insensibleBy ?? null,
            controlMods: latest.opposingMods?.control, usageType: latest.usageType, record: latest,
        }));
    }
    const { targets, remap } = planTargetChange(foundry.utils.deepClone(current), keep, added);
    // リアクションのカードの行番号を付け替える(外した行は番号を外す=判定中でも解決しない)
    for (const m of game.messages.contents) {
        const r = m.getFlag(SYSTEM_ID, "attackReaction");
        if (!r || r.attackMessageId !== message.id || !Number.isInteger(r.targetIndex)) continue;
        const to = remap.get(r.targetIndex);
        if (to === undefined || to === r.targetIndex) continue;
        await m.update({ [`flags.${SYSTEM_ID}.attackReaction.targetIndex`]: to });
    }
    // 対象のないカード(open)に対象を加えたら、対象ごとに解決するカード(active)にする
    await applyAttackPatch(message, { targets, ...(latest.state === "open" ? { state: "active" } : {}) });
}

/** 対象ごとの勝敗の手動修正の印(manualState)を外す。 */
function dropManualState(t) {
    if (!t || !("manualState" in t)) return t;
    const rest = { ...t };
    delete rest.manualState;
    return rest;
}

/** 攻撃カードの特定対象(targets[index])を更新する(配列ごと差し替え・権限委譲は applyAttackPatch)。 */
export async function applyAttackTargetPatch(attackMsg, index, patch) {
    const f = attackMsg.getFlag(SYSTEM_ID, "attackCheck");
    const targets = foundry.utils.deepClone(f?.targets ?? []);
    if (!targets[index]) return;
    Object.assign(targets[index], patch);
    await applyAttackPatch(attackMsg, { targets });
}

/** リアクションカードを更新する。GM/作者は直接・非作者は GM へ委譲(applyMessagePatch)。カードは
 *  投稿時から全体公開。extraFlags は attackReaction 以外の生フラグパス(結果カード化の
 *  checkResult/checkRecheck 等)を同時に更新する。 */
async function applyReactionPatch(reactionMsg, patch, extraFlags = {}) {
    const data = {};
    for (const [k, v] of Object.entries(patch)) data[`flags.${SYSTEM_ID}.attackReaction.${k}`] = v;
    Object.assign(data, extraFlags);
    await TnxSocketHandler.applyMessagePatch(reactionMsg, data);
}
