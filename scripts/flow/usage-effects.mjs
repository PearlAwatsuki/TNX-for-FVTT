/**
 * @fileoverview 用途の「適用される効果」を、カードの効果セクションから付与する
 * (正本 Usage_System.md「適用される効果」)。攻撃に限らず全用途が対象。
 *
 * - **効果種別(AE 設定・flags.grantTarget)**: 「通常効果」(既定・値 "target")=ボタン押下で
 *   チェック済みの対象行へ付与。「代償効果」(値 "self")=同じ押下で**同時に使用者へ**付与
 *   (単独のボタンは持たない。フラグ名 grantTarget は「付与先: 対象/自分」を表す保存キーで、
 *   表示は効果種別=通常/代償)。
 *   **自動付与はどこにも無い**。
 * - **効果セクション(トレイ・D&D 5e のトレイに倣う)**: 「効果」見出しで
 *   開閉する折りたたみ。初期=展開・適用で畳む(クライアントローカルの見た目だけ。適用しても
 *   **メッセージは書き換えない**=適用済みフラグを持たない。適用の正本は対象アクター上の AE)。
 *   対象行=チェックボックス(既定オン)。再展開すれば何度でも押し直せる。
 *   成功報告の文言・通知は出さない(不成立の警告のみ残す)。
 * - **適用タイミング**: 攻撃用途は効果リストが2つ——`effects`=一般
 *   (攻撃では命中時=攻撃カードのセクション。カバー宣言後に押せばカバー側へ乗る)・
 *   `damageEffects`=ダメージ時(ダメージカードのセクション)。タイミングは**リスト所属**で決まり
 *   AE 側には持たせない。「1点でも与えたら」等の条件はコード化せず卓判断に委ねる。
 *   代償効果は所属リストのボタンに同乗する。
 * - **着地(changes のキーで判断)**: アイテム狙いキー(素の system.<パス>/分類/識別キー)が
 *   1つでもあれば**アイテム着地**=付与先アクターの所持アイテムから選択して付与(候補はキーとその条件で絞る。
 *   1件なら無確認・0件は警告してスキップ)。それ以外は**アクター着地**。混在は非対応。
 *   代償効果の分類・識別キーは**アクター着地**=使用者の持ち物のうち、当てはまるものすべてに効く。
 * - **［故障］［破壊］の行**: 効果としては残さず、アウトフィットのフラグを入れる(rules/outfit-status-grant.mjs)。
 * - **ターゲット**: 起動時の対象解決(決定表駆動)で確定済みのレティクルが正。通常効果が
 *   無ければターゲットは読まない。
 * - **付与**: 供給元 AE を複製して生成(有効化・flags.grantedFrom で由来を記録)。同一効果
 *   (flags.effectId)の既存付与が居れば**置き換えリフレッシュ**(重複可 stackable のみ並ぶ)。
 * - 効果 `{itemId, effectId}` の itemId 空＝親アイテム。実データ(toObject)をカードのフラグに載せて運ぶ。
 */

import { SYSTEM_ID, SOCKET_CHANNEL } from "../constants.mjs";
import { isEnchantment, normalizeEffectKindData } from "../rules/ae-kind.mjs";
import { OUTFIT_TYPES } from "../data/item/outfit-categories.mjs";
import { runSerial } from "../core/serial-queue.mjs";
import { currentTargetActors } from "./target-resolution.mjs";
import { analyzeGrantLanding, itemGrantCandidates, resolveLandingRows, rewriteGrantChangesForItem, collectActorEffectBuffs, grantConditionsMet, attackRecordContext, conditionTextMet, grantedEffectIdsFrom, isOutfitItem, isOutfitServiceImmune, parseEffectTargetKey, turnsOutfitStatusOn } from "../data/item/helpers.mjs";
import { isWetActor, applyConditionMagnitudeMods, applyConditionGrantContext, conditionAbilityChoices, setConditionAbility, getConditionKinds, CONDITION_KINDS } from "../rules/conditions.mjs";
import { createEffectBonusEvaluator, evaluateFormulaSync } from "../rules/tnx-formula.mjs";
import { applyGrantReplacement, replaceConditionMagnitudeFormulas, grantSourceFormulaData, grantSourceItem } from "../rules/grant-replacement.mjs";
import { targetChoiceDef, applyTargetChoice, choiceOptions } from "../rules/item-choices.mjs";
import { TnxCheckFlow } from "./tnx-check-flow.mjs";
import { TnxSocketHandler } from "../core/tnx-socket-handler.mjs";
import { targetIncludedOf } from "../rules/target-inclusion.mjs";
import { OUTFIT_STATUS_GRANTS, splitOutfitStatusChanges, outfitStatusTargets, outfitStatusAtEndRows, outfitStatusUpdates,
    hasWeaponCondition, captureWeaponChoices, captureGrantDataList } from "../rules/outfit-status-grant.mjs";
import { requestAuthority } from "../core/authority-request.mjs";
import { ChoiceButtonDialog } from "../ui/tnx-dialog.mjs";
import { drawsOnGrant, applyDrawnCard } from "../rules/drawn-card.mjs";
import { drawCardWithJoker } from "./condition-resolution.mjs";
import { entryAppliesTo } from "../rules/linked-grants.mjs";

/**
 * 効果を付与するカードの判定結果を、付与先ごとに読む。攻撃・ダメージのカードでは差分値が対象ごとに
 * 違うため、付与先の行(カバーした側はカバーされた行)の差分値を使う。判定の無いカードは null。
 * @param {ChatMessage} message
 * @param {string} uuid 付与先の uuid
 * @returns {{diff:number|null, achievement:number|null, cardValue:number|null, consumed:object, suit:string}|null}
 */
export function grantCheckResult(message, uuid) {
    const check = message?.getFlag?.(SYSTEM_ID, "checkResult")?.result;
    if (check) return { diff: check.diff ?? null, achievement: check.achievement ?? null, cardValue: check.cardValue ?? null, consumed: check.consumed ?? {},
        suit: check.suit ?? "" };
    const f = message?.getFlag?.(SYSTEM_ID, "attackCheck") ?? message?.getFlag?.(SYSTEM_ID, "damageRoll");
    if (!f) return null;
    const row = (f.targets ?? []).find(t => t?.uuid === uuid && Number.isFinite(t.diff))
        ?? (f.targets ?? []).find(t => t?.coveredBy?.uuid === uuid && Number.isFinite(t.diff));
    return { diff: row?.diff ?? f.diff ?? null, achievement: f.achievement ?? null, cardValue: f.cardValue ?? null, consumed: f.consumed ?? {},
        suit: f.suit ?? "" };
}


/**
 * 用途の effects({itemId, effectId})を、付与用のエントリ配列へ解決する。
 * itemId 空＝親アイテム(parentItem)。供給元アイテムから effect を引き、複製用データ(toObject)にする。
 * @param {Actor|null} actor 用途を使うアクター(組み合わせ技能・武器の解決に使う)
 * @param {Item|null} parentItem 用途の親アイテム(itemId 空の解決先)
 * @param {object} usage 用途エントリ
 * @returns {Array<{name:string, data:object, grantTarget:"target"|"self", timing:"hit"|"damage"}>}
 */
