/**
 * @fileoverview TokyoNovaActiveEffect - TNX の独自適用と Foundry 標準の適用を調停する。
 *
 * 本システムは全バフを DataModel の _applyEffectBuffs で自前適用する(CONFIG.ActiveEffect.
 * legacyTransferral=false)。カスタムキー(check.* / system.category.* 等)は実在しないパスへ
 * 向くため、ネイティブの applyActiveEffects がアクターへ適用しても無害なゴミになる。
 *
 * ただし名前装飾(キー `name`)だけは例外: `name` はドキュメントの実在フィールドで、
 * 自動適用オン(transfer:true)のアイテム効果がネイティブ適用パスでアクターに乗ると **actor.name を
 * 破壊**する(アイテム名の装飾は _applyEffectBuffs が bearer アイテムへ直接行うため、ネイティブ側の
 * アクター適用は不要かつ有害)。そこで **Actor への `name` 変更だけ** apply を無効化する。
 * 数値/文字列/真偽の自前適用は effect.apply を `system.<パス>` で呼ぶため影響しない。
 * v14 では標準適用が静的 applyChange に移ったため、shouldApplyChange で TNX のキーを
 * 除外する。独自適用からの apply は新しい静的 API へ橋渡しする。
 */
import { deepeningEffectAllowed } from "../rules/shiki-deepening.mjs";
import { parseEffectChangeTarget, normalEffectSourceIsAvailable } from "../data/item/helpers.mjs";
import { SYSTEM_ID } from "../constants.mjs";
import { isEnchantment, normalizeEffectKindData, validateEffectTargetOutfit, ENCHANTMENT_STATUS_FLAGS } from "../rules/ae-kind.mjs";
import { OUTFIT_TYPES } from "../data/item/outfit-categories.mjs";
import { normalizeEnchantmentChanges } from "../rules/enchantment-attributes.mjs";
import { forcedDeletion } from "./forced-deletion.mjs";

export class TokyoNovaActiveEffect extends ActiveEffect {
  get isSuppressed() {
    return super.isSuppressed || !deepeningEffectAllowed(this);
  }

  get modifiesActor() {
    if (isEnchantment(this)) return false;
    if (!normalEffectSourceIsAvailable(this, this.parent)) return false;
    return super.modifiesActor;
  }

  async _preCreate(data, options, user) {
    if (options.tnxAEMigration) return super._preCreate(data, options, user);
    if (isEnchantment(this)) {
      const next = normalizeEffectKindData(this.toObject());
      validateEffectTargetOutfit(next, this.parent);
      this.updateSource({ statuses: [], flags: next.flags });
      const path = next.system?.changes ? "system.changes" : "changes";
      this.updateSource({ [path]: normalizeEnchantmentChanges(next.system?.changes ?? next.changes ?? []) });
      // updateSourceのマージでは削除されない既存キーも除去する。
      this.updateSource({ flags: { [SYSTEM_ID]: Object.fromEntries(
        ENCHANTMENT_STATUS_FLAGS.map(k => [k, forcedDeletion()])
      ) } });
    }
    return super._preCreate(data, options, user);
  }

  async _preUpdate(data, options, user) {
    if (options.tnxAEMigration) return super._preUpdate(data, options, user);
    const next = foundry.utils.mergeObject(this.toObject(), foundry.utils.expandObject(data), { inplace: false });
    if (isEnchantment(next)) {
      const normalized = normalizeEffectKindData(next);
      validateEffectTargetOutfit(normalized, this.parent);
      const path = next.system?.changes ? "system.changes" : "changes";
      const changes = normalizeEnchantmentChanges(next.system?.changes ?? next.changes ?? []);
      if (data.system?.changes) delete data.system.changes;
      // ネスト・フラットが混在する更新でも、正規化後の配列を一つだけ渡す。
      for (const key of Object.keys(data)) if (key.startsWith(`${path}.`)) delete data[key];
      data[path] = changes;
      data.statuses = [];
      for (const key of ["applyToParent", "applyToTarget", "applyToEquipped", "applyToSelf", "targetItemId"]) data[`flags.${SYSTEM_ID}.${key}`] = normalized.flags[SYSTEM_ID][key];
      for (const key of ENCHANTMENT_STATUS_FLAGS) {
        if (data.flags?.[SYSTEM_ID]) delete data.flags[SYSTEM_ID][key];
        for (const path of Object.keys(data)) {
          if (path === `flags.${SYSTEM_ID}.${key}` || path.startsWith(`flags.${SYSTEM_ID}.${key}.`)) delete data[path];
        }
        data.flags ??= {};
        data.flags[SYSTEM_ID] ??= {};
        data.flags[SYSTEM_ID][key] = forcedDeletion();
      }
    } else if (data.type !== undefined) {
      data.flags ??= {};
      data.flags[SYSTEM_ID] = {
        ...(data.flags[SYSTEM_ID] ?? {}),
        applyToParent: forcedDeletion(),
        applyToTarget: forcedDeletion(),
        applyToEquipped: forcedDeletion(),
        applyToSelf: forcedDeletion(),
        targetItemId: forcedDeletion(),
      };
    }
    return super._preUpdate(data, options, user);
  }
  /**
   * v14 の標準適用は apply() を通らない。TNX のキーは派生値の確定後に
   * _applyEffectBuffs / 判定処理が評価するため、標準処理では適用しない。
   * ここで評価すると @item の参照がなく、素値の変更や二重適用も起こる。
   */
  shouldApplyChange(change, options) {
    if (isEnchantment(this)) return false;
    if (!normalEffectSourceIsAvailable(this, this.parent)) return false;
    if (parseEffectChangeTarget(change)) return false;
    return super.shouldApplyChange(change, options);
  }

  /** @override — Actor ドキュメントへの `name` 変更(名前装飾)はネイティブ適用しない。 */
  apply(document, change) {
    if (isEnchantment(this) && (document?.documentName !== "Item" || !OUTFIT_TYPES.has(document.type))) return {};
    if (document instanceof Actor && change?.key === "name") return {};
    // v14 では instance.apply が廃止され applyChange に統合された。
    if (typeof this.constructor.applyChange === "function") {
      return this.constructor.applyChange(document, { ...change, effect: this });
    }
    return super.apply(document, change);
  }
}
