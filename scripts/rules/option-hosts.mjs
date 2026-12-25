/**
 * @fileoverview オプション(部位がほかのアウトフィットのもの)と、その装備先。準備の条件(outfit-preparation.mjs)・
 * 実効の準備(character-base.mjs)・シートの装備先の候補(tnx-outfit-sheet.mjs)が、同じ答えを使う。
 */
import { OUTFIT_TYPES } from "../data/item/outfit-categories.mjs";
import { matchesHostDescriptor, canHostOptions, selectedPartRows } from "../data/item/part-helpers.mjs";
import { readFlag } from "../data/item/helpers.mjs";
import { isOptionSystem } from "./outfit-hidden-fields.mjs";
import { outfitSystemWithout } from "./enchantment-attributes.mjs";
import { attachedHostOf } from "./attached-outfits.mjs";

/** オプションの部位の行(装備先の条件と、使うスロットの数) */
export function optionHostSpec(system) {
    return selectedPartRows(system).find(row => (row?.kind === "reference" ? row.refSubKind : row?.kind) === "option") ?? {};
}

/** 装備先の分類・特徴が、オプションの部位の条件に合うか。このオプション自身の効果で変わった分は数えない */
export function hostMatchesOption(host, option, spec = optionHostSpec(option.system)) {
    const system = outfitSystemWithout(host, option);
    return matchesHostDescriptor({ ...system, isLaser: readFlag(system, "isLaser"), isMutantOrgan: readFlag(system, "isMutantOrgan") }, spec);
}

/**
 * このオプションの効果で、装備先が、ほかのアウトフィットに装備するものへ変わったか(兵器化: 手に持つ武器を、
 * ヴィークルに装備する搭載兵器に変える)。変わった時点で装備先の準備は外れるので、ヴィークルを選んで準備し直す
 * までの間も、このオプションは準備したままにする
 */
export function optionMovesHost(host, option) {
    return host?.system?.isOption === true && !isOptionSystem(outfitSystemWithout(host, option));
}

/** このオプションの装備先になれるか。このオプション自身が、装備先を搭載兵器などに変えた分は数えない(スロットの無い武器に準備した兵器化) */
export const canHostOption = (host, option) => canHostOptions(host.system) || optionMovesHost(host, option);

/**
 * もとの部位は体に準備するもので、効果で、ほかのアウトフィットに装備するものへ変わっているか(兵器化した武器・
 * 「準備する部位」でドローンを選んだ武器)
 */
export const isOptionByEffect = (item) => item.system.isOption === true && !isOptionSystem(item._source.system);

/** シートの「装備先」に並べるアウトフィット。たどると自分に戻るもの(自分に装備しているもの)は除く */
export function optionHostCandidates(option, items) {
    const all = Array.from(items ?? []);
    const spec = optionHostSpec(option.system);
    const reachesOption = (item) => {
        const seen = new Set();
        for (let at = item; at && !seen.has(at.id); at = at.system?.isOption ? all.find(i => i.id === at.system.parentItemId) : null) {
            if (at.id === option.id) return true;
            seen.add(at.id);
        }
        return false;
    };
    return all.filter(item => OUTFIT_TYPES.has(item.type) && canHostOption(item, option) && !reachesOption(item)
        && hostMatchesOption(item, option, spec));
}

/**
 * 実効の準備。オプションは、装備先も準備しているときだけ準備しているものとして扱う(ヴィークルに準備した搭載兵器に
 * 準備した特殊弾なら、ヴィークルまでたどる)。付属するもの(阿修羅のアームユニット)は、付属先が準備しているとき。
 * @returns {Map<string, boolean>} アイテムの ID ごと
 */
export function resolvePreparedOutfits(items) {
    const byId = new Map(Array.from(items ?? [], item => [item.id, item]));
    const done = new Map();
    const resolve = (item) => {
        if (done.has(item.id)) return done.get(item.id);
        done.set(item.id, false); // たどって自分に戻ったら、準備していないものとして扱う
        const sys = item.system ?? {};
        let prepared = !!sys.isPrepared;
        if (prepared && sys.isOption && sys.parentItemId) {
            const host = byId.get(sys.parentItemId);
            prepared = !!host && (optionMovesHost(host, item) || resolve(host));
        } else if (prepared && attachedHostOf(item, byId)) prepared = resolve(attachedHostOf(item, byId));
        done.set(item.id, prepared);
        return prepared;
    };
    for (const item of byId.values()) resolve(item);
    return done;
}
