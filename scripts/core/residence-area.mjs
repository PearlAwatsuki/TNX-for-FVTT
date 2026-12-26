/**
 * @fileoverview 住宅施設と住宅エリアの解決(住宅施設の実効値・シーンの舞台候補)。
 *
 * 住宅施設(residence)は基本値(登場判定目標値・電脳/アナログセキュリティ)を持ち、組み合わせた
 * 住宅エリア(housingArea)が修正値とセキュリティ・ランクを供給する。
 * 実効値＝住宅施設の実効値(AE 込み)＋住宅エリアの修正値。
 *
 * シーンの「舞台」に住宅施設を選べるため、この解決をシートとシーン開始ダイアログで共用する(住宅施設は登場判定目標値とエリアを
 * そもそも持っているので、舞台にしたシーンはその2つをそのまま読み取って適用する)。
 */

import { sceneFacts } from "../rules/scene-facts.mjs";

/**
 * 住宅施設が参照する住宅エリア(修正値の集合)を解決する。
 * `housingArea` は辞典選択・ドロップのいずれも UUID を格納する(useHousingAreaDrop は入力 UI の
 * モード切替であって保存形式を区別しない)ため、必ず fromUuid で解決する。
 * @param {object} sys 住宅施設の system(派生済み)
 * @returns {Promise<?{area:string, buyRatingMod:number, preserveExpMod:number,
 *                     appearanceTargetMod:number, cyberSecurityMod:number,
 *                     analogSecurityMod:number, slotMod:number}>}
 */
export async function resolveHousingAreaMods(sys) {
    const ref = sys?.housingArea;
    if (!ref) return null;
    try {
        const areaItem = await fromUuid(ref);
        if (!areaItem || areaItem.type !== "housingArea") return null;
        const s = areaItem.system;
        return {
            area:                s.area                ?? "none",
            buyRatingMod:        s.buyRatingMod         ?? 0,
            preserveExpMod:      s.preserveExpMod       ?? 0,
            appearanceTargetMod: s.appearanceTargetMod  ?? 0,
            cyberSecurityMod:    s.cyberSecurityMod     ?? 0,
            analogSecurityMod:   s.analogSecurityMod    ?? 0,
            slotMod:             s.slotMod              ?? 0,
        };
    } catch { return null; }
}

/**
 * 住宅施設の実効値(登場判定目標値・電脳/アナログセキュリティ)。
 * 素値ではなく **AE の着地先(`…Total`)を優先**して読み、住宅エリアの修正値を足す
 * (「表示は AE 込み実効値・編集入力は base のまま」の規約)。
 * 住宅エリアが未設定・解決できない場合は修正 0・`hasArea=false`。
 * @param {object} sys 住宅施設の system(派生済み)
 * @returns {Promise<{appearanceTarget:number, cyberSecurity:number, analogSecurity:number,
 *                    area:string, hasArea:boolean}>}
 */
export async function residenceEffectiveValues(sys) {
    const mods = await resolveHousingAreaMods(sys);
    const base = (key) => Number(sys?.[`${key}Total`] ?? sys?.[key] ?? 0);
    return {
        appearanceTarget: base("appearanceTarget") + Number(mods?.appearanceTargetMod ?? 0),
        cyberSecurity:    ["none", "reference"].includes(sys?.cyberSecurityMode) ? null : base("cyberSecurity")    + Number(mods?.cyberSecurityMod ?? 0),
        analogSecurity:   ["none", "reference"].includes(sys?.analogSecurityMode) ? null : base("analogSecurity")   + Number(mods?.analogSecurityMod ?? 0),
        area:             mods?.area ?? "none",
        hasArea:          !!mods,
    };
}

/**
 * 目標値の式の `@scene.stage.*`: 今のシーンの舞台に選んだ住宅施設のセキュリティの実効値(〈誘いの扉〉「目標値はその場所の
 * セキュリティレートとなる」)。舞台に住宅施設を選んでいない・「なし」「解説参照」の値は 0。
 * noSecurity=電脳・アナログのどちらも設定されていなければ 1(「特に設定されてない場所では「目標値：10」」＝ + 10 * @scene.stage.noSecurity)。
 * 住宅エリアの修正は辞典から引くため非同期。いつも読める式の言葉ではなく、用途の目標値にだけ渡す。
 * @returns {Promise<{cyberSecurity:number, analogSecurity:number, noSecurity:number}>}
 */
export async function stageSecurityData() {
    const { stage = "", stageOwner = null } = sceneFacts();
    const residence = stageOwner?.items?.get(stage.split(":")[1]) ?? null;
    const values = residence ? await residenceEffectiveValues(residence.system) : {};
    const set = [values.cyberSecurity, values.analogSecurity].map(Number.isFinite);
    return { cyberSecurity: set[0] ? values.cyberSecurity : 0, analogSecurity: set[1] ? values.analogSecurity : 0,
        noSecurity: set.some(Boolean) ? 0 : 1 };
}

/**
 * 住宅施設を舞台にしたときの登場判定パラメータ。
 * エリアは住宅エリアのセキュリティ・ランク(`none` はシーンのエリア未設定と同じ空文字)。
 * @param {object} sys 住宅施設の system(派生済み)
 * @returns {Promise<{targetValue:number, area:string}>}
 */
export async function residenceStageParams(sys) {
    const values = await residenceEffectiveValues(sys);
    return {
        targetValue: values.appearanceTarget,
        area:        values.area === "none" ? "" : values.area,
    };
}

/**
 * シーン開始ダイアログの「舞台」候補＝対象キャラクターが**所持している住宅施設**
 *。所持していれば足りるので、購入判定での入手などで絞り込まない。
 * 並びは対象キャラクターの並び→所持順。
 * @param {Array<string>} actorIds 候補を出すキャラクター(stageCandidateActorIds の結果)
 * @returns {Promise<Array<{value:string, label:string, actorId:string, area:string,
 *                          targetValue:number}>>}
 *          value=`<actorId>:<itemId>`(選択値)・label=「キャスト名／住宅施設名」
 */
export async function listStageCandidates(actorIds) {
    const out = [];
    for (const actorId of (actorIds ?? [])) {
        const actor = game.actors.get(actorId);
        if (!actor) continue;
        for (const item of actor.items.filter(i => i.type === "residence")) {
            const params = await residenceStageParams(item.system);
            out.push({
                value: `${actor.id}:${item.id}`,
                label: `${actor.name}／${item.name}`,
                actorId: actor.id,
                area: params.area,
                targetValue: params.targetValue,
            });
        }
    }
    return out;
}
