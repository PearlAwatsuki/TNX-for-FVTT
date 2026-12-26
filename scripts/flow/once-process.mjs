/**
 * @fileoverview 「1回だけ行う処理」(rules/once-process.mjs)を、カードのボタンから行う。
 *
 * 書き換えるのは行った結果だけ(アウトフィットの［故障］［破壊］・【AR】・報酬点・技能の使用回数・今のシーンの登場目標値)で、
 * 付け先に効果は残さない。
 * ダメージは、だれが与えるダメージとも同じカードを出して、受ける人が適用する。
 * 相手を書き換える権限が無ければ、神業の破壊と同じく RL に代行させる。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { attackRecordContext, isOutfitItem, isOutfitServiceImmune } from "../data/item/helpers.mjs";
import { usesSpendUpdate } from "../data/item/uses.mjs";
import { outfitStatusUpdates } from "../rules/outfit-status-grant.mjs";
import { ONCE_PROCESS_OPTIONS, outfitStatusLabel, processOutfits, recoverableSkills, resourceUpdate } from "../rules/once-process.mjs";
import { buildRlDamageRollFlag } from "../rules/rl-grant.mjs";
import { evaluateFormulaSync } from "../rules/tnx-formula.mjs";
import { resolvedFormulaData, overrideBuffs } from "../rules/formula-overrides.mjs";
import { requestAuthority } from "../core/authority-request.mjs";
import { ListSelectionDialog } from "../ui/tnx-dialog.mjs";
import { drawCardWithJoker } from "./condition-resolution.mjs";

/** uuid(トークンの uuid も)からキャラクターを引く。無ければ null */
async function actorOf(uuid) {
    const doc = uuid ? await fromUuid(uuid).catch(() => null) : null;
    const actor = doc?.actor ?? doc;
    return actor?.items ? actor : null;
}

/**
 * 攻撃・ダメージのカードの記録から、付ける条件・処理の条件を読む文脈。武器の分類の条件(weapon.cat.*。核酸毒＝生体装備)は
 * 攻撃した人の持ち物で読む。
 * @param {object} record attackCheck・damageRoll のフラグ
 * @param {?Array<object>} [overrideRows] 攻撃の判定の、式に上書きを書いた行(〈纏気〉)。ダメージのカードは記録が持っている
 */
export function attackContextOf(record, overrideRows = record.overrideRows) {
    let doc = null;
    try { doc = record.attackerUuid ? globalThis.fromUuidSync?.(record.attackerUuid, { strict: false }) ?? null : null; } catch { doc = null; }
    const attacker = doc?.actor ?? doc;
    return { ...attackRecordContext(record), attacker, overrides: overrideBuffs(overrideRows, attacker) };
}

/** 書き換える権限があれば自分で、無ければ RL に頼んで書き換える。 */
async function writeOrRequest(actor, kind, data, handler) {
    if (game.user.isGM || actor.isOwner) return handler(data, game.user);
    try { await requestAuthority(kind, data, handler); }
    catch (error) { ui.notifications.warn(`適用を依頼できませんでした（${error?.message ?? error}）。`); }
}

/**
 * アウトフィットを［故障］／［破壊］にする書き込み(RL の代行の受け口を兼ねる)。
 * だれでもカードのボタンを押せるため、要求者の所有権は問わない(神業の破壊と同じ)。
 * @param {{targetUuid:string, kind:string, itemIds:string[]}} data
 */
export async function applyDelegatedOutfitStatus(data, _user) {
    const actor = await actorOf(data?.targetUuid);
    if (!actor) throw new Error("相手が見つかりません。");
    const allowed = new Set([...actor.items].filter(i => isOutfitItem(i) && !isOutfitServiceImmune(i.system)).map(i => i.id));
    const updates = outfitStatusUpdates(data.kind, (data.itemIds ?? []).filter(id => allowed.has(id)));
    if (updates.length) await actor.updateEmbeddedDocuments("Item", updates);
}

/**
 * 【AR】・報酬点を増減する書き込み(RL の代行の受け口を兼ねる)。残りは書き込む時点の値から計算する。
 * @param {{targetUuid:string, resource:string, amount:number}} data
 */
