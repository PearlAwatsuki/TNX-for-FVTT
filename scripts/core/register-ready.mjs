/**
 * @fileoverview ワールド読み込み完了時(ready フック)の初期化。
 *
 * 一回限りの移行、経験点の初期同期、ソケットの受信登録、HUD の起動など、**ワールドのデータが
 * 揃ってからでないとできない**処理をまとめる。init に置けないものだけがここにある。
 * 実行順に意味がある——移行どうしの前後関係がある。
 */

import { SYSTEM_ID, SOCKET_CHANNEL } from "../constants.mjs";
import { TokyoNovaCastSheet } from "../actor/tnx-cast-sheet.mjs";
import { TnxHud } from "../app/tnx-hud.mjs";
import { pickFirstOwnerUserId, recordCastOwnerUser } from "./cast-ownership.mjs";
import { enforceUsageChainDefaultsOnImport } from "./usage-derivation.mjs";
import { TnxSocketHandler } from "./tnx-socket-handler.mjs";
import { registerAuthorityRequests } from "./authority-request.mjs";
import { settleDamageRow } from "../flow/damage-application.mjs";
import { postMitigationLedger } from "../flow/bounty-spending.mjs";
import { applyDelegatedDamageRow } from "../flow/damage-flow.mjs";
import { applyDelegatedMiracleCard } from "../flow/miracle-flow.mjs";
import { applyDelegatedOutfitStatus, applyDelegatedResource, applyDelegatedUses, applyDelegatedAppearanceTarget } from "../flow/once-process.mjs";
import { settleBountyGrant } from "../flow/bounty-grant.mjs";
import { settleAcquiredOutfit } from "../flow/purchase-flow.mjs";
import { TnxCheckFlow } from "../flow/tnx-check-flow.mjs";
import { TnxCheckDialog } from "../app/tnx-check-dialog.mjs";
import { sweepEffectScratchItems } from "./effect-authoring.mjs";
import { getUserFlagData } from "./user-flag-schema.mjs";
import { buildCastHistorySyncUpdate } from "../rules/exp-sync.mjs";
import { autoAcquireForStyleSkill, autoImportDerivedData, autoImportAttachedOutfits } from "./style-skill-acquisition.mjs";
import { syncCastExpToUser, performInitialHistorySync, performUnsyncSeparation } from "./exp-user-sync.mjs";
import { applyPendingMigrations } from "./migrations.mjs";
import { planEffectKeyMigration } from "./ae-key-migration.mjs";
import { buildAEMigrationInventory } from "./ae-migration-inventory.mjs";
import { prepareAEMigration, executeAEMigration, restoreAEMigration } from "./ae-migration-execution.mjs";
import { vehicleRegistrationError } from "../session/vehicle-state.mjs";

