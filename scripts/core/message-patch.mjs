/** RL が他人のカードへ記帳する入口。判断の根拠は updateUser で確認した操作主と更新前のカード。 */
import { SYSTEM_ID } from "../constants.mjs";
import { isBountyReceived, markBountyReceived } from "../rules/bounty-grant.mjs";
import { reactionEffectPatch } from "../rules/reaction-effects.mjs";
import { resolveTargetDefense, resolveOpenReactions, wholeCheckFailed, targetStateLocked } from "../rules/reaction.mjs";
import { negatedCheckMods } from "../rules/miracle.mjs";

const scope = `flags.${SYSTEM_ID}.`;
const deny = () => { throw new Error("このカードへの指定された変更は許可されていません。"); };
const requireThat = ok => { if (!ok) deny(); };
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
const same = (a, b) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
    return Object.keys(a).length === Object.keys(b).length
        && Object.keys(a).every(k => Object.hasOwn(b, k) && same(a[k], b[k]));
};
const only = (o, fields) => Object.keys(o).every(k => fields.includes(k));
const plain = s => typeof s === "string" && !/[<>]/.test(s);
const textData = v => typeof v === "string" ? plain(v) : !v || typeof v !== "object" || Object.values(v).every(textData);
const flag = (m, key) => m.getFlag(SYSTEM_ID, key);
const owns = (actor, user) => actor?.testUserPermission?.(user, "OWNER") === true;
/** 神業の印(打ち消し・回避)が、依頼した人の操作できるキャラクターのものか。 */
const ownMiracle = (by, user) => object(by) && owns(game.actors.get(by.actorId), user) && textData(by);
/** 依頼の中身は JSON を通っているので、比べる側も同じ形にそろえる。 */
const plainData = v => JSON.parse(JSON.stringify(v));
function actorOf(uuid) {
    if (typeof uuid !== "string") return null;
    if (/^Actor\.[\w-]+$/.test(uuid)) return game.actors.get(uuid.slice(6));
    if (!/^Scene\.[\w-]+\.Token\.[\w-]+(?:\.Actor\.[\w-]+)?$/.test(uuid)) return null;
    const doc = globalThis.fromUuidSync?.(uuid, { strict: false });
    return doc?.actor ?? doc;
}

function validateKeys(value, allowDeletion, depth = 0) {
    if (!value || typeof value !== "object") return;
    requireThat(depth < 40);
    for (const [key, child] of Object.entries(value)) {
        requireThat(key.split(".").every(part => !["__proto__", "prototype", "constructor"].includes(part)
            && !part.startsWith("-=")));
        if (key === "__$OPERATOR$__") requireThat(allowDeletion && same(value, { "__$OPERATOR$__": "ForcedDeletion" }));
        validateKeys(child, allowDeletion, depth + 1);
    }
}

/** 一人分の追記か、再判定で同じ人の行を置き換えたか。他の行には触れない。 */
function reactionChange(before, after, user) {
    requireThat(Array.isArray(after) && [before.length, before.length + 1].includes(after.length));
    const changed = after.filter((r, i) => !same(before[i], r));
    requireThat(changed.length === 1);
    const r = changed[0], i = after.indexOf(r);
    const actor = actorOf(r?.reactorUuid);
    requireThat(object(r) && only(r, ["reactorUuid", "reactorName", "isSelf", "mode", "achievement", "established",
        "suitMismatch", "protectedTargetUuids", "failsAttack", "parryWeapons", "skillKeys", "parryGuardBase",
        "parryGuardBonusSources", "parryGuard", "damageReductionSources", "damageReduction", "messageId"]));
    requireThat(owns(actor, user) && r.reactorName === actor.name && Number.isFinite(r.achievement)
        && typeof r.established === "boolean" && textData(r));
    requireThat(before[i] ? before[i].reactorUuid === r.reactorUuid && before[i].messageId === r.messageId
        : !before.some(x => x.reactorUuid === r.reactorUuid));
    return r;
}

