/**
 * @fileoverview コンバインした2つのアウトフィットを、計算では1つのアウトフィットとして扱う(純粋関数)。
 *
 * ルール(Outfits.md「コンバイナー」): 二つのアウトフィットを組み合わせて一つのアウトフィットとして扱う。
 * 部位は両方を占有し、分類は両方を引き継ぐ。電制はどちらか高い方。その他のパラメータは、両方にあれば
 * どちらか好きな方(コンバイナーの combine.params で選ぶ)、片方にしかなければそのまま適用する。
 *
 * コンバイン元の2つはキャラクターのアイテムとして残る(見た目の元だけがアウトフィットタブに出る)。
 * 値を足し合わせる計算(制御値修正・CS修正・危険値・防御力・電子妨害で数えるアウトフィット)は、
 * {@link combinedValueItems} を通して、選ばなかった側の値を「無し」として読む。準備・携帯は、
 * 見た目の元(タブで準備・携帯を切り替える方)に合わせる。
 */

/** 両方にあればどちらかを選び、片方にしかなければそのまま使うパラメータのうち、足し合わせる計算に効くもの */
export const COMBINE_SUM_PARAMS = Object.freeze(["appearancePenalty", "controlMod", "combatSpeedMod", "defence"]);

/**
 * パラメータをどちらのコンバイン元から採るか。両方に欄があれば選んだ方(既定は元1)、
 * 片方にしか欄が無ければ、選択に関わらずある方。
 * @param {object} system1 コンバイン元1の system
 * @param {object} system2 コンバイン元2の system
 * @param {string} key パラメータの欄の名前(controlMod など)
 * @param {string|undefined} choice combine.params[key]("1" | "2")
 * @returns {"1"|"2"|null} どちらにも無ければ null
 */
export function pickCombineSource(system1, system2, key, choice) {
  const has1 = system1?.[key] !== undefined;
  const has2 = system2?.[key] !== undefined;
  if (has1 && has2) return choice === "2" ? "2" : "1";
  if (has1) return "1";
  if (has2) return "2";
  return null;
}

/**
 * コンバインしているコンバイナーと、そのコンバイン元。元が両方見つかるものだけ。
 * @param {Iterable<{type:string, uuid?:string, system:object}>} items キャラクターのアイテム
 * @returns {Array<{combiner:object, source1:object, source2:object, appearance:object, other:object}>}
 *   appearance=見た目の元(タブに出る方)、other=もう一方
 */
export function activeCombines(items) {
  const list = [...(items ?? [])];
  const byUuid = (uuid) => (uuid ? list.find(i => i?.uuid === uuid) ?? null : null);
  const out = [];
  for (const combiner of list) {
    if (combiner?.type !== "combiner" || combiner.system?.isCombineActive !== true) continue;
    const source1 = byUuid(combiner.system.combine?.source1);
    const source2 = byUuid(combiner.system.combine?.source2);
    if (!source1 || !source2 || source1 === source2) continue;
    const appearIs2 = combiner.system.combine?.appearance === "2";
    out.push({ combiner, source1, source2, appearance: appearIs2 ? source2 : source1, other: appearIs2 ? source1 : source2 });
  }
  return out;
}

/** 真偽の欄の実効値(readFlag と同じ読み方。xxxTotal があればそれ) */
const flagOf = (system, key) => (typeof system?.[`${key}Total`] === "boolean" ? system[`${key}Total`] : system?.[key] === true);

/** {mode,value} の電制の値。値が無ければ null */
const hackOf = (system) => (system?.hack?.mode === "value" ? Number(system.hack.total ?? system.hack.value) : null);

/**
 * 値を足し合わせる計算に渡すアイテムの一覧。コンバインしている2つは、選ばなかった側のパラメータを
 * 「無し」にし、準備・携帯を見た目の元に合わせた写しに置き換える(元のアイテムは書き換えない)。
 * 見た目の元の写しは、電子妨害で1つとして数えるための combinedCategories(両方の分類)・combinedHack
 * (高い方の電制)を持ち、もう一方の写しは combineHidden を持つ。
 * 何度通しても同じ結果になる。
 * @template T
 * @param {Iterable<T>} items
 * @returns {Array<T|{id:string, uuid:string, type:string, name:string, system:object}>}
 */
