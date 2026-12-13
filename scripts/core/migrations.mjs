/**
 * @fileoverview ワールドデータの一回限り移行を、版番号ひとつで管理する仕組み(2026-09-07)。
 *
 * 経緯: 一回限りの処理が 4 つあり、**それぞれ別のゲート**を持っていた——真偽の設定が 2 つ、
 * 「スキーム番号 >= n」が 2 つ。実行順は ready フックに並んだ呼び出しの順、つまり行の並びが
 * 暗黙の依存関係になっており、増えるたびに設定を 1 つ足し、ゲートの書き方をその場で選ぶ、
 * という形になっていた。移行は**間違えると卓のデータが壊れて戻せない**種類の処理なので、
 * 追加のたびに作法が揺れるのは危うい。
 *
 * ここでは版番号(dataVersion)を 1 つだけ持ち、表に並べた移行を昇順に適用する。
 *
 * ## 移行を足すとき
 * 1. MIGRATIONS の末尾に `{ version: 次の番号, name, run }` を足す(**途中に挿し込まない**)。
 * 2. run は GM クライアントでだけ呼ばれる。冪等に書く(失敗して再実行されうる)。
 * 3. 版番号は移行が成功した直後に 1 つずつ進む。途中で例外が出たらそこで止まり、版番号は
 *    進まない——次のロードで**失敗した移行から**再開する(飛ばさない)。
 *
 * ## 既存ワールドの取り込み
 * 版番号が未設定(0)のワールドは、旧ゲート(legacy)を見て「どこまで済んでいるか」を推定する。
 * 推定は**先頭から連続して済んでいる分まで**——v1 済み・v2 未・v3 済み なら 1 とみなし、
 * v2 と v3 を実行する(v3 の run は冪等なので二重実行は害にならない)。逆に、済んでいるものを
 * 未実行と誤って判定すると、ユーザーが手で直したデータを移行が上書きしうる。安全側は
 * 「済んでいるものを飛ばす」なので、legacy の判定は取りこぼしのない形で書く。
 */

import { SYSTEM_ID } from "../constants.mjs";

/** 版番号を保存するワールド設定のキー。 */
export const DATA_VERSION_SETTING = "dataVersion";

/**
 * 移行の表。**version は連番・追加は末尾のみ**。
 * legacy は「この移行が統一機構より前に別ゲートで実行済みだったか」を返す述語で、
 * 版番号が無いワールドの取り込みにだけ使う(新しい移行には不要)。
 * @type {ReadonlyArray<{version: number, name: string, legacy?: () => boolean, run: () => Promise<void>}>}
 */
