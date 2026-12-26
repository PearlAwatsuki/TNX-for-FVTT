/**
 * @fileoverview ダメージフロー(正本 Damage_Rules.md)。
 *
 * D&D 5e のダメージ・ロールと同型:
 * - 攻撃カードの命中確定後「ダメージカードを出す」→ 最小ダイアログ(FA 選択・手動修正)を
 *   開いたまま待ち受け、**手札は HUD のカードを直接クリック**して出す
 *   (判定と同じ操作系=専用の選択ダイアログは使わない)。山札はダイアログの[山札から1枚めくる]。
 *   **カードプレイが確定トリガー**。HUD 側は TnxCheckFlow と同様に isDamageCardPending →
 *   executeDamageCardFromHand で本モジュールへ配線される。
 * - ダメージカードは命中判定のカードとは**別**で、**判定ではない**(判定ルールは適用されず、
 *   山札の絵札もファンブルにならない)。数字は N◎VA 数字(絵札=10・A=11)=N◎VA 全体に
 *   通底する規約。ジョーカーはワイルドカード(数字を宣言)。
 * - **複数枚は合算**(カブキ〈ラッキーストライク〉等の特殊技能で使用)。枚数・可否の検証は
 *   システムは行わない(技能を強制しない)。
 * - ダメージ・チャットカードに台帳(カード行+攻撃力+FA+修正)と攻撃側合計を表示し、
 *   [カードを追加で出す](攻撃側)/[ダメージ適用](対象の操作者または RL)を全幅ボタンで置く。
 * - 適用時は**軽減ダイアログ**(防御力+パリー受け値自動・手動の状況軽減)で確定 → 型分岐適用
 *   (cast/guest=チャート・troop=heads 減算・分身=消滅通知・extra=不可警告)。
 *   社会の報酬点軽減は**リアクション成立時に対象行の数字クリック**(算出後〜適用前・実減算・
 *   promptBountyMitigation)。メッセージのフラグ更新のみ GM へ委譲
 *   (applyMessagePatch)。
 */

import { gatherChartEntryReplacements, weaponChartEntryEffects } from "../rules/chart-entry-replace.mjs";
import { attachedOptionItems } from "../rules/attack-weapons.mjs";
import { observeOperation, requireOperationEvidence } from "../core/operation-contract.mjs";
import { openDamageDraw } from "./damage-draw.mjs";
import { applyDamageRow, applyHeads, closeMissingTarget, damageRevision } from "./damage-application.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { applyDamageChartResult } from "./condition-resolution.mjs";
import { defenceAgainstAttack, computeDamage, manualMitigationNote, splitDamageMods, splitSharedBonusRows } from "../rules/damage.mjs";
import { vehicleDefenceItems } from "../session/vehicle-state.mjs";
import { vehicleDamageCategory } from "../rules/vehicle.mjs";
import { evaluateBonusRows, evaluateSelfBonus, createEffectBonusEvaluator } from "../rules/tnx-formula.mjs";
import { selectFormulaContributions } from "../rules/formula-duplicates.mjs";
import { applyConsumptionPlan, consumeAfterResolution } from "./usage-consumption.mjs";
import { getDamageChartKind } from "../data/damage-chart.mjs";
import { CONDITION_KINDS, conditionDisplayName, isWetActor } from "../rules/conditions.mjs";
import { availableBounty, spendBounty, unpostedMitigation, findUnpostedMitigation, postMitigation } from "./bounty-spending.mjs";
import { keepTogether, nowrap } from "../chat/chat-text.mjs";
import { cardField, cardResult } from "../chat/chat-card.mjs";
import { applyAttackPatch, resolveUserIdentityActor } from "./attack-flow.mjs";
import { TnxCheckFlow } from "./tnx-check-flow.mjs";
import { TnxSocketHandler } from "../core/tnx-socket-handler.mjs";
import { TnxActionHandler } from "../cards/tnx-action-handler.mjs";
import { getCardCheckValue } from "../rules/tnx-check-engine.mjs";
import { formatAttackLabel } from "../rules/attack-flow.mjs";
import { gatherDamageVsSources, gatherDamageDealtSources, gatherDamageTakenSources, collectActorEffectBuffs, targetStyleWorksKeys, attackRecordContext,
    targetStateFacts, gatherContextCharacterDefence, conditionTextMet, gatherDamageTagMods, checkEffectBuffs, bracketAttackGain } from "../data/item/helpers.mjs";
import { overrideBuffs } from "../rules/formula-overrides.mjs";
import { splitEffectsByTiming, grantItemUsageEffectsTo } from "./usage-effects.mjs";
import { spinnerDialogActions } from "../ui/tnx-dialog.mjs";
import { rlGrantAmount, rlGrantLedgerRow, rlGrantTypeLabel, buildRlDamageRollFlag } from "../rules/rl-grant.mjs";
import { unprotectedTargetIndices, defencePreventPlan, miracleResultLabel, miracleTargetOutcome, miracleTerminalEffects, miracleOriginOf } from "../rules/miracle.mjs";
import { formatSkillName } from "../core/identification.mjs";
import { getUserFlagData } from "../core/user-flag-schema.mjs";
import { requestAuthority } from "../core/authority-request.mjs";
import { targetIncludedOf } from "../rules/target-inclusion.mjs";
import { currentTargetRefs } from "./target-resolution.mjs";
import { handleNegateMiracleDamageClick, postMiracleCard } from "./miracle-flow.mjs";
import { AmountInputDialog } from "../ui/tnx-dialog.mjs";
import { expireNextCheckEffects } from "../core/next-check-expiry.mjs";
import { findUsageById } from "../core/usage-derivation.mjs";
import { damageRollHandling, targetAsCondition, asConditionEffectData, asConditionText, damageChangeOptions, gatherConditionChoices, chosenTagMods, applyTakenOption, damageTakenExpiryIds,
    damageOverrideTotals, takenDamageTypes } from "../rules/damage-handling.mjs";

const CATEGORY_LABELS = { physical: "肉体", mental: "精神", social: "社会", troop: "壊滅" };
const SUIT_SYMBOL = { spade: "♠", club: "♣", heart: "♥", diamond: "♦" };

/**
 * ダメージカードの待ち受け状態(TnxCheckFlow._context と同じ役割・同時に1つ)。
 * kind="roll"=初回(ロールダイアログを開いたまま HUD クリック待ち)・"add"=追加のカード。
 * @type {{kind:"roll"|"add", dialog:object|null, done:boolean, [key:string]:any}|null}
 */
let _pending = null;

/** ダメージカードの待ち受け中か(HUD の手札クリック分岐用)。 */
export function isDamageCardPending() {
    return _pending !== null;
}

/**
 * HUD の手札クリックからダメージカードを出す(TnxCheckFlow.executeFromHand と同型)。
 * @param {string} cardId
 * @returns {Promise<boolean>} true=ダメージカードとして処理(通常のカードプレイはしない)
 */
export async function executeDamageCardFromHand(cardId) {
    const ctx = _pending;
    if (!ctx) return false;
    // フォームはカードを出す前に読む(確定後にダイアログを閉じるため)
    const form = ctx.kind === "roll" && ctx.dialog?.element
        ? readRollForm(ctx.dialog.element)
        : { manualMod: 0 };
    const played = await playHandCardForDamage(cardId);
    if (!played) return true; // ワイルドカード宣言キャンセル等 → 待ち受け継続
    ctx.done = true;
    _pending = null;
    await ctx.dialog?.close().catch(() => {});
    if (ctx.kind === "roll") await finalizeDamageRoll(ctx, form, played);
    else await appendDamageCard(ctx.message, played);
    return true;
}

/** 攻撃の判定の結果に残した、修正の式の上書き(@override.…)の行 */
const attackOverrideRows = message => message.getFlag(SYSTEM_ID, "checkResult")?.result?.overrideRows ?? [];

/** 進行中の待ち受けを解除する(新しい待ち受けを張る前・ダイアログも閉じる)。 */
async function cancelPending() {
    const old = _pending;
    if (!old) return;
    _pending = null;
    await old.dialog?.close().catch(() => {});
}

/** ロールダイアログの入力を読む。 */
function readRollForm(el) {
    return {
        manualMod:  Number(el.querySelector('[name="manualMod"]')?.value) || 0,
        damageType: el.querySelector('[name="damageType"]')?.value,
    };
}

// ─── 起動(攻撃カードの「ダメージカードを出す」) ─────────────────────────────────

/**
 * 攻撃カードからダメージ・ロールを開始する(命中確定後・攻撃側)。
 * 最小ダイアログで修正を決め、カードを出した瞬間にダメージ・チャットカードを投稿する。
 * @param {ChatMessage} attackMessage 攻撃カードのメッセージ
 */