function includedOnly(t, next) {
    return typeof next?.included === "boolean" && same(next, { ...t, included: next.included });
}

function attackUpdate(f, p, user) {
    requireThat(only(p, ["targets", "state", "openReactions", "reactionEffectFailed", "reactionEffectBaseState",
        "manualFailure", "damageRolled", "afterConsumed"]));
    const change = {};
    if ("damageRolled" in p) {
        requireThat(p.damageRolled === true && !f.damageRolled);
        change.damageRolled = true;
        if (p.afterConsumed === true) change.afterConsumed = true;
    } else if ("openReactions" in p) {
        requireThat(!f.damageRolled && !f.targets?.length);
        reactionChange(f.openReactions ?? [], p.openReactions, user);
        change.openReactions = p.openReactions;
        // 判定そのものの失敗は、リアクションで変えずに記録だけする(画面の側と同じ)
        if (!wholeCheckFailed(f)) change.state = resolveOpenReactions(f.achievement, p.openReactions).failed ? "failed" : "open";
    } else {
        requireThat(Array.isArray(p.targets) && p.targets.length === f.targets?.length);
        let clicks = 0, reactions = 0, reactor = null;
        change.targets = f.targets.map((t, i) => {
            const next = p.targets[i];
            if (same(t, next)) return t;
            clicks++;
            if (includedOnly(t, next)) return next;
            requireThat(!f.damageRolled);
            if (next.coveredBy && !t.coveredBy) {
                const cover = next.coveredBy, actor = actorOf(cover.uuid);
                requireThat(t.state === "hit" && t.uuid !== cover.uuid && owns(actor, user)
                    && cover.name === actor.name && textData(cover));
                return { ...t, coveredBy: cover };
            }
            const row = { ...t, reactions: t.reactions ?? [], selfDecision: t.selfDecision ?? null };
            if (next.selfDecision === "skipped" && !t.selfDecision) {
                requireThat(owns(actorOf(t.uuid), user));
                row.selfDecision = "skipped";
            } else {
                const r = reactionChange(row.reactions, next.reactions, user);
                requireThat((!reactor || reactor === r.reactorUuid) && r.isSelf === (r.reactorUuid === t.uuid));
                reactor = r.reactorUuid;
                reactions++;
                row.reactions = next.reactions;
                if (r.isSelf) row.selfDecision = "reacted";
            }
            // 失敗した判定・神業で回避した対象は、決断とリアクションの記録だけを足す(画面の側と同じ)
            return targetStateLocked(f, t) ? row : { ...row, ...resolveTargetDefense(f.achievement, row) };
        });
        requireThat(clicks === 1 || (clicks > 1 && reactions === clicks));
    }
    // 勝敗・制御値・対象・受け値などは RL が保存済みの攻撃から再計算する。
    const expected = reactionEffectPatch(f, change);
    expected.targets = expected.targets.map(t => {
        const row = { ...t };
        delete row.manualState;
        return row;
    });
    requireThat(same(p, plainData(expected)));
}

/** 自分のキャラクターの神業で、攻撃を打ち消した・1つの対象だけ回避した変更か(ほかの変更が混ざっていないか)。 */
function ownMiracleOnAttack(f, a, user) {
    const evaded = (a.targets ?? []).findIndex((t, i) => t?.evadedBy && !same(t.evadedBy, f.targets?.[i]?.evadedBy));
    const by = a.negatedBy ?? a.targets?.[evaded]?.evadedBy;
    if (!ownMiracle(by, user)) return false;
    const change = a.negatedBy ? { state: "failed", failedReason: "negated", negatedBy: by }
        : { targets: f.targets.map((t, i) => (i !== evaded ? t : { ...t, state: "miss", resolution: "miracleEvade",
            reactionAchievement: null, diff: null, parryGuard: 0, evadedBy: by })) };
    return same(a, plainData(reactionEffectPatch(f, change)));
}