/**
 * 供給元の効果から**付与コピー**のデータを組み立てる(用途の適用効果・RL 任意付与に共通)。
 *
 * 付与コピーは**供給元と切り離された一回性のインスタンス**である: `transferredFrom` を持たない
 * ため、アイテム狙い AE の片方向同期(供給元が正・更新で上書き・供給元削除で除去)の対象に
 * ならない。`grantedFrom` は由来の記録であって同期の紐づけではない。
 *
 * @param {ActiveEffect} eff 供給元の効果
 * @returns {object} createEmbeddedDocuments("ActiveEffect", ...) 用のデータ
 */
export function buildGrantedEffectData(eff) {
    return buildGrantedEffectDataFrom(eff.toObject(), eff.uuid);
}

/**
 * 素の効果データから付与コピーを組み立てる(`buildGrantedEffectData` の実体)。
 *
 * 供給元のドキュメントを持たない効果——アクトのプリセット・その場で組んだ効果——も
 * 同じ経路に乗せるための入口。由来 uuid が無い場合は `grantedFrom` を刻まない
 * (どこにも紐づかない一回性の効果である、という事実をそのまま記録する)。
 *
 * @param {object} source 効果データ(書き換えない)
 * @param {?string} [sourceUuid] 由来の効果の uuid(あれば)
 * @returns {object} createEmbeddedDocuments("ActiveEffect", ...) 用のデータ
 */
export function buildGrantedEffectDataFrom(source, sourceUuid = null) {
    const clone = globalThis.foundry?.utils?.deepClone ?? structuredClone;
    const data = clone(source ?? {});
    delete data._id;
    data.disabled = false;   // 付与先で有効化
    data.transfer = false;   // 付与先に直接乗る一回性のインスタンス(自動転送の供給元にしない)
    // トークン演出: コアの浮遊テキスト(+効果名)は statuses/changes が
    // 無いと出ず、トークン上のアイコンは temporary(statuses あり or 持続時間あり)でないと出ない。
    // statuses が空の効果には付与マーカーの status を注入し、コアの標準演出を全クライアントで
    // 発火させる(CONFIG.statusEffects 未登録の id は HUD パレットには出ない=バッジ表示専用)
    if (!isEnchantment(data) && !(data.statuses?.length)) data.statuses = ["tnx-applied"];
    // 由来と同一性: grantedFrom=付与コピーの印(転送の供給元にならない)・置き換えの単位。
    // effectId=重複排除の同一性。供給元に無ければ供給元の効果の ID を刻む。同じ効果(同じ ID)は
    // 使用者が違っても重複しない(の原則)。辞典から取得した技能の効果は、どのキャラクターでも同じ ID。
    // uuid(アクター・アイテムを含む)を刻むと別の使用者の〈時の氏神〉が重なるため刻まない。
    // ID の無い効果(その場で組んだ効果)だけ uuid を使う
    data.flags = data.flags ?? {};
    const f = data.flags[SYSTEM_ID] = { ...(data.flags[SYSTEM_ID] ?? {}) };
    if (f.tnxDuration === "nextCheck") f.grantInstanceId = globalThis.foundry?.utils?.randomID?.() ?? globalThis.crypto.randomUUID();
    if (sourceUuid) {
        f.grantedFrom = sourceUuid;
        if (!f.effectId) f.effectId = source?._id || sourceUuid;
    }
    delete f.applyToParent; // 付与コピーに準備先転送は無関係
    delete f.applyToEquipped; // 置き換えた部位への転送も無関係
    // 受けた場面は付与先で生成する時点に刻む(effect-config-inject.mjs の preCreateActiveEffect)。
    // 供給元(辞典の技能など)に作成時の場面が刻まれていても引き継がない
    delete f.receivedScene;
    if (isEnchantment(data)) {
        f.applyToParent = false;
        f.applyToSelf = true;
        return normalizeEffectKindData(data);
    }
    return data;
}

export function resolveUsageEffectData(actor, parentItem, usage) {
    const out = [];
    // タイミングはリスト所属で決まる(AE 側には持たせない)。
    // effects=一般(攻撃では命中時・非攻撃では全体を1リストで扱う)・damageEffects=攻撃専用のダメージ時
    const lists = [
        { refs: usage?.effects ?? [], timing: "hit" },
        { refs: usage?.damageEffects ?? [], timing: "damage" },
    ];
    for (const { refs, timing } of lists) {
        for (const ref of refs) {
            if (!ref?.effectId) continue;
            const host = (!ref.itemId || ref.itemId === parentItem?.id)
                ? parentItem
                : actor?.items?.get(ref.itemId);
            const eff = host?.effects?.get(ref.effectId);
            if (!eff) continue;
            const data = buildGrantedEffectData(eff);
            // 神業由来の印: 用途の親が神業なら付与コピーに刻む(供給元が組み合わせ側でも
            // 「神業の用途から生じた効果」であることに変わりない)。読み手は治療・
            // 打ち消しゲート(神業由来の効果は神業でしか解除できない)
            if (parentItem?.type === "miracle") data.flags[SYSTEM_ID].fromMiracle = true;
            out.push({
                name: eff.name,
                data,
                grantTarget: eff.flags?.[SYSTEM_ID]?.grantTarget === "self" ? "self" : "target",
                timing,
                // 技能の「ウェットの対象には効果がない」: その技能のエフェクトだけをウェットの対象へ付与しない
                ...(host?.type === "styleSkill" && host.system?.noEffectVsWet === true ? { noEffectVsWet: true } : {}),
                ...(isEnchantment(data) ? { enchantment: {
                    mode: eff.flags?.[SYSTEM_ID]?.applyToParent === true ? "parent"
                        : (eff.flags?.[SYSTEM_ID]?.applyToSelf === true
                            || (eff.flags?.[SYSTEM_ID]?.applyToSelf === undefined && eff.transfer !== false)) ? "self" : "drop",
                    sourceItemUuid: host.uuid,
                } } : {}),
            });
        }
    }
    return out;
}

/**
 * ペイロードの効果エントリを適用タイミングで二分する。timing 無し(旧カード互換)は
 * ダメージ時扱い。攻撃フロー専用——非攻撃用途はタイミング区分を持たず全効果を一括で扱う。
 * @param {Array<{timing?:string}>|null} effects ペイロードの効果エントリ
 * @returns {{hit:Array, damage:Array}}
 */
export function splitEffectsByTiming(effects) {
    const hit = [];
    const damage = [];
    for (const e of (effects ?? [])) (e?.timing === "hit" ? hit : damage).push(e);
    return { hit, damage };
}

/**
 * 対決判定カード(attackCheck フラグ持ち)での効果ブロックの出し分け。
 * - "attack": 攻撃。一般(命中時)効果はこのカードのボタン・ダメージ時効果はダメージカードのボタン
 * - "button": 非攻撃対決。結果カードと同じ手動ボタンを出す(適用判断は卓)
 * 判定の結果・対象の解決を待たずに常に出す。
 * @param {object|null} f attackCheck フラグ
 * @returns {"attack"|"button"}
 */
export function attackCardEffectMode(f) {
    return !f || f.isAttack !== false ? "attack" : "button";
}

/**
 * 用途使用時にターゲットしたキャラクターを確定する。付与先「対象」の効果がある用途でのみ呼ぶ。
 * 対象は起動時の対象解決(決定表駆動)で確定済みのレティクルが正——自身/単体の
 * 自動セルフでセルフバフも成立するため、「自分を対象に続行」の確認はしない。ノーターゲット
 * (対象なし群の用途)は対象なしのまま運ぶ(レティクル無しへの働きかけは基本的にできない)。
 * @returns {Array<{uuid:string, name:string}>} 現在ターゲット中の対象(重複 uuid は畳む)
 */