export async function openDamageRollDialog(attackMessage) {
    const f = attackMessage.getFlag(SYSTEM_ID, "attackCheck");
    if (!f) return;
    if (f.damageRolled) { ui.notifications.info("この攻撃のダメージカードは出されています。"); return; }
    // RL 任意ダメージの固定モード: カードを出さず、指定値のダメージカードを直接生成する
    // (カードモードはこの下の通常フローへ合流＝攻撃者=RL・攻撃力=基準値・命中確定済みの通常攻撃と同型)
    if (f.rlGrant?.mode === "fixed") return openRlFixedDamage(attackMessage);

    // 誰でも出せる。カードは押した人の手札か山札から出す
    const attacker = await fromUuid(f.attackerUuid).catch(() => null);
    const category = f.category || "physical";
    const attackPower = category === "physical" ? (Number(f.weaponAttack) || 0) : 0;
    // FA(フルオート)の自動加算はしない——FA 値は用途のダメージボーナス式で
    // 手動参照する。ダメージダイアログに FA 選択・FA 値加算・弾数消費はない。

    // 載せる対象=攻撃カードの対象の行でチェックの付いた対象(0体なら対象なしの
    // カード)。**ダメージ修正は対象ごとに評価する**
    // (チャットカードが対象行を単位に表示する以上、計算も同じ単位で回す)。共有なのは判定・カード値・攻撃力・手動修正まで。
    const hitTargets = (f.targets ?? []).filter(t => targetIncludedOf(t, { opposed: true }));
    // 用途の親アイテム(@item.self の解決に使う。攻撃者所持のアイテム)
    const parentItem = f.sourceItemId ? attacker?.items.get(f.sourceItemId) : null;
    const result = { diff: f.diff, achievement: f.achievement, cardValue: f.cardValue ?? null, consumed: f.consumed ?? {} };

    // 対象行(カバー展開済み)を先に作り、その各行＝被弾者ごとにダメージ修正を評価する
    const damageTargets = buildDamageTargets(hitTargets);
    const { noTargetRows } = await evaluateDamageBonusesPerTarget(damageTargets, {
        f, attacker, parentItem, result, category, overrideRows: attackOverrideRows(attackMessage),
    });
    // ダイアログのプレビュー: 全対象で同じなら1つの数字・対象ごとに違うならその旨を添える
    const sums = damageTargets.map(t => (t.bonusRows ?? []).reduce((s, r) => s + (Number(r.value) || 0), 0));
    const previewSum = damageTargets.length
        ? sums[0]
        : noTargetRows.reduce((s, r) => s + (Number(r.value) || 0), 0);
    const previewVaries = sums.some(v => v !== sums[0]);

    const content = await foundry.applications.handlebars.renderTemplate(
        "systems/tokyo-nova-axleration/templates/dialog/damage-roll-dialog.hbs",
        {
            categoryLabel: CATEGORY_LABELS[category] ?? category,
            isPhysical: category === "physical",
            damageTypeOptions: (f.damageTypeOptions ?? []).length > 1 ? f.damageTypeOptions : [],
            attackLabel: formatAttackLabel(f.damageType, attackPower),
            attackSourceName: f.attackSourceName,
            targetName: hitTargets.map(t => `「${t.name}」`).join("・") || "（対象なし）",
            damageBonus: previewSum,
            damageBonusVaries: previewVaries,
            declarationLabel: f.stunDeclared && category !== "social" ? (category === "mental" ? "説得" : "スタン攻撃") : null,
        }
    );

    // 待ち受け開始: ダイアログを開いたまま、手札は HUD クリック(executeDamageCardFromHand)・
    // 山札はダイアログのボタンで出す(判定と同じ操作系)
    await cancelPending();
    const ctx = { kind: "roll", attackMessage, f, attacker, category, attackPower, damageBonusRows: noTargetRows, damageTargets, hitTargets, dialog: null, done: false };
    _pending = ctx;

    const chosen = await foundry.applications.api.DialogV2.wait({
        window: { title: `ダメージカードを出す: ${CATEGORY_LABELS[category] ?? category}` },
        classes: ["tokyo-nova", "tnx-dialog", "tnx-damage-dialog"],
        position: { width: 440 },
        content,
        actions: spinnerDialogActions,
        buttons: [
            { action: "deck", icon: "fas fa-clone", label: "山札から1枚めくる",
              callback: (_e, _b, dialog) => readRollForm(dialog.element) },
            { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
        ],
        render: (_event, dialog) => { ctx.dialog = dialog; },
        close: () => null,
    });
    if (_pending === ctx) _pending = null;
    if (ctx.done) return;   // HUD の手札クリックで確定済み
    if (!chosen) return;

    // 山札から出す(=確定トリガー)。失敗・宣言キャンセル時は何も消費せず中断
    const played = await playDamageCardFromDeck();
    if (!played) return;
    await finalizeDamageRoll(ctx, chosen, played);
}

/**
 * ダメージ修正を**対象ごとに**評価し、各対象行へ `bonusRows` として書き込む
 * (先頭の命中対象での近似はしない)。
 *
 * 対象ごとに変わりうるもの: 用途のダメージ修正行と自身の修正値(**対象条件**・`@target.*` の式)、
 * AE の `damage.vsStyle`/`vsWorks`/`vsWet`/`vsNotWet` と、条件 `target.*` を持つ行。対象に依らないもの(`damage.dealt`)は
 * 1 回だけ集計して全対象に同じ行として乗せる(表示側が共有行として畳む)。
 *
 * 対象が 0 体(RL 手動運用の対象なし攻撃)のときは、対象なしで評価した行を返す
 * (対象未解決では対象条件でゲートしない＝一貫した規約)。
 *
 * @param {Array<{uuid:string, bonusRows?:Array}>} damageTargets 被弾者の行(この配列を書き換える)
 * @param {{f:object, attacker:Actor|null, parentItem:Item|null, result:object, category:string}} ctx
 * @returns {Promise<{noTargetRows:Array<{name:string, value:number, note?:string}>}>}
 *   noTargetRows=対象なしのときの行(対象がいる場合は空配列)
 */
async function evaluateDamageBonusesPerTarget(damageTargets, { f, attacker, parentItem, result, category, cardSuits = null, overrideRows = [] }) {
    // 白兵/射撃の区別をペイロードから取得(damage.dealt.melee/ranged バフの照合に使う)
    const weaponKind = f.attackWeaponKind ?? null;
    const overrides = overrideBuffs(overrideRows, attacker);
    // 対象非依存の AE(与えるダメージ +値)は 1 回だけ集計する
    const evaluateFor = async (targetActor) => {
        // 修正の行の条件: 組み合わせた技能・攻撃に使った武器・ダメージを与えるこの対象
        const context = { ...attackRecordContext(f), overrides, target: targetStateFacts(targetActor, attacker),
            ...(cardSuits ? { damageCardSuits: cardSuits } : {}) };
        const dealtRows = gatherDamageDealtSources(collectActorEffectBuffs(attacker), category,
            createEffectBonusEvaluator(attacker, { result, target: targetActor, withReferences: true, context }), weaponKind, context);
        const self = await evaluateSelfBonus(f.damageBonusSelf, attacker, result, targetActor, parentItem,
            f.damageBonusSelfCondition ?? null, { withReferences: true, stackable: f.damageBonusSelfStackable === true, context });
        // 武器の欄の「条件」は、効果の条件と同じくこの攻撃・この対象の文脈で確かめる(self.* は武器の持ち主)
        const when = (text, row) => conditionTextMet(text, { bearer: attacker?.items?.get?.(row.origin?.itemId) ?? attacker }, context);
        const { sources } = await evaluateBonusRows(f.damageBonuses, attacker, result, null, targetActor, parentItem, { withReferences: true, when, context });
        const vsRows = targetActor ? collectDamageVsBonuses(attacker, targetActor, category, result, context) : [];
        // この攻撃だけ括弧内の値になる攻撃力(元力剣・アンダーテイカー)。対象によって変わるので、攻撃力ではなくここに差を足す
        const switched = (context.weaponIds ?? []).map(id => attacker?.items?.get?.(id)).filter(Boolean)
            .map(w => ({ name: `${w.name}（「攻」をカッコ内に変更）`, value: bracketAttackGain(w, context) })).filter(r => r.value);
        return [...switched, ...selectFormulaContributions([...(self ? [self] : []), ...sources, ...dealtRows, ...vsRows]).sources];
    };
    if (!damageTargets.length) return { noTargetRows: await evaluateFor(null) };
    for (const t of damageTargets) {
        const targetActor = await resolveTargetActor(t.uuid);
        t.bonusRows = await evaluateFor(targetActor);
    }
    return { noTargetRows: [] };
}

/**
 * ダメージ・ロールを確定する(カードが出た後):
 * ダメージ・チャットカードの投稿→攻撃カードの damageRolled 化。
 * @param {object} ctx  待ち受けコンテキスト(kind="roll")
 * @param {{manualMod:number}} form ロールダイアログの入力
 * @param {{name:string, suit:string, value:number}} played 出したダメージカード
 */
export async function finalizeDamageRoll(ctx, form, played) {
    const { attackMessage, f, attacker, category, attackPower, damageTargets, hitTargets } = ctx;
    let { damageBonusRows } = ctx;
    const overrideRows = attackOverrideRows(attackMessage);
    // 出したカードのスートで決まる修正(条件 card.suit.*。活法衣)があれば、カードを出した後に計算し直す
    if (played?.suit && collectActorEffectBuffs(attacker).some(e => (e.changes ?? []).some(c => String(c.key ?? "").includes("card.suit.")))) {
        const parentItem = f.sourceItemId ? attacker?.items.get(f.sourceItemId) : null;
        const result = { diff: f.diff, achievement: f.achievement, cardValue: f.cardValue ?? null, consumed: f.consumed ?? {} };
        ({ noTargetRows: damageBonusRows } = await evaluateDamageBonusesPerTarget(damageTargets, {
            f, attacker, parentItem, result, category, cardSuits: [played.suit], overrideRows }));
    }
    const selectedDamageType = (f.damageTypeOptions ?? []).includes(form.damageType) ? form.damageType : f.damageType;

    // 用途の適用効果: 一般(命中時)効果は攻撃カードの効果セクションが担う。
    // ダメージカードへは**ダメージ時効果(damageEffects 由来)だけ**を引き継ぎ、このカードの
    // 効果セクションで手動適用する(「1点でも」等の条件はコード化せず卓判断)。ダメージ時の
    // 代償効果(self)も同乗して引き継がれる。
    // 対象なし攻撃(RL 手動運用)は命中解決が無い=一般効果もこのカードで拾えるよう残す
    const attackEffects = attackMessage.getFlag(SYSTEM_ID, "usageEffects") ?? null;
    const entries = (attackEffects?.effects ?? []).filter(e => e?.data || e?.process);
    const carriedEntries = hitTargets.length ? splitEffectsByTiming(entries).damage : entries;
    let usageEffects = null;
    if (attackEffects && carriedEntries.length) {
        usageEffects = { ...attackEffects, effects: carriedEntries };
    }

    // ダメージの扱いを変える効果(一覧 B-12): 攻撃する人の効果を、この攻撃の文脈で読む。ダメージの代わりに与える BS は対象ごと
    const handlingEffects = attacker ? checkEffectBuffs(attacker, { overrides: overrideBuffs(overrideRows, attacker) }) : [];
    const recordContext = attackRecordContext(f);
    const rollTargets = damageTargets ?? buildDamageTargets(hitTargets);
    // 全対象に共通の扱いは、対象の条件(〈幻想の爪〉「アヤカシの対象には適用されない」)を全員で見る
    const rollContext = { ...recordContext, targets: attacker
        ? (await Promise.all(rollTargets.map(t => resolveTargetActor(t.uuid)))).filter(Boolean).map(a => targetStateFacts(a, attacker)) : [] };
    const handling = attacker ? damageRollHandling(handlingEffects, category, rollContext) : {};
    // ［ダメージ軽減技能］で軽減できないダメージからは、カバーの判定に組み合わせた［ダメージ軽減技能］(〈最後の砦〉)の分も引かない
    // (無効にされないものには印が無いので残る)
    if (handling.noReductionSkill || handling.noReduction) for (const t of rollTargets.filter(r => r.coveringFor && r.mods)) {
        t.mods = t.mods.filter(m => !m.reductionSkill);
        if (!t.mods.length) delete t.mods;
    }
    const tagMods = gatherDamageTagMods(handlingEffects, rollContext);
    const conditionChoices = gatherConditionChoices(handlingEffects, rollContext);
    if (attacker) {
        for (const t of rollTargets) {
            const targetActor = await resolveTargetActor(t.uuid);
            const spec = targetAsCondition(handlingEffects, { ...recordContext, attacker, target: targetStateFacts(targetActor, attacker) });
            // ダメージの代わりに、選んだアイテムの効果を与える(グラスBEE): アイテムの名前を入れる。持っていなければ与えない
            if (spec?.item) {
                const it = attacker.items.get(spec.item.id);
                if (!it) { ui.notifications.warn(`${spec.by}で選んだアイテムが見つかりません。ダメージをそのまま与えます。`); continue; }
                spec.item.name = it.name;
            }
            if (spec) t.asCondition = spec;
        }
    }

    await ChatMessage.create({
        content: await foundry.applications.handlebars.renderTemplate(
            "systems/tokyo-nova-axleration/templates/chat/damage-card.hbs",
            { categoryLabel: CATEGORY_LABELS[category] ?? category }
        ),
        speaker: attacker ? ChatMessage.getSpeaker({ actor: attacker }) : undefined,
        flags: {
            [SYSTEM_ID]: {
                ...(usageEffects ? { usageEffects } : {}),
                damageRoll: {
                    attackMessageId: attackMessage.id,
                    attackerUuid: f.attackerUuid,
                    // 《不可知》: このダメージで付与する状態は神業によってしか治療できない
                    ...(f.insensibleBy ? { insensibleBy: f.insensibleBy } : {}),
                    // 命中対象(複数対象一括): カード値・攻撃力・手動修正が共有で、
                    // **ダメージ修正・軽減・チャートは対象ごと**。各行は自分の
                    // bonusRows(対象ごとに評価したダメージ修正の内訳)を持つ。
                    // parryGuard は各対象のリアクション(パリー成立)で決まった受け値を引き継ぐ。
                    // カバー: 攻撃カードで付いた coveredBy を展開＝元対象(被弾なし)＋カバー行
                    // (カバーした側・受け値なし)。カバーした側が元々対象なら自分の行(受け値あり)も別に残る。
                    targets: rollTargets,
                    category,
                    damageType: selectedDamageType ?? "",
                    attackPower,
                    // 対象なし(RL 手動運用)のときの修正行。対象がいる場合は各対象の bonusRows が正
                    damageBonuses: damageBonusRows,
                    mods: [],   // 事後修正(カードの「このダメージを修正する技能・アイテムを使う」で積む)
                    attackSourceName: f.attackSourceName ?? "",
                    diff: f.diff ?? null,
                    achievement: f.achievement ?? null,
                    cardValue: f.cardValue ?? null,   // 命中判定のカード値(式の @card 用)
                    consumed: f.consumed ?? {},       // 用途の消費行で消費した点数(式の @consumed 用)
                    ...(overrideRows.length ? { overrideRows } : {}), // 修正の式の上書き(このカードから付ける効果の強度で読む)
                    attackSkillStyles: f.attackSkillStyles ?? [],   // 攻撃に使ったスタイル技能のスタイル(damage.fromStyleSkill)
                    // 修正の行の条件: 攻撃に組み合わせた技能・使った武器(受ける側の damage.taken の条件が読む)
                    attackSkillKeys: f.attackSkillKeys ?? [],
                    attackWeaponIds: f.attackWeaponIds ?? [],
                    attackWeaponLaser: f.attackWeaponLaser === true,
                    attackWeaponFlesh: f.attackWeaponFlesh === true,
                    attackWeaponHack: f.attackWeaponHack === true,
                    attackVehicle: f.attackVehicle === true,     // ヴィークルを武器にした攻撃(条件 weapon.melee)
                    attackTarget: f.attackTarget ?? "",   // 攻撃の用途の「対象」(条件 attack.single)
                    attackFullAuto: f.attackFullAuto === true,   // フルオート射撃の攻撃(条件 attack.fullAuto)
                    attackThrown: f.attackThrown === true,       // 武器を投射した攻撃(条件 attack.thrown)
                    // 攻撃に使った武器の効果による、相手のダメージチャートの項目の置き換え(damage.dealtReplaceEntry)
                    // 使用武器に準備したオプション(キルナイン)の効果も読む
                    chartEntryReplace: gatherChartEntryReplacements(weaponChartEntryEffects(((weapons) => [...weapons, ...attachedOptionItems(attacker, weapons)])(
                        (f.attackWeaponIds ?? []).map(id => attacker?.items?.get(id)).filter(Boolean))), "dealt"),
                    // 攻撃する側からの対象の防御力の修正。all=全体・vehicle=ヴィークルの防御力だけ
                    opposingDefence: { all: f.opposingMods?.defence ?? [], vehicle: f.opposingMods?.vehicleDefence ?? [] },
                    cards: [played],
                    manualMod: form.manualMod,
                    stun: (category === "physical" || category === "mental") && f.stunDeclared === true,
                    // 「ウェットの対象には効果がない」(用途): ウェットの対象行は
                    // ダメージ算出全体を 0 にする(対象ごと・内訳に「ウェット無効」)
                    noEffectVsWet: f.noEffectVsWet === true,
                    // 黒死の書(このチャートで適用)・着色弾(ダメージを変更)・ノベンバーレイン(［ダメージ軽減技能］を使えない)
                    ...(handling.applyAs ? { applyAs: handling.applyAs } : {}),
                    ...(handling.finalOverride ? { finalOverride: handling.finalOverride } : {}),
                    ...(handling.noReductionSkill ? { noReductionSkill: handling.noReductionSkill } : {}),
                    ...(handling.noReduction ? { noReduction: handling.noReduction } : {}),
                    // 与える状態の置き換え・追加(〈洗脳〉〈憑依〉)
                    ...(tagMods ? { tagMods } : {}),
                    // ダメージの代わりに状態を与えることを選べる(〈点穴〉・鳥物)
                    ...(conditionChoices.length ? { conditionChoices } : {}),
                    ...(handling.controlFail ? { controlFail: handling.controlFail } : {}),
                    applied: false,
                    appliedResult: null,
                },
            },
        },
    });

    // 解決後の消費: 攻撃はダメージが確定した今。外れた攻撃はダメージを出さないので消費しない。
    // ダメージを出し直しても二度は払わない(afterConsumed)
    const consumeAfter = f.afterConsume && !f.afterConsumed && attacker && (hitTargets.length || !(f.targets?.length));
    await applyAttackPatch(attackMessage, { damageRolled: true, ...(consumeAfter ? { afterConsumed: true } : {}) });
    if (consumeAfter) {
        const attackWeapons = (f.attackWeaponIds ?? []).map(id => attacker.items?.get(id)).filter(Boolean);
        await consumeAfterResolution(attacker, f.afterConsume,
            { diff: f.diff ?? null, achievement: f.achievement ?? null, cardValue: f.cardValue ?? null, consumed: f.consumed ?? {}, overrideRows },
            { attackWeapons });
    }
    // 攻撃の判定はダメージ算出までを含む。算出結果の保存後に初めて失効させる。攻撃者を持たない人が
    // 出したときは、攻撃カードの更新を受けた RL 側(registerNextCheckExpiryHooks)が失効させる
    if (attacker?.isOwner) await expireNextCheckEffects(attacker, f.nextCheckExpiry);
}

/**
 * RL 任意ダメージ(固定モード)の「ダメージを算出」。中間カード(ダメージ
 * 算出前・カバー可)の命中確定対象へ、指定した固定値のダメージカードを直接生成する(カードは出さない)。
 * カバーの印(coveredBy)は buildDamageTargets が展開する(元対象=被弾なし・カバーした側の行へ付け替え)。
 * 以降は既存のダメージカードフロー(軽減・チャート適用等)に合流する。RL=攻撃者なしのため GM が押す。
 * @param {ChatMessage} stagingMessage 中間カード(attackCheck・rlGrant.mode="fixed")
 */
async function openRlFixedDamage(stagingMessage) {
    const f = stagingMessage.getFlag(SYSTEM_ID, "attackCheck");
    if (!f) return;
    if (f.damageRolled) { ui.notifications.info("このダメージは算出済みです。"); return; }
    const attacker = await fromUuid(f.attackerUuid).catch(() => null);
    const category = f.category || "physical";
    const hitTargets = (f.targets ?? []).filter(t => targetIncludedOf(t, { opposed: true }));

    // 固定値のダメージカード。対象行はカバー展開(buildDamageTargets)で作り、RL 由来は rlGrant で持つ
    const damageRoll = buildRlDamageRollFlag({
        targets: [], category, value: f.rlGrant?.value, damageType: f.damageType, note: f.rlGrant?.note,
    });
    damageRoll.targets = buildDamageTargets(hitTargets);
    damageRoll.attackMessageId = stagingMessage.id;

    await ChatMessage.create({
        content: await foundry.applications.handlebars.renderTemplate(
            "systems/tokyo-nova-axleration/templates/chat/damage-card.hbs",
            { categoryLabel: CATEGORY_LABELS[category] ?? category }
        ),
        speaker: attacker ? ChatMessage.getSpeaker({ actor: attacker }) : undefined,
        flags: { [SYSTEM_ID]: { damageRoll } },
    });

    await applyAttackPatch(stagingMessage, { damageRolled: true });
}

// ─── ダメージカードのプレイ(手札=HUD クリック/山札・ジョーカー=ワイルドカード) ────

/** HUD でクリックされた手札カードをダメージカードとして出す。中断・失敗は null。 */
async function playHandCardForDamage(cardId) {
    const handId = getUserFlagData(game.user).handPileId;
    const hand = handId ? await fromUuid(handId).catch(() => null) : null;
    const card = hand?.cards.get(cardId);
    if (!card) {
        ui.notifications.warn("指定されたカードが手札に見つかりませんでした。");
        return null;
    }
    const value = await resolveDamageCardValue(card);
    if (value === null) return null;
    await TnxActionHandler.playCard(card.id);
    // 手札を使用した直後に上限まで自動補充(判定時と同じ挙動)
    await TnxActionHandler.autoReplenishHand();
    game.tnx.hud?.render(false);
    return { name: card.name, suit: card.suit ?? "", value };
}

/** 山札から1枚めくってダメージカードとして出す。中断・失敗は null。 */
async function playDamageCardFromDeck() {
    const card = await TnxActionHandler.flipFromDeck();
    if (!card) return null;
    const value = await resolveDamageCardValue(card);
    // ジョーカー宣言キャンセル時はカードだけめくれた状態になる(実卓と同じ=出し直し)
    if (value === null) {
        ui.notifications.warn("ジョーカーの数字が宣言されませんでした。もう一度カードを出してください。");
        return null;
    }
    return { name: card.name, suit: card.suit ?? "", value };
}

/**
 * ダメージカードの数字を解決する。ダメージカードは判定ではないため判定ルール
 * (山札の絵札=ファンブル・A の21固定)は適用されず、N◎VA 数字(絵札=10・A=11)のみ使う
 * (カードの数字は N◎VA 全体に通底する規約)。
 * ジョーカーはワイルドカード=数字を宣言(衰弱ドローと同じ前例)。
 */
async function resolveDamageCardValue(card) {
    if (card.suit === "joker" || card.value === 99) {
        const value = await promptWildcardValue();
        return Number.isFinite(value) && value > 0 ? value : null;
    }
    if (!Number.isInteger(card.value) || card.value < 1 || card.value > 13) {
        ui.notifications.warn("カードの数字が不正なため、ダメージを決定できません。");
        return null;
    }
    return getCardCheckValue({ numericValue: card.value });
}

/** ジョーカーのワイルドカード数字を宣言させる。キャンセルは null。 */
async function promptWildcardValue() {
    return foundry.applications.api.DialogV2.wait({
        window: { title: "ジョーカー（ワイルドカード）" },
        classes: ["tokyo-nova", "tnx-dialog"],
        content: `<p>ジョーカーをワイルドカードとして使います。数字を宣言してください。</p>
            <div class="form-group"><label>数字</label>
                <div class="number-input-spinner">
                    <button type="button" class="tnx-btn" data-action="decrement" aria-label="Decrease">-</button>
                    <input type="number" name="value" value="1" min="1">
                    <button type="button" class="tnx-btn" data-action="increment" aria-label="Increase">+</button>
                </div></div>`,
        actions: spinnerDialogActions,
        buttons: [
            { action: "ok", icon: "fas fa-check", label: "この数字で確定", default: true,
              callback: (_e, _b, dialog) => Math.max(1, Number(dialog.element.querySelector('[name="value"]')?.value) || 1) },
            { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
        ],
        close: () => null,
    });
}

// ─── ダメージ・チャットカードのライブ描画(renderChatMessageHTML・tnx.mjs から登録) ──

/** 台帳(カード行+攻撃力+FA+修正→攻撃側合計)と状態領域(ボタン/適用結果)をフラグから描画する。 */
export function renderDamageCard(message, html) {
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f) return;
    const ledger = html.querySelector(".tnx-damage-ledger");
    const area = html.querySelector(".tnx-damage-status");
    if (!ledger || !area) return;
    ledger.replaceChildren();
    area.replaceChildren();

    const esc = foundry.utils.escapeHTML;
    // 段は共通部品で組む(chat-card.mjs＝テンプレートの部品と同じ形・規格)。
    // ここは呼び出しを短く保つための薄い包みで、マークアップは持たない。
    // 変種クラス(--total 等)だけを渡すため、基底クラスは語単位で落とす
    const without = (cls, base) => String(cls).split(/\s+/).filter(c => c && c !== base).join(" ");
    const row = (parent, label, val, rowCls = "", valCls = "") =>
        parent.appendChild(cardField(label, val, {
            modifier:      without(rowCls, "tnx-card__field"),
            valueModifier: without(valCls, "tnx-card__field-value"),
        }));
    const line = (parent, cls, inner) => {
        if (String(cls).split(/\s+/).includes("tnx-card__result")) {
            return parent.appendChild(cardResult(inner, { modifier: without(cls, "tnx-card__result") }));
        }
        const div = document.createElement("div");
        div.className = cls;
        div.innerHTML = keepTogether(inner);
        return parent.appendChild(div);
    };

    // ── 台帳 ──
    // 対象(複数対象一括): 被弾者を列挙。カバーされた元対象は buildDamageTargets で載っていない
    // (カバーした側の行だけ)ので、ここは実際の被弾者だけ＝「対象N体」も正しく数える。
    const dmgTargets = f.targets ?? [];
    // 防がれた対象行は消える(防御タイプ「適用前に防ぐ」): 台帳の対象・状態領域の行・適用の
    // 対象のすべてから外す(データには protectedBy として残る=再描画で復活しない)
    const liveIdx = unprotectedTargetIndices(f);
    const liveTargets = liveIdx.map(i => dmgTargets[i]);
    if (liveTargets.length) row(ledger, liveTargets.length > 1 ? `対象（${liveTargets.length}体）` : "対象",
        liveTargets.map(t => `「${esc(t.name)}」`).join("・"));
    // 神業版のダメージカード(即死/社会戦): 台帳は神業と結果だけ・軽減を一切通さない
    if (f.miracle) {
        renderMiracleDamageCard(message, html, f, { ledger, area, row, line, esc, dmgTargets, liveIdx });
        return;
    }
    // ダメージ修正は対象ごとに評価される。**全対象で同じ行は共有台帳に1回**・
    // 対象で異なる行だけ各対象の内訳へ回す(単体対象・対象非依存の式では全体で1行に見える)。
    // 旧カード(bonusRows なし)は共有行にフォールバックする
    const { shared: sharedBonusRows, extras: perTargetBonusRows } = bonusRowsSplit(f);
    const { attackerTotal } = damageRollTotals(f, { bonusRows: sharedBonusRows });
    const cards = f.cards ?? [];
    cards.forEach((c, i) => {
        const suitMark = SUIT_SYMBOL[c.suit] ? `<span class="cr-suit suit-${c.suit}">${SUIT_SYMBOL[c.suit]}</span> ` : "";
        row(ledger, `ダメージカード${cards.length > 1 ? ` ${i + 1}` : ""}（${suitMark}${esc(c.name)}${c.swappedBy ? `・〈${esc(c.swappedBy)}〉で入れ替え` : ""}）`,
            i === 0 ? String(c.value) : `＋${c.value}`);
    });
    // RL 任意付与: 判定を経由しないため攻撃力の段を持たない。自由記述を行のラベルに使う
    const rlRow = rlGrantLedgerRow(f);
    if (rlRow) {
        row(ledger, esc(rlRow.label), String(rlRow.value));
        // 種別はどの防御力で軽減されるか(X なら対応防御力が無く軽減なし)の根拠になるため台帳に出す
        const typeLabel = rlGrantTypeLabel(f);
        if (typeLabel) row(ledger, "ダメージ種別", esc(typeLabel));
    }
    if (!rlRow && f.category === "physical") {
        // 攻撃力はアウトフィットの表記(種別+符号つき数値・例 I+4)を踏襲。
        // FA 値は用途のダメージ修正(下の damageBonuses)として現れる
        row(ledger, `攻撃力（${esc(f.attackSourceName || "生身")}）`, formatAttackLabel(f.damageType, f.attackPower));
    }
    for (const b of sharedBonusRows) {
        // 対象条件で無効化された行は「（名前・理由）」で 0 の根拠を示す(黙って落とさない)
        row(ledger, `ダメージ修正（${esc(b.name || "用途")}${b.note ? `・${esc(b.note)}` : ""}）`,
            signedDisplay("＋", b.value), "tnx-card__field tnx-card__field--wrap");
    }
    if (f.manualMod) row(ledger, "修正（手動）", signedDisplay("＋", f.manualMod));
    // 物理攻撃＝スタン・精神攻撃＝説得(別メカニクス。系統ごとに専用表記)。
    // 10上限は恒久軽減(防御力・受け値=対象ごと)の後＝算出の一番最後の
    // ため、共有台帳には出さず各対象行の内訳に表示する
    const stunLabel = f.category === "mental" ? "説得" : "スタン";
    // 事後修正(カードの「このダメージを修正する技能・アイテムを使う」で積んだ行=算出後〜適用前・対象ごとの
    // 10上限の後に乗る)。上書きは「→N」表記
    for (const m of (f.mods ?? [])) {
        row(ledger, `事後修正（${esc(m.label || "用途")}）`,
            m.overrideTo !== undefined ? `→${m.overrideTo}` : signedDisplay("＋", m.value),
            "tnx-card__field tnx-card__field--wrap");
    }
    row(ledger, `攻撃側合計${f.stun ? `（${stunLabel}宣言）` : ""}`, String(attackerTotal), "tnx-card__field tnx-card__field--total", "tnx-card__field-value--total");
    // ダメージの扱いを変える効果(一覧 B-12)は、何が起きるかを台帳の下に書く
    for (const note of damageHandlingNotes(f)) line(ledger, "tnx-damage-sub", esc(note));

    // ── 状態領域 ──
    // 適用後(複数対象一括): 対象ごとに軽減・最終ダメージ・適用先を表示する
    if (f.applied && f.appliedResult) {
        // 別のダメージとして適用した場合は差し替え先の系統を明示(元系統で軽減→この系統のチャートへ)
        if (f.appliedResult.applyCategory) {
            line(area, "tnx-damage-altnote",
                `<i class="fas fa-shuffle"></i> 「${esc(CATEGORY_LABELS[f.appliedResult.applyCategory] ?? f.appliedResult.applyCategory)}」ダメージとして適用`);
        }
        for (const tr of (f.appliedResult.targets ?? [])) {
            // 対象ごとに見出し(名前)は1回だけ＝軽減の内訳は名前を繰り返さない小注記に畳む(はみ出し回避)。
            // 内訳は適用順(恒久軽減→10上限→事後修正→手動→報酬点)に並べる
            const nameLabel = targetNameLabel(tr, esc);
            row(area, nameLabel, String(tr.final), "tnx-card__field tnx-card__field--total", "tnx-card__field-value--total");
            const parts = [];
            // 新形式=算出時軽減の内訳(防御力・受け値・受けるダメージ軽減 AE を符号つきで格納)。
            // 旧カード(内訳なし/旧形式)は合計のみの旧表示にフォールバック
            // その対象だけに効いたダメージ修正(対象ごと評価)を軽減の前に出す
            if ((tr.ownBonusRows ?? []).length) line(area, "tnx-damage-sub", esc(formatOwnBonusRows(tr.ownBonusRows)));
            // ウェット無効は mitigationParts が「ウェット無効」を運ぶ(二重表示しない)
            if (tr.mitigationParts) parts.push(tr.mitigationParts);
            else if (tr.autoMitigation) parts.push(`防御力・受け値 −${tr.autoMitigation}`);
            if (tr.stunCapped) parts.push(`${stunLabel}（10上限）`);
            if (tr.defenderMod) parts.push(`ダメージ修正 ${signedDisplay("＋", tr.defenderMod)}`);
            if (tr.bounty) parts.push(`報酬点 −${tr.bounty}`);
            if (tr.manual) parts.push(manualMitigationNote(tr.manual));
            if (parts.length) line(area, "tnx-damage-sub", esc(parts.join("・")));
            line(area, `tnx-card__result ${tr.final > 0 ? "tnx-card__result--damage" : "tnx-card__result--nodamage"}`,
                `<i class="fas ${tr.final > 0 ? "fa-burst" : "fa-shield-halved"}"></i> ${esc(tr.applyText ?? "")}`);
        }
        return;
    }

    // 対象ごとの最終ダメージ: 防御力・受け値は「ダメージ算出」で適用済み＝各行に
    // 軽減後の最終ダメージを表示する。攻撃側合計はレジャーに残す(攻撃側の事後増強のため)。社会の報酬点軽減と
    // 手動の状況軽減だけ適用時のダイアログで入れる。
    const liveSet = new Set(liveIdx);
    for (let i = 0; i < dmgTargets.length; i++) {
        const t = dmgTargets[i];
        // 防いだ対象(防御タイプ「適用前に防ぐ」)は行を消さず「防いだ」と明示する——行ごと
        // 消えると防げたのか分からない
        if (!liveSet.has(i)) {
            // 対象ごとの行と同じ形(名前＝ラベル・結果＝値)。対象名は行のラベルに出るので繰り返さない。
            // 値は**その対象に起きたこと**なので受動で書く(神業を主語にすると神業自身が行為者になる)
            row(area, esc(t.name), `<i class="fas fa-shield-halved"></i> 《${esc(t.protectedBy?.name ?? "神業")}》${nowrap("で防がれた")}`,
                "tnx-card__field tnx-card__field--wrap tnx-card__field--prevented");
            continue;
        }
        // 対象ごとに見出し(名前)＝最終ダメージを1行・軽減の内訳は名前を繰り返さない小注記に畳む(はみ出し回避)。
        // 内訳は適用順(防御力・受け値→10上限→事後修正→報酬点)に並べる
        const p = targetPlannedPreview(f, t);
        // 所有者ごとに適用するため、全対象が済むまでは適用済みの対象と未適用の対象が並ぶ
        const doneRow = f.applicationRows?.[i]?.status === "done" ? f.applicationRows[i] : null;
        const nameLabel = targetNameLabel(t, esc);
        row(area, nameLabel, String(p.final), "tnx-card__field tnx-card__field--total", "tnx-card__field-value--total");
        // 防御(適用前に防ぐ)の発動点: 対象行の名前クリック。クリック待ちモード外は無視
        // (装飾クラスは攻撃側合計クリックと同じ)
        const nameEl = area.lastElementChild?.querySelector(".tnx-card__field-label");
        if (nameEl && !nameEl.classList.contains("tnx-click-target")) {
            nameEl.classList.add("tnx-click-target");
            nameEl.addEventListener("click", () => handleDamageProtectClick(message, i));
        }
        // 社会ダメージの報酬点による軽減: 適用前まで最終ダメージの数字を
        // クリックして報酬点で軽減できる。リアクションの成立では出し分けない
        const tDoc = resolveSync(t.uuid);
        const tActor = tDoc?.actor ?? tDoc;
        if (f.category === "social" && !doneRow) {
            const num = area.lastElementChild?.querySelector(".tnx-card__field-value--total");
            if (num) {
                num.classList.add("tnx-click-target");
                num.title = "クリックで報酬点による軽減";
                num.addEventListener("click", () => promptBountyMitigation(message, i)
                    .catch(error => ui.notifications.warn(error?.message ?? String(error))));
            }
        }
        // その対象だけに効いた(効かなかった)ダメージ修正を、軽減の内訳とは別行で先に出す
        // (算出の順序＝修正→恒久軽減→10上限→事後修正→報酬点。)
        const own = perTargetBonusRows[i] ?? [];
        if (!p.wetNullified && own.length) line(area, "tnx-damage-sub", esc(formatOwnBonusRows(own)));
        const parts = [];
        if (p.wetNullified) parts.push("ウェット無効");
        if (p.defence) parts.push(`防御力 −${p.defence}`);
        if (p.parry) parts.push(`受け値 −${p.parry}`);
        if (p.reduction) parts.push(`ダメージ軽減 −${p.reduction}`);
        // 受けるダメージ軽減 AE(恒久軽減・効果名で帰属)。負=軽減・正=増加を符号つきで示す
        for (const tr of (p.takenRows ?? [])) {
            if (tr.value) parts.push(`${tr.name} ${signedDisplay("＋", tr.value)}`);
        }
        if (p.capped) parts.push(`${stunLabel}（10上限）`);
        if (p.otherModsSum) parts.push(`修正 ${signedDisplay("＋", p.otherModsSum)}`);
        if (p.bountySum) parts.push(`報酬点 −${Math.abs(p.bountySum)}`);
        if (t.asCondition) parts.push(`ダメージの代わりに${asConditionText(t.asCondition, p.final)}（${t.asCondition.by}）`);
        // 支払い済みでカードに未記帳の軽減(RL 不在中に払った分など)。数字の再押下で記帳だけを行う
        const unposted = findUnpostedMitigation(message.id, i, t.mods, tActor ? [tActor] : []);
        if (unposted) parts.push(`報酬点 −${unposted.receipt.amount} 未記帳`);
        if (parts.length) line(area, "tnx-damage-sub", esc(parts.join("・")));
        // 適用済みの対象は、適用済みカードと同じ結果行を出す
        if (doneRow) {
            const final = Number(doneRow.result?.final) || 0;
            line(area, `tnx-card__result ${final > 0 ? "tnx-card__result--damage" : "tnx-card__result--nodamage"}`,
                `<i class="fas ${final > 0 ? "fa-burst" : "fa-shield-halved"}"></i> ${esc(doneRow.result?.applyText ?? "")}`);
        }
    }

    // 「このダメージを修正する技能・アイテムを使う」: 誰でも押せる。押した人が操作しているキャラクターの技能でダメージを修正する
    if (!f.miracle) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tnx-chat-btn tnx-damage-skill-btn";
        btn.innerHTML = '<i class="fas fa-hand-sparkles"></i> このダメージを修正する技能・アイテムを使う';
        btn.addEventListener("click", () => import("./damage-skill-use.mjs").then(m => m.openDamageSkillUse(message))
            .catch(error => ui.notifications.warn(error?.message ?? String(error))));
        area.appendChild(btn);
    }
    // 全対象が防がれても、対象が無くても、追加と適用は出す
    // RL 任意付与はカードを出さない(値の直接指定)ため、カードの追加は出さない。誰でも押せる
    if (!rlRow) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tnx-chat-btn";
        btn.innerHTML = '<i class="fas fa-clone"></i> カードを追加で出す';
        btn.addEventListener("click", () => addDamageCard(message));
        area.appendChild(btn);
    }
    // ダメージ適用は1ボタン(複数対象一括): 各自が算出後〜適用前の増強/軽減を切り終えたら押す。
    // 誰でも押せる。押した人が持たない対象は RL が適用する。防がれていない対象をすべて適用し終えたら出さない。
    // 対象の無いカードは、押した時点で押した人がターゲットしているキャラクターへ適用する
    const allApplied = liveIdx.length > 0 && liveIdx.every(i => f.applicationRows?.[i]?.status === "done");
    if (!allApplied) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tnx-chat-btn";
        btn.innerHTML = '<i class="fas fa-burst"></i> ダメージ適用';
        btn.addEventListener("click", () => applyDamageFromCard(message));
        area.appendChild(btn);
        // 別のダメージとして適用: 展開式で他系統のチャートへ適用する導線。
        // 軽減は元系統のまま行い、軽減後の値を選んだ系統のチャートへ流す(常に選べる=RL裁量)。
        const details = document.createElement("details");
        details.className = "tnx-damage-altapply";
        const summary = document.createElement("summary");
        summary.innerHTML = '<i class="fas fa-shuffle"></i> 別のダメージとして適用';
        details.appendChild(summary);
        for (const cat of ["physical", "mental", "social"]) {
            if (cat === f.category) continue;
            const alt = document.createElement("button");
            alt.type = "button";
            alt.className = "tnx-chat-btn";
            alt.innerHTML = `<i class="fas fa-burst"></i> 「${CATEGORY_LABELS[cat]}」ダメージとして適用`;
            alt.addEventListener("click", () => applyDamageFromCard(message, cat));
            details.appendChild(alt);
        }
        area.appendChild(details);
    }
}