// 対象や額を差し替えず、アクターに記録された受け取りだけを反映する。
function bountyUpdate(message, f, received) {
    const added = f.targets.filter(t => !isBountyReceived(f, t.uuid) && isBountyReceived({ received }, t.uuid));
    requireThat(added.length === 1);
    const uuid = added[0].uuid;
    const receipt = actorOf(uuid)?.getFlag(SYSTEM_ID, "resourceReceipts")?.["bountyGrant_" + message.id];
    requireThat(receipt?.kind === "bountyGrant" && receipt.amount === f.amount
        && same(received, markBountyReceived(f, uuid).received));
}

/** 判定の再実行や神業の取消など、差分だけでは確定できない操作は RL が内容を確認する。 */
async function review(message, user, label, patch) {
    const esc = foundry.utils.escapeHTML;
    const { confirmDialog } = await import("../ui/tnx-dialog.mjs");
    const before = JSON.stringify(message.toObject());
    const expires = Date.now() + 90000;
    const ok = await confirmDialog({
        title: "カードの変更を確認", width: 570, yes: "この変更を許可", no: "却下",
        content: `<p>${esc(user.name)} からの依頼「${esc(label)}」</p>
            <p>カード ${esc(message.speaker?.alias ?? "")}（${esc(message.id)}）</p>
            <details><summary>現在の本文と変更内容</summary>
            <pre style="white-space:pre-wrap;max-height:340px;overflow:auto">${esc(message.content ?? "")}\n${esc(JSON.stringify(patch, null, 2))}</pre></details>
            <p>90秒以内に確認してください。カードが更新された場合は無効になります。</p>`,
    });
    requireThat(ok && Date.now() < expires && user.active && game.users.get(user.id) === user
        && game.users.activeGM === game.user && game.messages.get(message.id) === message
        && JSON.stringify(message.toObject()) === before);
}

const MANUAL_LABEL = "手動修正";
/** 修正の行を後ろへ足しただけか。checkId を渡すと、その判定が前に積んだ行の置き換えも含む。 */
function modsAdded(before, after, checkId = null) {
    const kept = (before ?? []).filter(r => !checkId || r.checkMessageId !== checkId);
    return Array.isArray(after) && same(after.slice(0, kept.length), kept) && after.slice(kept.length).every(r =>
        object(r) && only(r, ["label", "value", "checkMessageId", "inCalc", "overrideTo"]) && plain(r.label) && Number.isFinite(r.value)
        && (r.checkMessageId ?? null) === checkId && (r.overrideTo === undefined || Number.isFinite(r.overrideTo)));
}
const manualRowAdded = (before, after) => modsAdded(before, after) && after.length === (before?.length ?? 0) + 1
    && after.at(-1).label === MANUAL_LABEL;

/** 「ダメージを修正（手動）」は誰でも、適用した後でも行える(卓の最終裁定)。足せるのは手動修正の行1つ。 */
function manualDamageEdit(f, p) {
    if (only(p, ["mods"])) return manualRowAdded(f.mods, p.mods);
    if (!only(p, ["targets"]) || !Array.isArray(p.targets) || p.targets.length !== f.targets?.length) return false;
    const i = p.targets.findIndex((n, at) => !same(n, f.targets[at]));
    return i >= 0 && object(p.targets[i]) && manualRowAdded(f.targets[i].mods, p.targets[i].mods)
        && p.targets.every((n, at) => same(n, at === i ? { ...f.targets[i], mods: n.mods } : f.targets[at]));
}

/**
 * ダメージを修正する技能・アイテムの使用が積んだ、その判定の印。自分のキャラクターの判定なら own=true。
 * 判定をしない使用(宣言)は modChecks を伴わないので、印は null。
 */
function damageSkillCheck(f, p, user) {
    if (!("modChecks" in p)) return { id: null, own: true };
    requireThat(object(p.modChecks) && Object.keys(f.modChecks ?? {}).every(k => Object.hasOwn(p.modChecks, k)));
    const changed = Object.keys(p.modChecks).filter(k => !same(p.modChecks[k], f.modChecks?.[k]));
    requireThat(changed.length === 1);
    const entry = p.modChecks[changed[0]], before = f.modChecks?.[changed[0]];
    // すでにある印を置き換えられる(再判定)のは、同じキャラクターの判定だけ
    return { id: changed[0], own: plain(entry?.skillName) && textData(entry.card) && owns(game.actors.get(entry.actorId), user)
        && (!before || before.actorId === entry.actorId) };
}

