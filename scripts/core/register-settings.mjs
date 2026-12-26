/**
 * @fileoverview システム設定(game.settings)の登録。
 *
 * tnx.mjs の init フックから切り出したもの。**呼ぶ順序に意味がある**ため、
 * tnx.mjs 側は元の並びのまま順に呼ぶ。ここで並びを変えないこと。
 */

import { SYSTEM_ID } from "../constants.mjs";
import { TnxCardSetupApp } from "../app/tnx-card-setup-app.mjs";
import { registerFocusSystemSetting } from "../focus-system/state.mjs";
import { registerSessionStateSetting, registerAppearanceExpTracking, registerMiracleUseLogging } from "../session/session-state.mjs";
import { registerSubSceneSetting } from "../session/subscenes.mjs";
import { registerPartSlotPresetSetting } from "../app/part-slot-preset-app.mjs";

export function registerSettings() {
    // --- システム設定の登録 ---
    // 部位スロットプリセット(ワールド設定＋編集アプリメニュー。新規キャストへ流し込む)
    registerPartSlotPresetSetting();

    // 実行中 FS判定の正本
    registerFocusSystemSetting();
    registerSessionStateSetting();
    // 登場シーン数の記帳(経験点配布の「全て自動で入力する」の元・アクティブ GM のみが書く)
    registerAppearanceExpTracking();
    registerMiracleUseLogging();
    registerSubSceneSetting();

    game.settings.register(SYSTEM_ID, "defaultHandMaxSize", {
        name: "デフォルトの手札上限数",
        hint: "各ユーザーの手札上限の基本となる枚数を設定します。ユーザーが個別に設定していない場合、この値が適用されます。",
        scope: "world",
        config: true,
        type: Number,
        default: 4,
        requiresReload: true
    });

    // ワールドデータの版番号。core/migrations.mjs の表をここまで適用済み、を表す。
    // 一回限りの移行はすべてこの 1 つで管理する——ゲートを移行ごとに増やさない
    game.settings.register(SYSTEM_ID, "dataVersion", {
        scope: "world", config: false, type: Number, default: 0,
    });

    // ── 以下は版番号より前に使っていた個別ゲート。**取り込みのためだけに残す** ──
    // 版番号を持たない既存ワールドが「どこまで済んでいるか」を推定する材料(migrations.mjs の
    // legacy)。新しい移行でこれらを増やさないこと。読み手が居なくなったら消してよい
    game.settings.register(SYSTEM_ID, "usageTypeCanonicalMigrated", {
        scope: "world", config: false, type: Boolean, default: false,
    });
    game.settings.register(SYSTEM_ID, "capabilityTransferCleanupScheme", {
        scope: "world", config: false, type: Number, default: 0,
    });

    // チームの退場連動(既定オフ)。登場は判定を振るか等の判断が多く
    // 自動化しない(オミット)が、退場は純粋な記帳なので連動できる——という非対称が
    // 設計根拠。連動の適用は手動の退場操作(パネルの×・盤面のトークン削除)のみ
    game.settings.register(SYSTEM_ID, "teamLinkedExit", {
        name: "チームの退場連動",
        hint: "チームを組んでいるキャラクターを退場させたとき、チームの登場中メンバー全員を一緒に退場させます。",
        scope: "world",
        config: true,
        type: Boolean,
        default: false,
    });

    game.settings.register(SYSTEM_ID, "shuffleOnDeckReset", {
        name: "山札リセット時にシャッフル",
        hint: "山札のリセット（全回収）や捨て札の回収を行った際、自動的に山札をシャッフルします。",
        scope: "world",
        config: true,
        type: Boolean,
        default: false // デフォルトはOFF
    });

    // カードID設定（config: false — UIはカードセットアップアプリで管理）
    const _cardIdSetting = { scope: "world", config: false, type: String, default: "" };
    game.settings.register(SYSTEM_ID, "cardDeckId",       { ..._cardIdSetting });
    game.settings.register(SYSTEM_ID, "discardPileId",    { ..._cardIdSetting });
    game.settings.register(SYSTEM_ID, "neuroDeckId",      { ..._cardIdSetting });
    game.settings.register(SYSTEM_ID, "scenePileId",      { ..._cardIdSetting });
    game.settings.register(SYSTEM_ID, "accessCardPileId", { ..._cardIdSetting });
    game.settings.register(SYSTEM_ID, "gmTrumpDiscardId", { ..._cardIdSetting });

    // HUD UI 状態（クライアントローカル）
    const _hudUiSetting = { scope: "client", config: false, type: Boolean, default: false };
    game.settings.register(SYSTEM_ID, "hudRightCollapsed",  { ..._hudUiSetting });
    game.settings.register(SYSTEM_ID, "hudBottomCollapsed", { ..._hudUiSetting });
    game.settings.register(SYSTEM_ID, "hudAccessCollapsed", { ..._hudUiSetting, default: true });
    // 参加者パネルはステータスと受け渡し先(D&D)を常時見せる場のため、既定は展開
    game.settings.register(SYSTEM_ID, "hudParticipantsCollapsed", { ..._hudUiSetting });
    // 神業は使うときだけ開けばよいので、既定は折りたたみ
    game.settings.register(SYSTEM_ID, "hudMiracleCollapsed", { ..._hudUiSetting, default: true });
    // HUD のホットバーで開いているタブ(クライアントローカル)
    game.settings.register(SYSTEM_ID, "hudHotbarTab", { scope: "client", config: false, type: String, default: "favorites" });

    // シナリオコントロールパネル UI 状態（クライアントローカル）
    game.settings.register(SYSTEM_ID, "scenarioPanelTab", {
        scope: "client", config: false, type: String, default: "flow",
    });
    game.settings.register(SYSTEM_ID, "scenarioPanelSceneListOpen", { ..._hudUiSetting });
    game.settings.register(SYSTEM_ID, "scenarioPanelRotationOpen",  { ..._hudUiSetting });

    game.settings.register(SYSTEM_ID, "revealPlayerHands", {
        name: "プレイヤーの手札を開示",
        hint: "有効にすると全ユーザーのHUDにプレイヤー全員の手札が表示されます。",
        scope: "world",
        config: true,
        type: Boolean,
        default: false,
    });

    game.settings.registerMenu(SYSTEM_ID, "cardSetup", {
        name: "カードをセットアップ",
        label: "カードの設定を開く",
        hint: "山札・手札などのカードドキュメントを作成・割り当てします。",
        icon: "fas fa-cards",
        type: TnxCardSetupApp,
        restricted: true,
    });
}