export function captureUsageTargets() {
    const targeted = currentTargetActors();
    const byUuid = new Map(targeted.map(a => [a.uuid, { uuid: a.uuid, name: a.name }]));
    return [...byUuid.values()];
}

/**
 * アイテム着地の付与先を選択する。候補1件は無確認でそのまま返す。
 * @param {Actor} actor 付与先アクター
 * @param {Item[]} candidates 候補(1件以上)
 * @param {string} effectName 効果名(ダイアログ表示用)
 * @returns {Promise<Item|null>} null=キャンセル
 */
/**
 * 付けるBSの制御値を付ける人に指定させる(剣気放出・ダーティファイト)。キャンセル・×は null(山札から引く)。
 * @param {string} effectName
 * @param {string} kind BSの種別
 * @param {?Actor} targetActor
 * @returns {Promise<?string>} reason / passion / life / mundane
 */
async function pickConditionAbility(effectName, kind, targetActor) {
    const label = CONDITION_KINDS[kind]?.label ?? kind;
    const ABIL = [["reason", "♠", "理性"], ["passion", "♣", "感情"], ["life", "♥", "生命"], ["mundane", "♦", "外界"]];
    const picked = await ChoiceButtonDialog.prompt({
        title: `「${effectName}」で${targetActor?.name ?? ""}に与える［BS：${label}］の制御値（キャンセルで山札から引く）`,
        width: 360,
        groups: [{ label: "", options: ABIL.map(([value, prefix, body]) => ({ value, prefix, body })) }],
    });
    return ABIL.some(([a]) => a === picked) ? picked : null;
}

async function pickGrantItem(actor, candidates, effectName) {
    if (candidates.length === 1) return candidates[0];
    const esc = foundry.utils.escapeHTML;
    const options = candidates
        .map(i => `<option value="${i.id}">${esc(i.name)}</option>`)
        .join("");
    const picked = await foundry.applications.api.DialogV2.prompt({
        window: { title: "効果の付与先" },
        classes: ["tokyo-nova", "tnx-dialog"],
        content: `<p>「${esc(effectName)}」を付与するアイテムを選択（対象: ${esc(actor?.name ?? "")}）:</p>`
            + `<div class="form-group"><select name="itemId">${options}</select></div>`,
        ok: {
            label: "付与",
            icon: "fas fa-check",
            callback: (_event, button) => button.form.elements.itemId.value,
        },
        modal: true,
        rejectClose: false,
    });
    return picked ? actor.items.get(picked) ?? null : null;
}

/**
 * 付与コピーを生成する。同じ供給元(flags.grantedFrom・無ければ同一性 flags.effectId)の既存付与が居れば
 * **置き換えリフレッシュ**(同一効果は重複しない一般原則の付与形)。stackable は常に新規に並ぶ。
 * 別の使用者の同じ効果は置き換えずに並べる。適用は同一性ごとに最も大きい1つなので重ならず、
 * 弱い付与が強い付与を上書きすることもない。
 * @param {Document} doc 付与先(Actor または Item)
 * @param {object} data AE 生成データ
 */
export async function createOrRefreshGrant(doc, data, { match = null } = {}) {
    if (data.flags?.[SYSTEM_ID]?.tnxDuration === "nextCheck") {
        data = foundry.utils.deepClone(data);
        data.flags[SYSTEM_ID].grantInstanceId = globalThis.foundry?.utils?.randomID?.() ?? globalThis.crypto.randomUUID();
    }
    const f = data.flags?.[SYSTEM_ID] ?? {};
    await dispelOnGrant(doc, f);
    if ((f.grantedFrom || f.effectId) && f.stackable !== true) {
        const existing = doc.effects?.find(e => (f.grantedFrom
            ? e.flags?.[SYSTEM_ID]?.grantedFrom === f.grantedFrom
            : e.flags?.[SYSTEM_ID]?.effectId === f.effectId) && (!match || match(e)));
        if (existing) {
            await existing.update(foundry.utils.deepClone(data));
            return;
        }
    }
    await doc.createEmbeddedDocuments("ActiveEffect", [foundry.utils.deepClone(data)]);
}

/**
 * 付ける効果に「付けたときに解除する効果」(flags.dispelEffectsFrom＝技能・アイテムの識別キー)があれば、
 * 付け先のキャラクターに付いている、その技能・アイテムで付いた効果を消す(デビルメイクライ「効果中の《血脈》を解除する」)。
 */
async function dispelOnGrant(doc, f) {
    if (!f?.dispelEffectsFrom || doc?.documentName !== "Actor") return;
    const ids = grantedEffectIdsFrom(doc, f.dispelEffectsFrom);
    if (ids.length) await doc.deleteEmbeddedDocuments("ActiveEffect", ids);
}

/**
 * 1エントリを付与先アクター(またはそのアイテム)へ付与する。置き換えの設定があれば、付与先が
 * 決まった時点で値の式を数値に置き換える。
 * @param {Actor} targetActor
 * @param {{name:string, data:object, self?:boolean, grantTarget?:string}} entry self・grantTarget="self"＝使った人が自分に付ける効果
 * @param {{sourceActor?:Actor|null, result?:object|null, record?:object|null}} [replacement] 置き換えに使う使用者と判定結果、付けたカードの攻撃の記録
 * @returns {Promise<true|"skip"|"cancel">} skip=候補なし(通知済み)・cancel=選択キャンセル
 */