/**
 * 神業版のダメージカードの描画(即死《神の御言葉》《死の舞踏》《とどめの一撃》・社会戦《暴露》《制裁》)。
 * 既存のダメージカードの器に神業の印(f.miracle)と結果(f.miracleResult)を載せたもの。台帳は「神業」と
 * 「結果」だけで、カード・攻撃力・修正・軽減の段は無い(効果文「神業以外の効果で防がれることも治癒される
 * こともない」＝軽減を通さない)。対象行(防ぐのクリック)・適用ボタン(対象の操作者/RL)は通常のカードと同じ。
 * 見出しは打ち消しの発動点(打ち消されたカードは全対象が防がれた扱い=行が消える)。
 */
function renderMiracleDamageCard(message, html, f, { ledger, area, row, line, esc, dmgTargets, liveIdx }) {
    // 終端の呼び名は対象の型で変わる(トループ=壊滅)。台帳は対象全体・対象行はその行の型で決める
    const typeOf = (t) => resolveSync(t?.uuid)?.type ?? null;
    const label = miracleResultLabel(f.miracleResult, f.category, dmgTargets.map(typeOf));
    const negated = !!f.negatedBy;
    // 全対象が防がれた＝この神業の結果は起きなかった(一部だけ防がれた場合は残りに起きる)
    const allPrevented = dmgTargets.length > 0 && liveIdx.length === 0;
    const voided = negated || allPrevented;

    row(ledger, "神業", esc(f.miracle?.name ?? "神業"));
    // 他の神業として使った分は神業カードと同じ「効果」の行(名前に括弧で足すと狭い幅で語の途中で折れる)
    if (f.miracle?.asOther?.name) row(ledger, "効果", `《${esc(f.miracle.asOther.name)}》`);
    // 神業書き換え技能で書き換えた分も神業カードと同じ行
    if (f.miracle?.rewrite?.name) row(ledger, "書き換え", esc(formatSkillName(f.miracle.rewrite.name)));
    // めくったカードは1枚1行(ダメージカードの行と同じ形・狭い幅で語の途中で折れない)
    (f.miracleResult?.drawn ?? []).forEach((d, i) => row(ledger, `カード ${i + 1}`, esc(d)));
    // 結果は**通常の行**(値は「完全死亡」等の状態名で、巨大表示は数値のための器)。
    // 防がれた/打ち消されたときは取り消し線で「起きなかった」ことを示す——結果だけ先に出ると
    // 防げなかったように読める
    row(ledger, "結果", esc(label), `tnx-card__field${voided ? " tnx-card__field--voided" : ""}`);

    // 打ち消しの発動点: 見出しクリック(モード外は無視)
    const head = html.querySelector(".tnx-card__head");
    if (head && !head.classList.contains("tnx-click-target")) {
        head.classList.add("tnx-click-target");
        head.addEventListener("click", async () => {
            if (!TnxCheckFlow.peekAchievementAction("negate")) return;
            await handleNegateMiracleDamageClick(message);
        });
    }

    // 打ち消し: カードごと無かったことになる(対象ごとの行は出さない)
    if (negated) {
        line(area, "tnx-card__result tnx-card__result--nodamage",
            `<i class="fas fa-ban"></i> 《${esc(f.negatedBy.name ?? "神業")}》${nowrap("で打ち消された")}`);
        return;
    }

    if (f.applied && f.appliedResult) {
        for (const tr of (f.appliedResult.targets ?? [])) {
            row(area, esc(tr.name), esc(tr.resultLabel ?? label), "tnx-card__field tnx-card__field--wrap");
            line(area, `tnx-card__result ${tr.applied === false ? "tnx-card__result--nodamage" : "tnx-card__result--damage"}`,
                `<i class="fas ${tr.applied === false ? "fa-shield-halved" : "fa-burst"}"></i> ${esc(tr.applyText ?? "")}`);
        }
        return;
    }

    // 対象ごとの行。**防がれた対象も残す**——行ごと消えると「防げなかった」ように読める
    const live = new Set(liveIdx);
    for (let i = 0; i < dmgTargets.length; i++) {
        const t = dmgTargets[i];
        if (!live.has(i)) {
            // 生きている対象の行と同じ形(名前＝ラベル・結果＝値)。防いだ神業だけを値に出す——
            // 何を防いだかは台帳の「結果」にあり、対象名は行のラベルにある。
            // 値は**その対象に起きたこと**なので受動で書く(神業を主語にすると神業自身が行為者になる)
            row(area, esc(t.name), `<i class="fas fa-shield-halved"></i> 《${esc(t.protectedBy?.name ?? "神業")}》${nowrap("で防がれた")}`,
                "tnx-card__field tnx-card__field--wrap tnx-card__field--prevented");
            continue;
        }
        row(area, esc(t.name), esc(miracleResultLabel(f.miracleResult, f.category, [typeOf(t)])),
            "tnx-card__field tnx-card__field--wrap");
        const nameEl = area.lastElementChild?.querySelector(".tnx-card__field-label");
        if (nameEl && !nameEl.classList.contains("tnx-click-target")) {
            nameEl.classList.add("tnx-click-target");
            nameEl.addEventListener("click", () => handleDamageProtectClick(message, i));
        }
        // 適用済みの対象は、適用済みカードと同じ結果行を出す(所有者ごとの適用)
        const done = f.applicationRows?.[i]?.status === "done" ? f.applicationRows[i].result : null;
        if (done) line(area, `tnx-card__result ${done.applied === false ? "tnx-card__result--nodamage" : "tnx-card__result--damage"}`,
            `<i class="fas ${done.applied === false ? "fa-shield-halved" : "fa-burst"}"></i> ${esc(done.applyText ?? "")}`);
    }
    // 全対象が防がれても、対象が無くても出す。防がれていない対象をすべて適用し終えたら出さない
    if (liveIdx.length > 0 && liveIdx.every(i => f.applicationRows?.[i]?.status === "done")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tnx-chat-btn";
    btn.innerHTML = '<i class="fas fa-burst"></i> 適用';
    btn.addEventListener("click", () => applyDamageFromCard(message));
    area.appendChild(btn);
}

/**
 * 神業版のダメージカードの適用。軽減ダイアログを挟まず、対象の型ごとの結果をそのまま与える:
 * キャスト/ゲスト=終端状態を直接付与／チャートの値をそのまま適用(派生ダメージは既存どおり)、
 * トループ=壊滅(人数 0)／人数から値を引く、エキストラ=適用なし(宣言死)。付与した状態には神業由来の印
 * (fromMiracle)を刻み、カスケード(戦闘不能・BS)にも伝わる=神業でしか治せない。
 * @param {ChatMessage} message
 */
export async function applyMiracleDamage(message) {
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f?.miracle || f.applied) return;
    const idx = unprotectedTargetIndices(f);
    const rows = [];
    for (const i of idx) {
        const t = f.targets[i];
        // トークン uuid(未リンクのトループ等)はそのトークンのアクターへ解決する(通常の適用と同じ)
        const actor = await resolveTargetActor(t.uuid);
        if (actor) rows.push({ actor, name: t.name, srcIndex: i });
        else if (f.applicationRows?.[i]?.status !== "done") await closeMissingTarget(message, i); // RL のみ閉じる
    }
    if (!rows.length) { if (!game.user.isGM) ui.notifications.warn("対象が見つかりません。"); return; }
    for (const { actor, name, srcIndex } of rows) {
        if (f.applicationRows?.[srcIndex]?.status === "done") continue;
        await applyDamageRowFor(message, srcIndex, damageRevision(f, srcIndex), { name }, actor);
    }
}