const LATE_HANDLING_KEYS = ["applyAs", "finalOverride", "noReductionSkill", "noReduction", "controlFail", "damageType", "damageTypeChange"];

function damageUpdate(f, p, user) {
    if (manualDamageEdit(f, p)) return null;
    requireThat(!f.applied);
    if (only(p, ["cards"])) {
        const cards = f.cards ?? [], next = p.cards;
        requireThat(Array.isArray(next));
        if (next.length === cards.length && next.filter((c, i) => !same(c, cards[i])).length === 1) return "ダメージカードの交換";
        const c = next.at(-1);
        requireThat(next.length === cards.length + 1 && same(next.slice(0, -1), cards)
            && object(c) && only(c, ["name", "suit", "value"]) && plain(c.name) && plain(c.suit)
            && Number.isFinite(c.value));
        return null;
    }
    requireThat(only(p, ["targets", "modChecks", ...LATE_HANDLING_KEYS, "negatedBy"]));
    const check = damageSkillCheck(f, p, user);
    // カード全体の扱い(〈戦女神Ⅱ〉〈腐敗の指先〉)は、自分のキャラクターの判定が付けたものだけ
    const late = LATE_HANDLING_KEYS.filter(k => k in p);
    let authorized = check.own && (!late.length || !!check.id) && (!("negatedBy" in p) || ownMiracle(p.negatedBy, user))
        && late.every(k => (k === "damageType" ? "damageTypeChange" in p && plain(p[k])
            : p[k] === null ? f[k]?.checkMessageId === check.id : object(p[k]) && textData(p[k]) && p[k].checkMessageId === check.id));
    if ("targets" in p) {
        const rows = f.targets ?? [];
        requireThat(Array.isArray(p.targets) && (!rows.length || rows.length === p.targets.length));
        if (!rows.length) return "ダメージの対象選択";
        for (const [i, t] of rows.entries()) {
            const n = p.targets[i];
            if (same(n, t)) continue;
            requireThat(f.applicationRows?.[i]?.status !== "done" && n.uuid === t.uuid && n.name === t.name);
            if (!t.redirectTo && n.redirectTo && same(n, { ...t, redirectTo: n.redirectTo })
                && owns(actorOf(n.redirectTo.uuid), user) && textData(n.redirectTo)) continue;
            if (!t.protectedBy && n.protectedBy && same(n, { ...t, protectedBy: n.protectedBy })
                && owns(game.actors.get(n.protectedBy.actorId), user) && textData(n.protectedBy)) continue;
            // ダメージを修正する技能・アイテム: 行を足す(再判定では、その判定の行を置き換える)
            if (same(n, { ...t, mods: n.mods }) && modsAdded(t.mods, n.mods, check.id)) continue;
            requireThat(same(n, { ...t, ...Object.fromEntries(["mods", "protectedBy", "redirectTo", "negatedBy"]
                .filter(k => Object.hasOwn(n, k)).map(k => [k, n[k]])) }) || same({ ...n, protectedBy: t.protectedBy }, t));
            authorized = false;
        }
    }
    return authorized ? null : "ダメージ修正・神業の処理";
}

const attackFields = ["state", "targets", "failedReason", "negatedBy", "reactionEffectFailed", "reactionEffectBaseState", "manualFailure"];
const resultFields = ["checkResult", "checkMods", "checkReaction", "checkRecheck.rechecked", "checkRecheck.playedCard",
    "checkRecheck.reaction", "checkRecheck.covering", "checkRecheck.damageModify", "attackReaction.contentResolved", ...[...attackFields, "openReactions", "achievement",
        "cardValue", "suit", "damageBonuses", "damageBonusSelf", "damageBonusSelfStackable", "damageBonusSelfCondition",
        "damageType", "damageTypeOptions", "opposingMods", "nextCheckExpiry"].map(k => "attackCheck." + k)];

