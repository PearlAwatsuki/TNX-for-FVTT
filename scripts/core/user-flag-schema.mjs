/**
 * @fileoverview TnxUserFlag — User flag のスキーマ定義・読み出し・書き込みヘルパー
 *
 * User は DataModel を持てないため、EXP・履歴・手札関連データは flag に保持する。
 * flag は任意 JSON であり型検証がないため、スキーマ(キー構造・初期値)はここで一元管理する。
 * 直接 user.flags を散在して読まず、必ずこのモジュールのヘルパーを経由すること。
 *
 * 関数の種別:
 *   - 純粋関数(引数のみに依存、Foundry 不要): getUserFlagData / getUserFlagHistorySorted /
 *     calcHistoryExpTotal / historyAdd / historyUpdate / historyRemove
 *   - Foundry 依存(同期): resolveEffectiveHandMaxSize
 *   - Foundry 依存(非同期): saveUserFlagHistory / deleteUserFlagHistoryEntry / saveUserFlagCards
 */

import { SYSTEM_ID } from "../constants.mjs";
import { setForcedDeletion } from "./forced-deletion.mjs";


/**
 * User flag のデフォルト値(スキーマの権威)。
 * 将来のバフが handMaxSize に干渉できるよう、手札上限はここで管理する。
 */
const FLAG_DEFAULTS = {
  history: {},
  exp: {
    total: 0,
    value: 0,
    spent: 0,
  },
  handPileId: "",
  trumpCardPileId: "",
  handMaxSize: 4,
  // 現在のシーンのシーンプレイヤーか(プレイヤー側の指定なので User が持つ)。
  // 書き込みはシーン開始/終了処理(session-state.mjs)が行う。
  isScenePlayer: false,
};

/**
 * User の TNX flag データを初期値フォールバック付きで返す。
 * flag が未設定のキーは FLAG_DEFAULTS の値を返す。
 *
 * @param {object} user  Foundry User ドキュメント(または { flags: {...} } 形式のオブジェクト)
 * @returns {{ history: object,
 *             exp: { total: number, value: number, spent: number },
 *             handPileId: string, trumpCardPileId: string, handMaxSize: number }}
 */
export function getUserFlagData(user) {
  const f = user?.flags?.[SYSTEM_ID] ?? {};
  return {
    history:        f.history          ?? FLAG_DEFAULTS.history,
    exp: {
      total:        f.exp?.total       ?? FLAG_DEFAULTS.exp.total,
      value:        f.exp?.value       ?? FLAG_DEFAULTS.exp.value,
      spent:        f.exp?.spent       ?? FLAG_DEFAULTS.exp.spent,
    },
    handPileId:     f.handPileId       ?? FLAG_DEFAULTS.handPileId,
    trumpCardPileId: f.trumpCardPileId ?? FLAG_DEFAULTS.trumpCardPileId,
    handMaxSize:    f.handMaxSize      ?? FLAG_DEFAULTS.handMaxSize,
    isScenePlayer:  f.isScenePlayer    ?? FLAG_DEFAULTS.isScenePlayer,
  };
}

/**
 * User の TNX history flag を表示用の配列(日付昇順ソート済み)に変換する。
 * 日付なし行は末尾に並ぶ。
 *
 * @param {object} user
 * @returns {Array<{id: string, date: string, title: string, exp: number, rl: string, players: string}>}
 */
export function getUserFlagHistorySorted(user) {
  const { history } = getUserFlagData(user);
  const arr = Object.values(history);
  arr.sort((a, b) => {
    if (!a.date && !b.date) return 0;
    if (!a.date) return 1;
    if (!b.date) return -1;
    return new Date(a.date) - new Date(b.date);
  });
  return arr;
}

// ─── 純粋関数: history オブジェクトマップの変換 ───────────────────────────

/**
 * history マップの全エントリの exp を合計する。
 * @param {object} historyMap
 * @returns {number}
 */
export function calcHistoryExpTotal(historyMap) {
  return Object.values(historyMap ?? {}).reduce(
    (sum, entry) => sum + (Number(entry.exp) || 0),
    0,
  );
}

