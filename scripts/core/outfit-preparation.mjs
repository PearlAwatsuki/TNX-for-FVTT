/** 派生計算の外側で準備解除を保存する。転送同期と同じActorキューを使う。 */
import { planInvalidOutfitPreparation } from "../rules/outfit-preparation.mjs";
import { runSerial } from "./serial-queue.mjs";
import { isOutfitUnusable } from "../data/item/helpers.mjs";
import { planCombinePreparationSync } from "../rules/combine-values.mjs";

export async function reconcileOutfitPreparation(actor, preparedItemIds = []) {
    return runSerial(actor.uuid, async () => {
        const invalid = planInvalidOutfitPreparation(actor);
        if (invalid.length) {
            await actor.updateEmbeddedDocuments("Item", invalid.map(({ id }) => ({ _id: id, "system.isPrepared": false })), { tnxPreparationReconcile: true });
            // 外した理由を知らせる。準備先といっしょに外れたオプションは、それ自身を準備しようとしたときだけ
            for (const { id, reason, withHost } of invalid) {
                if (withHost && !preparedItemIds.includes(id)) continue;
                const item = Array.from(actor.items).find(i => i.id === id);
                ui.notifications.warn(`「${item?.name ?? ""}」の準備を外しました（${reason}）。`);
            }
        }
        // 準備した順に最初の武器を設定する。既存の選択や、後から選んだ生身は維持する。
        if (!actor.system.weaponRefs?.attackItemId) {
            const items = Array.from(actor.items);
            const weapon = preparedItemIds.map(id => items.find(item => item.id === id)).find(item =>
                item?.type === "weapon"
                && (item.system.isPreparedEffective ?? item.system.isPrepared)
                && !invalid.some(entry => entry.id === item.id)
                && !isOutfitUnusable(item.system));
            if (weapon) await actor.update({ "system.weaponRefs.attackItemId": weapon.id });
        }
        return invalid;
    });
}

export function registerOutfitPreparationHooks() {
    const pending = new Map();
    const schedule = (document, options, userId, preparedItemId = null) => {
        if (game.user.id !== userId || options?.tnxPreparationReconcile || options?.tnxAEMigration) return;
        const owner = document.documentName === "ActiveEffect" ? document.parent : document;
        const actor = owner?.documentName === "Actor" ? owner : owner?.actor;
        if (!actor) return;
        const queued = pending.get(actor.uuid);
        if (queued) {
            if (preparedItemId) queued.push(preparedItemId);
            return;
        }
        const preparedItemIds = preparedItemId ? [preparedItemId] : [];
        pending.set(actor.uuid, preparedItemIds);
        // 作成・更新と転送コピーの同期が終わってから、最新の実効属性を読む。
        setTimeout(() => {
            pending.delete(actor.uuid);
            void reconcileOutfitPreparation(actor, preparedItemIds).catch(error => {
                console.error("TNX | 準備条件の再検証に失敗しました", error);
                ui.notifications?.error("準備条件の変更を保存できませんでした。アウトフィットの準備状態を確認してください。");
            });
        }, 0);
    };
    Hooks.on("createActiveEffect", schedule);
    Hooks.on("deleteActiveEffect", schedule);
    Hooks.on("updateActiveEffect", (effect, _changed, options, userId) => schedule(effect, options, userId));
    Hooks.on("createItem", (item, options, userId) => {
        if (item.system?.isPrepared) schedule(item, options, userId, item.id);
    });
    // コンバインした2つは1つのアウトフィット: 準備・携帯を変えた方に、もう一方を合わせる。
    // コンバインした・見た目を変えたときは、もう一方を見た目の元に合わせる(planCombinePreparationSync)
    Hooks.on("updateItem", (item, changed, _options, userId) => {
        if (game.user.id !== userId || !item.actor) return;
        const sys = changed.system ?? {};
        const has = (key) => Object.hasOwn(sys, key) || Object.hasOwn(changed, `system.${key}`);
        const relevant = item.type === "combiner"
            ? ["isCombineActive", "combine"].some(has)
            : !!item.system?.combineGroupId && ["isPrepared", "isCarrying", "combineGroupId"].some(has);
        if (!relevant) return;
        const updates = planCombinePreparationSync(item.actor.items, item);
        if (updates.length) {
            void item.actor.updateEmbeddedDocuments("Item", updates).catch(error =>
                console.error("TNX | コンバイン元の準備をそろえられませんでした", error));
        }
    });
    // 装備先のプルダウン(派生の partUnits.choices)は、同じキャラクターのほかのアウトフィットの準備・部位・
    // 並びで変わる。変えたアイテム以外の、開いているアウトフィットのシートも描き直す
    const refreshing = new Set();
    const refreshOutfitSheets = (item) => {
        const actor = item?.actor;
        if (!actor || refreshing.has(actor.uuid)) return;
        refreshing.add(actor.uuid);
        setTimeout(() => {
            refreshing.delete(actor.uuid);
            for (const app of foundry.applications?.instances?.values() ?? []) {
                const doc = app.document;
                if (!app.rendered || doc?.documentName !== "Item" || doc === item || doc.parent !== actor) continue;
                if (Array.isArray(doc.system?.part)) app.render();
            }
        }, 0);
    };
    Hooks.on("createItem", refreshOutfitSheets);
    Hooks.on("deleteItem", refreshOutfitSheets);
    Hooks.on("updateItem", refreshOutfitSheets);
    // 部位を増やす効果(partSlotDeltas)の出し入れでも変わる
    for (const hook of ["createActiveEffect", "deleteActiveEffect", "updateActiveEffect"]) {
        Hooks.on(hook, (effect) => {
            const parent = effect?.parent;
            if (parent?.documentName === "Item") refreshOutfitSheets(parent);
            else if (parent?.documentName === "Actor") refreshOutfitSheets({ actor: parent });
        });
    }
    Hooks.on("updateItem", (item, changed, options, userId) => {
        const keys = ["isPrepared", "parentItemId", "parentSlotKind", "part", "partOptional", "partRelation", "partOrChoice", "partAltChoice", "majorCategory", "minorCategory", "additionalCategories", "slots"];
        if (keys.some(key => Object.hasOwn(changed.system ?? {}, key) || Object.hasOwn(changed, `system.${key}`))) {
            const preparing = (changed.system?.isPrepared ?? changed["system.isPrepared"]) === true;
            schedule(item, options, userId, preparing ? item.id : null);
        }
    });
}