export async function grantUsageEffect(targetActor, entry, replacement = {}) {
    // 付ける状態の強度を式で決める(猛毒の金貨＝消費した報酬点)。使用者の値と付けたカードの判定結果で数にする
    const source = replacement.sourceActor ?? null;
    const formulaData = grantSourceFormulaData(entry.data, { sourceActor: source, result: replacement.result ?? null });
    // 判定のカードで決めるBS(大音声)・ダメージを治療するまで回復しないBS(凶刃)の値も、付けるときに入れる
    let withMagnitude = applyConditionGrantContext(replaceConditionMagnitudeFormulas(entry.data, (f) => evaluateFormulaSync(f, formulaData)),
        { result: replacement.result ?? null, damageMessageId: replacement.damageMessageId ?? null });
    // 付ける状態の強度に、使用者の「与える」と付与先の「受ける」加算を足す。修正の行の条件は、付けた攻撃の武器と
    // 付けた元の効果がスタイル技能のものかで読む(Lポイズン)
    const sourceItem = grantSourceItem(entry.data);
    const magnitudeContext = { ...attackRecordContext(replacement.record ?? null), attacker: source,
        grantFromStyleSkill: sourceItem?.type === "styleSkill" };
    // 付ける人が制御値を指定するBS(剣気放出・ダーティファイト)。指定しなければ山札から引く
    for (const { kind, when } of conditionAbilityChoices(withMagnitude)) {
        if (when && !conditionTextMet(when, { bearer: sourceItem ?? source }, magnitudeContext)) continue;
        const ability = await pickConditionAbility(entry.name, kind, targetActor);
        if (ability) withMagnitude = setConditionAbility(withMagnitude, kind, ability);
    }
    // 付けるときに山札から1枚引く効果(ニンギョウ焼き): 引いたカードに合う行だけを残す。引けなければ付けない
    if (drawsOnGrant(withMagnitude)) {
        const card = await drawCardWithJoker();
        if (!card) {
            ui.notifications.warn(`「${entry.name}」のカードを引けなかったため、効果を付けませんでした。`);
            return "skip";
        }
        withMagnitude = applyDrawnCard(withMagnitude, card);
        const SUIT = { spade: "♠", club: "♣", heart: "♥", diamond: "♦" };
        await ChatMessage.create({ speaker: source ? ChatMessage.getSpeaker({ actor: source }) : undefined,
            content: `<p>「${foundry.utils.escapeHTML(entry.name)}」で山札から引いたカード: ${SUIT[card.suit] ?? ""}${card.value}${card.wild ? "（ワイルドカード指定）" : ""}</p>` });
    }
    entry = { ...entry, data: applyConditionMagnitudeMods(withMagnitude, {
        dealt: source ? collectActorEffectBuffs(source) : [],
        taken: targetActor ? collectActorEffectBuffs(targetActor) : [],
        evaluateDealt: source ? createEffectBonusEvaluator(source) : Number,
        evaluateTaken: targetActor ? createEffectBonusEvaluator(targetActor) : Number,
        context: magnitudeContext }) };
    // 付ける相手の技能・アイテムから選ぶ(結縁「対象が取得している〈コネ〉ひとつを選択する」・アジャスト)
    const tdef = targetChoiceDef(entry.data);
    if (tdef) {
        const opts = choiceOptions(tdef, targetActor);
        if (!opts.length) {
            ui.notifications.warn(`「${entry.name}」で選ぶ${tdef.label || "技能・アイテム"}を「${targetActor?.name ?? ""}」が持っていません。`);
            return "skip";
        }
        const picked = await pickMultiple(`「${entry.name}」で選ぶ${tdef.label || "技能・アイテム"}（${targetActor?.name ?? ""}）`,
            opts.map(o => ({ id: o.value, name: o.label })));
        if (picked === null) return "cancel";
        if (!picked.length) {
            ui.notifications.warn(`「${entry.name}」で選ぶ${tdef.label || "技能・アイテム"}を選ばなかったため、付けませんでした。`);
            return "skip";
        }
        entry = { ...entry, data: applyTargetChoice(entry.data, picked.slice(0, 1)) };
    }
    const self = entry.self === true || entry.grantTarget === "self";
    const landingContext = { sourceItem, usedIds: magnitudeContext.weaponIds };
    // ［故障］［破壊］の行は、効果としては残さず、アウトフィットのフラグを入れる。効果が終わるときの行は、
    // 決まったアウトフィットを id で指す行にして、キャラクターに付ける効果に残す
    let endRows = [];
    const { marks, rest } = splitOutfitStatusChanges(changesOf(entry.data));
    if (marks.length) {
        const marked = await markOutfitStatus(targetActor, marks, { name: entry.name, self, context: landingContext });
        if (!marked) return "cancel";
        endRows = marked;
        if (!rest.length && !endRows.length && !getConditionKinds(entry.data).length) return true;
        entry = { ...entry, data: withChanges(entry.data, rest) };
    }
    // 自分に付ける効果の行の、攻撃に使った武器・元のオプションの準備先などの条件は、付けるときに決めておく
    if (self) entry = { ...entry, data: withChanges(entry.data, resolveLandingRows(rest, targetActor?.items, landingContext)) };
    // 着地は**付与先の所持アイテムの種別**で決まる: 技能・神業だけを狙うペイロードは
    // アクターへ着地し、遠隔適用で実効値に届く(付与先を選ばせない・持続の失効掃引にも乗る)
    const changes = changesOf(entry.data);
    const landing = isEnchantment(entry.data) ? "item" : analyzeGrantLanding(changes, targetActor?.items, { self });
    if (landing === "item") {
        const candidates = itemGrantCandidates(targetActor?.items ?? [], changes, landingContext);
        if (!candidates.length) {
            ui.notifications.warn(`「${entry.name}」の付与先になれるアイテムが「${targetActor?.name ?? ""}」にありません。`);
            return "skip";
        }
        const item = await pickGrantItem(targetActor, candidates, entry.name);
        if (!item) return "cancel";
        const data = applyGrantReplacement(foundry.utils.deepClone(entry.data),
            { ...replacement, targetActor, targetBearer: item });
        await createOrRefreshGrant(item, withChanges(data, rewriteGrantChangesForItem(changesOf(data))));
        // 効果が終わるときに［故障］［破壊］にする行は、キャラクターの側に残す
        if (endRows.length) await createOrRefreshGrant(targetActor, withChanges(entry.data, endRows));
        // 成功報告の通知は出さない(不成立の警告のみ残す)
        return true;
    }
    // ［BS：捕縛］: 付けるときに相手の武器(と生身)を複数選び、選んだ武器ごとに付ける。
    // 同じ供給元でも武器が違えば別の捕縛として並べる(同じ武器なら置き換え)
    if (hasWeaponCondition(entry.data)) {
        const ids = await pickMultiple(`「${entry.name}」の対象（${targetActor?.name ?? ""}）`,
            captureWeaponChoices(targetActor?.items ?? []));
        if (ids === null) return "cancel";
        const data = applyGrantReplacement(entry.data, { ...replacement, targetActor });
        for (const d of captureGrantDataList(data, ids)) {
            const weapon = d.flags?.[SYSTEM_ID]?.conditions?.capture?.targetWeapon ?? "";
            await createOrRefreshGrant(targetActor, d,
                { match: e => (e.flags?.[SYSTEM_ID]?.conditions?.capture?.targetWeapon ?? "") === weapon });
        }
        return true;
    }
    await createOrRefreshGrant(targetActor, applyGrantReplacement(withChanges(entry.data, [...changes, ...endRows]), { ...replacement, targetActor }));
    return true;
}

/** 効果データの行。 */
const changesOf = (data) => data?.system?.changes ?? data?.changes ?? [];

/** 行を入れ替えた効果データ(元のデータは変えない)。 */
function withChanges(data, changes) {
    return Array.isArray(data?.system?.changes) || !Array.isArray(data?.changes)
        ? { ...data, system: { ...(data?.system ?? {}), changes } } : { ...data, changes };
}

/**
 * 複数選ぶダイアログ。選んだ id の配列(0件もある)、閉じたら null。
 * @param {string} title
 * @param {Array<{id:string, name:string}>} choices
 * @returns {Promise<string[]|null>}
 */
async function pickMultiple(title, choices) {
    const esc = foundry.utils.escapeHTML;
    const rows = choices.map((c, i) => `<label class="tnx-effect-target-row"><input type="checkbox" name="pick" value="${i}"><span>${esc(c.name)}</span></label>`).join("");
    const picked = await foundry.applications.api.DialogV2.prompt({
        window: { title },
        classes: ["tokyo-nova", "tnx-dialog"],
        content: `<div class="tnx-select-dialog">${rows}</div>`,
        ok: {
            label: "決定",
            icon: "fas fa-check",
            callback: (_event, button) => [...button.form.querySelectorAll('input[name="pick"]:checked')].map(b => choices[Number(b.value)].id),
        },
        modal: true,
        rejectClose: false,
    });
    return Array.isArray(picked) ? picked : null;
}

/**
 * 効果の［故障］／［破壊］の行に当てはまるアウトフィットを決めて、フラグを入れる。自分に付ける効果の分類・識別キーの行は
 * 当てはまるものすべて。相手に付けるときと、素のキーの行は、付ける人が当てはまるものから複数選ぶ。
 * すべて決まってから書き換える(途中でやめたら何も書き換えない)。
 * @param {Actor} actor 付ける先
 * @param {Array<{kind:string, atEnd:boolean, parsed:object}>} marks
 * @param {{name:string, self:boolean, context:object}} options
 * @returns {Promise<Array<object>|null>} 効果が終わるときの行(キャラクターに付ける効果に残す)。やめたら null
 */