export const MIGRATIONS = Object.freeze([
    {
        version: 1,
        name: "部位スロットプリセットの初期化",
        legacy: () => getSetting("partSlotPresetInitialized") === true,
        run: async () => {
            const { initializeDefaultPartSlotPreset } = await import("../app/part-slot-preset-app.mjs");
            await initializeDefaultPartSlotPreset();
        },
    },
    {
        version: 2,
        name: "部位キーの付与",
        legacy: () => (Number(getSetting("partSlotKeyScheme")) || 0) >= 1,
        run: async () => {
            const { migratePartSlotKeys } = await import("../app/part-slot-preset-app.mjs");
            await migratePartSlotKeys();
        },
    },
    {
        version: 3,
        name: "正準名ブリッジ(既定一般技能の用途を行動種別タイプへ)",
        legacy: () => getSetting("usageTypeCanonicalMigrated") === true,
        run: async () => {
            const { canonicalizeSkillActions } = await import("./usage-type-migration.mjs");
            const migrateSkill = async (item) => {
                if (item.type !== "generalSkill") return;
                const src = item.toObject().system ?? {};
                // 行動資格を持つ新形式に、旧正準名による初期値を再注入しない。
                if (src.actionQualifications !== undefined) return;
                const next = canonicalizeSkillActions(
                    { name: item.name, identificationKey: src.identificationKey ?? "", actions: src.actions ?? [] },
                    () => foundry.utils.randomID());
                if (next) await item.update({ "system.actions": next });
            };
            for (const it of game.items.contents) await migrateSkill(it);
            for (const actor of game.actors.contents) {
                for (const it of actor.items.contents) await migrateSkill(it);
            }
        },
    },
    {
        version: 4,
        name: "技能・神業の上に残った転送コピーの掃除",
        legacy: () => (Number(getSetting("capabilityTransferCleanupScheme")) || 0) >= 1,
        run: async () => {
            const { cleanupCapabilityTransferCopies } = await import("./item-transfer.mjs");
            await cleanupCapabilityTransferCopies();
        },
    },
    {
        version: 5,
        name: "既定GMユーザー名をRulerへ変更",
        run: async () => {
            // 初期ユーザーはサーバーがシステム読込前に作るため、初回起動後に変更する。
            // ユーザーが付けた名前は維持し、同名ユーザーがいれば衝突を避ける。
            if (game.users.some(user => user.name === "Ruler")) return;
            const user = game.users.find(user => user.name === "Gamemaster"
                && user.role === CONST.USER_ROLES.GAMEMASTER);
            if (user) await user.update({ name: "Ruler" });
        },
    },
    {
        version: 6,
        name: "欠番（エンチャント型への移行は撤回）",
        // 適用済みワールドの版番号を再利用しない。未適用ワールドでも AE を書き換えない。
        // 保存済み enchantment は register-config の標準 DataModel 互換登録で扱う。
        run: async () => {},
    },
    {
        version: 7,
        name: "AE公開キー・付与型・参照の移行",
        run: async () => {
            const { executeAEMigration } = await import("./ae-migration-execution.mjs");
            const result = await executeAEMigration(game);
            if (result.status !== "complete") {
                game.tnx ??= {};
                game.tnx.aeMigrationReport = result;
                ui.notifications.error("AE移行に未解決のデータがあります。game.tnx.aeMigrationReportで対象と理由を確認してください。", { permanent: true });
                throw new Error(`AE移行を完了できません: ${result.status}`);
            }
        },
    },
    {
        version: 8,
        name: "欠番（記録の無い移行で使われた番号）",
        // 開発用のワールドの版番号が、このリポジトリの履歴に無い移行で 9 まで進んでいた(2026-12-05 確認)。
        // その番号を再利用すると、そのワールドで新しい移行が実行されないため飛ばす
        run: async () => {},
    },
    {
        version: 9,
        name: "欠番（記録の無い移行で使われた番号）",
        run: async () => {},
    },
    {
        version: 10,
        name: "行動資格: 空の資格＋リアクション用途のアクション技能の資格を埋める",
        // 資格は技能の行動資格だけで決まるようになった(2026-12-05)。以前は空の資格とリアクション用途を
        // 持つアクション技能が汎用の資格だった。ただし、用途を書き換えると資格が空になる不具合でもこの形に
        // なっていた(辞典から取得した〈回避〉など)。辞典に同じ識別キーの技能があって資格を持つならその資格へ
        // 戻し、無ければ以前の意味のとおり「リアクション（すべて）」にする
        run: async () => {
            const { hasLegacyGenericQualification, ALL_REACTIONS } = await import("../rules/action-qualifications.mjs");
            const { SKILL_PACKS } = await import("../dictionary/skill-dictionary.mjs");
            const targets = [...game.items.contents, ...game.actors.contents.flatMap(actor => actor.items.contents)]
                .filter(item => ["generalSkill", "styleSkill"].includes(item.type)
                    && hasLegacyGenericQualification(item.toObject().system ?? {}));
            if (!targets.length) return;
            // 辞典の資格: 索引は資格(配列)を返さないため、対象の識別キーの技能だけを個別に読む
            // (getDocument はキャッシュ優先で文書を差し替えない=KI-026)
            const keys = new Set(targets.map(item => item.system.identificationKey).filter(Boolean));
            const dictionary = new Map();
            for (const packName of Object.values(SKILL_PACKS)) {
                const pack = game.packs?.get(packName);
                if (!pack) continue;
                const index = await pack.getIndex({ fields: ["system.identificationKey"] });
                for (const entry of index) {
                    const key = entry.system?.identificationKey;
                    if (!keys.has(key) || dictionary.has(key)) continue;
                    const qualifications = (await pack.getDocument(entry._id))?.toObject().system?.actionQualifications;
                    if (Array.isArray(qualifications) && qualifications.length) dictionary.set(key, [...qualifications]);
                }
            }
            for (const item of targets) {
                await item.update({ "system.actionQualifications": dictionary.get(item.system.identificationKey) ?? [ALL_REACTIONS] });
            }
        },
    },
    {
        version: 11,
        name: "AE の「組み合わせても重複しない」を「重複可」にまとめる(旧フラグを消す)",
        run: async () => {
            const { removeNoComboStackFlags } = await import("./no-combo-stack-migration.mjs");
            await removeNoComboStackFlags(game);
        },
    },
    {
        version: 12,
        name: "技能の旧欄「ダメージ軽減」を保存データから消す(ダメージ修正の欄へ移した値で保存し直す)",
        run: async () => {
            const { rewriteSkillSystems } = await import("./skill-storage-migration.mjs");
            await rewriteSkillSystems(game);
        },
    },
]);