/** 神業版のダメージカードの1対象行の効果。カードに記録する結果を返す。 */
async function applyMiracleRowEffect(message, f, srcIndex, actor, { name }) {
    const label = miracleResultLabel(f.miracleResult, f.category, [actor.type]);
    const out = miracleTargetOutcome(f.miracleResult, actor.type, f.category);
    let text = "";
    let ok = true;
    if (out.op === "none") {
        // 起きなかった理由を残す(消さずに理由を書く)。エキストラ=ダメージの概念が無い(宣言死)／
        // キャスト・ゲスト=系統「トループの壊滅」は効果文が直接ダメージを禁じている
        text = out.reason === "notTroop"
            ? "キャスト・ゲストには効果がない（トループ級のみ）"
            : "エキストラ: 適用なし（宣言死）";
        ok = false;
    } else if (out.op === "terminal") {
        const application = `${message.id}:${srcIndex}`;
        const list = miracleTerminalEffects(out.kind, { application, tagMods: f.tagMods });
        const kind = list[0].statuses[0];
        const tag = list.map(d => conditionDisplayName(d.statuses[0], { quote: true })).join("");
        // 同じ対象行の再適用(記帳だけ失敗した後の再押下)は、付与済みの効果を見て「付与」と記録する
        if (actor.effects?.find?.(e => e.flags?.[SYSTEM_ID]?.damageApplication === application)) text = `${tag}を付与`;
        else if (actor.statuses?.has?.(kind)) { text = `既に${tag}`; ok = false; }
        else {
            const [effect] = (await observeOperation(() => actor.createEmbeddedDocuments("ActiveEffect", list), "神業の状態付与を確認できません。")) ?? [];
            requireOperationEvidence(effect?.id && effect.flags?.[SYSTEM_ID]?.conditionKind === kind,
                "神業の状態付与を確認できません。");
            text = `${tag}を付与`;
        }
    } else if (out.op === "chart") {
        const stage = Math.min(out.value, 21);
        if (!actor.getFlag(SYSTEM_ID, "resourceReceipts")?.[`draw_${message.id}_${srcIndex}`]) await applyDamageChartResult(actor, f.category, out.value, {
            extraFlags: { fromMiracle: true, damageApplication: `${message.id}:${srcIndex}`, ...(f.tagMods ? { tagMods: f.tagMods } : {}) },
        });
        const kind = getDamageChartKind(f.category, stage);
        const wound = kind ? conditionDisplayName(kind, { quote: true }) : "";
        text = `${CATEGORY_LABELS[f.category] ?? f.category}ダメージチャート${wound}を適用（軽減なし）`;
        const derived = kind ? CONDITION_KINDS[kind]?.derivedDamage : null;
        if (derived) text += await applyDerivedDamage(actor, derived, `${message.id}:${srcIndex}`);
    } else if (out.op === "annihilate") {
        const { cur } = await applyHeads(actor, Number.MAX_SAFE_INTEGER, `${message.id}:${srcIndex}`);
        text = `壊滅（${actor.system.troopMode === "enigma" ? "エニグマポイント" : "人数"} ${cur} → 0）`;
    } else if (out.op === "heads") {
        const { cur, next } = await applyHeads(actor, out.value, `${message.id}:${srcIndex}`);
        text = `${actor.system.troopMode === "enigma" ? "エニグマポイント" : "人数"} ${cur} → ${next}（−${cur - next}）`;
    }
    return { name, resultLabel: label, applyText: text, applied: ok };
}