async function markOutfitStatus(actor, marks, { name, self, context }) {
    const now = [];
    const endRows = [];
    for (const [kind, { label }] of Object.entries(OUTFIT_STATUS_GRANTS)) {
        for (const atEnd of [false, true]) {
            const rows = marks.filter(m => m.kind === kind && m.atEnd === atEnd);
            if (!rows.length) continue;
            const candidates = outfitStatusTargets(actor?.items, rows, context);
            if (!candidates.length) {
                ui.notifications.warn(`「${name}」で${label}にするアウトフィットが「${actor?.name ?? ""}」にありません。`);
                continue;
            }
            const ids = self && !rows.some(m => m.parsed.scope === "self") ? candidates.map(i => i.id)
                : await pickMultiple(`「${name}」で${atEnd ? "効果が終わるときに" : ""}${label}にするアウトフィット（${actor.name}）`,
                    candidates.map(i => ({ id: i.id, name: i.name })));
            if (ids === null) return null;
            if (atEnd) endRows.push(...outfitStatusAtEndRows(kind, ids));
            else if (ids.length) now.push({ targetUuid: actor.uuid, kind, itemIds: ids });
        }
    }
    for (const data of now) {
        if (game.user.isGM || actor.isOwner) { await applyDelegatedOutfitStatus(data); continue; }
        // 相手を書き換える権限が無ければ、神業の破壊と同じく RL に代行させる
        try { await requestAuthority("outfitStatus", data, applyDelegatedOutfitStatus); }
        catch (error) { ui.notifications.warn(`適用を依頼できませんでした（${error?.message ?? error}）。`); }
    }
    return endRows;
}

/**
 * アウトフィットを［故障］／［破壊］にする書き込み(RL の代行の受け口を兼ねる)。
 * 誰でも「効果を適用」を押せるため、要求者の所有権は問わない(神業の破壊と同じ)。
 * @param {{targetUuid:string, kind:string, itemIds:string[]}} data
 */
export async function applyDelegatedOutfitStatus(data, _user) {
    const resolved = await fromUuid(data?.targetUuid).catch(() => null);
    const actor = resolved?.actor ?? resolved;
    if (!actor?.items) throw new Error("相手が見つかりません。");
    const allowed = new Set([...actor.items].filter(i => isOutfitItem(i) && !isOutfitServiceImmune(i.system)).map(i => i.id));
    const updates = outfitStatusUpdates(data.kind, (data.itemIds ?? []).filter(id => allowed.has(id)));
    if (updates.length) await actor.updateEmbeddedDocuments("Item", updates);
}

/**
 * 効果の適用先を攻撃・対決判定のカードの対象リストから解決する。
 * チェックの付いた対象のみ(targetIncludedOf)。**カバー宣言済みの対象はカバーした側へ付け替える**
 * (「カバー時は効果もダメージもカバー側」裁定)。カバーした側が自分も対象なら1件に畳む。
 * @param {Array<{uuid:string,name:string,state:string,included?:boolean,coveredBy?:{uuid:string,name:string}}>|null} targets
 * @param {{opposed?:boolean}} [opts]
 * @returns {Array<{uuid:string, name:string}>}
 */
export function includedEffectTargetRefs(targets, { opposed = true } = {}) {
    const out = [];
    for (const t of (targets ?? [])) {
        if (!t || !targetIncludedOf(t, { opposed })) continue;
        const ref = t.coveredBy
            ? { uuid: t.coveredBy.uuid, name: t.coveredBy.name }
            : { uuid: t.uuid, name: t.name };
        if (!out.some(r => r.uuid === ref.uuid)) out.push(ref);
    }
    return out;
}

/**
 * 効果エントリ群を対象群へ付与する共通ループ(押下者の権限で付与・権限が無い対象は警告)。
 * @param {Array<{uuid:string, name:string}>} refs 適用先
 * @param {Array<{name:string, data:object}>} entries 効果エントリ(データ持ちのみ渡す)
 * @param {{sourceActor?:Actor|null, message?:ChatMessage|null}} [replacement] 置き換えに使う使用者と付与したカード
 * @returns {Promise<{cancelled:boolean}>} cancelled=アイテム着地の付与先選択がキャンセルされた
 */
async function grantEffectsToRefs(refs, entries, { sourceActor = null, message = null } = {}) {
    let cancelled = false;
    const denied = [];
    for (const ref of refs) {
        const resolved = await fromUuid(ref.uuid).catch(() => null);
        const actor = resolved?.actor ?? resolved;
        if (!actor?.createEmbeddedDocuments) continue;
        // 相手を操作できなくても、アウトフィットを［故障］［破壊］にするだけの効果は RL に代行させて付ける
        const list = game.user.isGM || actor.isOwner ? entries : entries.filter(e => onlyMarksOutfits(e.data));
        if (list.length < entries.length) denied.push(actor.name ?? ref.name);
        const replacement = { sourceActor, result: grantCheckResult(message, ref.uuid),
            // ダメージのカードから付けたとき、そのカード(凶刃「ダメージを治療するまで回復しない」)
            damageMessageId: message?.getFlag?.(SYSTEM_ID, "damageRoll") ? message.id : null,
            // 付けたカードの攻撃の記録(BSの強度への修正の条件 weapon.*)
            record: message?.getFlag?.(SYSTEM_ID, "attackCheck") ?? message?.getFlag?.(SYSTEM_ID, "damageRoll") ?? null };
        for (const e of list) {
            // 付ける相手を絞った行(連動して付ける効果の対象の条件。メイクバディ「他人を対象にした」)
            if (!entryAppliesTo(e, ref.uuid)) continue;
            if (await grantUsageEffect(actor, e, replacement) === "cancel") cancelled = true;
        }
    }
    if (denied.length) {
        ui.notifications.warn(`${denied.map(n => `「${n}」`).join("・")}への効果付与は対象の操作者（か RL）が行います。`);
    }
    return { cancelled };
}

/** アウトフィットを今［故障］／［破壊］にする行だけの効果か(付ける先に効果を作らない)。 */
function onlyMarksOutfits(data) {
    const { marks, rest } = splitOutfitStatusChanges(changesOf(data));
    return marks.length > 0 && !rest.length && marks.every(m => !m.atEnd) && !getConditionKinds(data).length;
}

/**
 * アイテムを使ったのと同じ効果を、キャラクターに付ける(ダメージの代わりに与える。グラスBEE)。効果を持つ最初の用途の
 * 「適用される効果」を、付ける先がだれでも付ける(ドラッグの「自分」の効果を対象に付ける)。
 * @param {Actor} targetActor 付ける先
 * @param {Actor} sourceActor 使った人(アイテムの持ち主)
 * @param {Item} item 使ったのと同じ効果を出すアイテム
 * @param {{message?:?ChatMessage, extraFlags?:object}} [options]
 * @returns {Promise<string[]>} 付けた効果の名前
 */