/** 未登録の設定を読んでも落ちないようにする(旧ゲートは将来削除されうる)。 */
function getSetting(key) {
    try { return game.settings.get(SYSTEM_ID, key); }
    catch { return undefined; }
}

/**
 * 旧ゲートから「どこまで済んでいるか」を推定する。**先頭から連続して済んでいる分まで**。
 * 表を純粋な入力として受け取るのでテストできる。
 * @param {ReadonlyArray<{version:number, legacy?: () => boolean}>} migrations
 * @returns {number} 済みとみなす版番号(0=何も済んでいない)
 */
export function inferAppliedVersion(migrations) {
    let applied = 0;
    for (const m of migrations) {
        if (!m.legacy?.()) break;
        applied = m.version;
    }
    return applied;
}

/**
 * 版番号より新しい移行を昇順に適用する。GM クライアントでのみ呼ぶこと。
 * 版番号の読み書きと実行を分けてあるので、実行順と停止条件は runMigrationList でテストできる。
 */
export async function applyPendingMigrations() {
    if (!game.user.isGM) return;
    if (game.users?.activeGM && game.users.activeGM.id !== game.user.id) return;
    let applied = Number(game.settings.get(SYSTEM_ID, DATA_VERSION_SETTING)) || 0;
    if (applied === 0) {
        applied = inferAppliedVersion(MIGRATIONS);
        if (applied > 0) {
            await game.settings.set(SYSTEM_ID, DATA_VERSION_SETTING, applied);
            console.log(`TNX | 既存ワールドの移行状態を取り込みました(データ版 ${applied})`);
        }
    }
    await runMigrationList(MIGRATIONS, applied,
        (v) => game.settings.set(SYSTEM_ID, DATA_VERSION_SETTING, v));
}

/**
 * 移行の適用本体(Foundry 非依存)。適用のたびに record で版番号を進める。
 * 例外はそこで止める——版番号を進めないので、次のロードで同じ移行から再開する。
 * @param {ReadonlyArray<{version:number, name:string, run: () => Promise<void>}>} migrations
 * @param {number} applied 済みの版番号
 * @param {(version:number) => Promise<void>} record 版番号の保存
 * @returns {Promise<number>} 適用後の版番号
 */
export async function runMigrationList(migrations, applied, record) {
    for (const m of migrations) {
        if (m.version <= applied) continue;
        try {
            await m.run();
        } catch (err) {
            console.error(`TNX | データ移行「${m.name}」(版 ${m.version})に失敗しました。`
                + "次回の読み込みでこの移行から再開します。", err);
            return applied;
        }
        await record(m.version);
        applied = m.version;
        console.log(`TNX | データ移行「${m.name}」を適用しました(データ版 ${m.version})`);
    }
    return applied;
}
