/**
 * @fileoverview ほかの技能の効果に連動して効果を付ける(一覧 B-13)。
 *
 * 判定した人の効果のキー `system.grant.with.<BS>` / `system.grant.withItem.<self|target>` を、判定を行なったときに
 * この判定の文脈(組み合わせた技能・スタイル・対象)で読み、条件に合えば結果のカードの「効果」の欄に行を足す。
 * 足した行は、元の効果と同じ「効果を適用」で付ける(付けるかどうかは、元の効果と同じく卓で決める)。
 * - ヘビィアクセル01＝`grant.with.interference[combined.giga_security==1]` に 18(〈ギガセキュリティ〉の効果を与えた相手に［BS：電子妨害18］)
 * - 〈空ろなる中心Ⅱ〉＝`grant.with.panic[combined.hollow_center==1]` に 0(リアクションのカードの効果の欄＝攻撃した人)
 * - メイクバディ＝`grant.with.weakness[style.mannequin.special==1;target.self==0]` に 0(他人を対象にしたマネキンの特技)
 * 値は BS の強度。強度の無い BS と、強度を書いていない BS(衰弱は付けるときに山札から引いて決める)は 0。
 * - 〈宴の味〉＝`grant.withItem.self.onDamage[combined.taste_of_feast==1;attack.category.physical==1]` に選んだフーズの id
 *
 * 判定の流れ(scripts/flow/tnx-check-flow.mjs)が行を集めて効果を作り、カードの効果の欄({@link mergeLinkedEntries})に入れる。
 */
import { SYSTEM_ID } from "../constants.mjs";
import { CONDITION_KINDS, conditionDisplayName } from "./conditions.mjs";

/** 効果の出どころの名前。使って自分に付けた効果(キャラクターが持つ効果)は、効果の名前 */
const sourceName = (r) => (r?.bearer?.documentName === "Actor" ? r.name : r?.bearer?.name) || r?.name || "";

const finiteNumber = (v) => {
    const s = String(v ?? "").trim();
    const n = Number(s);
    return s !== "" && Number.isFinite(n) ? n : null;
};

/**
 * `grant.with.<BS>` の行から、効果の欄に足す BS の行を作る。強度のある BS は値を強度にする。
 * @param {object} row gatherLinkedGrantRows の行
 * @returns {?{name:string, data:object, grantTarget:"target", timing:"hit"|"damage", linked:true, onlyTargets:?string[]}}
 */
export function linkedConditionEntry(row) {
    const def = CONDITION_KINDS[row?.kind];
    if (!def || def.group !== "bs") return null;
    const magnitude = finiteNumber(row.value) ?? 0;
    const cond = def.magnitudeField && magnitude ? { [row.kind]: { magnitude } } : null;
    const label = conditionDisplayName(row.kind) + (cond ? String(magnitude) : "");
    const by = sourceName(row);
    return {
        name: `［BS：${label}］（${by}）`,
        data: {
            name: conditionDisplayName(row.kind),
            img: def.img ?? "icons/svg/aura.svg",
            statuses: [row.kind],
            disabled: false,
            transfer: false,
            flags: { [SYSTEM_ID]: {
                stackable: def.stackable === true,
                grantTarget: "target",
                tnxDuration: "",
                ...(cond ? { conditions: cond } : {}),
                // 同じ効果の同一性(重ねて付けると置き換える)。足した元の効果と BS で決まる
                effectId: `linked:${row.instance ?? by}:${row.kind}`,
                linkedFrom: by,
            } },
        },
        grantTarget: "target",
        timing: row.onDamage ? "damage" : "hit",
        linked: true,
        onlyTargets: row.onlyTargets ?? null,
    };
}

/**
 * `grant.withItem.<self|target>` の行が指すアイテムと付け方。値はアイテムの id(選ぶ欄のひな形で入る)か、
 * この効果を持つアイテム自身を指す @self。
 * まだ選んでいない(ひな形のまま・空)ときは null。
 * @param {object} row
 * @returns {?{itemId:string, grantTarget:"self"|"target", timing:"hit"|"damage", by:string, onlyTargets:?string[]}}
 */
export function linkedItemSpec(row) {
    // @self＝この効果を持つアイテム自身(デビルメイクライ「この武器でダメージを与えた場合」)
    const raw = String(row?.value ?? "").trim();
    const itemId = raw === "@self" ? String(row?.bearer?.id ?? "") : raw;
    if (!itemId || itemId.includes("{")) return null;
    return { itemId, grantTarget: row.side === "self" ? "self" : "target", timing: row.onDamage ? "damage" : "hit",
        by: sourceName(row), onlyTargets: row.onlyTargets ?? null };
}

/**
 * そのアイテムを使ったのと同じ効果: 効果を持つ最初の用途。用途が無ければ、アイテムに置いた付ける元の効果
 * (transfer が false のもの。デビルメイクライの「《血脈》を使用できない」)と、1回だけ行う処理(チューンランス)を並べた用途。
 * どれも無ければ null。
 * @param {object} item
 * @returns {?{effects:Array<{effectId:string}>}}
 */
export function linkedSourceUsage(item) {
    const usage = (item?.system?.actions ?? []).find(a => (a?.effects ?? []).length);
    if (usage) return usage;
    const refs = [...[...(item?.effects ?? [])].filter(e => e?.transfer === false).map(e => ({ effectId: e.id })),
        ...(item?.system?.processes ?? []).map(p => ({ effectId: p._id }))];
    return refs.length ? { effects: refs } : null;
}

/**
 * カードの効果の欄(usageEffects)に、連動して付ける行を足す。前に足した行(linked)は入れ替える。
 * 元の効果(自分に付けるもの・足した行を除く)がすべて「ウェットの対象には効果がない」なら、足す行も同じにする
 * (ヘビィアクセル01「〈ギガセキュリティ〉の効果を与えた場合」)。
 * @param {?object} payload 今の効果の欄。無ければ作る
 * @param {Array<object>} entries 足す行
 * @param {Array<{uuid:string, name:string}>} targets 効果の欄が無いときに使う対象
 * @param {?string} [sourceActorUuid] 判定した人(自分に付ける行の付け先)
 * @returns {?object}
 */
export function mergeLinkedEntries(payload, entries, targets, sourceActorUuid = null) {
    const list = (entries ?? []).filter(Boolean);
    if (!payload && !list.length) return null;
    const own = (payload?.effects ?? []).filter(e => !e?.linked);
    if (!list.length && own.length === (payload?.effects ?? []).length) return payload;
    const ownTarget = own.filter(e => (e?.data || e?.process) && e.self !== true);
    const wetGate = ownTarget.length > 0 && ownTarget.every(e => e.noEffectVsWet === true);
    const added = list.map(e => ({
        ...e,
        ...(e.grantTarget === "self" ? { self: true } : {}),
        ...(wetGate && e.grantTarget !== "self" ? { noEffectVsWet: true } : {}),
    }));
    if (!payload) return { effects: added, targets: [...(targets ?? [])], sourceActorUuid };
    return { ...payload, effects: [...own, ...added], sourceActorUuid: payload.sourceActorUuid ?? sourceActorUuid };
}

/**
 * 付ける相手を絞った行(対象の条件のある行)を、その相手に付けるか。
 * @param {{onlyTargets?:?string[]}} entry
 * @param {string} uuid
 * @returns {boolean}
 */
export function entryAppliesTo(entry, uuid) {
    return !Array.isArray(entry?.onlyTargets) || entry.onlyTargets.includes(uuid);
}