export async function grantItemUsageEffectsTo(targetActor, sourceActor, item, { message = null, extraFlags = {} } = {}) {
    const usage = (item?.system?.actions ?? []).find(a => (a?.effects ?? []).length);
    if (!targetActor || !usage) return [];
    const names = [];
    for (const e of resolveUsageEffectData(sourceActor, item, { ...usage, damageEffects: [] })) {
        if (!e?.data || isEnchantment(e.data)) continue;
        Object.assign(e.data.flags[SYSTEM_ID], extraFlags);
        const replacement = { sourceActor, result: null, damageMessageId: message?.id ?? null,
            record: message?.getFlag?.(SYSTEM_ID, "damageRoll") ?? null };
        if (await grantUsageEffect(targetActor, e, replacement) !== "cancel") names.push(e.name);
    }
    return names;
}

/**
 * 用途の付与効果ペイロードを作る(結果カードのフラグに載せる形)。効果が無ければ null(何もしない)。
 * 代償効果(grantTarget="self")もペイロードで運び、「効果を適用」押下時に通常効果と**同時に**
 * 使用者へ付与する(解決時の即時自動付与はない=自動付与はどこにも無い)。
 * @param {object} [options]
 * @param {Array<{uuid:string,name:string}>|null} [options.targetOverride] 対象を確定済みで渡す
 *   (非 null なら現在のレティクルを読まずこの配列を対象にする)。リアクションで攻撃者を
 *   対象にする用途(リアクションの対象は「なし」=攻撃者へ返す)。空配列=対象なし。
 * @returns {Promise<{effects:Array, targets:Array, sourceActorUuid:?string}|null>}
 */
export async function prepareUsageEffectPayload(actor, parentItem, usage, { targetOverride = null } = {}) {
    const entries = resolveUsageEffectData(actor, parentItem, usage);
    if (!entries.length) return null;
    const targetEntries = entries.filter(e => e.grantTarget === "target");

    // 通常効果があるときだけターゲットを読む(起動時の対象解決=決定表駆動で確定済みの
    // レティクルが正)。targetOverride(リアクション=攻撃者)が渡されていればそれを対象にする。
    let targets = [];
    if (targetEntries.length) {
        targets = targetOverride !== null ? targetOverride : captureUsageTargets();
    }

    return {
        // timing を必ず載せる(落とすと splitEffectsByTiming が全てダメージ時と
        // 見なし、命中時効果がダメージ適用時に付与される)。self=代償効果の印
        effects: entries.map(e => ({ name: e.name, data: e.data, timing: e.timing,
            ...(e.enchantment ? { enchantment: e.enchantment } : {}),
            ...(e.noEffectVsWet ? { noEffectVsWet: true } : {}),
            ...(e.grantTarget === "self" ? { self: true } : {}) })),
        targets,
        sourceActorUuid: actor?.uuid ?? null, // 代償効果の適用先=使用者
        // 「ウェットの対象には効果がない」: ウェットの対象行は付与から外す
        // (トレイに注記つきで残す=黙って消さない)。代償効果(自分)には効かせない
        ...(usage?.noEffectVsWet === true ? { noEffectVsWet: true } : {}),
    };
}

/**
 * 効果セクションの描画/適用に使う文脈をカードの種別から解決する。
 * - 攻撃カード(attackCheck): 命中時(hit)エントリのみ。判定の結果・対象の解決を待たずに出す。ダメージ時エントリはダメージカードが担う。
 *   対象のあるカードの対象行=対象の行でチェックの付いた対象(カバーはカバー側へ付け替え)。
 *   この欄にはチェックボックスを置かない(mode="fixed")。
 * - ダメージカード(damageRoll): 対象行=カードの対象(カバー展開済み)。チェックはその場限り(mode="local")。
 * - それ以外(判定結果/用途使用/リアクション/移動): 対象行=ペイロードの対象。この行のチェックが
 *   判定・宣言の対象のチェックで、変えた値はペイロードの対象の included に保存する(mode="persist")。
 * 旧カード互換: データ持ちエントリが無いペイロード(旧・自分のみカード)は何も出さない。
 * 旧 applied/hitApplied 等の適用済みフラグは読まない(カードは状態を主張しない)。
 * @param {ChatMessage} message
 * 対象の行が無いカード(hasTargetRows=false)は、押した時点で押した人がターゲットしているキャラクターへ適用する。
 * @returns {{entries:Array, refs:Array<{uuid:string,name:string}>, mode:"fixed"|"local"|"persist", hasTargetRows:boolean, sourceActorUuid:?string}|null}
 *   null=このカードには効果セクションを出さない
 */
function usageEffectTrayContext(message) {
    const payload = message.getFlag(SYSTEM_ID, "usageEffects");
    if (!(payload?.effects ?? []).some(e => e?.data)) return null;
    // 打ち消された効果(神業《チャイ》《平和》)はトレイごと消える(データには negatedBy が残る)
    if (payload.negatedBy) return null;

    let entries = payload.effects;
    // 対象行: 判定・宣言の対象(ペイロード)。チェックは対象の included に保存する
    let refs = (payload.targets ?? []).map((t, index) => ({ ...t, index, checked: targetIncludedOf(t, { opposed: false }) }));
    let mode = "persist";
    // 対象の行があるか。無いカードは、押した時点で押した人がターゲットしているキャラクターへ適用する
    let hasTargetRows = refs.length > 0;
    const attackF = message.getFlag(SYSTEM_ID, "attackCheck");
    const damageF = message.getFlag(SYSTEM_ID, "damageRoll");
    if (attackF) {
        const cardMode = attackCardEffectMode(attackF);
        // 命中時効果はこのカード。判定の結果・対象の解決を待たずに出す
        if (cardMode === "attack") entries = splitEffectsByTiming(payload.effects).hit;
        // 対象のあるカードは、対象の行のチェックが適用先(この欄はチェックボックスを持たない)
        if (attackF.targets?.length) {
            refs = includedEffectTargetRefs(attackF.targets, { opposed: true });
            mode = "fixed";
            hasTargetRows = true;
        } else if (cardMode === "attack") {
            refs = [];
            hasTargetRows = false;
        }
    } else if (damageF?.targets?.length) {
        refs = damageF.targets.map(t => ({ ...t, checked: true }));
        mode = "local";
        hasTargetRows = true;
    }
    // 付ける条件(flags.grantConditions)を攻撃の記録で見て、合わない効果は出さない・付けない(〈雷電〉＝“生身”の攻撃だけ)
    const record = damageF ?? attackF;
    // 武器の分類の条件(weapon.cat.*。核酸毒＝生体装備)は攻撃した人の持ち物で読む
    if (record) {
        let attacker = null;
        try { attacker = record.attackerUuid ? globalThis.fromUuidSync?.(record.attackerUuid, { strict: false }) ?? null : null; } catch { attacker = null; }
        attacker = attacker?.actor ?? attacker;
        entries = entries.filter(e => !e?.data || grantConditionsMet(e.data, { ...attackRecordContext(record), attacker }));
    }
    if (!entries.some(e => e?.data)) return null;
    // 「ウェットの対象には効果がない」(noEffectVsWet): ウェットの対象行に印を付ける
    // (トレイでグレーアウト+注記・適用からも除外。判定時点でなく描画/押下時点の状態で判定)。
    // 技能の同名の設定はその技能の効果だけに効く: 付与する効果がすべてそうなら行ごと外し、
    // 一部なら行は残して、その効果だけをウェットの対象へ付与しない(wet の印)
    const targetEntries = entries.filter(e => e?.data && !isEnchantment(e.data) && e.self !== true);
    const allGated = payload.noEffectVsWet === true
        || (targetEntries.length > 0 && targetEntries.every(e => e.noEffectVsWet === true));
    const anyGated = allGated || entries.some(e => e?.noEffectVsWet === true);
    return {
        entries,
        mode,
        refs: refs.map(t => {
            const wet = anyGated && isWetTargetRef(t.uuid);
            return { uuid: t.uuid, name: t.name, checked: mode === "fixed" ? true : t.checked !== false,
                ...(Number.isInteger(t.index) ? { index: t.index } : {}),
                ...(mode === "fixed" ? { fixed: true } : {}), ...(mode === "persist" ? { persist: true } : {}),
                ...(wet ? { wet: true } : {}), ...(wet && allGated ? { wetBlocked: true } : {}) };
        }),
        allGated,
        anyGated,
        hasTargetRows,
        sourceActorUuid: payload.sourceActorUuid ?? null,
    };
}

