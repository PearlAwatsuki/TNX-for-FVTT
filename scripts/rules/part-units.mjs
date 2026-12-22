/**
 * @fileoverview 部位を置き換える・増やすアウトフィットと、装備先の選択。
 *
 * キャラクターの部位スロット(片手持ち2 など)を1つずつの「部位」に分け、それぞれが
 * 生身か、アウトフィットの効果で増えた分か、アウトフィットが置き換えた分かを決める。
 * そのうえで、準備しているアウトフィットがどの部位を使っているかを割り当てる。
 *
 * - 置き換えるアウトフィット(グリフォンなど)は、その部位の行の「置き換える部位」(part[].replaces)に
 *   挙げた部位を、自身が使った部位の割合(片腕2つのうち1つ=半分、全身義体の義体1つのうち1つ=すべて)だけ
 *   置き換える。自身が使う部位は置き換えない。
 *   行ごとに持つのは、ベーシックフレーム(片腕／片脚の選択候補)のように、使う行で置き換える部位が違うため。
 * - 装備先(equipChoices)を選ばなかったアウトフィットは、生身の部位を先に使う。生身が
 *   空いていなければ、プルダウンで上にある方(アイテムの並び順)から空いている部位を使う。
 * - 2つ以上を使う部位(両手持ち=片手持ち2)は、同じ順で選んだ部位すべてを使う。装備先を選べば、
 *   その部位を先に使い、残りを生身→プルダウンの順で使う。
 * - 装備先のプルダウンの表記: 生身は部位名だけ、ほかは「片手持ち（グリフォン）」。
 *   同じアウトフィット(識別キーが同じ)の分は1つにまとめ、生身が残っていなければ部位名だけの
 *   選択肢は出さない。両手持ちのように2つ以上を使う部位は、使う部位の名前を並べる
 *   (「両手持ち（ロングボウ・グリフォン）」)。使う先が使う数より多い(片手持ちが3つ以上)ときだけ、
 *   どれを先に使うかの選択肢が分かれる。
 * 部位の数そのものは変わらない(占有の計算は computePartOccupancy のまま)。
 */

import { selectedPartRows, partIsOptional } from "../data/item/part-helpers.mjs";
import { OUTFIT_TYPES } from "../data/item/outfit-categories.mjs";

/** 生身の部位の選択肢の値 */
export const EQUIP_CHOICE_BODY = "body";
/** アウトフィットの部位の選択肢の値(識別キーごと) */
export const equipChoiceGroup = (groupKey) => `g:${groupKey}`;

/**
 * @typedef {Object} PartUnitOutfit
 * @property {string} id
 * @property {string} name 表記に使う名前
 * @property {string} groupKey 同じアウトフィットをまとめるキー(識別キー、無ければ名前)
 * @property {boolean} isPrepared
 * @property {Array} part 部位の行(行の replaces=その行で置き換える部位のキー)
 * @property {Array<{key:string, choice:string}>} [equipChoices] 部位ごとの装備先
 */

/**
 * @param {Object} input
 * @param {Array} input.slots キャラクターの実効部位スロット(partSlotsEffective)
 * @param {Array<{key:string, itemId:string, amount:number}>} [input.addedSources] 効果で増えた部位と、増やしたアイテム
 * @param {PartUnitOutfit[]} input.outfits アウトフィット(アイテムの並び順)
 * @returns {{choices: Record<string, Array<{value:string, label:string}>>,
 *            assignments: Record<string, Array<{key:string, group:string}>>,
 *            equippedBy: Record<string, string[]>}}
 *   choices: 部位キーごとの装備先の選択肢。assignments: アウトフィットごとに使った部位。
 *   equippedBy: 部位を置き換えた・増やしたアイテムごとに、その部位を使っているアウトフィット
 */