/**
 * history マップに新規エントリを追加した新しいマップを返す。
 * 既存マップは変更しない。
 * エントリの `castUuid` は**そのセッションに連れて行ったキャスト**の UUID(空＝紐づけ無し)。
 * キャストシートの履歴表示はこれで絞る(紐づけ無しは出さない)。`exp.total` の集計は絞り込みに
 * 影響されない——経験点はプレイヤーに付与され、キャストは消費の単位のため。
 *
 * @param {object} historyMap
 * @param {{ id: string, date: string, title: string, exp: number, rl: string, players: string,
 *           castUuid?: string }} entry
 * @returns {object}
 */
export function historyAdd(historyMap, entry) {
  return { ...historyMap, [entry.id]: { ...entry } };
}

/**
 * history マップの指定エントリを変更した新しいマップを返す。
 * entryId が存在しない場合は元のマップをそのまま返す。
 * @param {object} historyMap
 * @param {string} entryId
 * @param {object} changes  上書きするフィールド
 * @returns {object}
 */
export function historyUpdate(historyMap, entryId, changes) {
  if (!Object.prototype.hasOwnProperty.call(historyMap, entryId)) return historyMap;
  return { ...historyMap, [entryId]: { ...historyMap[entryId], ...changes } };
}

/**
 * history マップから指定エントリを除いた新しいマップを返す。
 * entryId が存在しない場合は元のマップをそのまま返す。
 * @param {object} historyMap
 * @param {string} entryId
 * @returns {object}
 */
export function historyRemove(historyMap, entryId) {
  if (!Object.prototype.hasOwnProperty.call(historyMap, entryId)) return historyMap;
  const copy = { ...historyMap };
  delete copy[entryId];
  return copy;
}

// ─── Foundry 依存: 実効手札上限の解決 ───────────────────────────────────────

/**
 * 実効手札上限を3層で合成する純粋関数(層③)。
 * 実効上限 = max(0, base + AE 修正合計)。
 * base = User flag の明示値 ?? ゲーム設定の既定値。
 *
 * @param {number} base  ベース上限(層①既定 or 層②明示)
 * @param {number} mod   AE 修正の合計(層③)
 * @returns {number}
 */
export function computeEffectiveHandMaxSize(base, mod) {
  return Math.max(0, (Number(base) || 0) + (Number(mod) || 0));
}

/**
 * 手札上限 AE 修正(handMaxSizeMod)を合算する(層③)。
 * User は DataModel/AE を持てないため、アクターの AE 着地値 system.handMaxSizeMod を合算する。
 * - プレイヤー: 所有 cast(ownerUserId === user.uuid)から。
 * - RL(GM): ワールド内の全 guest から。ゲストは全員 RL の
 *   持ち物のため ownerUserId 相当の絞り込みを持たない。手札上限修正は基本「メインプロセス中」
 *   効果のため重複の懸念は実質ない(正本 Card_Operations.md「手札上限」)。
 *
 * @param {User|null|undefined} user
 * @returns {number}
 */
export function gatherHandMaxSizeMod(user) {
  if (!user?.uuid || !globalThis.game?.actors) return 0;
  let mod = 0;
  for (const actor of game.actors) {
    if (actor.type === "cast" && actor.system?.ownerUserId === user.uuid) {
      mod += Number(actor.system.handMaxSizeMod) || 0;
    }
    if (actor.type === "guest" && user.isGM) {
      mod += Number(actor.system?.handMaxSizeMod) || 0;
    }
  }
  return mod;
}

/**
 * ユーザーの実効手札上限を返す。
 *
 * 層①: ゲーム設定 defaultHandMaxSize(既定)。
 * 層②: User flag handMaxSize(明示設定があれば base を上書き)。
 * 層③: 所有 cast の AE 修正合計(handMaxSizeMod)。
 *
 * FLAG_DEFAULTS を経由しないことで「未設定」と「明示的に 4 を設定」を区別できる。
 *
 * @param {User|null|undefined} user  Foundry User ドキュメント
 * @returns {number}
 */