/**
 * 対象行の uuid がウェットのアクターを指すか(同期解決・解決不能は false=ゲートしない)。
 * @param {string} uuid
 * @returns {boolean}
 */
function isWetTargetRef(uuid) {
    if (!uuid) return false;
    let doc = null;
    try { doc = fromUuidSync(uuid); } catch { return false; }
    return isWetActor(doc?.actor ?? doc);
}

/**
 * 結果カード(判定結果/攻撃/ダメージ/用途使用)に効果セクション(トレイ)を描画する。
 * `renderChatMessageHTML` フックから呼ぶ。フラグ `usageEffects` を持つカードにのみ効く。
 *
 * D&D 5e のトレイに倣った形:
 * - 「効果」見出しで開閉する折りたたみ。初期=展開・「効果を適用」押下で畳む。折りたたみは
 *   クライアントローカルの見た目だけで、適用しても**メッセージは書き換えない**(適用済み
 *   フラグを持たない=適用の正本は対象アクター上の AE。再展開でいつでも押し直せる=
 *   誤適用・未適用のやり直しを塞がない。非スタッカブルは置き換えリフレッシュで二重にならない)。
 * - 対象行=チェックボックス(既定オン)。除外ダイアログは使わず、カード常設の行で切り替える。
 */
export async function renderUsageEffectButton(message, html) {
    const ctx = usageEffectTrayContext(message);
    if (!ctx) return;

    // 差し込み先: 既存のカード本文の末尾(専用の器があればそこ、無ければカード直下)
    const host = html.querySelector(".tnx-usage-effect-area")
        ?? html.querySelector(".tnx-card")
        ?? html;
    // 二重描画防止
    if (host.querySelector(".tnx-usage-effect-block")) return;

    const block = document.createElement("div");
    block.className = "tnx-usage-effect-block";
    block.innerHTML = await foundry.applications.handlebars.renderTemplate(
        "systems/tokyo-nova-axleration/templates/parts/usage-effect-tray.hbs",
        {
            targets: ctx.entries.some(e => !isEnchantment(e.data)) ? ctx.refs : [],
            effects: ctx.entries.filter(e => e?.data)
                .map(e => ({ name: e.name, self: !isEnchantment(e.data) && e.self === true,
                    // 技能の「ウェットの対象には効果がない」で、行は残るウェットの対象へ付与しない効果
                    wetBlocked: e.noEffectVsWet === true && !ctx.allGated && ctx.refs.some(r => r.wet) })),
            hasEnchantmentDrop: ctx.entries.some(e => e.enchantment?.mode === "drop"),
            enchantmentTargetName: message.getFlag(SYSTEM_ID, "enchantmentTarget")?.name ?? "",
            hasApplyButton: ctx.entries.some(e => !isEnchantment(e.data) || e.enchantment?.mode !== "drop"),
        });
    const drop = block.querySelector('[data-drop-area="enchantment"]');
    drop?.addEventListener("dragover", event => event.preventDefault());
    drop?.addEventListener("drop", async event => {
        event.preventDefault();
        event.stopPropagation();
        let data;
        try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
        if (data?.type !== "Item" || !data.uuid) return;
        await requestEnchantmentGrant(message, data.uuid);
    });
    block.querySelector('[data-action="trayToggle"]')
        ?.addEventListener("click", async () => {
            // 打ち消し待ちなら見出しクリックは「効果の適用をキャンセル」の発動点(畳まない)
            if (TnxCheckFlow.peekAchievementAction("negate")) {
                const { handleNegateTrayClick } = await import("./miracle-flow.mjs");
                await handleNegateTrayClick(message);
                return;
            }
            block.classList.toggle("collapsed");
        });
    block.querySelector('[data-action="trayApply"]')
        ?.addEventListener("click", () => applyUsageEffectsFromTray(message, block));
    // 判定・宣言の対象のチェック: 変えた値を対象の included に保存する
    if (ctx.mode === "persist") {
        for (const box of block.querySelectorAll(".tnx-effect-target-row input[data-index]")) {
            box.addEventListener("change", () => saveTargetIncluded(message, Number(box.dataset.index), box.checked));
        }
    }
    host.appendChild(block);
}

/** 用途の対象のチェックを保存する(カードを書き換えられなければ RL へ依頼)。 */
async function saveTargetIncluded(message, index, included) {
    const payload = message.getFlag(SYSTEM_ID, "usageEffects");
    const targets = foundry.utils.deepClone(payload?.targets ?? []);
    if (!targets[index]) return;
    targets[index].included = included;
    await TnxSocketHandler.applyMessagePatch(message, { [`flags.${SYSTEM_ID}.usageEffects.targets`]: targets });
}

/**
 * 「効果を適用」: チェック済みの対象行へ通常効果を付与し、**同時に**代償効果(self)を使用者へ
 * 付与する(代償は単独のボタンを持たず主効果の適用に同乗する)。
 * 付与は対象それぞれの所有者/GM の権限で行い、権限が無い対象は警告してスキップ。
 * エントリは押下時点のカード状態から解決し直し、対象はチェックの入った行から読む
 * (攻撃カードはフラグ更新で行ごと再描画されるため常に現在の命中対象)。
 * 完了でセクションを畳む(ローカル)。アイテム着地の選択キャンセル時は畳まない(やり直せる)。
 * 適用の可視化は Foundry 標準のトークン演出に任せ、成功報告の文言・通知は出さない
 * (状態はカードでなくアクターが正本)。
 */
