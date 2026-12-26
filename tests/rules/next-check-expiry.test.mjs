import { describe, it, expect, vi } from "vitest";
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { captureNextCheckEffects, matchNextCheckEffects } from "../../scripts/rules/next-check-expiry.mjs";
import { expireNextCheckEffects, attackResolutionComplete, expireResolvedAttackEffects } from "../../scripts/core/next-check-expiry.mjs";
import { durationExpiresAt, planEffectExpiry, planItemGrantExpiry, durationLabelOf } from "../../scripts/rules/time-boundary.mjs";

function collection(values) {
    const map = new Map(values.map(v => [v.id, v]));
    map[Symbol.iterator] = map.values.bind(map);
    return map;
}
function effect(id, key = "system.check.all", extra = {}) {
    const data = { _id: id, transfer: false, disabled: false, flags: { [SYSTEM_ID]: { tnxDuration: "nextCheck" } },
        system: { changes: [{ key, value: "3" }] }, ...extra };
    return { ...data, id, toObject() { return structuredClone(data); } };
}
function actorWith(effects, items = []) {
    const actor = { uuid: "Actor.a", effects: collection(effects), items: collection(items), system: {} };
    actor.deleteEmbeddedDocuments = vi.fn(async (_, ids) => { for (const id of ids) actor.effects.delete(id); });
    return actor;
}

