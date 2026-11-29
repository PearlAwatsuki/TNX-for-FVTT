/**
 * @fileoverview 戦闘タブの表示データ組み立て(2026-09-07 シート基底から移設)。
 *
 * 用途の timing(タイミング)で節に分け、行動可否・警告・神業の表示形を作る。アクターの
 * アイテムと状態を読むだけで、シートの状態(編集モード・DOM)には触れない。
 */

import { attackLabel } from "../ui/outfit-view.mjs";
import { TnxSkillUtils } from "../core/tnx-skill-utils.mjs";
import { readFlag } from "../data/item/helpers.mjs";
import { usesMaxTotalOf, usesMaxBaseOf } from "../data/item/uses.mjs";
import { aggregateDefence } from "../rules/damage.mjs";
import { vehicleDefenceItems, crewVehicle, isGhostAppearing, preparedDrone } from "../session/vehicle-state.mjs";
import { usageDisplayName } from "../rules/usage-types.mjs";
import { usageParentName } from "../core/usage-derivation.mjs";

/**
 * 戦闘タブの表示データ(フェーズ10-6・表示中心)。正本は Outfits.md「生身・パラメータの適用宣言・
 * 携帯/準備の適用範囲」「生身の変更」(2026-07-02)と Combat_Flow.md・Damage_Rules.md。
 * 一覧は置かない(武器/防具の一覧はアウトフィットタブの仕事・2026-07-02 ユーザー確定)。出すのは——
 * - 生身ライン: 攻撃用/パリー用それぞれの「現在の生身」。既定は未変更の生身
 *   (アクターの baseAttack/baseGuard=攻I+0/受0)で、準備済みの全身義体・生身変更装備
 *   (isFleshChange)を書き換え元として選択できる(便宜的事前設定・非強制)。
 *   通常武器の使用は攻撃判定の用途に移管(案2)。〈二刀流〉等の合算は12の判定フロー側。
 * - 防御力: 全ての義体を含む種別ごとの合計(S/P/I)。物理ダメージ算出の減算項(消費は12)。
 * (技能タブ先頭の技能の組み合わせの一覧は prepareComboList が別に組む。)
 * - 効果系(負傷・BS)は状態タブの領分で、戦闘タブには置かない(2026-07-02 ユーザー確定)。
 */
export function prepareCombatData(actor, context) {
    const boarding = crewVehicle(actor);
    context.boarding = boarding ? { uuid: boarding.vehicle.uuid, name: boarding.vehicle.name,
        role: boarding.member.operationMode === "remote" ? "遠隔操縦" : boarding.member.role === "driver" ? "操縦" : "同乗" } : null;
    const items = actor.items;
    const sys = actor.system;
    // 実効準備(isPreparedEffective)で使用可否を見る: オプション武器(搭載兵器等)は装備先が
    // 準備済みでないと使用候補に出さない(課題2)。非オプションは isPrepared と同値。
    const usable = (i) => !!((i.system.isPreparedEffective ?? i.system.isPrepared) || readFlag(i.system, "noPrepareRequired"));
    const refs = sys.weaponRefs ?? {};
    const mvT = (f) => f?.mode === "value" ? (f.total ?? f.value) : null;
    const bySort = (a, b) => (a.sort ?? 0) - (b.sort ?? 0);

    // 選択候補: 準備済みの武器全体＋全身義体(2026-07-02 再改修)。〈二刀流〉〈黒羽の矢〉等は
    // その技能の判定時に扱うため、ここでは「基本として選択している武器」を事前設定する。
    // 生身変更装備(isFleshChange)・全身義体は生身のデータを書き換えていることを示すため
    // 「生身（アウトフィット名）」と表記する(例: 全身義体セイバーセンス→「生身（セイバーセンス）」)。
    const candidates = items
        .filter(i => usable(i) && (i.type === "weapon" || i.type === "cyborg"))
        .sort(bySort);
    const displayName = (i) =>
        (i.type === "cyborg" || readFlag(i.system, "isFleshChange")) ? `生身（${i.name}）` : i.name;

    // 攻撃用/パリー用それぞれの参照先を解決する。未選択(空)＝未変更の生身(アクターのデータ)。
    const fleshAttack = () => {
        const a = sys.baseAttack ?? {};
        return `${a.damageTypeTotal || a.damageType || "I"}+${(a.value ?? 0) + (a.mod ?? 0)}`;
    };
    const fleshGuard = () => String((sys.baseGuard?.value ?? 0) + (sys.baseGuard?.mod ?? 0));
    const attackSrc = refs.attackItemId ? candidates.find(i => i.id === refs.attackItemId) : null;
    const parrySrc  = refs.parryItemId  ? candidates.find(i => i.id === refs.parryItemId)  : null;
    const ghostAppearance = isGhostAppearing(actor);
    const remoteDronePrepared = ghostAppearance && !!preparedDrone(actor);
    context.combatAttackRef = remoteDronePrepared ? { _id: null, name: "ー", attack: "ー" } : attackSrc ? {
        _id: attackSrc.id, name: displayName(attackSrc),
        attack: attackLabel(attackSrc.system.attack),
    } : { _id: null, name: "生身", attack: fleshAttack() };
    context.combatParryRef = remoteDronePrepared ? { _id: null, name: "ー", guard: "ー" } : parrySrc ? {
        _id: parrySrc.id, name: displayName(parrySrc),
        guard: parrySrc.system.guardValue?.mode === "reference" ? "解説参照" : mvT(parrySrc.system.guardValue) !== null ? String(mvT(parrySrc.system.guardValue)) : "-",
    } : { _id: null, name: "生身", guard: fleshGuard() };
    // ゴースト登場中は保存済み選択を消さず、表示と編集だけを無効化する。
    // 攻撃用とパリー用の候補は分ける。パリー側は受け値が数値として成立する候補だけを出し、
    // 表示が「-」になる guardValue.mode !== "value" の装備は選択肢から除外する。受け値0は有効。
    const attackChoices = remoteDronePrepared ? { "": "ー" } : { "": "生身" };
    const parryChoices = remoteDronePrepared ? { "": "ー" } : { "": "生身" };
    if (!remoteDronePrepared) {
        for (const c of candidates) {
            attackChoices[c.id] = displayName(c);
            if (mvT(c.system.guardValue) !== null) parryChoices[c.id] = displayName(c);
        }
    }
    context.combatAttackWeaponChoices = attackChoices;
    context.combatParryWeaponChoices = parryChoices;

    // 防御力: 種別ごとの合計(準備済みの armor/cyborg/vehicle。防具・義体は合算適用・搭乗中
    // ヴィークルの防御力も加算する・2026-07-09 ユーザー確定)。ダメージ算出でも同じ値を使うため、
    // 合算はダメージ算出と同一の aggregateDefence に一本化する(2026-07-16 ユーザー指摘=戦闘タブの合計)。
    context.combatDefenceTotal = aggregateDefence(vehicleDefenceItems(actor));

}