export function resolveEffectiveHandMaxSize(user) {
  // 手札はユーザー単位。同じ持ち主のキャスト・RLのゲストで「上限を変更する」効果を読む。
  if (user?.uuid) {
    for (const actor of globalThis.game?.actors ?? []) {
      if (!(actor.type === "cast" && actor.system?.ownerUserId === user.uuid) && !(actor.type === "guest" && user.isGM)) continue;
      if (Number.isInteger(actor.system?.handMaxSizeOverride)) return actor.system.handMaxSizeOverride;
    }
  }
  const explicit = user?.flags?.[SYSTEM_ID]?.handMaxSize;
  const base = explicit !== undefined
    ? explicit
    : game.settings.get(SYSTEM_ID, "defaultHandMaxSize");
  return computeEffectiveHandMaxSize(base, gatherHandMaxSizeMod(user));
}

// ─── Foundry 依存: flag への書き込み ─────────────────────────────────────

/**
 * 変更後の history マップと再計算した exp.total を一括で User flag に保存する。
 * exp.value / exp.spent は経験点の同期ロジック(exp-user-sync.mjs)が担当するため変更しない。
 * @param {User} user  書き込み対象の Foundry User
 * @param {object} newHistoryMap  保存する新しい history マップ
 * @returns {Promise<User>}
 */
export async function saveUserFlagHistory(user, newHistoryMap) {
  const newTotal = calcHistoryExpTotal(newHistoryMap);
  return user.update({
    [`flags.${SYSTEM_ID}.history`]: newHistoryMap,
    [`flags.${SYSTEM_ID}.exp.total`]: newTotal,
  });
}

/**
 * User flag の history から指定エントリを削除し、exp.total を更新する。
 *
 * saveUserFlagHistory でオブジェクト全体を渡すと Foundry の mergeObject が
 * 欠落キーを保持してしまい削除が反映されない。Foundry v14 の ForcedDeletion 演算子で
 * 対象キーのみを明示的に削除する。
 *
 * @param {User} user  書き込み対象の Foundry User
 * @param {string} entryId  削除するエントリの ID
 * @returns {Promise<User>}
 */
export async function deleteUserFlagHistoryEntry(user, entryId) {
  const { history } = getUserFlagData(user);
  const newHistory = historyRemove(history, entryId);
  const newTotal = calcHistoryExpTotal(newHistory);
  const update = { [`flags.${SYSTEM_ID}.exp.total`]: newTotal };
  setForcedDeletion(update, `flags.${SYSTEM_ID}.history.${entryId}`);
  return user.update(update);
}

/**
 * User flag に手札および切り札の Cards UUID を保存する。
 *
 * @param {User} user  書き込み対象の Foundry User
 * @param {string} handPileId
 * @param {string} trumpCardPileId
 * @returns {Promise<User>}
 */
export async function saveUserFlagCards(user, handPileId, trumpCardPileId) {
  return user.update({
    [`flags.${SYSTEM_ID}.handPileId`]: handPileId,
    [`flags.${SYSTEM_ID}.trumpCardPileId`]: trumpCardPileId,
  });
}

/**
 * シーンプレイヤーか否かを保存する。シーン開始/終了処理(session-state.mjs)が
 * GM クライアントから全ユーザー分を付け替える。
 * @param {User} user
 * @param {boolean} value
 */
export async function saveIsScenePlayer(user, value) {
  return user.update({ [`flags.${SYSTEM_ID}.isScenePlayer`]: value === true });
}

/**
 * HUD のホットバーのマスの並び(添字＝マスの位置、中身＝アイテムか技能の組み合わせの id。空のマスは null)。
 * ユーザーごと・キャラクターごと・タブごとに持つ。並べ替えていない(お気に入りなら登録していない)タブは null。
 * @param {User} user
 * @param {string} actorId
 * @param {string} tab rules/hotbar.mjs の HOTBAR_TABS の key
 * @returns {?Array<?string>}
 */
export function getHotbarSlots(user, actorId, tab) {
  return user?.flags?.[SYSTEM_ID]?.hotbarSlots?.[actorId]?.[tab] ?? null;
}

/** ホットバーのマスの並びを保存する。 */
export async function saveHotbarSlots(user, actorId, tab, slots) {
  return user.update({ [`flags.${SYSTEM_ID}.hotbarSlots.${actorId}.${tab}`]: slots });
}

/** 位置を覚えるようになる前の、お気に入りの登録(アイテムの id の並び順だけ)。読むだけで、もう書かない。 */
export function getHotbarFavorites(user, actorId) {
  return user?.flags?.[SYSTEM_ID]?.hotbarFavorites?.[actorId] ?? [];
}