export async function onSystemReady() {
    game.tnx = game.tnx || {};
    game.tnx.previewAEMigration = options => buildAEMigrationInventory(game, options);
    game.tnx.prepareAEMigration = options => prepareAEMigration(game, options);
    game.tnx.applyAEMigration = options => executeAEMigration(game, options);
    game.tnx.restoreAEMigration = options => restoreAEMigration(game, options);
    // 移行計画だけを返す読取専用の診断入口。自動移行・版番号更新は行わない。
    game.tnx.previewAEKeyMigration = () => {
        const plans = [];
        const seen = new Set();
        const inspect = (document, items = []) => {
            if (!document || seen.has(document.uuid)) return;
            seen.add(document.uuid);
            for (const effect of (document.effects ?? [])) {
                plans.push({ uuid: effect.uuid, ...planEffectKeyMigration(effect.toObject(), {
                    items, bearer: document.documentName === "Item" ? document : null,
                }) });
            }
        };
        const inspectActor = actor => {
            inspect(actor, actor.items);
            for (const item of actor.items ?? []) inspect(item, actor.items);
        };
        for (const actor of game.actors ?? []) inspectActor(actor);
        for (const item of game.items ?? []) inspect(item);
        for (const scene of game.scenes ?? []) {
            for (const token of scene.tokens ?? []) {
                if (!token.actorLink && token.actor) inspectActor(token.actor);
            }
        }
        return plans;
    };
    const vehicleError = vehicleRegistrationError();
    if (vehicleError) ui.notifications.error(vehicleError, { permanent: true });

    // 作者でないチャットカードへの記帳依頼(ダメージ行の完了印・報酬点軽減・汎用パッチ)。資源の支払いは
    // 支払う人が操作しているキャラクターから直接行うため依頼に含めない。RL の初期化中に届く依頼には応答するが、移行前の
    // データには書き込まない。
    let authorityReady = false;
    // 誰でも押せるボタンのうち、押した人が持たないアクターへ書き込むもの(ダメージ適用・
    // 神業カードの適用・報酬点の配布)も RL が代わりに行う
    const handlers = { damageRow: settleDamageRow, bountyLedger: postMitigationLedger,
        messagePatch: TnxSocketHandler.commitMessagePatch, damageApply: applyDelegatedDamageRow,
        miracleCard: applyDelegatedMiracleCard, bountyGrant: settleBountyGrant, outfitStatus: applyDelegatedOutfitStatus,
        processResource: applyDelegatedResource, processUses: applyDelegatedUses, appearanceTarget: applyDelegatedAppearanceTarget,
        acquiredOutfit: settleAcquiredOutfit };
    registerAuthorityRequests(Object.fromEntries(Object.entries(handlers).map(([name, handler]) =>
        [name, async (data, user) => {
            if (!authorityReady) throw new Error("RLの初期化中です。完了後に再試行してください。");
            return handler(data, user);
        }])));

    // 効果シートを開いたままワールドを閉じた場合にだけ残る下書きの置き忘れを片づける
    await sweepEffectScratchItems();

    // ワールドデータの一回限り移行(GM のみ)。個々の内容と順序は core/migrations.mjs の表が正本
    // (版番号ひとつで管理する)
    await applyPendingMigrations();
    authorityReady = true;

    // 下バー展開時はホットバーを退避する。HUD 初期描画前に body クラスを付与して
    // 「ホットバー表示→直後に非表示」のチラつきを防ぐ(下バー収納の既定は false=展開)。
    if (!game.settings.get(SYSTEM_ID, "hudBottomCollapsed")) {
        document.body.classList.add("tnx-bottom-hud-expanded");
    }
    game.tnx.hud = new TnxHud();
    game.tnx.hud.render({ force: true });
    // サイドバー追従の沈静化: ロード直後はサイドバー位置が未確定でめり込むため、右カラムは
    // CSS で非表示にしておき、UI 安定後(ready+遅延)に実測位置をセットしてからフェードインで出す。
    // これで「安全位置→実測位置へカクっと移動」する瞬間を見せずに済む(下バーは別要素で表示のまま)。
    setTimeout(() => {
        TnxHud._settled = true;
        TnxHud._applyRightOffset?.();            // 実測位置をセット(まだ非表示)
        document.body.classList.add("tnx-hud-settled"); // 右カラムをフェードインで表示
    }, 500);

    // 判定フロー: ダイアログクラスを注入してグローバルに公開
    TnxCheckFlow.dialogClass = TnxCheckDialog;
    game.tnx.check = TnxCheckFlow;

    // システムソケットメッセージの受信（TnxSocketHandler に集約）
    game.socket.on(SOCKET_CHANNEL, TnxSocketHandler.onMessage);

    Hooks.on("updateSetting", (setting) => {
        if (setting.key === "tokyo-nova-axleration.revealPlayerHands") {
            game.tnx?.hud?.render();
        }
    });

    Hooks.on("renderPlayerList", () => {
        if (!TnxHud._playerListObserver) {
            TnxHud._setupPlayerListObserver();
        } else if (TnxHud._playerListUpdate) {
            requestAnimationFrame(TnxHud._playerListUpdate);
        }
    });

    // サイドバー再描画時にオブザーバーをリセット(#sidebar-content が作り直される可能性)
    Hooks.on("renderSidebar", () => {
        TnxHud._rightOffsetObserver?.disconnect();
        TnxHud._rightOffsetObserver = null;
        TnxHud._setupRightOffsetObserver();
    });

    // ownerUserId 未記録キャストの起動時初期化
    // ownerUserId が無く ownership だけが設定済みのキャストはここで補完する
    if (game.user.isGM) {
        const gmSet = new Set(game.users.filter(u => u.isGM).map(u => u.id));
        for (const cast of game.actors.filter(a => a.type === 'cast' && !a.system.ownerUserId)) {
            const userId = pickFirstOwnerUserId(cast.ownership, gmSet);
            if (userId) {
                const foundUser = game.users.get(userId);
                if (foundUser?.uuid) {
                    await cast.update({ "system.ownerUserId": foundUser.uuid }, { calcExp: false, syncing: true });
                    if (cast.system.syncWithOwner) {
                        await performInitialHistorySync(cast, foundUser);
                    }
                }
            }
        }
    }

    // 所有トループ級の消費は取得元キャストに計上される(Troops.md)ため、
    // トループ側のアイテム変動でも所有者キャストの EXP を再計算する(分身は計上対象外)
    const recalcTroopOwnerExp = (troop) => {
        if (troop?.type !== "troop" || troop.system?.troopMode === "bunshin") return;
        const uuid = troop.system?.ownerActorRef?.uuid ?? "";
        if (!uuid) return;
        let owner = null;
        try { owner = fromUuidSync(uuid); } catch { owner = null; }
        if (owner?.type === "cast") TokyoNovaCastSheet.updateCastExp(owner);
    };

    const recalcActorExp = (item) => {
        if (!item.parent) return;
        if (item.parent.type === 'cast') {
            TokyoNovaCastSheet.updateCastExp(item.parent);
        } else if (item.parent.type === 'troop') {
            recalcTroopOwnerExp(item.parent);
        }
    };

    // 所有者参照・種別の変更で計上先が移動するため、旧所有者を preUpdate で捕捉して双方を再計算する。
    // トループ削除時も所有者の消費が減るため再計算する
    Hooks.on("preUpdateActor", (actor, changes, options) => {
        if (actor.type !== "troop") return;
        if (foundry.utils.hasProperty(changes, "system.ownerActorRef")
            || foundry.utils.hasProperty(changes, "system.troopMode")) {
            options.tnxPrevTroopOwnerUuid = actor.system.ownerActorRef?.uuid ?? "";
        }
    });
    Hooks.on("updateActor", (actor, changes, options) => {
        if (actor.type !== "troop" || options.tnxPrevTroopOwnerUuid === undefined) return;
        const uuids = new Set([options.tnxPrevTroopOwnerUuid, actor.system.ownerActorRef?.uuid ?? ""]);
        for (const uuid of uuids) {
            if (!uuid) continue;
            let owner = null;
            try { owner = fromUuidSync(uuid); } catch { owner = null; }
            if (owner?.type === "cast") TokyoNovaCastSheet.updateCastExp(owner);
        }
    });
    Hooks.on("deleteActor", (actor) => recalcTroopOwnerExp(actor));

    // トループ級シートの「所有者経験点」表示は描画時に所有者キャストの exp を読むだけのため、
    // キャスト側の exp 変動では自動再描画されない。開いている該当トループ級シートを明示的に
    // 再描画して表示を同期する
    Hooks.on("updateActor", (actor, changes) => {
        if (actor.type !== "cast" || !foundry.utils.hasProperty(changes, "system.exp")) return;
        for (const app of foundry.applications.instances.values()) {
            const doc = app.document;
            if (doc?.documentName === "Actor" && doc.type === "troop"
                && (doc.system.ownerActorRef?.uuid ?? "") === actor.uuid) {
                app.render();
            }
        }
    });

    Hooks.on('createItem', (item) => recalcActorExp(item));
    Hooks.on('deleteItem', (item) => recalcActorExp(item));
    Hooks.on('updateItem', (item) => recalcActorExp(item));

    // スタイル技能をアクターに取得(インポート/ドロップ)した時、自動取得対象の武器を複製生成。
    // 多重生成を避けるため作成したユーザーのみ実行。
    Hooks.on('createItem', (item, options, userId) => {
        if (game.user.id !== userId) return;
        if (item.parent?.documentName !== "Actor") return;
        // 技能チェーンの既定(ベース技能・必須コンボ)をインポート直後に適用。
        // 辞典/ワールドで用途を設定してアクターへインポートしたとき、用途シートを開かなくても
        // 自動設定が効くよう、作成時に一括適用する(冪等・解決不能な旧参照の掃除を含む)。
        // 技能以外でも用途を持つアイテム(アウトフィット等)は「解説参照」→「その他」の正規化
        // があるため同じ整備を通す(チェーン解決は内部の条件で判断)
        if (["generalSkill", "styleSkill"].includes(item.type)
            || (item.system?.actions?.length ?? 0) > 0) {
            enforceUsageChainDefaultsOnImport(item).catch(err =>
                console.error("TNX | 用途チェーン既定の適用に失敗しました", err));
        }
        if (item.type === "styleSkill") {
            autoAcquireForStyleSkill(item.parent, item);
        } else {
            // 派生元アウトフィット: 派生データを自動生成(各々 isDerivedData=true＝経験点なし)
            if ((item.system?.derivedDataRefs?.length ?? 0) > 0) autoImportDerivedData(item.parent, item);
            // 付属するアウトフィット(カフェバーのバーカウンター・阿修羅のアームユニット)もいっしょに取り込む
            if ((item.system?.attachedOutfits?.length ?? 0) > 0) autoImportAttachedOutfits(item.parent, item);
        }
    });

    // アウトフィット集計(outfitMod / appearanceModifier)は CastDataModel.prepareDerivedData で
    // 都度算出するため、アイテム変更フックでの再集計・DB 書き戻しは不要。

    // 起動時: 全キャストの経験点を初期化(User flag 同期のため。EXP は派生でなく実保存)。
    for (const actor of game.actors.filter(a => a.type === "cast")) {
        TokyoNovaCastSheet.updateCastExp(actor).catch(e =>
            console.error(`TokyoNOVA | Initial updateCastExp failed for ${actor.name}:`, e)
        );
    }

    Hooks.on('updateActor', async (actor, diff, options) => {
        if (actor.type === 'cast' && options.calcExp !== false && !options.syncing) {
            if (diff.system) {
                 await TokyoNovaCastSheet.updateCastExp(actor);
            }
        }

        // 2-1: cast の ownership 変更 → ownerUserId(User UUID)を記録
        // GM クライアントのみ実行。syncing フラグ付きの更新(ownerUserId 記録後の折り返し等)は無視。
        // diff.ownership に依存しない: Foundry v13 の ownership 更新では diff.ownership が
        // 設定されない場合があるため。recordCastOwnerUser 自体が resolveOwnerUserIdAction で
        // 変更不要(none)の場合を早期 return するため、全 cast 更新で呼んでも安全。
        if (actor.type === 'cast' && !options.syncing && game.user.isGM) {
            try {
                await recordCastOwnerUser(actor);
            } catch (e) { console.error(`TokyoNOVA | Failed to record ownerUserId for cast ${actor.name}:`, e); }
        }

        // 2-2: ownerUserId 新規記録 → cast と User flag の history を双方向マージ(初回同期)
        // diff.system?.ownerUserId が設定されている = recordCastOwnerUser が ownerUserId を更新した
        // syncing: true の更新(起動時スキャン等)はここに到達しないため startup scan は直接呼ぶ
        if (actor.type === 'cast' && diff.system?.ownerUserId && !options.syncing && game.user.isGM) {
            try {
                const ownerUser = game.users.find(u => u.uuid === actor.system.ownerUserId);
                if (ownerUser) await performInitialHistorySync(actor, ownerUser);
            } catch (e) { console.warn(`TokyoNOVA | Failed initial history sync for cast ${actor.name}:`, e); }
        }

        // syncWithOwner OFF→ON → 初回同期(performInitialHistorySync 内で syncWithOwner ゲート済み)
        if (actor.type === 'cast' && diff.system?.syncWithOwner === true && actor.system.ownerUserId && !options.syncing && game.user.isGM) {
            try {
                const ownerUser = game.users.find(u => u.uuid === actor.system.ownerUserId);
                if (ownerUser) await performInitialHistorySync(actor, ownerUser);
            } catch (e) { console.warn(`TokyoNOVA | Failed initial history sync (ON) for cast ${actor.name}:`, e); }
        }

        // syncWithOwner ON→OFF → 由来分離
        if (actor.type === 'cast' && diff.system?.syncWithOwner === false && actor.system.ownerUserId && !options.syncing && game.user.isGM) {
            try {
                const ownerUser = game.users.find(u => u.uuid === actor.system.ownerUserId);
                if (ownerUser) await performUnsyncSeparation(actor, ownerUser);
            } catch (e) { console.warn(`TokyoNOVA | Failed unsync separation for cast ${actor.name}:`, e); }
        }

        // isGhost 変更時の CS修正再集計は不要(prepareDerivedData が isGhost を見て都度算出する)。

        // 2-2: cast → User flag EXP 同期(syncWithOwner が ON の場合のみ)
        // syncing フラグで updateUser → updateCastExp → updateActor の再帰を遮断する
        if (actor.type === 'cast' && actor.system.ownerUserId && actor.system.syncWithOwner && !options.syncing && game.user.isGM) {
            try {
                const ownerUser = game.users.find(u => u.uuid === actor.system.ownerUserId);
                if (ownerUser) {
                    await syncCastExpToUser(ownerUser);
                }
            } catch (e) { console.warn(`TokyoNOVA | Failed to sync EXP to User flag:`, e); }
        }
    });

    // 2-2: User flag(exp/history)変更 → レコードシート再描画 + cast ローカル履歴同期
    // syncCastExpToUser が { syncing: true } で書き込むため、その折り返しはここで遮断する
    // 初回同期も画面へ反映する。syncing はデータの再同期だけを遮断し、再描画は遮断しない。
    // 全クライアントでレコードシートを再描画してから GM クライアントのみ cast 同期を行う
    Hooks.on('updateUser', async (user, diff, options) => {
        const flagDiff = diff.flags?.[SYSTEM_ID];
        if (!flagDiff) return;
        if (!("exp" in flagDiff) && !("history" in flagDiff)) return;

        // 全クライアント: 開いているレコードシートを再描画
        const sheet = foundry.applications?.instances?.get(`tnx-record-sheet-${user.id}`);
        if (sheet?.rendered) sheet.render();

        if (options.syncing || !game.user.isGM) return;

        const linkedCasts = game.actors.filter(
            a => a.type === 'cast' && a.system.ownerUserId === user.uuid && a.system.syncWithOwner
        );
        const { history: userHistory } = getUserFlagData(user);
        for (const cast of linkedCasts) {
            // cast ローカルの system.history を User flag に合わせて同期
            const historySyncUpdate = buildCastHistorySyncUpdate(cast.system.history, userHistory);
            if (!foundry.utils.isEmpty(historySyncUpdate)) {
                await cast.update(historySyncUpdate, { calcExp: false, syncing: true });
            }
            await TokyoNovaCastSheet.updateCastExp(cast);
        }
    });
}