/**
 * 技能の組み合わせ(アクター内用途)の一覧(技能タブの先頭・2026-11-29)。アクターが持つ用途を
 * 用途の timing で束ね、各行はその用途を起動するボタン(ベース技能をアイテムとして起動する)。
 * 旧「タイミングごとの使用技能・アウトフィット」(アイテムの用途を集めて並べる一覧)をこれに置き換えた
 * (ユーザー裁定「用途を収集して一覧に表示する機能も同時に無くします」)。
 * - 空のタイミングは群ごと出さない(2026-11-28 ユーザー指示「空欄のものは完全に非表示」)。並びはルール上の行動順。
 * - 差し込みタイミングは「タイミング」選択肢の名前つき値と「その他」の自由記述の二通りで、項目がある
 *   場合だけ標準群の後ろに出す。自由記述なしの「その他」と「解説参照」は「その他」群(末尾)。
 * - タイミング「-」(指定なし=どのタイミングとも組み合わせ可能)の用途は「指定なし」群(最後)。
 * - 群の中は用途の並び順(一覧で並べ替えた順)。
 * @param {Actor} actor
 * @param {object} context
 */
export function prepareComboList(actor, context) {
    const usages = Array.isArray(actor.system?.actions) ? actor.system.actions : null;
    context.comboList = usages ? { editable: actor.isOwner, groups: [] } : null;
    if (!usages) return;
    const timingLabels = TnxSkillUtils.getSkillOptions().timing;
    const fixedBuckets = [
        { kind: "process", key: "setup",      label: "セットアップ" },
        { kind: "process", key: "initiative", label: "イニシアチブ" },
        { kind: "action",  key: "move",       label: "ムーブ" },
        { kind: "action",  key: "minor",      label: "マイナー" },
        { kind: "action",  key: "major",      label: "メジャー" },
        { kind: "action",  key: "reaction",   label: "リアクション" },
        { kind: "action",  key: "auto",       label: "オート" },
        { kind: "process", key: "clean-up",   label: "クリンナップ" },
    ].map(b => ({ ...b, entries: [] }));
    const byKey = new Map(fixedBuckets.map(b => [`${b.kind}:${b.key}`, b]));
    const inserted = new Map();
    const misc = { label: "その他", entries: [] };
    const unspecified = { label: "指定なし", entries: [] };
    const pushEntry = (entries, usage) => {
        const baseId = usage.baseSkillRef?.itemId || "";
        entries.push({ _id: baseId, usageId: usage._id,
            name: usageDisplayName(usage, usageParentName(actor, usage)) });
    };
    // 差し込みグループの取得/生成。**ラベルで束ねる**——自由記述に「ダメージ算出の直前」と
    // 手入力した用途と、同名の選択肢を選んだ用途は同じタイミングなので同じ群に入れる。
    // rank=表示順(名前つき=選択肢の定義順・自由記述=その後ろ)
    const insertedGroup = (label, rank) => {
        const g = inserted.get(label) ?? { label, entries: [], rank };
        g.rank = Math.min(g.rank, rank);
        inserted.set(label, g);
        return g;
    };
    const timingOrder = Object.keys(timingLabels);
    const classify = (t, usage) => {
        if (!t || !t.value || t.value === "blank") return pushEntry(unspecified.entries, usage);
        if (t.value === "action" || t.value === "process") {
            const name = t.value === "action" ? t.actionName : t.processName;
            const fixed = byKey.get(`${t.value}:${name}`);
            if (fixed) return pushEntry(fixed.entries, usage);
            if (!name || name === "blank") return pushEntry(unspecified.entries, usage);
            // 解説参照(explanation)・その他(other)は「その他」群へ
            return pushEntry(misc.entries, usage);
        }
        if (t.value === "other") {
            const label = (t.timingOther ?? "").trim();
            if (!label) return pushEntry(misc.entries, usage);
            return pushEntry(insertedGroup(label, timingOrder.length).entries, usage);
        }
        if (t.value === "explanation") return pushEntry(misc.entries, usage);
        // 名前つきの差し込みタイミング(「ダメージ算出の直前」「常時」「登場判定」等)。
        // ラベルは選択肢の正本(getSkillOptions().timing)から引く
        const label = timingLabels[t.value];
        if (!label) return pushEntry(misc.entries, usage);
        return pushEntry(insertedGroup(label, timingOrder.indexOf(t.value)).entries, usage);
    };
    for (const usage of usages) classify(usage.timing, usage);
    context.comboList.groups = [
        ...fixedBuckets.filter(b => b.entries.length),
        ...[...inserted.values()].filter(g => g.entries.length).sort((a, b) => a.rank - b.rank),
        ...(misc.entries.length ? [misc] : []),
        ...(unspecified.entries.length ? [unspecified] : []),
    ];
}