async function applyUsageEffectsFromTray(message, block) {
    const ctx = usageEffectTrayContext(message);
    if (!ctx) return;
    const targetEntries = ctx.entries.filter(e => e?.data && !isEnchantment(e.data) && e.self !== true);
    const selfEntries = ctx.entries.filter(e => e?.data && !isEnchantment(e.data) && e.self === true);
    // 対象の行が無いカードは、押した時点で押した人がターゲットしているキャラクターへ適用する
    let refs = ctx.refs;
    let picked = null;
    if (!ctx.hasTargetRows && targetEntries.length) {
        refs = currentTargetActors().map(a => {
            const wet = ctx.anyGated && isWetTargetRef(a.uuid);
            return { uuid: a.uuid, name: a.name, ...(wet ? { wet: true } : {}), ...(wet && ctx.allGated ? { wetBlocked: true } : {}) };
        });
        if (!refs.length) { ui.notifications.warn("ターゲットしているキャラクターがいません。"); return; }
        picked = refs.map(r => ({ uuid: r.uuid, name: r.name }));
    }
    // ウェット無効(noEffectVsWet)の対象行はチェック不能だが、押下時点の状態でも除外する(二重ガード)
    const blocked = new Set(refs.filter(r => r.wetBlocked).map(r => r.uuid));
    // 攻撃・対決判定のカードは対象の行のチェック(カードに保存済み)、それ以外はこの欄のチェック
    const checked = (picked ?? (ctx.mode === "fixed" ? ctx.refs.map(r => ({ uuid: r.uuid, name: r.name }))
        : [...block.querySelectorAll(".tnx-effect-target-row input:checked")].map(cb => ({ uuid: cb.dataset.uuid, name: cb.dataset.name }))))
        .filter(r => !blocked.has(r.uuid));
    // 技能の「ウェットの対象には効果がない」: ウェットの対象へはその技能の効果を付与しない
    const wetRefs = new Set(refs.filter(r => r.wet).map(r => r.uuid));
    const dryChecked = checked.filter(r => !wetRefs.has(r.uuid));
    const wetChecked = checked.filter(r => wetRefs.has(r.uuid));
    const wetEntries = targetEntries.filter(e => e.noEffectVsWet !== true);

    let cancelled = false;
    if (ctx.entries.some(e => isEnchantment(e.data) && e.enchantment?.mode !== "drop")) {
        cancelled = !(await requestEnchantmentGrant(message, null));
    }
    const sourceDoc = ctx.sourceActorUuid ? await fromUuid(ctx.sourceActorUuid).catch(() => null) : null;
    const src = sourceDoc?.actor ?? sourceDoc;
    if (targetEntries.length && dryChecked.length) {
        cancelled = (await grantEffectsToRefs(dryChecked, targetEntries, { sourceActor: src, message })).cancelled || cancelled;
    }
    if (wetEntries.length && wetChecked.length) {
        cancelled = (await grantEffectsToRefs(wetChecked, wetEntries, { sourceActor: src, message })).cancelled || cancelled;
    }
    if (selfEntries.length && src) {
        cancelled = (await grantEffectsToRefs([{ uuid: src.uuid, name: src.name }], selfEntries, { sourceActor: src, message })).cancelled || cancelled;
    }
    if (!cancelled) block.classList.add("collapsed");
}

/** 付与操作を同一GMへ集約し、複数クライアントからの二重付与を防ぐ。 */
async function requestEnchantmentGrant(message, targetUuid) {
    const gm = game.users.activeGM;
    if (gm && gm.id !== game.user.id) {
        game.socket.emit(SOCKET_CHANNEL, { type: "enchantmentGrant", messageId: message.id, targetUuid, userId: game.user.id });
        return true;
    }
    return applyEnchantmentGrant(message.id, targetUuid, game.user.id);
}

/** アウトフィットに付ける効果の［故障］／［破壊］の行で、付けるアウトフィットのフラグを入れる。 */
async function markEnchantedOutfit(item, marks, entry) {
    for (const [kind, { label }] of Object.entries(OUTFIT_STATUS_GRANTS)) {
        const rows = marks.filter(m => m.kind === kind);
        if (!rows.length) continue;
        if (outfitStatusTargets([item], rows, { sourceItem: grantSourceItem(entry.data) }).length) {
            await item.parent.updateEmbeddedDocuments("Item", outfitStatusUpdates(kind, [item.id]));
        } else ui.notifications.warn(`「${entry.name}」では「${item.name}」を${label}にできません。`);
    }
}

/** クライアントが渡した効果データを使わず、保存済みの用途カードから付与内容を解決する。 */
export async function applyEnchantmentGrant(messageId, targetUuid, userId) {
    if (game.users.activeGM && game.users.activeGM.id !== game.user.id) return false;
    return runSerial(`enchantment:${messageId}`, async () => {
        const message = game.messages.get(messageId);
        const requester = game.users.get(userId);
        const ctx = message && usageEffectTrayContext(message);
        if (!ctx || !requester) return false;
        if (!ctx.sourceActorUuid) return false;
        const source = await fromUuid(ctx.sourceActorUuid).catch(() => null);
        const sourceActor = source?.actor ?? source;
        if (!requester.isGM && !sourceActor?.testUserPermission?.(requester, "OWNER")) return false;
        const entries = ctx.entries.filter(e => isEnchantment(e.data)
            && (targetUuid ? e.enchantment?.mode === "drop" : ["self", "parent"].includes(e.enchantment?.mode)));
        if (!entries.length) return false;
        const targets = [];
        const fixedTargets = { ...(message.getFlag(SYSTEM_ID, "enchantmentFixedTargets") ?? {}) };
        for (const entry of entries) {
            let item;
            if (targetUuid) item = await fromUuid(targetUuid).catch(() => null);
            else {
                const bearer = await fromUuid(entry.enchantment.sourceItemUuid).catch(() => null);
                if (entry.enchantment.mode === "parent" && bearer?.system?.isPrepared === false) return false;
                item = entry.enchantment.mode === "self" ? bearer : bearer?.actor?.items?.get(bearer.system?.parentItemId);
            }
            if (item?.documentName !== "Item" || !OUTFIT_TYPES.has(item.type) || item.parent?.documentName !== "Actor") {
                ui.notifications.warn("キャラクターが所持するアウトフィットを指定してください。");
                return false;
            }
            if (!game.user.isGM && (!item.isOwner || !message.isOwner)) return false;
            if (message.getFlag(SYSTEM_ID, "usageEffects")?.noEffectVsWet && isWetActor(item.parent)) return false;
            // 技能の「ウェットの対象には効果がない」: その技能の効果だけを付与しない
            if (entry.noEffectVsWet === true && isWetActor(item.parent)) continue;
            if (!targetUuid) {
                const identity = entry.data.flags?.[SYSTEM_ID]?.effectId ?? entry.enchantment.sourceItemUuid;
                if (fixedTargets[identity] && fixedTargets[identity] !== item.uuid) return false;
                fixedTargets[identity] = item.uuid;
            }
            targets.push({ entry, item });
        }
        if (targetUuid) {
            const previous = message.getFlag(SYSTEM_ID, "enchantmentTarget");
            if (previous?.uuid && previous.uuid !== targetUuid) {
                ui.notifications.warn("この用途の付与先は既に決まっています。");
                return false;
            }
            // 付与より先に宛先を確定。途中失敗時も同じ宛先へ安全に再試行できる。
            if (!previous?.uuid) await message.setFlag(SYSTEM_ID, "enchantmentTarget", { uuid: targetUuid, name: targets[0].item.name });
        } else await message.setFlag(SYSTEM_ID, "enchantmentFixedTargets", fixedTargets);
        for (const { entry, item } of targets) {
            const data = foundry.utils.deepClone(entry.data);
            const identity = data.flags?.[SYSTEM_ID]?.effectId ?? entry.enchantment.sourceItemUuid;
            const grantKey = `${message.uuid}:${identity}`;
            if (item.effects.some(e => e.flags?.[SYSTEM_ID]?.usageGrantKey === grantKey)) continue;
            data.flags[SYSTEM_ID].usageGrantKey = grantKey;
            // ［故障］［破壊］のオンの行は、効果としては残さず、付けるアウトフィットのフラグを入れる
            const rows = changesOf(data);
            await markEnchantedOutfit(item, splitOutfitStatusChanges(rows).marks.filter(m => !m.atEnd), entry);
            const left = rows.filter(c => !turnsOutfitStatusOn(parseEffectTargetKey(c?.key)?.path, c?.value));
            if (rows.length && !left.length) continue;
            await createOrRefreshGrant(item, withChanges(data, left));
        }
        return true;
    });
}