export function planPartUnits({ slots = [], addedSources = [], outfits = [] } = {}) {
    const real = new Map();      // token -> {label, count}
    const aliases = new Map();   // token -> {label, targetKey, targetPart, targetCount}
    const keyIndex = new Map();
    const labelIndex = new Map();
    for (const s of (slots ?? [])) {
        const label = String(s?.value ?? "").trim();
        const key = String(s?.key ?? "").trim();
        if (!label && !key) continue;
        const token = key || label;
        if (real.has(token) || aliases.has(token)) continue;
        if (s.occupiesOther) {
            aliases.set(token, { label: label || key, targetKey: String(s.targetKey ?? "").trim(),
                targetPart: String(s.targetPart ?? "").trim(), targetCount: Math.max(0, Number(s.targetCount) || 0) });
        } else {
            real.set(token, { label: label || key, count: Math.max(0, Number(s.count) || 0) });
        }
        if (key && !keyIndex.has(key)) keyIndex.set(key, token);
        if (label && !labelIndex.has(label)) labelIndex.set(label, token);
    }
    const resolve = (key, label) => (key && keyIndex.get(key)) || (label && labelIndex.get(label)) || "";

    const list = (outfits ?? []).filter(Boolean);
    const byId = new Map(list.map((o, index) => [o.id, { outfit: o, index }]));
    const rankOf = (id) => (byId.get(id)?.index ?? list.length) + 1;

    // 部位を1つずつに分ける。生身が先、効果で増えた分は増やしたアイテムの順
    const units = new Map();
    for (const [token, def] of real) {
        const added = [];
        let rest = def.count;
        for (const src of (addedSources ?? [])) {
            if (resolve(String(src?.key ?? "").trim(), "") !== token) continue;
            const source = byId.get(src.itemId)?.outfit;
            if (!source) continue;
            for (let n = Math.max(0, Number(src.amount) || 0); n > 0 && rest > 0; n--, rest--) {
                added.push({ origin: "added", sourceId: source.id, name: source.name,
                    groupKey: source.groupKey || source.name, rank: rankOf(source.id), occupant: null });
            }
        }
        const body = Array.from({ length: rest }, () => ({ origin: "body", rank: 0, occupant: null }));
        units.set(token, [...body, ...added]);
    }
    const groupOf = (unit) => unit.origin === "body" ? EQUIP_CHOICE_BODY : equipChoiceGroup(unit.groupKey);
    const byRank = (x, y) => x.rank - y.rank;

    /** アウトフィットが使う部位(2つ以上を使う部位は使う先へ展開する) */
    const consumptionsOf = (o) => {
        if (o.minorCategory === "housingAccessory") return [];
        if (o.partOptional && (o.part ?? []).every(r => typeof r?.optional !== "boolean")) return [];
        const added = Array.isArray(o.partAdded) ? o.partAdded : [];
        const alt = String(o.partAltChoice ?? "").trim();
        const chosenOr = alt ? added.find(r => r?.relation === "or" && String(r?.key ?? "").trim() === alt) : null;
        const refs = [];
        const push = (key, label, slots, replaces = []) => {
            const token = resolve(key, label);
            if (!token || slots <= 0) return;
            const alias = aliases.get(token);
            if (alias) {
                const target = resolve(alias.targetKey, alias.targetPart);
                if (real.has(target)) refs.push({ token: target, amount: slots * alias.targetCount, choiceKey: token, alias: true, replaces, taken: [] });
            } else if (real.has(token)) {
                refs.push({ token, amount: slots, choiceKey: token, alias: false, replaces, taken: [] });
            }
        };
        if (chosenOr) push(String(chosenOr.key ?? "").trim(), "", Math.max(0, Number(chosenOr.slots) || 0));
        else {
            for (const row of selectedPartRows(o)) {
                if (!row || partIsOptional(row, o.partOptional)) continue;
                const kind = row.kind === "reference" ? row.refSubKind : row.kind;
                if (kind !== "bodyPart") continue;
                push(String(row.partKey ?? "").trim(), String(row.value ?? "").trim(), Math.max(0, Number(row.slots) || 0),
                    (Array.isArray(row.replaces) ? row.replaces : []).map(k => String(k ?? "").trim()).filter(Boolean));
            }
        }
        for (const r of added.filter(r => r?.relation === "and")) push(String(r.key ?? "").trim(), "", Math.max(0, Number(r.slots) || 0));
        return refs;
    };
    const choiceOf = (o, ref) =>
        String((o.equipChoices ?? []).find(c => String(c?.key ?? "").trim() === ref.choiceKey)?.choice ?? "").trim();

    const assignments = {};
    /** 選んだ装備先を先に、無ければ生身→プルダウンの順で空いている部位を使う */
    const take = (o, ref) => {
        const choice = choiceOf(o, ref);
        const free = (units.get(ref.token) ?? []).filter(u => !u.occupant).sort(byRank);
        const ordered = choice ? [...free.filter(u => groupOf(u) === choice), ...free.filter(u => groupOf(u) !== choice)] : free;
        for (const unit of ordered.slice(0, ref.amount)) {
            unit.occupant = o.id;
            ref.taken.push(unit);
            (assignments[o.id] ??= []).push({ key: ref.choiceKey, group: groupOf(unit) });
        }
    };
    /** 装備先を選んだものから割り当てる(選ばなかったものに先に取られないように) */
    const assign = (refs) => {
        for (const { o, ref } of refs) if (choiceOf(o, ref)) take(o, ref);
        for (const { o, ref } of refs) if (!choiceOf(o, ref)) take(o, ref);
    };

    const prepared = list.filter(o => o.isPrepared).map(o => ({ o, refs: consumptionsOf(o) }));
    const isReplacer = ({ refs }) => refs.some(ref => ref.replaces.length);
    const replacers = prepared.filter(isReplacer);
    assign(replacers.flatMap(({ o, refs }) => refs.map(ref => ({ o, ref }))));

    // 置き換え: 行で使った部位の割合(使った数÷その部位の数)だけ、端数は切り上げ。片腕2つのうち1つなら
    // 片手持ち2つのうち1つ・籠手1つのうち1つ、全身義体(義体1つのうち1つ)ならすべて。
    // 使った部位と出どころが同じもの(生身・増やしたアイテム)を先に
    for (const { o: r, refs } of replacers) {
        const own = new Set(refs.map(ref => ref.token));
        for (const ref of refs) {
            if (!ref.taken.length) continue;
            const ownCount = (units.get(ref.token) ?? []).length || 1;
            for (const key of new Set(ref.replaces)) {
                const token = resolve(key, key);
                if (!real.has(token) || own.has(token)) continue;
                const count = Math.ceil(ref.taken.length * (units.get(token) ?? []).length / ownCount);
                for (let i = 0; i < count; i++) {
                    const from = ref.taken[i % ref.taken.length];
                    const pool = (units.get(token) ?? []).filter(u => u.origin !== "replaced");
                    const unit = pool.find(u => u.origin === from.origin && u.sourceId === from.sourceId)
                        ?? pool.find(u => u.origin === "body") ?? pool[0];
                    if (!unit) break;
                    Object.assign(unit, { origin: "replaced", sourceId: r.id, name: r.name,
                        groupKey: r.groupKey || r.name, rank: rankOf(r.id) });
                }
            }
        }
    }
    assign(prepared.filter(x => !isReplacer(x)).flatMap(({ o, refs }) => refs.map(ref => ({ o, ref }))));

    const choices = {};
    for (const [token, def] of real) {
        const seen = new Set();
        choices[token] = [];
        for (const unit of [...(units.get(token) ?? [])].sort(byRank)) {
            const value = groupOf(unit);
            if (seen.has(value)) continue;
            seen.add(value);
            choices[token].push({ value, label: unit.origin === "body" ? def.label : `${def.label}（${unit.name}）` });
        }
    }
    // 2つ以上を使う部位: 使う先の部位のどれを先に使うか(その部位の選択肢の値)ごとに、使う部位の名前を
    // 並べる。使う先が使う数より多い(片手持ちが3つ以上)ときだけ選ぶ余地がある
    for (const [token, alias] of aliases) {
        const target = resolve(alias.targetKey, alias.targetPart);
        if (!real.has(target)) continue;
        const all = [...(units.get(target) ?? [])].sort(byRank);
        const labelFor = (choice) => {
            const ordered = choice ? [...all.filter(u => groupOf(u) === choice), ...all.filter(u => groupOf(u) !== choice)] : all;
            const names = [...new Set(ordered.slice(0, alias.targetCount).filter(u => u.origin !== "body").map(u => u.name))];
            return names.length ? `${alias.label}（${names.join("・")}）` : alias.label;
        };
        const options = [];
        if (all.length > alias.targetCount) {
            for (const value of new Set(all.map(groupOf))) {
                const label = labelFor(value);
                if (!options.some(o => o.label === label)) options.push({ value, label });
            }
        }
        choices[token] = options.length >= 2 ? options : [{ value: "", label: labelFor("") }];
    }

    const equippedBy = {};
    for (const unit of [...units.values()].flat()) {
        if (unit.origin === "body" || !unit.occupant || unit.occupant === unit.sourceId) continue;
        const ids = (equippedBy[unit.sourceId] ??= []);
        if (!ids.includes(unit.occupant)) ids.push(unit.occupant);
    }
    return { choices, assignments, equippedBy };
}

