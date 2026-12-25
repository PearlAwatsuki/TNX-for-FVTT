/**
 * @fileoverview 準備の条件に合わないアウトフィット(実効属性の変更で条件を失ったもの・初めから条件に合わないもの)を抽出する。
 * reason=知らせる文に入れる理由。withHost=準備先といっしょに外れるもの(準備先を操作した結果なので、知らせは要らない)。
 */
import { OUTFIT_TYPES, hasClassification } from "../data/item/outfit-categories.mjs";
import { computePartOccupancy, OUTFIT_NAME_SLOT_KIND, partIsOptional } from "../data/item/part-helpers.mjs";
import { canHostOption, optionHostSpec, hostMatchesOption, optionMovesHost } from "./option-hosts.mjs";
import { attachedHostOf } from "./attached-outfits.mjs";

const HOST_NOT_PREPARED = "準備先を準備していないため";

/** @returns {Array<{id:string, reason:string, withHost?:true}>} */
export function planInvalidOutfitPreparation(actor) {
    const items = Array.from(actor?.items ?? []).filter(item => OUTFIT_TYPES.has(item.type));
    const invalid = new Map();
    const hostOf = (item) => items.find(candidate => candidate.id === item.system.parentItemId && candidate.id !== item.id) ?? null;
    // 装備先を、ほかのアウトフィットに装備するものへ変えているオプション(兵器化)と、変わった装備先
    const movers = new Set(items.filter(item => item.system.isPrepared && item.system.isOption && optionMovesHost(hostOf(item), item)).map(item => item.id));
    const moved = new Set(items.filter(item => movers.has(item.id)).map(item => item.system.parentItemId));
    const partSlots = actor?.system?.partSlotsEffective ?? actor?.system?.partSlots ?? [];
    for (const item of items) {
        const sys = item.system;
        if ((item._source?.system?.isPrepared ?? sys.isPrepared) !== true) continue;
        if (hasClassification(sys, "background")) continue; // 常時準備・携帯の既存規約。
        if (attachedHostOf(item, items)) continue; // 付属するものの準備は、付属先に合わせて決まる
        if (sys.isPrepared === false) { invalid.set(item.id, "部位が変わり、準備できなくなったため"); continue; }
        if (sys.isOption) {
            if (!sys.parentItemId) { invalid.set(item.id, "準備先を選んでいないため"); continue; }
            const host = hostOf(item);
            if (!host || !(host.system.isPrepared || movers.has(item.id))) {
                invalid.set(item.id, HOST_NOT_PREPARED); continue;
            }
            if (!canHostOption(host, item)) { invalid.set(item.id, "準備先に、スロットが無いため"); continue; }
            const spec = optionHostSpec(sys);
            if (!hostMatchesOption(host, item, spec)) {
                invalid.set(item.id, "準備先の分類・特徴が、装備する条件に合わないため"); continue;
            }
            const slots = (host.system.slots ?? []).filter(slot => slot.count?.mode === "value" && Number(slot.count.total ?? slot.count.value) > 0);
            const selected = slots.find(slot => slot.kind === sys.parentSlotKind);
            const capacity = selected ? Number(selected.count.total ?? selected.count.value)
                : !slots.length && sys.parentSlotKind === OUTFIT_NAME_SLOT_KIND ? 1 : null;
            if (capacity === null) { invalid.set(item.id, "選択した種類のスロットが、準備先に無いため"); continue; }
            const consumption = Number.isFinite(Number(spec.slots)) ? Math.max(0, Number(spec.slots)) : 1;
            if (!partIsOptional(spec, sys.partOptional) && !hasClassification(sys, "housingAccessory") && consumption > capacity) {
                invalid.set(item.id, "準備先のスロットの数が足りないため"); continue;
            }
        }
        const occupancy = computePartOccupancy(partSlots, [{ ...sys, isPrepared: true }]);
        if (occupancy.slots.some(slot => slot.over)) invalid.set(item.id, "使う部位の数が足りないため");
    }
    // 解除されるホストに付いていたオプションも同じ更新で解除する(ヴィークル → 搭載兵器 → 特殊弾と、順にたどる)。
    for (let again = true; again;) {
        again = false;
        for (const item of items) {
            if (!item.system.isPrepared || !item.system.isOption || !invalid.has(item.system.parentItemId)) continue;
            if (movers.has(item.id) || invalid.get(item.id) === HOST_NOT_PREPARED) continue;
            invalid.set(item.id, HOST_NOT_PREPARED);
            again = true;
        }
    }
    return [...invalid].map(([id, reason]) => ({ id, reason, ...(reason === HOST_NOT_PREPARED && !moved.has(id) ? { withHost: true } : {}) }));
}