describe("次の1回の判定まで", () => {
    it("命中後はダメージ算出を待ち、対象の未解決と全対象回避を区別する", () => {
        expect(attackResolutionComplete({ isAttack: true, targets: [{ state: "hit" }] })).toBe(false);
        expect(attackResolutionComplete({ isAttack: true, targets: [{ state: "miss" }, { state: "pending" }] })).toBe(false);
        expect(attackResolutionComplete({ isAttack: true, targets: [{ state: "miss" }] })).toBe(true);
        expect(attackResolutionComplete({ isAttack: true, targets: [], state: "open" })).toBe(false);
        expect(attackResolutionComplete({ isAttack: true, damageRolled: true })).toBe(true);
        expect(attackResolutionComplete({ isAttack: true, state: "fumble" })).toBe(true);
    });
    it("保存済み攻撃から消費を再開でき、他のActorへは適用しない", async () => {
        const actor = actorWith([effect("e")]);
        actor.isOwner = true;
        const message = { flags: { [SYSTEM_ID]: { attackCheck: { attackerUuid: actor.uuid, isAttack: true, damageRolled: true,
            nextCheckExpiry: { actorUuid: actor.uuid, entries: captureNextCheckEffects(actor) } } } } };
        const old = globalThis.fromUuid;
        globalThis.fromUuid = async () => actor;
        try {
            await expireNextCheckEffects(actor, { actorUuid: "Actor.other", entries: captureNextCheckEffects(actor) });
            expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
            await expireResolvedAttackEffects(JSON.parse(JSON.stringify(message)));
            await expireResolvedAttackEffects(message);
            expect(actor.deleteEmbeddedDocuments).toHaveBeenCalledTimes(1);
        } finally { globalThis.fromUuid = old; }
    });
    it("パッシブ・転送コピー・無効効果を候補へ含めない", () => {
        const passive = effect("passive", undefined, { transfer: true });
        const transfer = effect("copy");
        transfer.flags[SYSTEM_ID].transferredFrom = "Item.source.ActiveEffect.e";
        const actor = actorWith([effect("active"), passive, transfer, effect("off", undefined, { disabled: true })]);
        expect(captureNextCheckEffects(actor).map(e => e.effectId)).toEqual(["active"]);
    });
    it("条件の合う技能判定だけを対象とし、制御判定と区別する", () => {
        const actor = actorWith([
            effect("skill", "system.check.shooting"),  // 射撃技能バフ
            effect("melee-usage", "system.check.meleeAttack"),  // 白兵攻撃usageCheckバフ
            effect("all"), effect("control", "system.controlCheck.life")]);
        const entries = captureNextCheckEffects(actor);
        // shooting 技能判定には check.shooting と check.all が合致
        expect(matchNextCheckEffects(actor, entries, { type: "skill", skills: [{ key: "shooting" }] }).map(e => e.effectId)).toEqual(["skill", "all"]);
        // 白兵攻撃判定には check.meleeAttack(usageCheck) と check.all が合致
        expect(matchNextCheckEffects(actor, entries, { type: "skill", skills: [{ key: "shooting" }], usageType: "physicalAttack", attackWeaponKind: "melee" }).map(e => e.effectId)).toEqual(["skill", "melee-usage", "all"]);
        expect(matchNextCheckEffects(actor, entries, { type: "control", ability: "life" }).map(e => e.effectId)).toEqual(["control"]);
    });
    it("判定の目標値への修正(大盛り)は、次の判定(制御判定でないもの)で消える", () => {
        const actor = actorWith([effect("tv", "system.check.targetValue[purchase.cat.food==1]")]);
        const entries = captureNextCheckEffects(actor);
        expect(matchNextCheckEffects(actor, entries, { type: "skill", skills: [{ key: "stature" }], usageType: "purchase" }).map(e => e.effectId)).toEqual(["tv"]);
        expect(matchNextCheckEffects(actor, entries, { type: "control", ability: "life" }).map(e => e.effectId)).toEqual([]);
    });
    it("制御判定の自動失敗(クロックアッパー)は、その能力値の制御判定で消える", () => {
        const actor = actorWith([effect("life", "system.controlCheck.autoFail.life")]);
        const entries = captureNextCheckEffects(actor);
        expect(matchNextCheckEffects(actor, entries, { type: "control", ability: "life" }).map(e => e.effectId)).toEqual(["life"]);
        expect(matchNextCheckEffects(actor, entries, { type: "control", ability: "passion" })).toEqual([]);
        expect(matchNextCheckEffects(actor, entries, { type: "skill", skills: [{ key: "melee" }] })).toEqual([]);
    });
    it.each(["system.check.unopposable"])("%s は、条件に合う制御判定でない判定で消える(フレームアウト)", (key) => {
        const actor = actorWith([effect("major", `${key}[timing.major==1]`)]);
        const entries = captureNextCheckEffects(actor);
        const skill = { type: "skill", skills: [{ key: "melee" }] };
        expect(matchNextCheckEffects(actor, entries, skill, { timing: { value: "action", actionName: "major" } }).map(e => e.effectId)).toEqual(["major"]);
        expect(matchNextCheckEffects(actor, entries, skill, { timing: { value: "action", actionName: "reaction" } })).toEqual([]);
        expect(matchNextCheckEffects(actor, entries, { type: "control", ability: "life" }, {})).toEqual([]);
    });
    it("スートを変える効果は、制御判定用(奇跡の生還)なら制御判定で、ふつうのもの(オペトランク)ならそれ以外の判定で消える", () => {
        const actor = actorWith([effect("ctl", "system.check.suitChange.control"),
            effect("doc", "system.check.suitChange[combined.super_doctor==1]")]);
        const entries = captureNextCheckEffects(actor);
        expect(matchNextCheckEffects(actor, entries, { type: "control", ability: "life" }).map(e => e.effectId)).toEqual(["ctl"]);
        expect(matchNextCheckEffects(actor, entries, { type: "skill", skills: [{ key: "super_doctor" }] }, { skillKeys: ["super_doctor"] }).map(e => e.effectId)).toEqual(["doc"]);
        expect(matchNextCheckEffects(actor, entries, { type: "skill", skills: [{ key: "stealth" }] }, { skillKeys: ["stealth"] }).map(e => e.effectId)).toEqual([]);
    });
    it("判定の文脈の条件(組み合わせた技能・判定の種類・買うもの)は、この判定の文脈で確かめる", () => {
        const actor = actorWith([effect("tv", "system.check.targetValue[purchase.cat.food==1]"),
            effect("stealth", "system.check.all[combined.stealth==1]")]);
        const entries = captureNextCheckEffects(actor);
        const criteria = { type: "skill", skills: [{ key: "stature" }], usageType: "purchase" };
        const food = { skillKeys: ["stature"], purchaseItem: { majorCategory: "item", minorCategory: "food", additionalCategories: [] } };
        const drug = { skillKeys: ["stature"], purchaseItem: { majorCategory: "item", minorCategory: "drug", additionalCategories: [] } };
        expect(matchNextCheckEffects(actor, entries, criteria, food).map(e => e.effectId)).toEqual(["tv"]);
        expect(matchNextCheckEffects(actor, entries, criteria, drug).map(e => e.effectId)).toEqual([]);
        expect(matchNextCheckEffects(actor, entries, { type: "skill", skills: [{ key: "stealth" }] }, { skillKeys: ["stealth"] }).map(e => e.effectId)).toEqual(["stealth"]);
    });
    it("「この武器」「準備した武器」を使ったときだけの効果(熾天門・Death13・インドラ)は、効果を付けた元のアイテムで確かめ、その武器を使った判定で消える", () => {
        const gate = effect("gate", "system.guard.parry[weapon.origin==1]"), shot = effect("shot", "system.damage.dealt.physical[weapon.parent==1]");
        gate.flags[SYSTEM_ID].grantedFrom = "Actor.a.Item.shield.ActiveEffect.e";
        shot.flags[SYSTEM_ID].grantedFrom = "Actor.a.Item.bullet.ActiveEffect.e";
        const actor = Object.assign(actorWith([gate, shot], [{ id: "shield", type: "weapon", system: {}, effects: collection([]) },
            { id: "bullet", type: "weapon", system: { parentItemId: "gun" }, effects: collection([]) }]), { documentName: "Actor" });
        const entries = captureNextCheckEffects(actor);
        const expired = (weaponIds, more = {}) => matchNextCheckEffects(actor, entries, { type: "skill", skills: [{ key: "melee" }] }, { skillKeys: ["melee"], weaponIds, ...more }).map(e => e.effectId);
        expect(expired(["shield"], { parryFlesh: false })).toEqual(["gate"]);
        expect(expired(["shield"])).toEqual([]); // 受け値だけを変える効果は、同じ盾で攻撃しても残る
        expect(expired(["gun"])).toEqual(["shot"]);
        expect(expired([])).toEqual([]);
    });
    it("開始後の新規付与・同じIDへの再付与を消費しない", async () => {
        const original = effect("e");
        original.flags[SYSTEM_ID].grantInstanceId = "first";
        const actor = actorWith([original]);
        const entries = captureNextCheckEffects(actor);
        original.flags[SYSTEM_ID].grantInstanceId = "second";
        actor.effects.set("new", effect("new"));
        await expireNextCheckEffects(actor, { actorUuid: actor.uuid, entries });
        expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
    });
    it("照合や中止では消費せず、確定後の同時再実行でも削除は一度だけ", async () => {
        const actor = actorWith([effect("e")]);
        const entries = matchNextCheckEffects(actor, captureNextCheckEffects(actor), { type: "ability", ability: "life" });
        expect(actor.effects.has("e")).toBe(true);
        expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
        const snapshot = JSON.parse(JSON.stringify({ actorUuid: actor.uuid, entries }));
        await Promise.all([expireNextCheckEffects(actor, snapshot), expireNextCheckEffects(actor, snapshot)]);
        expect(actor.deleteEmbeddedDocuments).toHaveBeenCalledTimes(1);
        expect(actor.effects.has("e")).toBe(false);
    });
    it("アウトフィットの付与実体を消し、元定義には触れない", async () => {
        const grant = effect("grant", "system.attack.value");
        grant.flags[SYSTEM_ID].grantedFrom = "Item.s.ActiveEffect.e";
        const item = { id: "w", system: {}, effects: collection([effect("definition", "system.attack.value"), grant]) };
        item.deleteEmbeddedDocuments = vi.fn(async (_, ids) => { for (const id of ids) item.effects.delete(id); });
        const actor = actorWith([], [item]);
        const entries = matchNextCheckEffects(actor, captureNextCheckEffects(actor), { type: "skill", skills: [{ key: "melee" }] });
        expect(item.effects.size).toBe(2);
        await expireNextCheckEffects(actor, { actorUuid: actor.uuid, entries });
        expect(item.deleteEmbeddedDocuments).toHaveBeenCalledWith("ActiveEffect", ["grant"]);
        expect(item.effects.has("definition")).toBe(true);
    });
    it("次の判定が来なくても指定したカット・シーンの終了で付与分だけが消える", () => {
        const list = ["cut", "scene", "unknown", "definition", "copy", "passive"].map(id => effect(id));
        for (const e of list) e.flags[SYSTEM_ID].nextCheckLimit = e.id === "scene" || e.id === "unknown" ? e.id : "cut";
        const [cut, scene, , , copy, passive] = list;
        copy.flags[SYSTEM_ID].transferredFrom = "Item.source";
        passive.transfer = true;
        expect(durationLabelOf(cut)).toContain("カット中");
        expect(durationLabelOf(scene)).toContain("シーン中");
        const actorEffects = [cut, scene, list[2], copy, passive];
        expect(planEffectExpiry(actorEffects, "mainProcessEnd")).toEqual([]);
        expect(planEffectExpiry(actorEffects, "cutEnd")).toEqual(["cut"]);
        expect(planEffectExpiry(actorEffects, "cutProgressionEnd")).toEqual(["cut"]);
        expect(planEffectExpiry(actorEffects, "exit")).toEqual(["cut", "scene"]);
        expect(planEffectExpiry(actorEffects, "actEnd")).toEqual(["cut", "scene", "unknown"]);
        cut.flags[SYSTEM_ID].grantedFrom = "Item.source";
        scene.flags[SYSTEM_ID].grantInstanceId = "grant";
        expect(planItemGrantExpiry([{ id: "w", effects: list }], "exit"))
            .toEqual([{ itemId: "w", effectIds: ["cut", "scene"] }]);
    });
    it("期限内に条件を満たした時点で消費し、無関係な判定では消費しない", () => {
        const e = effect("life", "system.controlCheck.autoSuccess.life");
        e.flags[SYSTEM_ID].nextCheckLimit = "scene";
        const actor = actorWith([e]);
        const entries = captureNextCheckEffects(actor);
        expect(matchNextCheckEffects(actor, entries, { type: "control", ability: "passion" })).toEqual([]);
        expect(matchNextCheckEffects(actor, entries, { type: "control", ability: "life" })).toEqual(entries);
    });
    it("追加行動の判定を行わなかった場合はメインプロセス終了時に失効する", () => {
        const e = effect("tieUp", "system.check.all[timing.major==1]");
        e.flags[SYSTEM_ID].nextCheckLimit = "mainProcess";
        expect(planEffectExpiry([e], "mainProcessStart")).toEqual([]);
        expect(planEffectExpiry([e], "mainProcessEnd")).toEqual(["tieUp"]);
        expect(planEffectExpiry([e], "cutEnd")).toEqual(["tieUp"]);
    });
    it("〈エンカレッジ〉の終了は加算の有無によらず次のメジャーの判定", () => {
        const e = effect("encourage", "system.check.all[timing.major==1;attack.category.physical|mental|social==0]");
        e.flags[SYSTEM_ID].nextCheckOnMajor = true;
        const actor = actorWith([e]);
        const entries = captureNextCheckEffects(actor);
        const match = timing => matchNextCheckEffects(actor, entries, { type: "skill" }, { timing, attackCategory: "physical" });
        expect(match({ value: "action", actionName: "minor" })).toEqual([]);
        expect(match({ value: "action", actionName: "major" })).toEqual(entries);
        expect(match({ value: "initiativeMajor" })).toEqual(entries);
    });
    it("シーン境界を越えて残り、アクト終了で実体のみ失効する", () => {
        const active = effect("active");
        const passive = effect("passive", undefined, { transfer: true });
        expect(durationLabelOf(active)).toBe("次の1回の判定まで");
        for (const boundary of ["mainProcessEnd", "cutEnd", "cutProgressionEnd", "exit", "sceneStart"]) {
            expect(durationExpiresAt("nextCheck", boundary)).toBe(false);
        }
        expect(planEffectExpiry([active, passive], "actEnd")).toEqual(["active"]);
        active.flags[SYSTEM_ID].grantInstanceId = "preset-grant";
        expect(planItemGrantExpiry([{ id: "w", effects: [active, passive] }], "actEnd")).toEqual([{ itemId: "w", effectIds: ["active"] }]);
    });
});