export function combinedValueItems(items) {
  const list = [...(items ?? [])];
  const combines = activeCombines(list);
  if (!combines.length) return list;
  const copies = new Map();
  for (const { combiner, source1, source2, appearance, other } of combines) {
    const params = combiner.system.combine?.params ?? {};
    const shown = appearance.system ?? {};
    const copyOf = (source) => {
      const system = Object.create(source.system ?? {});
      // 準備・携帯は見た目の元に合わせる(もう一方はタブに出ず、切り替えられない)
      system.isPrepared = shown.isPrepared === true;
      system.isPreparedEffective = (shown.isPreparedEffective ?? shown.isPrepared) === true;
      system.isCarrying = shown.isCarrying === true;
      system.noPrepareRequired = flagOf(shown, "noPrepareRequired");
      system.noPrepareRequiredTotal = flagOf(shown, "noPrepareRequired");
      return system;
    };
    const sys1 = copyOf(source1);
    const sys2 = copyOf(source2);
    for (const key of COMBINE_SUM_PARAMS) {
      const pick = pickCombineSource(source1.system, source2.system, key, params[key]);
      if (!pick) continue;
      const dropped = pick === "1" ? sys2 : sys1;
      if (dropped[key] !== undefined) dropped[key] = { mode: "none", value: 0 };
    }
    const shownSys = appearance === source1 ? sys1 : sys2;
    const otherSys = appearance === source1 ? sys2 : sys1;
    const hacks = [hackOf(source1.system), hackOf(source2.system)].filter(v => v !== null && Number.isFinite(v));
    shownSys.combinedHack = hacks.length ? Math.max(...hacks) : null;
    const o = other.system ?? {};
    shownSys.combinedCategories = [...(shown.additionalCategories ?? []),
      { major: o.majorCategory, minor: o.minorCategory }, ...(o.additionalCategories ?? [])];
    otherSys.combineHidden = true;
    copies.set(source1, { id: source1.id, uuid: source1.uuid, type: source1.type, name: source1.name, system: sys1 });
    copies.set(source2, { id: source2.id, uuid: source2.uuid, type: source2.type, name: source2.name, system: sys2 });
  }
  return list.map(i => copies.get(i) ?? i);
}

/**
 * コンバイン元の準備・携帯をそろえる更新。コンバインした2つは1つのアウトフィットなので、準備・携帯は同じにする
 * (部位の占有・効果の有効はアイテムごとの準備を見るため)。準備・携帯を変えたコンバイン元があれば、もう一方を
 * それに合わせる(部位があふれて準備が外れたときも両方外れる)。コンバイナーを変えたとき(コンバインした・見た目を
 * 変えた)は、もう一方を見た目の元に合わせる。
 * @param {Iterable<object>} items キャラクターのアイテム
 * @param {object} changed 変わったアイテム(コンバイン元かコンバイナー)
 * @returns {Array<{_id:string, "system.isPrepared"?:boolean, "system.isCarrying"?:boolean}>}
 */
export function planCombinePreparationSync(items, changed) {
  const updates = [];
  for (const c of activeCombines(items)) {
    let from = null, to = null;
    if (changed === c.combiner || changed?.id === c.combiner.id) { from = c.appearance; to = c.other; }
    else if (changed?.id === c.source1.id) { from = c.source1; to = c.source2; }
    else if (changed?.id === c.source2.id) { from = c.source2; to = c.source1; }
    if (!from) continue;
    const update = { _id: to.id };
    for (const key of ["isPrepared", "isCarrying"]) {
      const want = from.system?.[key] === true;
      if ((to.system?.[key] === true) !== want) update[`system.${key}`] = want;
    }
    if (Object.keys(update).length > 1) updates.push(update);
  }
  return updates;
}