export async function applyDelegatedResource(data, _user) {
    const actor = await actorOf(data?.targetUuid);
    if (!actor) throw new Error("相手が見つかりません。");
    const update = resourceUpdate(actor.system, data.resource, data.amount);
    if (update) await actor.update(update);
}

/**
 * 技能の使用回数を1回分回復する書き込み(RL の代行の受け口を兼ねる)。使った回数は書き込む時点の値から計算する。
 * @param {{targetUuid:string, itemId:string}} data
 */
export async function applyDelegatedUses(data, _user) {
    const actor = await actorOf(data?.targetUuid);
    if (!actor) throw new Error("相手が見つかりません。");
    const skill = recoverableSkills({}, actor.items).find(i => i.id === data.itemId);
    if (skill) await actor.updateEmbeddedDocuments("Item", [{ _id: skill.id, ...usesSpendUpdate(skill.system, -1) }]);
}

/**
 * 今のシーンの登場目標値を増減した記録(RL の代行の受け口を兼ねる)。シーンが変われば消える(session/session-state.mjs)。
 * @param {{key:string, name:string, value:number}} data key=処理を持つ技能・アイテムの識別キー
 */
export async function applyDelegatedAppearanceTarget(data, _user) {
    const { addSceneAppearanceMod } = await import("../session/session-state.mjs");
    const mod = { key: String(data?.key ?? ""), name: String(data?.name ?? ""), value: Math.trunc(Number(data?.value) || 0) };
    if (!(await addSceneAppearanceMod(mod))) throw new Error("シーンが始まっていません");
}

/**
 * 処理を行う。選ぶこと・値はすべて決めてから書き換える(途中でやめたら何も書き換えない)。
 * @param {{name:string, process:object}} entry カードの行(name＝技能・アウトフィットの名前)
 * @param {object} context
 * @param {Array<{uuid:string, name:string}>} context.refs 処理を受ける人(自分への処理なら使用者)
 * @param {?Actor} context.sourceActor 使用者
 * @param {(uuid:string)=>?object} context.resultFor その人に対する判定の結果(式の @diff など)
 * @param {(uuid:string)=>number} context.damageFor その人に対する式の @damage
 * @param {string[]} context.weaponIds 攻撃に使った武器
 * @returns {Promise<boolean>} 行ったか
 */
export async function runOnceProcess({ name, process }, { refs, sourceActor, resultFor, damageFor, weaponIds = [] }) {
    const host = process.hostUuid ? await fromUuid(process.hostUuid).catch(() => null) : null;
    const targets = [];
    for (const ref of refs) {
        const actor = await actorOf(ref.uuid);
        if (actor) targets.push({ uuid: ref.uuid, name: actor.name ?? ref.name, actor });
    }
    if (!targets.length) return false;
    if (process.kind === "outfitStatus") return markOutfits(name, process, { targets, host, weaponIds });

    if (process.kind === "uses") return recoverUses(name, process, targets);

    const amounts = targets.map(t => process.formula === "" ? 0
        : evaluateFormulaSync(process.formula, { ...resolvedFormulaData(sourceActor, resultFor(t.uuid), host, t.actor), damage: damageFor(t.uuid) }));
    if (amounts.includes(null)) {
        ui.notifications.warn(`「${name}」の式「${process.formula}」を計算できません。`);
        return false;
    }
    if (process.kind === "resource") return changeResource(process, targets, amounts);
    if (process.kind === "appearanceTarget") return changeAppearanceTarget({ key: host?.system?.identificationKey || name, name, value: amounts[0] });
    return dealDamage(name, process, { targets, amounts, sourceActor });
}

async function markOutfits(name, process, { targets, host, weaponIds }) {
    const label = outfitStatusLabel(process.status);
    const decided = [];
    for (const { uuid, name: who, actor } of targets) {
        const { ids, choices } = processOutfits(process, { items: actor.items, host, weaponIds });
        if (choices && !choices.length) {
            ui.notifications.warn(`「${name}」で${label}にするアウトフィットが「${who}」にありません。`);
            continue;
        }
        const itemIds = choices ? await ListSelectionDialog.prompt({
            title: `「${name}」で${label}にするアウトフィット（${who}）`,
            options: choices.map(c => ({ value: c.id, label: c.name })),
            multi: true, min: 1, minMessage: `${label}にするアウトフィットを選んでください。`,
        }) : ids;
        if (itemIds === null) return false;
        decided.push({ actor, data: { targetUuid: uuid, kind: process.status, itemIds } });
    }
    for (const { actor, data } of decided) await writeOrRequest(actor, "outfitStatus", data, applyDelegatedOutfitStatus);
    return decided.length > 0;
}