/** 「達成値を修正（手動）」が足した行。手動修正の行を1つ足しただけのときに返す。 */
function manualCheckRow(before, after) {
    const rows = before?.rows ?? [];
    if (!Array.isArray(after?.rows) || after.rows.length !== rows.length + 1 || !same(after.rows.slice(0, -1), rows)) return null;
    const row = after.rows.at(-1);
    return object(row) && only(row, ["label", "value", "overrideTo"]) && row.label === MANUAL_LABEL && Number.isFinite(row.value)
        && (row.overrideTo === undefined || Number.isFinite(row.overrideTo)) ? row : null;
}

/**
 * 依頼された変更をどう扱うか。
 * - null: そのまま書き込む
 * - {recompute}: 送られた結果・本文は使わず、RL の側で元の判定から計算し直して書き込む
 * - {review, recheck?}: RL に確かめてから書き込む(recheck=再判定。書き込んだ RL の側で続きの処理も行う)
 */
function decide(message, user, p, patch) {
    const get = k => flag(message, k);
    const has = k => Object.hasOwn(p, k);
    const check = get("checkResult"), rc = get("checkRecheck"), reaction = get("attackReaction");
    const attack = get("attackCheck"), damage = get("damageRoll"), usage = get("usageEffects");
    const actorId = rc?.actorId ?? check?.actorId;
    const checkOwner = actorId && owns(game.actors.get(actorId), user);
    const sourceOwner = checkOwner || owns(actorOf(usage?.sourceActorUuid), user)
        || owns(actorOf(attack?.attackerUuid), user) || owns(game.actors.get(message.speaker?.actor), user);
    const keys = Object.keys(p);
    requireThat(keys.length > 0);
    if ("whisper" in patch || has("attackReaction.resolved")) {
        requireThat(reaction && !reaction.resolved && owns(actorOf(reaction.reactorUuid), user)
            && same(patch.whisper, []) && p["attackReaction.resolved"] === true
            && only(p, ["attackReaction.resolved", "attackReaction.resolution", "attackReaction.reactionAchievement",
                "attackReaction.hit", "attackReaction.diff", "attackReaction.contentResolved", "attackReaction.reactorName",
                "checkResult", "checkRecheck", "usageEffects"]));
        return { review: "リアクションの確定と全体公開" };
    }
    // 手動修正は誰でも行える(右クリックのメニュー)。21固定の判定を直せるのは RL だけ
    const manual = rc && !has("negatedBy") ? manualCheckRow(get("checkMods"), p.checkMods) : null;
    if (manual) {
        requireThat((check || attack) && check?.result?.fixedAt21 !== true && !has("checkResult"));
        const { label, value: mod, overrideTo } = manual;
        return { recompute: { manual: { label, mod, ...(overrideTo !== undefined ? { overrideTo } : {}) } } };
    }
    if (has("checkResult")) {
        // 再判定は、判定した人でなくても始められる。出したカードと結果は RL が確かめる
        requireThat(check && rc && p.checkResult?.actorId === actorId && object(p.checkResult.result)
            && only(p.checkResult, ["actorId", "result"]) && only(p, resultFields)
            && (!keys.some(k => k.startsWith("attackCheck.")) || attack)
            && (!has("attackReaction.contentResolved") || reaction)
            && same(p.checkMods, { "__$OPERATOR$__": "ForcedDeletion" }) && typeof patch.content === "string");
        return { review: "再判定の結果と本文の差し替え", recheck: true };
    }
    if (has("checkResult.infoDisclosed")) {
        requireThat(check && checkOwner && only(p, ["checkResult.infoDisclosed"]) && p["checkResult.infoDisclosed"] === true);
        return { review: "情報開示の記録" };
    }
    if (has("checkReaction") && check && !attack) {
        const old = get("checkReaction");
        if (!old) {
            requireThat(only(p, ["checkReaction"]) && !("content" in patch)
                && same(p.checkReaction, { reactions: [], achievement: Number(check.result?.achievement) || 0,
                    success: check.result?.success ?? null, failed: false }));
            return null;
        }
        requireThat(only(p, ["checkReaction", "checkMods", "checkResult.result.achievement", "checkResult.result.success",
            "checkResult.result.diff", "checkResult.result.reactionFailed"]));
        const r = reactionChange(old.reactions ?? [], p.checkReaction?.reactions, user);
        requireThat(only(r, ["reactorUuid", "reactorName", "mode", "achievement", "established", "suitMismatch"]));
        // 受け取った判定結果・本文は使わず、元の判定に対するリアクション一覧だけを計算へ渡す。
        return { recompute: { checkReactions: p.checkReaction.reactions } };
    }
    requireThat(!("content" in patch));
    if (has("bountyGrant.received") && only(p, ["bountyGrant.received"]) && get("bountyGrant")) {
        bountyUpdate(message, get("bountyGrant"), p["bountyGrant.received"]);
        return null;
    }
    if (get("handoutContact") && only(p, ["handoutContact.granted", "handoutContact.actorId", "handoutContact.actorName"])) {
        const h = get("handoutContact"), a = game.actors.get(p["handoutContact.actorId"]);
        requireThat(!h.granted && h.userId === user.id && user.character?.id === a?.id && owns(a, user)
            && p["handoutContact.granted"] === true && p["handoutContact.actorName"] === a.name);
        return null;
    }
    if (has("usageEffects.targets") && only(p, ["usageEffects.targets"])) {
        const before = usage?.targets, after = p["usageEffects.targets"];
        requireThat(!usage?.negatedBy && Array.isArray(before) && Array.isArray(after)
            && after.length === before.length && after.filter((t, i) => !same(before[i], t)).length === 1
            && after.every((t, i) => same(before[i], t) || includedOnly(before[i], t)));
        return null;
    }
    if (keys.length === 1 && keys[0].startsWith("processRuns.")) {
        requireThat(!usage?.negatedBy && p[keys[0]] === true && usage?.effects?.some(({ process: x }) => x
            && keys[0] === "processRuns." + String(x.hostUuid ?? "").split(".").pop() + "_" + x._id));
        return null;
    }
    if (has("conditionDraw.resolved") && only(p, ["conditionDraw.resolved", "conditionDraw.suit",
        "conditionDraw.value", "conditionDraw.wild", "conditionDraw.detail"])) {
        const draw = get("conditionDraw");
        requireThat(draw && !draw.resolved && p["conditionDraw.resolved"] === true && owns(actorOf(draw.actorUuid), user)
            && plain(p["conditionDraw.suit"]) && Number.isFinite(p["conditionDraw.value"]) && textData(p));
        return null;
    }
    if (only(p, ["cardOutcome.icon", "cardOutcome.text"])) {
        // 文は組み立て済みの HTML(決まった飾りを含む)。書き込む前に commitCardUpdate が安全な形にする
        requireThat((check || attack || usage || get("miracle") || rc) && sourceOwner && /^(fa-[a-z0-9-]+)$/.test(p["cardOutcome.icon"])
            && typeof p["cardOutcome.text"] === "string");
        return null;
    }
    const under = prefix => Object.fromEntries(keys.map(k => [k.slice(prefix.length), p[k]]));
    if (attack && keys.every(k => k.startsWith("attackCheck."))) {
        const a = under("attackCheck.");
        if (has("attackCheck.negatedBy") || a.targets?.some?.((t, i) => !same(t.evadedBy, attack.targets?.[i]?.evadedBy))) {
            requireThat(only(a, attackFields));
            return ownMiracleOnAttack(attack, a, user) ? null : { review: "攻撃への神業の適用または取消" };
        }
        attackUpdate(attack, a, user);
        return null;
    }
    if (damage && keys.every(k => k.startsWith("damageRoll."))) {
        const label = damageUpdate(damage, under("damageRoll."), user);
        return label && { review: label };
    }
    if (check && has("negatedBy") && only(p, ["checkMods", "checkResult.result.success", "checkResult.result.diff", "negatedBy"])) {
        const by = p.negatedBy, mods = get("checkMods");
        return ownMiracle(by, user) && same({ ...p }, plainData({ "checkResult.result.success": false, "checkResult.result.diff": null,
            negatedBy: by, checkMods: negatedCheckMods(mods, { achievement: mods?.achievement ?? check.result?.achievement ?? 0,
                targetValue: rc?.targetValue ?? null, by }) })) ? null : { review: "判定の打ち消しまたは取消" };
    }
    if (keys.length === 1) {
        const k = keys[0], mf = get("miracle");
        if ((k === "usageEffects.negatedBy" && usage) || (k === "miracle.negatedBy" && mf))
            return ownMiracle(p[k], user) ? null : { review: "効果の打ち消しまたは取消" };
        if (mf && ((k === "miracle.destroy.applied" && mf.destroy && !mf.destroy.applied)
            || (k === "miracle.addUse.applied" && mf.addUse && !mf.addUse.applied))) {
            const detail = k === "miracle.destroy.applied" ? mf.destroy : mf.addUse;
            requireThat(p[k] === true && owns(actorOf(detail.targetUuid), user));
            return null;
        }
        if (mf?.request && k === "miracle.request.used" && !mf.request.used) {
            // 選択したトークンのキャラクターはプレイヤーに割り当てたキャストと異なることがある。
            const matches = a => {
                const item = a?.items?.get(p[k]?.id);
                return item?.type === "miracle" && owns(a, user) && same(p[k], { id: item.id, name: item.name });
            };
            requireThat(matches(user.character) || Array.from(game.actors.values()).some(matches)
                || game.scenes?.some(s => s.tokens.some(t => matches(t.actor))));
            return null;
        }
    }
    deny();
}