/**
 * ダメージ・チャットカードの対象行クリック(防御「適用前に防ぐ」のクリック待ち中)の処理。
 * 防御タイプの神業のアイテムロールで TnxCheckFlow のクリック待ち(kind=protect)に入り、ここで
 * 計画(defencePreventPlan=範囲×系統×クリック行)を立てて対象行に protectedBy を刻む。刻まれた行は
 * 描画・適用から消える。拒否(適用済み/系統外/防ぎ済み)はモードを維持したまま警告する(別のカードを
 * 選び直せる)。消費(用途の consumeTargets・待ち受け開始時に確定したプラン)は発動の確定時。
 * @param {ChatMessage} message ダメージ・チャットカードのメッセージ
 * @param {number} srcIndex クリックした対象行(f.targets の添字)
 */
export async function handleDamageProtectClick(message, srcIndex) {
    const state = TnxCheckFlow.peekAchievementAction("protect");
    if (!state) return; // モード外のクリックは無視(通常表示)
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f) return;
    const actor = game.actors.get(state.actorId);
    const skill = actor?.items.get(state.skillItemId);
    if (!skill) { TnxCheckFlow.cancelAchievementAction(); return; }
    // 用途は待ち受け開始時に確定したもの(効果の参照=参照先の用途)。無ければ神業自身から引く
    const usage = state.usage ?? findUsageById(skill, state.usageId);
    const plan = defencePreventPlan(f, usage ?? {}, {
        rowIndex: srcIndex, by: { ...miracleOriginOf(skill, state.asOther), actorId: actor.id },
    });
    if (!plan.ok) {
        const msg = {
            applied:          "適用済みのダメージは防げません（受けてしまった後から防ぐことはできません）。",
            category:         `「${skill.name}」は${CATEGORY_LABELS[f.category] ?? ""}ダメージを防げません。`,
            noTargets:        "このダメージカードには対象がありません。",
            alreadyProtected: "この対象は既に防がれています。",
        }[plan.reason] ?? "防げません。";
        ui.notifications.warn(msg);
        return;
    }
    if (state.consumeUses?.length) await applyConsumptionPlan(state.consumeUses);
    TnxCheckFlow.cancelAchievementAction();
    // 発動した神業を卓に提示する(神業カード=使用ログの記帳点)。他の神業として使った分は参照先を添える
    // 防御そのものを後で打ち消せるよう、当時の対象行を控える
    await postMiracleCard(skill, { asOther: state.asOther, undo: [{ messageId: message.id, patch: {
        [`flags.${SYSTEM_ID}.damageRoll.targets`]: foundry.utils.deepClone(f.targets ?? []),
    } }] });
    const targets = foundry.utils.deepClone(f.targets ?? []);
    for (const i of plan.indices) targets[i] = { ...targets[i], protectedBy: plan.by };
    await applyDamagePatch(message, { targets });
}

/**
 * 社会ダメージの報酬点による軽減。
 * - 起動条件: その対象の**リアクション判定が成立**していること(一般定義=ファンブル/スート不一致で
 *   なければ成立・勝敗不問・Check_Rules「判定の成立」)。「リアクションしない」(制御値受け)は不可。
 * - タイミング: ダメージ軽減技能(事後修正)と同じ**算出後〜適用前**。導線は
 *   ダメージカードの**その対象行の数字クリック**(誰でも)。適用ダイアログに報酬点欄はない。
 * - 消費: 所持報酬点(bountyBase+bounty)を上限に、宣言時に **system.bounty から実減算**する。
 *   報酬点使用不可(口座凍結/信用失墜)は消費時点でゲート(判定の報酬点と同じ規約)。
 * - 着地: その対象の t.mods(per-target 事後修正)へ「報酬点による軽減 −N」行(bounty マーカー=
 *   内訳で「報酬点 −N」に分離表示)。支払うのは押した人が操作しているキャラクター。
 *   支払いはその持ち主が Actor へ直接(RL 不要)、カードへの記帳は作者か RL
 *   (作者でなければ RL へ依頼)。記帳できなかった支払いは未記帳として残し、再押下で記帳だけ行う。
 * @param {ChatMessage} message ダメージ・チャットカード
 * @param {number} targetIndex f.targets のインデックス
 */
async function promptBountyMitigation(message, targetIndex) {
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f) return;
    if (f.applied) { ui.notifications.warn("適用済みのダメージは軽減できません。"); return; }
    if ((f.category || "physical") !== "social") return;
    if (f.noReduction) { await TnxCheckFlow.noticeBlocked(`「${f.noReduction.by}」のダメージは軽減、減少できません。`); return; }
    const t = (f.targets ?? [])[targetIndex];
    if (!t) return;
    if (!await resolveTargetActor(t.uuid)) return;
    // 誰でも押せる。報酬点は押した人が操作しているキャラクターから払う
    const actor = resolveUserIdentityActor();
    if (!actor) return;
    // 報酬点使用不可(口座凍結/信用失墜)は消費時点の状態でゲート(無視ゲート済みの行は数えない)
    const available = availableBounty(actor);
    const mitigation = { messageId: message.id, index: targetIndex, targetUuid: t.uuid };
    // 支払い済みでカード未記帳の軽減があれば、新たに払わず記帳だけを行う(RL 不在中に払った分など)
    const pending = unpostedMitigation(actor, message.id, targetIndex);
    if (pending) {
        await postMitigation(actor, pending[0], mitigation);
        return;
    }
    if (available <= 0) {
        ui.notifications.warn(`「${actor.name}」に使用できる報酬点がありません。`);
        return;
    }
    // allowOverride なしの prompt は数値をそのまま返す(キャンセル=null)
    const input = await AmountInputDialog.prompt({
        title: `報酬点による軽減: ${actor.name}`,
        label: `使用する報酬点（0〜${available}・1点 = 軽減 1）`,
        initialValue: 0, min: 0, max: available, okLabel: "軽減",
    });
    if (input === null) return;
    await spendBounty(actor, Number(input), { mitigation });
}

/**
 * GMメニュー「ダメージを修正(手動)」: 手入力の修正値を mods 行(手動修正)
 * として合算する(ダメージを修正する技能と同じ着地・消費なし)。達成値の手動修正と同じく
 * 卓の最終裁定ツールのため適用済みでも制限しない(適用済みの実ダメージは
 * 巻き戻さない=台帳の記録訂正。技能による修正は適用前まで)。
 */
function damageEditChoices(message) {
    const f = message?.getFlag(SYSTEM_ID, "damageRoll");
    if (!f) return [];
    // 誰でも全行を選べる
    const choices = [{ index: -1, label: "攻撃側合計（全対象）" }];
    for (const [index, target] of (f.targets ?? []).entries()) {
        if (!target.covered) choices.push({ index, label: `${target.name}へのダメージ` });
    }
    return choices;
}

export function canManageDamageResult(message) {
    return damageEditChoices(message).length > 0;
}

export async function manualEditDamage(message) {
    const choices = damageEditChoices(message);
    if (!choices.length) return;
    let index = choices[0].index;
    if (choices.length > 1) {
        const esc = foundry.utils.escapeHTML;
        const selected = await foundry.applications.api.DialogV2.wait({
            window: { title: "ダメージの修正対象" },
            content: `<select name="damageTarget">${choices.map(c => `<option value="${c.index}">${esc(c.label)}</option>`).join("")}</select>`,
            buttons: [
                { action: "ok", label: "選択", default: true,
                    callback: (_e, _b, dialog) => ({ index: Number(dialog.element.querySelector('[name="damageTarget"]').value) }) },
                { action: "cancel", label: "キャンセル", callback: () => false },
            ],
            close: () => false,
        });
        if (!selected || !choices.some(c => c.index === selected.index)) return;
        index = selected.index;
    }
    if (!damageEditChoices(message).some(c => c.index === index)) return;
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f) return;
    // 手動修正も mods(事後修正)に積むため、基準は表示中の攻撃側合計(共有事後修正込みの攻撃側の数字。
    // 対象ごとのダメージ修正は含まない＝台帳の「攻撃側合計」と同じ数字)
    const target = index >= 0 ? f.targets[index] : null;
    const current = target ? targetPlannedPreview(f, target).final
        : damageRollTotals(f, { bonusRows: bonusRowsSplit(f).shared }).attackerTotal;
    const label = choices.find(c => c.index === index).label;
    const input = await AmountInputDialog.prompt({
        title: `ダメージを修正（${label} ${current}）`,
        label: "ダメージへの修正値（軽減は負の値）",
        initialValue: 0, min: -99, max: 99, okLabel: "適用",
        allowOverride: true, overrideLabel: "上書き（入力値を修正後の値にする）",
    });
    if (!input || !Number.isFinite(input.value)) return;
    const overrideTo = input.override ? input.value : undefined;
    const mod = input.override ? input.value - current : input.value;
    if (mod === 0 && overrideTo === undefined) return;
    if (!damageEditChoices(message).some(c => c.index === index)) return;
    const latest = message.getFlag(SYSTEM_ID, "damageRoll");
    const row = { label: "手動修正", value: mod, ...(overrideTo !== undefined ? { overrideTo } : {}) };
    if (target) {
        const targets = foundry.utils.deepClone(latest.targets);
        if (targets[index]?.uuid !== target.uuid) return;
        targets[index].mods = [...(targets[index].mods ?? []), row];
        await applyDamagePatch(message, { targets });
        return;
    }
    await applyDamagePatch(message, { mods: [...(latest.mods ?? []), row] });
}

/**
 * 対象行の下に出す「その対象だけのダメージ修正」の注記文字列。
 * 軽減の内訳(「防御力 −2・受け値 −1」)と同じ体裁＝名前＋符号つきの値を「・」で連ねる。
 * 対象条件で無効化された行は名前に理由を添えて 0 のまま残す。
 * @param {Array<{name?:string, value?:number, note?:string}>} rows
 * @returns {string}
 */
function formatOwnBonusRows(rows) {
    return `ダメージ修正: ${rows
        .map(b => `${b.name || "用途"}${b.note ? `・${b.note}` : ""} ${signedDisplay("＋", b.value)}`)
        .join("・")}`;
}

/**
 * ダメージカードの「共有台帳に出す修正行」と「対象ごとの残り」を求める。
 * ダメージ修正は対象ごとに評価されるため、全対象で同じ行だけを共有台帳の合計に含める
 * (＝台帳の「攻撃側合計」は対象に依らない数字。対象固有の分は各対象の行に出る)。
 * 対象なし・旧カード(bonusRows を持たない)は `f.damageBonuses` をそのまま共有行とする。
 * @param {object} f damageRoll フラグ
 * @returns {{shared:Array<object>, extras:Array<Array<object>>}}
 */
function bonusRowsSplit(f) {
    const targets = f.targets ?? [];
    if (!targets.length) return { shared: f.damageBonuses ?? [], extras: [] };
    return splitSharedBonusRows(targets.map(t => t.bonusRows ?? f.damageBonuses ?? []));
}

/** 攻撃対象(命中確定済み)のアクターを解決する。トークンドキュメントならアクターへ。 */
async function resolveTargetActor(targetUuid) {
    if (!targetUuid) return null;
    const resolved = await fromUuid(targetUuid).catch(() => null);
    return resolved?.actor ?? resolved ?? null;
}

/**
 * 攻撃対象のスタイル/ワークスに応じた AE ダメージバフ(`damage.vsStyle.*` / `damage.vsWorks.*`)を
 * 集計する。攻撃対象が持つスタイル(`type:"style"` アイテムの識別キー)・ワークス(ワークス技能の
 * 組織)で照合し、供給元(効果名)別のフラット寄与を返す。判定バフのダメージ・対象参照版。
 * `damage.vsWet[.系統]` / `damage.vsNotWet[.系統]`は対象のウェット状態で照合する。
 * @param {Actor} attacker
 * @param {Actor|null} target  解決済みの攻撃対象アクター
 * @param {"physical"|"mental"|"social"} [category] 攻撃の系統(wet 系の系統セレクタ用)
 * @returns {Array<{name:string, value:number}>}
 */
function collectDamageVsBonuses(attacker, target, category, result = null, context = null) {
    if (!attacker || !target?.items) return [];
    const { styles, works } = targetStyleWorksKeys(target);
    // wet 系(vsWet/vsNotWet)は対象がウェットか否か+攻撃の系統で照合する
    return gatherDamageVsSources(collectActorEffectBuffs(attacker), {
        styles, works, isWet: isWetActor(target), category: category || "physical",
    }, createEffectBonusEvaluator(attacker, { result, target, withReferences: true, context }), context); // 修正の行の条件(浄血＝“生身”の攻撃)
}

/**
 * 受けるダメージ軽減 AE(`damage.taken[.<系統|種別>]`・`damage.fromStyle/fromWorks.*`)を
 * **受け手(対象)の effects** から集計する。値=受けるダメージへの加算(負=軽減・正=増加)で、
 * 恒久軽減の成分としてダメージ算出時(スタン/説得の10上限の**前**)に効く。
 * 攻撃者条件(from*)は攻撃者のスタイル/ワークスで照合(vsStyle/vsWorks の対称)。対象ごとに
 * 評価するため、攻撃側 vs* のような先頭対象近似は生じない。
 * @param {Actor|null} defender ダメージを受ける側
 * @param {object} f damageRoll フラグ(category / damageType / attackerUuid を参照)
 * @returns {Array<{name:string, value:number}>}
 */
function collectDamageTakenRows(defender, f, row = null) {
    if (!defender) return [];
    const attacker = resolveSync(f.attackerUuid);
    const { styles, works } = attacker ? targetStyleWorksKeys(attacker) : { styles: [], works: [] };
    const rows = gatherDamageTakenSources(collectActorEffectBuffs(defender), {
        category: f.category || "physical",
        damageType: f.damageType || "",
        attackerStyles: styles,
        attackerWorks: works,
        // 攻撃に使ったスタイル技能のスタイル。記録の無い古いカードは空
        attackSkillStyles: f.attackSkillStyles ?? [],
    }, createEffectBonusEvaluator(defender, { target: attacker, withReferences: true }),
    damageTakenContext(f, row, attacker)); // 修正の行の条件
    return selectFormulaContributions(rows, { pick: "min" }).sources;
}

/** 受ける側の修正の行の条件に使う、この攻撃の文脈(カバーで受けたか・攻撃した人も) */
function damageTakenContext(f, row, attacker) {
    return { ...attackRecordContext(f), covered: !!row?.coveringFor, attacker,
        reactionSkillKeys: row?.reactionSkillKeys ?? [] };
}

/**
 * 肉体ダメージから引く防御力と、その種別。ダメージの種別を別の種別として防御力を使える効果(damage.takenType。〈超硬質ボディ〉)が
 * あれば、高いほうを使う。
 * @param {Actor} defender 受ける人
 * @param {object} f damageRoll フラグ
 * @param {?object} row その対象の行
 * @returns {{type:string, value:number}}
 */
function defenceAgainstDamage(defender, f, row) {
    const base = characterDefenceAgainst(defender, f, row);
    const types = [f.damageType, ...takenDamageTypes(collectActorEffectBuffs(defender), f.damageType, damageTakenContext(f, row, resolveSync(f.attackerUuid)))];
    return types.map(type => ({ type, value: defenceAgainstAttack(vehicleDefenceItems(defender), base, type, f.opposingDefence ?? {}, defender.system?.finalValueRules) }))
        .reduce((best, d) => (d.value > best.value ? d : best));
}