async function recoverUses(name, process, targets) {
    const decided = [];
    for (const { uuid, name: who, actor } of targets) {
        const skills = recoverableSkills(process, actor.items);
        if (!skills.length) {
            ui.notifications.warn(`「${name}」で使用回数を回復できる技能が「${who}」にありません。`);
            continue;
        }
        const picked = await ListSelectionDialog.prompt({
            title: `「${name}」で使用回数を回復する技能（${who}）`,
            options: skills.map(i => ({ value: i.id, label: `〈${i.name}〉` })),
            multi: true, min: 1, max: 1, minMessage: "技能をひとつ選んでください。", maxMessage: "選べる技能はひとつです。",
        });
        if (picked === null) return false;
        decided.push({ actor, data: { targetUuid: uuid, itemId: picked[0] } });
    }
    for (const { actor, data } of decided) await writeOrRequest(actor, "processUses", data, applyDelegatedUses);
    return decided.length > 0;
}

async function changeResource(process, targets, amounts) {
    let done = false;
    for (const [i, { uuid, name: who, actor }] of targets.entries()) {
        if (!resourceUpdate(actor.system, process.resource, amounts[i])) {
            ui.notifications.warn(`「${who}」はカット進行中でないため、【AR】がありません。`);
            continue;
        }
        await writeOrRequest(actor, "processResource", { targetUuid: uuid, resource: process.resource, amount: amounts[i] }, applyDelegatedResource);
        done = true;
    }
    return done;
}

/** シーンの状態を書けるのは RL だけなので、プレイヤーが押したら RL に頼む。 */
async function changeAppearanceTarget(data) {
    try {
        if (game.user.isGM) await applyDelegatedAppearanceTarget(data);
        else await requestAuthority("appearanceTarget", data, applyDelegatedAppearanceTarget);
        return true;
    } catch (error) {
        ui.notifications.warn(`「${data.name}」で登場目標値を変えられませんでした（${error?.message ?? error}）。`);
        return false;
    }
}

/** 山札から引くカードは、対象が何人いても同じカードを使う。値が同じ対象は1枚のカードにまとめる。 */
async function dealDamage(name, process, { targets, amounts, sourceActor }) {
    let drawn = 0;
    const cards = [];
    for (let i = 0; i < (Number(process.draws) || 0); i++) {
        const card = await drawCardWithJoker();
        if (!card) return false;
        cards.push(`${{ spade: "♠", club: "♣", heart: "♥", diamond: "♦" }[card.suit] ?? ""}${card.value}`);
        drawn += card.value;
    }
    const groups = new Map();
    for (const [i, t] of targets.entries()) {
        const value = Math.max(0, Math.trunc(amounts[i]) + drawn);
        groups.set(value, [...(groups.get(value) ?? []), { uuid: t.uuid, name: t.name }]);
    }
    for (const [value, to] of groups) {
        const damageRoll = buildRlDamageRollFlag({ targets: to, category: process.category, value,
            damageType: process.irreducible ? "X" : "I", note: `「${name}」${cards.length ? `（山札 ${cards.join("・")}）` : ""}` });
        if (process.irreducible) damageRoll.noReduction = { by: name };
        await ChatMessage.create({
            content: await foundry.applications.handlebars.renderTemplate("systems/tokyo-nova-axleration/templates/chat/damage-card.hbs",
                { categoryLabel: ONCE_PROCESS_OPTIONS.category[damageRoll.category] }),
            speaker: sourceActor ? ChatMessage.getSpeaker({ actor: sourceActor }) : undefined,
            flags: { [SYSTEM_ID]: { damageRoll } },
        });
    }
    return true;
}