export async function commitCardUpdate(message, user, patch) {
    requireThat(user?.id && user.active && game.users.get(user.id) === user && object(patch));
    // 削除演算子は再判定の結果を置き換えるときに使う。
    validateKeys(patch, Object.hasOwn(patch, scope + "checkResult"));
    const p = Object.create(null);
    for (const [k, v] of Object.entries(patch)) {
        if (k === "content" || k === "whisper") continue;
        requireThat(k.startsWith(scope) && k.length > scope.length);
        p[k.slice(scope.length)] = v;
    }
    if (user.isGM || message.author?.id === user.id) {
        await message.update(patch);
        return;
    }
    requireThat(!message.blind && (!message.whisper?.length || message.whisper.includes(user.id)));
    const decision = decide(message, user, p, patch);
    if (decision?.recompute) {
        const { TnxCheckFlow } = await import("../flow/tnx-check-flow.mjs");
        // 読み込みを待つ間にカードが変わっていないか、もう一度確かめる
        const { recompute } = decide(message, user, p, patch) ?? {};
        requireThat(recompute && (recompute.manual ? !TnxCheckFlow.suitMismatchLocked(message) : !TnxCheckFlow._damageRolledForCheck(message)));
        await TnxCheckFlow._applyCheckModify(message, recompute);
        return;
    }
    // 本文と結果の文は、危ないものを除いてから書き込む
    for (const key of ["content", scope + "cardOutcome.text"]) {
        if (!Object.hasOwn(patch, key)) continue;
        requireThat(typeof patch[key] === "string");
        patch = { ...patch, [key]: foundry.utils.cleanHTML(patch[key]) };
    }
    if (decision) await review(message, user, decision.review, patch);
    const oldSuccess = flag(message, "checkResult")?.result?.success === true;
    await message.update(patch);
    if (!decision?.recheck) return;
    // 再判定の続き(対決の再解決・治療など)は、書き込んだ RL の側で1回だけ行う
    const { TnxCheckFlow } = await import("../flow/tnx-check-flow.mjs");
    await TnxCheckFlow._finishRecheck(message, flag(message, "checkRecheck"), flag(message, "checkResult")?.result ?? {}, { oldSuccess });
}