/**
 * キャラクターのアウトフィットから planPartUnits を呼ぶ。部位スロットは実効値(partSlotsEffective)、
 * 増えた分は partSlotSources(character-base の効果の適用で記録)を読む。並びはアイテムの並び順(sort)。
 * @param {Actor} actor
 */
export function planActorPartUnits(actor) {
    const items = [...(actor?.items ?? [])].filter(i => OUTFIT_TYPES.has(i?.type))
        .sort((x, y) => (Number(x.sort) || 0) - (Number(y.sort) || 0));
    const outfits = items.map(i => {
        const sys = i.system ?? {};
        return {
            id: i.id, name: i.name, groupKey: String(sys.identificationKey ?? "").trim() || i.name,
            isPrepared: sys.isPrepared === true, minorCategory: sys.minorCategory,
            part: sys.part, partRelation: sys.partRelation, partOrChoice: sys.partOrChoice, partOptional: sys.partOptional,
            partAdded: sys.partAdded, partAltChoice: sys.partAltChoice,
            equipChoices: sys.equipChoices ?? [],
        };
    });
    return planPartUnits({
        slots: actor?.system?.partSlotsEffective ?? actor?.system?.partSlots ?? [],
        addedSources: actor?.system?.partSlotSources ?? [],
        outfits,
    });
}