/**
 * 受ける側のキャラクターの防御力(system.characterDefence)に、この攻撃の条件で足す分(バーチャルアーマー＝
 * 電制のある武器による攻撃にだけ)を足したもの。
 * @param {?Actor} defender
 * @param {object} f damageRoll フラグ
 * @param {?object} row その対象の行
 * @returns {{S:number, P:number, I:number}}
 */
function characterDefenceAgainst(defender, f, row = null) {
    const base = defender?.system?.characterDefence ?? {};
    if (!defender) return base;
    const attacker = resolveSync(f.attackerUuid);
    const extra = gatherContextCharacterDefence(collectActorEffectBuffs(defender), damageTakenContext(f, row, attacker),
        createEffectBonusEvaluator(defender, { target: attacker, withReferences: false }));
    return { S: (Number(base.S) || 0) + extra.S, P: (Number(base.P) || 0) + extra.P, I: (Number(base.I) || 0) + extra.I };
}

/**
 * 攻撃カードの命中対象からダメージカードの対象行を組み立てる。カバー(coveredBy)が付いた元対象は
 * 被弾しないのでダメージカードに載せず、**カバーした側の行だけ**作る(uuid=カバー側・受け値なし・
 * coveringFor で誰をカバーしたか)。カバーの判定に組み合わせた技能の軽減(damageReduction・mods)はこの行に入れる
 * (attack-flow の coverReduction)。カバーした側が元々命中対象なら、その自分の行(受け値あり)は別に残る。
 * reactionEstablished=その対象のリアクション判定の成立(一般定義・勝敗不問)。社会ダメージの
 * 報酬点軽減の起動条件。カバーした側は自分ではリアクションしていないため受け値と同様に不成立扱い。
 * @param {Array<{uuid:string,name:string,parryGuard?:number,reactionEstablished?:boolean,
 *   coveredBy?:{uuid:string,name:string,damageReduction?:number,mods?:Array<object>}}>} hitTargets
 */
export function buildDamageTargets(hitTargets) {
    const out = [];
    for (const t of (hitTargets ?? [])) {
        if (t.coveredBy) {
            out.push({ uuid: t.coveredBy.uuid, name: t.coveredBy.name, parryGuard: 0, damageReduction: Number(t.coveredBy.damageReduction) || 0,
                reactionEstablished: false, coveringFor: t.name, ...(t.coveredBy.mods?.length ? { mods: [...t.coveredBy.mods] } : {}) });
        } else {
            out.push({ uuid: t.uuid, name: t.name, parryGuard: Number(t.parryGuard) || 0, damageReduction: Number(t.damageReduction) || 0,
                reactionEstablished: t.reactionEstablished === true,
                reactionSkillKeys: t.reactionSkillKeys ?? [], // 条件 reaction.combined.*(スタントスタッフ)
                ...(t.vehicleRoute ? { vehicleRoute: t.vehicleRoute } : {}) });
        }
    }
    return out;
}

/**
 * ダメージの合計(Damage_Rules「算出の適用順序」1〜6)。
 * 攻撃側の加算(カード合算+攻撃力+用途のダメージ修正(FA 値含む)+手動修正)→恒久軽減(防御力・受け値=
 * permanentMitigation・対象ごと)→スタン/説得の10上限(算出の一番最後)→事後修正(mods・
 * 算出後〜適用前=キャップ後に乗る)→適用時の軽減(applyMitigation=手動・社会報酬点)。
 * targetMods は対象ごとの修正行(t.mods)。技能・アイテムで増やした行は攻撃側の加算に、ほかは事後修正に入れる(splitDamageMods)。
 * bonusRows はその対象のダメージ修正行(対象ごと評価)。省略時は対象なし用の
 * `f.damageBonuses`(旧カードもここに全行を持つため互換で動く)。
 * @returns {{cardSum:number, modsSum:number, attackerTotal:number, raw:number, calc:number,
 *   attack:number, final:number, stage:number, capped:boolean}}
 *   attackerTotal=攻撃側の数字(raw+共有事後修正。上限・軽減に依存しない)
 */
function damageRollTotals(f, { bonusRows = null, permanentMitigation = 0, targetMods = [], applyMitigation = 0 } = {}) {
    const cardSum = (f.cards ?? []).reduce((s, c) => s + (Number(c.value) || 0), 0);
    const bonusSum = (bonusRows ?? f.damageBonuses ?? []).reduce((s, b) => s + (Number(b.value) || 0), 0);
    const modsSum = (f.mods ?? []).reduce((s, m) => s + (Number(m.value) || 0), 0);
    const { increase, after } = splitDamageMods(targetMods);
    const r = computeDamage({
        damageCard: cardSum,
        attackPower: Number(f.attackPower) || 0,
        // RL 任意付与は判定を経由しないため、カードでも攻撃力でもない素の値として乗る
        modifier: bonusSum + (Number(f.manualMod) || 0) + rlGrantAmount(f) + increase,
        mitigation: permanentMitigation,
        postModifier: modsSum + after,
        applyMitigation,
        stun: f.stun === true,
    });
    // ダメージを決まった値に変える効果(着色弾)
    return { cardSum, modsSum, attackerTotal: r.raw + modsSum, ...r, ...damageOverrideTotals(r, f) };
}

/**
 * 与えたダメージ(1回だけ行う処理の式の @damage)。適用済みの行は確定した値、まだの行は適用予定の値。
 * 神業で防がれた行と、ダメージの代わりにバッドステータスなどを与えた行は 0。
 * @param {object} f damageRoll フラグ
 * @param {?string} [uuid] その対象の行だけ。null なら全員の合計
 */
export function dealtDamageOf(f, uuid = null) {
    return (f?.targets ?? []).reduce((sum, t, i) => {
        if ((uuid && t?.uuid !== uuid) || t?.protectedBy) return sum;
        const row = f.applicationRows?.[i];
        const done = row?.status === "done" ? row.result : null;
        return sum + (done ? (done.asCondition ? 0 : Number(done.final) || 0) : targetPlannedPreview(f, t).final);
    }, 0);
}

/**
 * 対象ごとの適用予定ダメージ: 共有の攻撃側合計に、その対象の恒久軽減(物理=防御力・
 * パリー受け値=算出の内)→スタン/説得の10上限→防御側の事後修正を反映した適用前の
 * 見込み値。手動軽減はダイアログで最終調整するためここには含めない。防御側の軽減が他対象へ
 * 波及しないよう、mods はその対象の値にだけ乗せる。
 * @param {object} f damageRoll フラグ
 * @param {object} t f.targets の要素
 */
function targetPlannedPreview(f, t) {
    const modsSum = (t.mods ?? []).reduce((s, m) => s + (Number(m.value) || 0), 0);
    // 報酬点による軽減(bounty マーカー行)は同じ事後修正の段だが、内訳表示では
    // 「報酬点 −N」として技能等の「修正」と分けて示す
    const bountySum = (t.mods ?? []).filter(m => m.bounty === true)
        .reduce((s, m) => s + (Number(m.value) || 0), 0);
    const category = f.category || "physical";
    const actor = resolveSync(t.uuid);
    // この対象のダメージ修正(対象ごと評価)。旧カードは共有行にフォールバック
    const bonusRows = t.bonusRows ?? f.damageBonuses ?? [];
    // 「ウェットの対象には効果がない」(用途 noEffectVsWet): この対象への
    // ダメージ算出全体を 0 にする(軽減・上限も通らない)。内訳は「ウェット無効」の注記一本
    if (wetNullified(f, actor)) {
        return { final: 0, auto: 0, defence: 0, parry: 0, reduction: 0, takenRows: [], modsSum: 0,
            bountySum: 0, otherModsSum: 0, capped: false, wetNullified: true, bonusRows: [] };
    }
    // 防御力・受け値は「ダメージ算出」の一部＝各キャラの最終ダメージに含めて表示する
    let defence = 0;
    // 軽減、減少できないダメージ(〈スーサイドアタック〉「防御力や受け値は無効となる」)からは、防御力・受け値・軽減を引かない
    const irreducible = !!f.noReduction;
    if (actor && category === "physical" && !irreducible) {
        defence = defenceAgainstDamage(actor, f, t).value || 0;
    }
    const parry = irreducible ? 0 : Number(t.parryGuard) || 0;
    // リアクションの技能によるダメージ軽減(受け値と同じ恒久軽減の段)
    const reduction = irreducible ? 0 : Number(t.damageReduction) || 0;
    // 受けるダメージ軽減 AE(taken・負=軽減)は恒久軽減の成分=防御力・受け値と同じ算出時に効く。
    // 符号を反転して軽減合計へ合流(正値=増加は軽減を目減りさせる)
    // 軽減、減少できないダメージには、受けるダメージを減らす効果も効かない
    const takenRows = (actor ? collectDamageTakenRows(actor, f, t) : []).filter(r => !(irreducible && Number(r.value) < 0));
    const takenSum = takenRows.reduce((s, r) => s + (Number(r.value) || 0), 0);
    const auto = defence + parry + reduction - takenSum;
    const { final, capped } = damageRollTotals(f, { bonusRows, permanentMitigation: auto, targetMods: t.mods });
    return { final, auto, defence, parry, reduction, takenRows, modsSum, bountySum, otherModsSum: modsSum - bountySum, capped, bonusRows };
}

function resolveSync(uuid) {
    if (!uuid) return null;
    try { return fromUuidSync(uuid); } catch { return null; }
}

/**
 * 「ウェットの対象には効果がない」(用途 noEffectVsWet)がこの対象に効くか。
 * 効く場合、その対象の最終ダメージは対象ごとに 0(判定・対決自体はブロックしない一般規範のまま)。
 * @param {object|null} f damageRoll フラグ
 * @param {Document|null} doc 対象(TokenDocument または Actor)
 * @returns {boolean}
 */
function wetNullified(f, doc) {
    if (f?.noEffectVsWet !== true) return false;
    const actor = doc?.actor ?? doc;
    return isWetActor(actor);
}

// ─── カードの追加(複数枚=合算・攻撃側) ─────────────────────────────────────────

/**
 * ダメージカードを追加で出す(適用前まで・出すたび台帳と合計がライブ更新)。
 * 初回と同じ待ち受け方式: 手札は HUD クリック・山札はダイアログのボタン。
 */
async function addDamageCard(message) {
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f || f.applied) return;

    await cancelPending();
    const ctx = { kind: "add", message, dialog: null, done: false };
    _pending = ctx;

    const chosen = await foundry.applications.api.DialogV2.wait({
        window: { title: "カードを追加で出す" },
        classes: ["tokyo-nova", "tnx-dialog", "tnx-damage-dialog"],
        position: { width: 360 },
        content: `<p class="tnx-damage-note">手札のカードを直接クリックするか、山札からめくってください（複数枚は合算されます）。</p>`,
        buttons: [
            { action: "deck", icon: "fas fa-clone", label: "山札から1枚めくる", default: true, callback: () => "deck" },
            { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
        ],
        render: (_event, dialog) => { ctx.dialog = dialog; },
        close: () => null,
    });
    if (_pending === ctx) _pending = null;
    if (ctx.done) return;         // HUD の手札クリックで確定済み
    if (chosen !== "deck") return;
    const played = await playDamageCardFromDeck();
    if (!played) return;
    await appendDamageCard(message, played);
}

/** 出したカードをダメージ・カードの台帳に追記する(合算・ライブ更新)。 */
async function appendDamageCard(message, played) {
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f || f.applied) return;
    await applyDamagePatch(message, { cards: [...(f.cards ?? []), played] });
}

// ─── 適用(防御側の軽減ダイアログ→型分岐適用) ─────────────────────────────────────

/**
 * ダメージ適用を開始する(複数対象一括)。命中対象を1ダイアログにまとめ、対象ごとの
 * 軽減欄(防御力+パリー受け値自動・手動の状況軽減)で確定し、全対象へ適用する。
 * 社会の報酬点軽減は本ダイアログでなく対象行クリック(promptBountyMitigation)。
 * 誰でも押せる。押した人が持たない対象は RL が適用する(applyDamageRowFor)。
 *
 * **別のダメージとして適用**: applyCategory を渡すと、軽減は元の系統
 * (f.category)のまま行い(防具軽減など全部)、その**軽減後の最終値を applyCategory のチャートへ**
 * 適用する(値は再計算せずそのまま保持。系統のみ差し替え=参照チャートが変わる)。null=元系統どおり。
 * @param {ChatMessage} message
 * @param {"physical"|"mental"|"social"|null} [applyCategory] 差し替え先の系統(チャート)
 */
/**
 * ダメージカードの「ダメージ適用」「適用」。カードに対象が無ければ、押した時点で
 * 押した人がターゲットしているキャラクターをカードの対象にしてから適用する(ターゲットが無ければ知らせる)。
 * @param {ChatMessage} message ダメージ・チャットカード
 * @param {string|null} [applyCategory] 別のダメージとして適用するときの系統
 */
async function applyDamageFromCard(message, applyCategory = null) {
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f || f.applied) return;
    if (!(f.targets ?? []).length) {
        const refs = currentTargetRefs();
        if (!refs.length) { ui.notifications.warn("ターゲットしているキャラクターがいません。"); return; }
        if (!await applyDamagePatch(message, { targets: buildDamageTargets(refs) })) return;
    }
    return openMitigationDialog(message, applyCategory);
}

