/** 装備先(ホスト)とオプションのテスト用のアウトフィット。効果の行は、本物と同じ計算(applyEnchantmentAttributes)で乗せる */
import { SYSTEM_ID } from "../../scripts/constants.mjs";
import { applyEnchantmentAttributes } from "../../scripts/rules/enchantment-attributes.mjs";
import { isOptionSystem } from "../../scripts/rules/outfit-hidden-fields.mjs";

const uuidOf = (id) => `Actor.a.Item.${id}`;
export const slots = (value) => [{ kind: "normal", count: { mode: "value", value } }];
export const bodyPart = (partKey, value) => [{ kind: "bodyPart", partKey, value, requirement: "and", optional: false, slots: 1 }];
export const partOf = (host, n = 1) => [{ kind: "option", requirement: "and", optional: false, slots: n, ...host }];

/** 準備したアウトフィット */
export function outfit(id, type, system, effects = []) {
    const source = { system: { isPrepared: true, isCarrying: true, additionalCategories: [], slots: [],
        partRelation: "and", partOptional: false, partOrChoice: 0, parentItemId: "", parentSlotKind: "normal", ...system } };
    const item = { id, uuid: uuidOf(id), name: id, type, documentName: "Item", actor: {}, _source: source, system: structuredClone(source.system), effects };
    applyEnchantmentAttributes(item);
    item.system.isOption = isOptionSystem(item.system);
    return item;
}

/** オプション optionId の「準備先に適用」の効果が、装備先へ写されたもの */
export const sentBy = (optionId, changes) => ({
    id: `fx-${optionId}`, name: optionId, type: "enchantment", transfer: false,
    flags: { [SYSTEM_ID]: { applyToSelf: true, transferredFrom: `${uuidOf(optionId)}.ActiveEffect.e1` } },
    system: { changes: changes.map(([key, value]) => ({ key, type: "override", value: JSON.stringify(value) })) },
});

export const car = (system = {}) => outfit("車", "vehicle", { majorCategory: "vehicle", minorCategory: "drone", part: bodyPart("piloting", "操縦"), slots: slots(5), ...system });
export const cannon = (system = {}) => outfit("砲", "weapon", { majorCategory: "weapon", minorCategory: "mounted", isRangedWeapon: true,
    part: partOf({ hostMajor: "vehicle" }, 2), parentItemId: "車", slots: slots(1), ...system });
export const weaponOption = (id, system = {}) => outfit(id, "weapon", { majorCategory: "weapon", minorCategory: "weaponOption", part: partOf({ hostMajor: "weapon" }), ...system });
export const specialAmmo = (id, system = {}) => outfit(id, "weapon", { majorCategory: "weapon", minorCategory: "specialAmmo", part: partOf({ hostMajor: "weapon", hostMinor: "specialAmmo" }), ...system });

/** 兵器化「準備した武器を「小分類：搭載兵器」「部位：ヴィークル2」に変更」。部位は「武器(搭載兵器以外)」 */
export const weaponizer = (system = {}) => weaponOption("兵器化", { part: partOf({ hostMajor: "weapon", hostMinor: "mounted", hostMinorExclude: true }), parentItemId: "銃", ...system });
/** 兵器化を準備した、手に持つ射撃武器 */
export const weaponized = (system = {}) => outfit("銃", "weapon", { majorCategory: "weapon", minorCategory: "ranged", isRangedWeapon: true, part: bodyPart("one-hand", "片手持ち"), slots: slots(1), ...system }, [sentBy("兵器化", [
    ["system.outfitCategories", { operation: "update", selector: { mode: "id", id: "primary" }, changes: { minor: "mounted" } }],
    ["system.equip.rows", { operation: "replace", rows: partOf({ hostMajor: "vehicle" }, 2) }],
])]);