/**
 * 神業のボタン(枠)を組む。**枠の数は母数(uses.max の土台)**で、使用回数を増やす効果
 * (《ファイト！》の AE)では増やさない——枠はキャラクターが持つ神業の数を表すもので、
 * 合計 3 が上限だから(2026-09-06 ユーザー指示「ボタンの総数が3で最大になるように」)。
 * 増えた回数は**枠の有効/無効**に効く(使い切った枠が再び押せるようになる)。
 * @param {Item[]} miracles 神業アイテム
 * @returns {object[]} 枠(合計 3 まで)
 */
export function prepareMiraclesForDisplay(miracles) {
    const MAX_SLOTS = 3;
    const items = [...miracles];
    // 枠の配り方: **まず各神業に1枠**、余りを母数の大きい順ではなく並び順に配る。
    // こうしないと、ある神業の回数が増えたときに他の神業の枠を食い潰してしまう
    // (2026-09-06 ユーザー指摘「別の神業のボタンだったものが置き換えられてしまう」)
    const counts = items.map(() => 0);
    let budget = MAX_SLOTS;
    for (let i = 0; i < items.length && budget > 0; i++) { counts[i] = 1; budget--; }
    for (let i = 0; i < items.length && budget > 0; i++) {
        // 神業も汎用 uses(残り = max − spent)に一本化(2026-07-18)。枠の数は母数(AE を数えない)
        const want = Math.max(1, usesMaxBaseOf(items[i].system));
        const add = Math.min(want - counts[i], budget);
        if (add > 0) { counts[i] += add; budget -= add; }
    }
    const slots = [];
    items.forEach((item, idx) => {
        const itemData = item.toObject(false);
        const uses = item.system.uses ?? {};
        // 残りは実効 max(AE 込み)。増えた回数は枠を増やさず、枠の有効/無効に効く
        const remainingUses = Math.max(0, usesMaxTotalOf(item.system) - (Number(uses.spent) || 0));
        for (let i = 0; i < counts[idx]; i++) {
            slots.push({ ...itemData, isPlaceholder: false, instanceIndex: i, isDisabled: i >= remainingUses });
        }
    });
    return slots;
}