async function openMitigationDialog(message, applyCategory = null) {
    const f = message.getFlag(SYSTEM_ID, "damageRoll");
    if (!f || f.applied) return;
    if (f.miracle) return applyMiracleDamage(message); // 神業版は軽減ダイアログを挟まない
    // 攻撃する人の効果で、別のチャートで適用するダメージ(黒死の書)。「別のダメージとして適用」で選んだときはそちら
    applyCategory = applyCategory ?? f.applyAs?.category ?? null;

    // 命中対象を解決(カバーされた元対象は buildDamageTargets で載っていない=カバーした側の行だけ)。
    // srcIndex=フラグ上の対象インデックス(解決できない対象があっても内訳の対応がずれないように持つ)
    const resolvedTargets = [];
    const missing = [];
    for (const [srcIndex, t] of (f.targets ?? []).entries()) {
        if (t.protectedBy || f.applicationRows?.[srcIndex]?.status === "done") continue; // 防がれた対象は適用しない
        const actor = await resolveTargetActor(t.uuid);
        if (!actor) { missing.push(srcIndex); continue; } // 算出後に削除された対象(RL が「適用なし」で閉じる)
        // t.mods=その対象の防御側の事後修正(per-target)。攻撃側合計へ対象ごとに反映する。
        // t.bonusRows=その対象のダメージ修正(対象ごと評価。旧カードは共有行へフォールバック)
        // 代わりに受ける人(〈セルフサクリファイス〉)。軽減は対象のまま、適用はこの人へ
        const receiver = t.redirectTo ? await resolveTargetActor(t.redirectTo.uuid) : actor;
        if (!receiver) { ui.notifications.warn(`「${t.redirectTo?.name ?? ""}」が見つかりません。`); continue; }
        if (actor) resolvedTargets.push({ actor, receiver, revision: damageRevision(f, srcIndex), name: t.name, parryGuard: Number(t.parryGuard) || 0, damageReduction: Number(t.damageReduction) || 0, mods: t.mods ?? [],
            coveringFor: t.coveringFor ?? null, redirectTo: t.redirectTo ?? null, asCondition: t.asCondition ?? null,
            bonusRows: t.bonusRows ?? f.damageBonuses ?? [], srcIndex,
            vehicleRoute: t.vehicleRoute, applyCategory: vehicleDamageCategory(t, f.category || "physical", applyCategory) });
    }
    for (const srcIndex of missing) await closeMissingTarget(message, srcIndex);
    if (!resolvedTargets.length) {
        if (!(game.user.isGM && missing.length)) ui.notifications.warn("対象が見つかりません。");
        return;
    }

    // 軽減・値の算出は元の系統(category)で行う。参照するチャート(applyCat)だけ差し替え可
    const category = f.category || "physical";
    const applyCat = applyCategory || category;
    const isAltApply = applyCat !== category;
    // ダイアログ見出しの攻撃側合計は共有部分(対象ごとのダメージ修正は各行のプレビューに出る)
    const { attackerTotal } = damageRollTotals(f, { bonusRows: bonusRowsSplit(f).shared });
    const stun = f.stun === true;                                    // 攻撃宣言で確定済み(再確認しない)
    const stunLabel = category === "mental" ? "説得" : "スタン";
    const esc = foundry.utils.escapeHTML;

    // 対象ごとの自動軽減(物理=種別対応の防御力・X は軽減なし＋パリー受け値＋受けるダメージ軽減 AE)を算出。
    // 対象ごとのダメージ修正のうち「その対象だけの分」は適用済み表示に残すため取り分けておく
    const { extras: ownRowsByTarget } = bonusRowsSplit(f);
    const rows = resolvedTargets.map((r, i) => {
        let auto = 0; const parts = [];
        const ownBonusRows = ownRowsByTarget[r.srcIndex] ?? [];
        // ウェット無効(noEffectVsWet): この対象は算出全体が 0=軽減の内訳も出さない
        if (wetNullified(f, r.actor)) {
            return { ...r, index: i, autoMitigation: 0, mitigationParts: ["ウェット無効"], modsSum: 0,
                wetNullified: true, ownBonusRows: [] };
        }
        // 軽減、減少できないダメージからは、防御力・受け値・軽減を引かない(targetPlannedPreview と同じ)
        const irreducible = !!f.noReduction;
        if (category === "physical" && !irreducible) {
            const { type, value: dv } = defenceAgainstDamage(r.actor, f, r);
            if (dv) { auto += dv; parts.push(`防御力(${type || "?"}) −${dv}`); }
        }
        if (r.parryGuard && !irreducible) { auto += r.parryGuard; parts.push(`パリー受け値 −${r.parryGuard}`); }
        if (r.damageReduction && !irreducible) { auto += r.damageReduction; parts.push(`ダメージ軽減 −${r.damageReduction}`); }
        // 受けるダメージ軽減 AE(恒久軽減)。値=受けるダメージへの加算(負=軽減)なので
        // 符号を反転して軽減合計へ合流。内訳は効果名で帰属(符号つき)
        for (const tr of collectDamageTakenRows(r.actor, f, r)) {
            if (!tr.value || (irreducible && tr.value < 0)) continue;
            auto -= tr.value;
            parts.push(`${tr.name} ${signedDisplay("＋", tr.value)}`);
        }
        // その対象の修正行の合計(内訳の表示用。計算に入れる位置は splitDamageMods が分ける)。負=軽減
        const modsSum = (r.mods ?? []).reduce((s, m) => s + (Number(m.value) || 0), 0);
        return { ...r, index: i, autoMitigation: auto, mitigationParts: parts, modsSum, ownBonusRows, receiverEffects: collectActorEffectBuffs(r.receiver) };
    });
    // 画面の「手動の状況軽減」と「ダメージを変える」を入れたときの、その対象のダメージ。防御力・受け値(autoMitigation)=
    // 恒久軽減(算出の内・10上限の前)、r.mods=その対象の修正行(増やした行は算出の内・軽減は上限の後)、手動軽減=適用時の軽減
    // (10上限・事後修正より後)。ウェット無効の対象は算出全体が 0。
    // options=受けるダメージを変える効果(トランプ・ハピネス)と、攻撃した側が「変更できる」状態(〈急所外し〉〈点穴〉)のうち、いま選べるもの
    const resolveRow = (r, { manual, taken }) => {
        const totals = r.wetNullified ? { final: 0, stage: 0, capped: false } : damageRollTotals(f, {
            bonusRows: r.bonusRows, permanentMitigation: r.autoMitigation, targetMods: r.mods, applyMitigation: manual });
        const options = r.wetNullified ? [] : damageChangeOptions(f, r.receiverEffects, r.applyCategory, totals.final);
        const option = options.find(o => o.value === taken) ?? null;
        return { ...applyTakenOption({ applyCategory: r.applyCategory, final: totals.final, stage: totals.stage }, option),
            capped: totals.capped, options, option, asCondition: option?.asCondition ?? r.asCondition };
    };

    // 複数対象の適用をまとめた1ダイアログ。防御力・受け値は算出で適用済み(固定表示)。ここで入れるのは
    // 手動の状況軽減だけ(社会の報酬点軽減は
    // リアクション成立時の対象行クリック=算出後〜適用前の事後修正で行う)。
    const takenList = options => [{ value: "", label: "使わない" }, ...options]
        .map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("");
    const takenSelect = (r, options) => `<div class="form-group" data-taken="${r.index}"${options.length ? "" : " hidden"}>
                <label>ダメージを変える</label>
                <select name="taken-${r.index}">${takenList(options)}</select>
            </div>`;
    const rowsHtml = rows.map(r => `
        <div class="tnx-damage-target-row" data-index="${r.index}">
            <div class="tnx-damage-target-name">${targetNameLabel(r, esc)}${r.vehicleRoute?.mode === "remote" ? "（ドローン経由・精神ダメージとして適用）" : ""}</div>
            ${r.ownBonusRows.length ? `<div class="tnx-damage-fixed">${esc(formatOwnBonusRows(r.ownBonusRows))}</div>` : ""}
            <div class="tnx-damage-fixed">軽減（算出済み）: <b>${signedDisplay("−", r.autoMitigation)}</b>${r.mitigationParts.length ? `（${esc(r.mitigationParts.join("・"))}）` : ""}</div>
            ${f.noReduction ? `<div class="tnx-damage-fixed">このダメージは軽減、減少できない（${esc(f.noReduction.by)}）</div>` : `
            <div class="form-group">
                <label>手動の状況軽減</label>
                <div class="number-input-spinner">
                    <button type="button" class="tnx-btn" data-action="decrement" aria-label="Decrease">-</button>
                    <input type="number" name="manual-${r.index}" value="0" min="-99" max="99">
                    <button type="button" class="tnx-btn" data-action="increment" aria-label="Increase">+</button>
                </div>
            </div>`}
            ${takenSelect(r, resolveRow(r, { manual: 0, taken: "" }).options)}
            ${r.asCondition ? `<div class="tnx-damage-fixed">ダメージの代わりに${esc(asConditionText(r.asCondition))}を与える（${esc(r.asCondition.by)}）</div>` : ""}
            <div class="tnx-damage-preview"><span class="tnx-damage-preview-label">最終ダメージ</span><span class="tnx-damage-preview-note" data-note="${r.index}"></span><span class="tnx-damage-preview-final" data-final="${r.index}">–</span></div>
        </div>`).join("");
    // 別のダメージとして適用: 元系統で軽減し、軽減後の値を applyCat のチャートへ流す旨を明示
    const altNote = isAltApply
        ? `<p class="tnx-damage-altnote"><i class="fas fa-shuffle"></i> 「${CATEGORY_LABELS[category] ?? category}」で軽減し、軽減後の値を「${CATEGORY_LABELS[applyCat] ?? applyCat}」ダメージチャートへ適用します。</p>`
        : "";
    const content = `<div class="tnx-damage-form">
        <p class="tnx-damage-summary">${CATEGORY_LABELS[category] ?? category}ダメージ（攻撃側合計 <b>${attackerTotal}</b>${stun ? `・${stunLabel}宣言（10上限）` : ""}）を <b>${rows.length}</b> 体へ</p>
        ${altNote}
        ${rowsHtml}
    </div>`;

    const readRow = (root, i) => ({
        manual: f.noReduction ? 0 : Number(root.querySelector(`[name="manual-${i}"]`)?.value) || 0,
        taken: root.querySelector(`[name="taken-${i}"]`)?.value ?? "",
    });
    // 最終ダメージが変わって選べるものが変わったら、選択肢を作り直す。選んでいたものが外れたら知らせる
    const syncTaken = (root, r, { options, option }, taken) => {
        const select = root.querySelector(`[name="taken-${r.index}"]`);
        if (!select) return;
        const shown = Array.from(select.options).filter(o => o.value);
        if (shown.map(o => o.value).join() === options.map(o => o.value).join()) return;
        if (taken && !option) ui.notifications.info(`最終ダメージが変わったため、選べなくなりました: ${shown.find(o => o.value === taken)?.textContent ?? ""}`);
        select.innerHTML = takenList(options);
        select.value = option?.value ?? "";
        select.closest("[data-taken]").hidden = !options.length;
    };
    const updatePreview = (root) => {
        for (const r of rows) {
            const v = readRow(root, r.index);
            const row = resolveRow(r, v);
            syncTaken(root, r, row, v.taken);
            const { final, stage, applyCategory: cat, asCondition } = row;
            const fin  = root.querySelector(`[data-final="${r.index}"]`);
            const note = root.querySelector(`[data-note="${r.index}"]`);
            if (fin)  fin.textContent = String(final);
            if (note) note.textContent = asCondition ? asConditionText(asCondition, final)
                : describeDamagePreview(r.receiver, cat, final, stage);
        }
    };

    const result = await foundry.applications.api.DialogV2.wait({
        window: { title: `ダメージ適用: ${rows.length}体` },
        classes: ["tokyo-nova", "tnx-dialog", "tnx-damage-dialog"],
        position: { width: 460 },
        content,
        actions: spinnerDialogActions, // ± ボタン(number-input-spinner)。step 後に input 発火→ライブプレビュー更新
        buttons: [
            { action: "apply", icon: "fas fa-burst", label: "ダメージ適用（全対象）", default: true,
              callback: (_e, _b, dialog) => rows.map(r => readRow(dialog.element, r.index)) },
            { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
        ],
        render: (_event, dialog) => {
            const root = dialog.element;
            root.addEventListener("input", () => updatePreview(root));
            root.addEventListener("change", () => updatePreview(root));
            updatePreview(root);
        },
        close: () => null,
    });
    if (!result || message.getFlag(SYSTEM_ID, "damageRoll")?.applied) return;

    // 適用効果はここでは付与しない(ダメージ時効果もカードの
    // 「効果を適用」ボタンで手動適用。「1点でも」等の条件はコード化せず卓判断に委ねる)

    // 全対象へ適用(対象ごとに恒久軽減→10上限→事後修正→適用時軽減→最終→チャート)
    for (const r of rows) {
        const v = result[r.index] ?? { manual: 0 };
        const { final, stage, applyCategory: rowCategory, capped, option, asCondition } = resolveRow(r, v);
        // 説得(精神攻撃のスタン宣言)は、チャートの効果タグ(戦闘不能)を付けず BS のみ付与する。
        // 別系統として適用する場合は説得の意味論が対応しないため付けない(元系統=精神の通常適用時のみ)
        // 報酬点による軽減(bounty マーカー行)は適用済み表示で「報酬点 −N」に分離する(正の数で記録)
        const bountySum = (r.mods ?? []).filter(m => m.bounty === true)
            .reduce((s, m) => s + (Number(m.value) || 0), 0);
        const input = {
            name: r.name,
            applyCategory: rowCategory,
            ...(option && !option.asCondition ? { takenOption: option.label } : {}),
            ...(option?.mode === "tag" ? { tagReplace: option.replace } : {}),
            ...(r.redirectTo ? { redirectTo: r.redirectTo } : {}),
            ...(asCondition ? { asCondition } : {}),
            vehicleRoute: r.vehicleRoute ?? null,
            coveringFor: r.coveringFor ?? null,
            autoMitigation: r.autoMitigation,
            mitigationParts: r.mitigationParts.join("・"),
            manual: v.manual,
            // 防御側の事後修正の合計(報酬点行を除く・あれば適用済み表示に出す)
            defenderMod: (r.modsSum - bountySum) || 0,
            // スタン/説得の10上限がこの対象で効いたか(適用済み表示の内訳用)
            stunCapped: capped,
            // ウェット無効: 適用済み表示の内訳用
            wetNullified: r.wetNullified === true,
            // その対象だけに効いたダメージ修正(対象ごと評価)。適用済み表示にも残す
            ownBonusRows: r.ownBonusRows ?? [],
            bounty: Math.abs(bountySum), final, stage,
            persuade: stun && category === "mental" && rowCategory === "mental",
            ...(isAltApply ? { alternateCategory: applyCat } : {}),
        };
        const done = await applyDamageRowFor(message, r.srcIndex, r.revision, input, r.receiver);
        // 「次に受けるダメージまで」の効果(トランプ・ハピネスを宣言して付けた効果)は、受けた系統(変える前)で消える
        if (done) await expireDamageTakenEffects(r.receiver, r.applyCategory);
    }
}

/**
 * ダメージを受けた人の「次に受けるダメージまで」の効果を消す。受けた人を操作できるとき(本人・RL)だけ
 * (ダメージの適用は受けた人の所有者か RL が押す)。
 */
async function expireDamageTakenEffects(actor, category) {
    if (!actor?.isOwner) return;
    const ids = damageTakenExpiryIds(actor.effects ?? [], category);
    if (ids.length) await actor.deleteEmbeddedDocuments("ActiveEffect", ids);
}

/** 通常のダメージカードの1対象行の効果。カードに記録する結果を返す。 */
async function applyNormalRowEffect(message, f, srcIndex, actor, confirmed) {
    // ダメージの代わりに BS を与える(パルサー・煙々羅)。同じ適用で二度付けない
    // ダメージの代わりに、選んだアイテムを使ったのと同じ効果を与える(グラスBEE)。同じ適用で二度付けない
    if (confirmed.asCondition?.item) {
        const application = `${message.id}:${srcIndex}`;
        const text = asConditionText(confirmed.asCondition);
        if (!(Number(confirmed.final) > 0)) return { ...confirmed, applyText: `ダメージ 0（${text}を与えない）` };
        if (!actor.effects.some(e => e.flags?.[SYSTEM_ID]?.damageApplication === application)) {
            const attackerDoc = f.attackerUuid ? await fromUuid(f.attackerUuid).catch(() => null) : null;
            const attacker = attackerDoc?.actor ?? attackerDoc;
            const item = attacker?.items?.get(confirmed.asCondition.item.id);
            if (!item) {
                ui.notifications.warn(`${confirmed.asCondition.by}で選んだ「${confirmed.asCondition.item.name}」が見つからないため、効果を与えられません。`);
                return { ...confirmed, applyText: `${text}を与えられなかった（アイテムが無い）` };
            }
            await grantItemUsageEffectsTo(actor, attacker, item, { message, extraFlags: { damageApplication: application } });
        }
        return { ...confirmed, applyText: `ダメージの代わりに${text}を与えた（${confirmed.asCondition.by}）` };
    }
    if (confirmed.asCondition) {
        const application = `${message.id}:${srcIndex}`;
        const data = asConditionEffectData(confirmed.asCondition, confirmed.final, { granterUuid: f.attackerUuid ?? null });
        const text = asConditionText(confirmed.asCondition, confirmed.final);
        if (!data) return { ...confirmed, applyText: `ダメージ 0（${text}を与えない）` };
        if (!actor.effects.some(e => e.flags?.[SYSTEM_ID]?.damageApplication === application)) {
            data.flags[SYSTEM_ID].damageApplication = application;
            await actor.createEmbeddedDocuments("ActiveEffect", [data]);
        }
        return { ...confirmed, applyText: `ダメージの代わりに${text}を与えた（${confirmed.asCondition.by}）` };
    }
    const tagMods = chosenTagMods(f.tagMods, confirmed.tagReplace ? { replace: confirmed.tagReplace } : null);
    const applyText = await applyDamageToTarget(actor, confirmed.applyCategory, confirmed.final, confirmed.stage, {
        persuade: confirmed.persuade, extraFlags: { damageApplication: `${message.id}:${srcIndex}`,
            ...(f.insensibleBy ? { fromMiracle: true } : {}), ...(tagMods ? { tagMods } : {}),
            ...(f.controlFail ? { controlFail: f.controlFail } : {}) },
        entryDealt: f.chartEntryReplace ?? null, // 攻撃に使った武器の効果によるチャートの項目の置き換え
    });
    return { ...confirmed, applyText: confirmed.takenOption ? `${applyText}（${confirmed.takenOption}）` : applyText };
}

/** 1対象行を適用する(効果→カードへの記帳)。対象のアクターはその場で解決し直す。 */
function applyDamageRowHere(message, srcIndex, revision, input) {
    return applyDamageRow(message, srcIndex, revision, input, async confirmed => {
        const f = message.getFlag(SYSTEM_ID, "damageRoll");
        const t = f?.targets?.[srcIndex];
        // 代わりに受ける人(〈セルフサクリファイス〉)がいれば、その人へ適用する
        const actor = await resolveTargetActor(t?.redirectTo?.uuid ?? t?.uuid);
        if (!actor) throw new Error("ダメージの対象が見つかりません。");
        return f.miracle ? applyMiracleRowEffect(message, f, srcIndex, actor, confirmed)
            : applyNormalRowEffect(message, f, srcIndex, actor, confirmed);
    });
}

/**
 * 1対象行を適用する。誰でも押せるため、押した人が対象を持たなければ RL に適用を依頼する
 * (対象のアクターへの書き込みは持ち主か RL しかできない)。
 * @returns {Promise<boolean>} カードへの記帳まで済んだか
 */
async function applyDamageRowFor(message, srcIndex, revision, input, actor) {
    if (game.user.isGM || actor.isOwner) return applyDamageRowHere(message, srcIndex, revision, input);
    try {
        const done = await requestAuthority("damageApply", { messageId: message.id, index: srcIndex, revision, input },
            applyDelegatedDamageRow);
        if (done !== true) ui.notifications.warn(`「${input.name}」への適用は完了しませんでした。`);
        return done === true;
    } catch (error) {
        ui.notifications.warn(`「${input.name}」への適用を依頼できませんでした（${error?.message ?? error}）。`);
        return false;
    }
}

/**
 * RL が依頼された1対象行を適用する(依頼の受け口)。誰でも適用を押せるため、要求者の所有権は問わない。
 * @param {{messageId:string, index:number, revision:string, input:object}} data
 * @returns {Promise<boolean>}
 */
export function applyDelegatedDamageRow(data, _user) {
    const message = game.messages.get(data?.messageId);
    if (!message?.getFlag(SYSTEM_ID, "damageRoll")) throw new Error("ダメージのカードが見つかりません。");
    if (!Number.isSafeInteger(data.index) || typeof data.revision !== "string" || !data.input) throw new Error("適用の内容が不正です。");
    return applyDamageRowHere(message, data.index, data.revision, data.input);
}

// ─── フラグ更新(権限がなければ GM へソケット委譲=applyMessagePatch で行う) ──

/** ダメージ・カードのフラグを更新する(全クライアントでライブ書き換え)。 */
export async function applyDamagePatch(message, patch) {
    return TnxSocketHandler.applyMessagePatch(message, patch, "damageRoll");
}

// ─── 共通ヘルパー ───────────────────────────────────────────────────────────────

/**
 * ダメージの扱いを変える効果(一覧 B-12)の、台帳の下に書く文。
 * @param {object} f damageRoll フラグ
 * @returns {string[]}
 */
function damageHandlingNotes(f) {
    const out = [];
    if (f.finalOverride) out.push(`ダメージを${f.finalOverride.value}に変更（${f.finalOverride.by}）`);
    if (f.damageTypeChange) out.push(`ダメージ種別を${f.damageType}に変更（${f.damageTypeChange.by}）`);
    if (f.applyAs) out.push(`${CATEGORY_LABELS[f.applyAs.category] ?? f.applyAs.category}ダメージチャートで適用（${f.applyAs.by}）`);
    if (f.noReduction) out.push(`このダメージは軽減、減少できない（${f.noReduction.by}）`);
    else if (f.noReductionSkill) out.push(`このダメージには［ダメージ軽減技能］を使用できない（${f.noReductionSkill.by}）`);
    if (f.controlFail) out.push(`このダメージによる対象の制御判定は自動的に失敗する（${f.controlFail.by}）`);
    if (f.bounty) out.push(`与えたダメージに等しい報酬点を獲得する（${f.bounty.by}・最大${f.bounty.max}）`);
    return out;
}

/** 対象行の名前(カバー・代わりに受ける人を添える)。esc 済み */
function targetNameLabel(t, esc) {
    let label = esc(t.name);
    if (t.coveringFor) label += `（${esc(t.coveringFor)}をカバー）`;
    if (t.redirectTo) label += `（〈${esc(t.redirectTo.by)}〉で「${esc(t.redirectTo.name)}」が受ける）`;
    return label;
}

/** 符号つきの数値表示(負値は符号を反転して絶対値で示す)。 */
function signedDisplay(sign, n) {
    const flip = sign === "＋" ? "−" : "＋";
    return n < 0 ? `${flip}${Math.abs(n)}` : `${sign}${n}`;
}

/** 適用先の型に応じたプレビュー文(負傷名／heads 減算／消滅／適用不可)。 */
function describeDamagePreview(target, category, final, stage) {
    if (!target) return "";
    if (target.type === "extra") return "エキストラ: 適用不可（宣言死）";
    if (target.type === "troop") {
        if (target.system.troopMode === "bunshin") return final > 0 ? "分身: 消滅" : "分身: 消滅せず";
        const label = target.system.troopMode === "enigma" ? "エニグマポイント" : "人数";
        return `${label} −${final}`;
    }
    if (final <= 0) return "負傷なし";
    const kind = getDamageChartKind(category, stage);
    return kind ? conditionDisplayName(kind, { quote: true }) : "";
}

/**
 * 対象へダメージを適用する(型分岐)。適用内容の説明文を返す。
 * @returns {Promise<string>}
 */
export async function applyDamageToTarget(target, category, final, stage, { persuade = false, extraFlags = null, entryDealt = null } = {}) {
    if (target.type === "vehicle") {
        ui.notifications.warn("ヴィークル自体には通常ダメージを適用しません。乗員を対象にするか、アウトフィット破壊可能な効果を使用してください。");
        return "ヴィークル: 通常ダメージの適用対象外";
    }
    if (target.type === "extra") {
        ui.notifications.warn(`「${target.name}」はエキストラのためダメージの概念がありません（宣言で死亡）。`);
        return "エキストラ: ダメージ適用なし（宣言死）";
    }
    if (target.type === "troop") {
        const mode = target.system.troopMode;
        if (mode === "bunshin") {
            if (final > 0) {
                ui.notifications.info(`分身「${target.name}」は被ダメージで消滅します（トークンを削除してください）。`);
                return "分身: 1点以上の被ダメージで消滅";
            }
            return "分身: ダメージ 0（消滅せず）";
        }
        // トループ/エニグマ: heads(人数/エニグマポイント)がダメージ分減少(チャート不参照)
        const { cur, next } = await applyHeads(target, final, extraFlags?.damageApplication);
        const label = mode === "enigma" ? "エニグマポイント" : "人数";
        return `${label} ${cur} → ${next}（−${cur - next}）`;
    }
    // cast/guest: チャート参照→負傷状態付与(BS カスケード等が連動)
    if (final <= 0) return "ダメージ 0（負傷なし）";
    const progress = extraFlags?.damageApplication && target.getFlag(SYSTEM_ID, "resourceReceipts")?.[`draw_${extraFlags.damageApplication.replaceAll(":", "_")}`];
    const wound = !progress ? await applyDamageChartResult(target, category, final, { persuade, extraFlags, entryDealt })
        : target.effects.find(e => extraFlags?.damageApplication && e.flags?.[SYSTEM_ID]?.damageApplication === extraFlags.damageApplication);
    const kind = getDamageChartKind(category, stage);
    const woundLabel = kind ? conditionDisplayName(kind) : "";
    // 項目を「無傷 行動に支障なし」に変えた(エリミネイター): 負傷も、その項目の効果も起きない
    if (kind && !progress && !wound) {
        return `${CATEGORY_LABELS[category] ?? category}ダメージチャート「${woundLabel}」は「無傷 行動に支障なし」に変更`;
    }
    // 項目を置き換えたときは、その項目の効果(派生ダメージを含む)は起きない
    const replacedBy = wound?.flags?.[SYSTEM_ID]?.entryReplacedBy ?? null;
    const replacedText = replacedBy?.length
        ? `（効果を${replacedBy.map(k => conditionDisplayName(k, { quote: true })).join("")}に変更）` : "";

    // 派生ダメージ(社会9→精神・社会19→肉体 等): チャート効果が別ダメージを発生させる場合、
    // その派生は軽減不可・直接ダメージ扱い(Damage_Rules)。同じ対象へ続けて適用する
    const derived = kind && !replacedBy?.length ? CONDITION_KINDS[kind]?.derivedDamage : null;
    let derivedText = "";
    if (derived && (target.type === "cast" || target.type === "guest")) {
        derivedText = await applyDerivedDamage(target, derived, extraFlags?.damageApplication);
    }
    return `${CATEGORY_LABELS[category] ?? category}ダメージチャート${woundLabel ? `「${woundLabel}」` : ""}を適用${replacedText}${derivedText}`;
}

/**
 * 山札から n 枚めくって数字を合算する(派生ダメージ・《暴露》の「山札から2枚めくって合計」で共用)。
 * journal(派生ドローの記録)を渡すと、公開したカードと確定した数字を1枚ごとに記録する。記録済みの
 * カードは引き直さず、その数字を使う。
 * @param {number} n
 * @param {{state:{cards:object[]}, save:Function}|null} [journal]
 * @returns {Promise<{total: number, drawn: string[]}|null>} 全枚数の数字が決まった場合のみ合計する。
 */
export async function drawDamageValueFromDeck(n, journal = null) {
    const cards = structuredClone(journal?.state.cards ?? []);
    const count = Math.max(1, Number(n) || 1);
    for (let i = 0; i < count; i++) {
        if (!cards[i]) {
            let card;
            try { card = await TnxActionHandler.flipFromDeck(); }
            catch (error) {
                await journal?.save("unresolved", cards);
                ui.notifications.warn(`ダメージドローを完了できません。山札と捨て札を確認してください（${error.message}）。`);
                return null;
            }
            if (!card) {
                await journal?.save("unresolved", cards);
                ui.notifications.warn(`必要な${count}枚に達していません。公開済み：${cards.map(c => c.name).join("、") || "なし"}。`);
                return null;
            }
            cards.push({ uuid: card.uuid ?? null, name: card.name ?? "カード", suit: card.suit, value: card.value ?? null });
            await journal?.save("open", cards);
        }
        if (!Number.isFinite(cards[i].resolved)) {
            const value = await resolveDamageCardValue(cards[i]);
            if (value === null) {
                await journal?.save("unresolved", cards);
                ui.notifications.warn(`必要な${count}枚の数字が揃わず、ダメージは未確定です（公開済み：${cards.map(c => c.name).join("、")}）。`);
                return null;
            }
            cards[i].resolved = value;
            await journal?.save("open", cards);
        }
    }
    return { total: cards.reduce((sum, c) => sum + c.resolved, 0), drawn: cards.map(c => `${c.name}=${c.resolved}`) };
}

/** 派生ダメージが未解決のときの追記文(親の適用IDが無く、ドローの記録を残せない場合だけ使う)。 */
function unresolvedDerivedText(cards) {
    const names = (cards ?? []).map(c => c.name).join("、");
    return `（派生ダメージは未解決${names ? `・公開済み ${names}` : ""}）`;
}

/**
 * 派生ダメージを適用する(軽減不可・直接ダメージ扱い)。山札から cards 枚めくって合算し、
 * 指定系統のチャートを同じ対象へ適用する(軽減ダイアログを挟まない)。
 *
 * 親の適用ID(parentApplication)があれば、対象 Actor にドローの記録を残す。止まったとき
 * (山札・捨て札が無くめくれない、ジョーカーの数字の宣言を閉じた)は例外を投げ、対象行の適用を
 * 未完了のままにする。もう一度適用すると続きから処理する: 公開済みのカードは引き直さず、数字が
 * 決まっていなければ聞き直し、めくれていなければめくる。適用済みなら記録した合計を返す。
 * 親の負傷は適用IDで一度だけ作られるため、再適用で重ならない。
 * @param {Actor} target
 * @param {{category:"physical"|"mental"|"social", cards:number}} derived
 * @param {string|null} parentApplication 親の damageApplication(`メッセージID:対象行`)
 * @returns {Promise<string>} 追記用の説明文
 */
async function applyDerivedDamage(target, derived, parentApplication) {
    const label = CATEGORY_LABELS[derived.category] ?? derived.category;
    const journal = parentApplication
        ? await openDamageDraw(target, `draw_${parentApplication.replaceAll(":", "_")}`, derived) : null;
    const state = journal?.state;
    if (state?.status === "done") return `／派生: ${label}ダメージ ${state.cards.reduce((sum, c) => sum + c.resolved, 0)}`;
    // 前回が途中で止まっていれば、記録したカードから続ける(drawDamageValueFromDeck が公開済みを引き直さない)
    const result = await drawDamageValueFromDeck(derived.cards, journal);
    if (!result) {
        if (!journal) return unresolvedDerivedText([]);
        const names = journal.state.cards.map(c => c.name).join("、");
        throw new Error(`派生の${label}ダメージが未確定です${names ? `（公開済み：${names}）` : ""}`);
    }
    const { total, drawn } = result;
    const stage = Math.min(total, 21);
    // 軽減を挟まず直接チャート適用(applyDamageToTarget を再帰・型分岐/更なる派生も自然に連鎖)。
    // 派生の負傷も適用IDで一度だけ作られるため、この後の記録が失敗しても再適用で重ならない
    const applyText = await applyDamageToTarget(target, derived.category, total, stage, {
        extraFlags: parentApplication ? { damageApplication: `${parentApplication}:derived` } : null,
    });
    await journal?.save("done");
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: target }),
        content: await foundry.applications.handlebars.renderTemplate(
            "systems/tokyo-nova-axleration/templates/chat/derived-damage-card.hbs",
            { typeLabel: `派生ダメージ`, title: `${label}・軽減不可`, drawn: drawn.join("・"), total, applyText }),
    });
    return `／派生: ${label}ダメージ ${total}`;
}
