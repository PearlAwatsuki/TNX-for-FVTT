/**
 * @fileoverview 登場判定フロー(正本 Appearance_Check.md)。
 *
 * 起動＝シナリオコントロールパネルの「登場判定」ボタン。TN は現在
 * シーンのエリア(セキュリティ・ランク)から自動供給・手入力なし(データ駆動)。危険値ペナルティは
 * **達成値に加算**(グリーン×1/ホワイト×2)。サンクチュアリは危険値ペナルティ
 * 装備の携帯で登場不可。ゴースト登場は判定前ダイアログの選択肢。
 *
 * 判定の起動は唯一の起動関数 `activateItemCheck` に集約(extraOpen で TN・危険値行・完了継続を
 * 注入)。成功の帰結は完了継続 `appearance`(tnx-check-flow の CONTINUATIONS)が適用する。
 * 使用技能の既定候補は社会/コネ分類だが、**他の技能も選択できる**(可否の裁定は卓・システムは
 * 制限しない)。登場判定は1シーンに1回で、成功でも失敗でも、結果が出たときに1回と数える。
 *
 * **判定そのものはブロックしない**: どの参加者にも平等に「判定を
 * 失敗する権利」がある(それによって手札を入れ替えていく)。「登場：不可」やサンクチュアリの
 * 危険値装備携帯でも判定は行え、結果が必ず失敗になる(ctx.forcedFailure)。
 */

import { appearanceCheckParams, hasNegativeDangerOutfit, isAppearanceSkillKey, canStartAppearanceCheck } from "../rules/appearance.mjs";
import { appearanceBlockOf } from "../rules/time-boundary.mjs";
import { loadSkillClassByKey } from "../dictionary/skill-dictionary.mjs";
import { standInMatchesKey } from "../rules/designation-response.mjs";
import { getSessionState, getCurrentSceneAppearance, requestAppearanceCheckUsed } from "../session/session-state.mjs";
import { isAppearing, setAppearing } from "../session/appearance-state.mjs";
import { preparedVehicle } from "../session/vehicle-state.mjs";
import { isDrone, isDroneOnly } from "../rules/vehicle.mjs";
import { SCENE_AREA_OPTIONS } from "../rules/session.mjs";
import { formatSkillName } from "../core/identification.mjs";
import { computeOutfitAggregates } from "../data/helpers.mjs";

const { DialogV2 } = foundry.applications.api;

/** 登場判定時点のアイテム実効値から危険値合計を再計算する。 */
export function currentAppearanceModifier(actor) {
    return computeOutfitAggregates(
        actor?.items?.map?.(item => ({ type: item.type, system: item.system })) ?? []
    ).appearance;
}

/** エンディングの自由登場。操作するのは自分の担当キャラクターだけ。 */
export async function startFreeAppearance() {
    const st = getSessionState();
    if (!st.actStarted || st.phase !== "ending") return;
    const actor = game.user.character;
    if (!actor || isAppearing(actor)) return;
    await setAppearing(actor, true, { ghost: false });
}

/** パネルの「登場判定」ボタンから起動する。 */
export async function startAppearanceCheck() {
    const st = getSessionState();
    if (st.phase === "ending") return;
    if (!st.actStarted) return void ui.notifications.warn("アクトが開始されていません。");
    const actor = game.user.character;
    if (!actor) return void ui.notifications.warn("担当キャラクターが設定されていません。");
    if (!canStartAppearanceCheck({ actorId: actor.id, checkedActorIds: st.appearanceCheckActorIds })) {
        return void ui.notifications.info("このシーンでは既に登場判定を行っています。");
    }

    // シーンの登場設定は行＋実行時の上書き(シーン開始ダイアログ)の合成を通して読む。
    // 巡回シーンや「未設定」の行では、その場で決めたエリア・目標値・指定技能がここに乗る
    const scene = getCurrentSceneAppearance();
    const params = appearanceCheckParams({
        area:       scene.area,
        mode:       scene.mode,
        fixedValue: scene.fixedValue,
        mod:        scene.mod,
        appearanceModifier: currentAppearanceModifier(actor),
        hasNegativeDangerItem: hasNegativeDangerOutfit(
            actor.items.map(i => ({ type: i.type, system: i.system }))),
        // キャラクター側の登場不可(行動不可・逮捕令状)は登場判定が自動失敗になる
        appearanceBlock: appearanceBlockOf(actor.effects?.contents ?? []),
    });
    // 強制失敗の理由の表示文字列(結果カードの成否バナーに出す)。判定は通常どおり走る
    const FORCED_FAILURE_LABELS = {
        none:      "登場：不可",
        sanctuary: "サンクチュアリ・危険値装備",
        incapable: "行動不可",
        arrested:  "逮捕令状",
    };
    const forcedFailure = params.forcedFailure ? FORCED_FAILURE_LABELS[params.forcedFailure] : null;

    const choice = await promptAppearanceOptions(actor, scene.skills);
    if (!choice) return;
    const skill = actor.items.get(choice.skillId);
    if (!skill) return;

    const areaLabel = SCENE_AREA_OPTIONS.find(o => o.value === scene.area && o.value !== "")?.label ?? "";
    const { activateItemCheck } = await import("./item-activation.mjs");
    await activateItemCheck(actor, skill, {
        targetValue: params.targetValue,
        // areaLabel は専用チャットカードの表示用(未設定は ""=行を出さない)。sceneId は、結果が出たときにそのシーンの1回と数えるため
        appearance: { actorId: actor.id, sceneId: st.sceneId, ghost: choice.ghost, areaLabel, area: scene.area || null },
        ...(forcedFailure ? { forcedFailure } : {}),
        ...(params.modifier !== 0
            ? { extraCheckBonuses: [{ formula: String(params.modifier), label: `危険値（${areaLabel}）` }] }
            : {}),
    });
}

/**
 * 使用技能とゴースト登場を選ぶ。候補の並び: シーン指定(あれば先頭)→社会/コネ(既定)→
 * その他。指定は候補の提示であって制限ではない(他の技能も選択できる)。
 * @param {Actor} actor
 * @param {Array<string>} [sceneSkillKeys] シーン行の指定技能(識別キー)
 * @returns {Promise<?{skillId: string, ghost: boolean}>}
 */
async function promptAppearanceOptions(actor, sceneSkillKeys = []) {
    const vehicle = preparedVehicle(actor);
    const zeroPassenger = vehicle?.system?.passenger?.mode === "value" && vehicle.system.passenger.value === 0;
    const droneOnly = vehicle ? isDrone(vehicle) && (isDroneOnly(vehicle) || zeroPassenger) : false;
    const droneCapable = vehicle ? isDrone(vehicle) : false;
    const skills = actor.items.filter(i => i.type === "generalSkill");
    const sceneKeys = new Set(sceneSkillKeys ?? []);

    // スタイル技能の合流: ①指定充足宣言(登場判定)を持つもの ②代用技能で
    // 代用元が該当するもの、を正規の候補としてグループへ並べる。登場判定は「指定は候補の
    // 提示であって制限ではない」のため、ダイアログは全技能プルダウンとし、
    // 候補グループへの合流の形で効かせる(制限型の応答ダイアログには載せない)
    const classByKey = await loadSkillClassByKey();
    const styleScene = [];
    const stylePrimary = [];
    for (const item of actor.items.filter(i => i.type === "styleSkill")) {
        const sys = item.system;
        const subTargets = sys.isSubstitute === true ? (sys.substituteTarget ?? []).filter(Boolean) : [];
        const standIns = (sys.designationStandIn ?? [])
            .filter(d => (d?.kinds ?? []).includes("appearance"));
        const inScene = subTargets.some(t => sceneKeys.has(t))
            || standIns.some(d => [...sceneKeys].some(k => standInMatchesKey(d?.condition ?? "", k, classByKey)));
        if (inScene) { styleScene.push(item); continue; }
        // シーン指定に当たらなくても、社会として扱える宣言・社会/コネの代用元を持つなら既定候補
        if (standIns.length > 0 || subTargets.some(t => isAppearanceSkillKey(t))) stylePrimary.push(item);
    }

    if (!skills.length && !styleScene.length && !stylePrimary.length) {
        ui.notifications.warn("一般技能を持っていないため登場判定を行えません。");
        return null;
    }
    const esc = foundry.utils.escapeHTML;
    const toOptions = (list) => list
        .map(i => `<option value="${i.id}">${esc(formatSkillName(i.name))}</option>`)
        .join("");
    const scene   = [...skills.filter(i => sceneKeys.has(i.system.identificationKey)), ...styleScene];
    const rest    = skills.filter(i => !sceneKeys.has(i.system.identificationKey));
    const primary = [...rest.filter(i => isAppearanceSkillKey(i.system.identificationKey)), ...stylePrimary];
    const others  = rest.filter(i => !isAppearanceSkillKey(i.system.identificationKey));
    const groups = [
        scene.length   ? `<optgroup label="シーン指定">${toOptions(scene)}</optgroup>` : "",
        primary.length ? `<optgroup label="社会・コネ">${toOptions(primary)}</optgroup>` : "",
        others.length  ? `<optgroup label="その他">${toOptions(others)}</optgroup>` : "",
    ].join("");

    return DialogV2.wait({
        window: { title: "登場判定" },
        classes: ["tokyo-nova", "tnx-dialog"],
        position: { width: 420 },
        content: `
            <div class="form-group">
                <label>使用技能</label>
                <div class="form-fields"><select name="skillId">${groups}</select></div>
            </div>
            <div class="form-group">
                <label>ゴーストとして登場する</label>
                <div class="form-fields"><input type="checkbox" name="ghost" ${droneOnly ? "checked disabled" : droneCapable ? "checked" : ""} /></div>
            </div>${vehicle ? `<p>準備済みヴィークル：${esc(vehicle.name)}${droneOnly ? "（強制ゴースト）" : droneCapable ? "（ゴーストで登場すると遠隔操縦）" : ""}</p>` : ""}`,
        buttons: [
            {
                action: "ok", icon: "fas fa-check", label: "判定へ", default: true,
                callback: (_event, _button, dialog) => ({
                    skillId: dialog.element.querySelector('[name="skillId"]')?.value ?? "",
                    ghost:   droneOnly || dialog.element.querySelector('[name="ghost"]')?.checked === true,
                }),
            },
            { action: "cancel", icon: "fas fa-times", label: "キャンセル", callback: () => false },
        ],
        close: () => null,
    });
}

/**
 * 登場判定を、そのシーンの1回と数える。成功でも失敗でも、結果が出たときに数える。判定の画面を閉じた・始められなかったときは
 * 数えないので、もう一度始められる。再判定は同じ1回なので数えない(完了継続の初回だけが呼ぶ)。
 * @param {{actorId: string, sceneId?: string}} cc 継続文脈
 */
export function recordAppearanceCheckUsed(cc) {
    if (cc?.sceneId) requestAppearanceCheckUsed(cc.actorId, cc.sceneId);
}

/**
 * 登場判定の完了継続(成功で登場・ゴースト選択時は isGhost も)。判定者クライアントで走る
 * (自分のアクター=所有者権限で更新可)。目標値なし(エリア未設定)は成否が出ないため自動登場
 * しない(卓裁定・RL が手動登場で切替)。setAppearing は冪等=再判定の再実行にも安全。
 * ゴーストは登場より先に立てる=盤面反映のトークンが最初から不可視で作られる。
 * @param {{actorId: string, ghost: boolean}} cc 継続文脈
 * @param {{success: ?boolean}} result 判定結果
 */
export async function resolveAppearanceFromCheck(cc, result) {
    if (result?.success !== true) return;
    const actor = game.actors.get(cc?.actorId);
    if (!actor) return;
    await setAppearing(actor, true, { ghost: cc.ghost === true });
    ui.notifications.info(`${actor.name} はシーンに登場した${cc.ghost ? "（ゴースト）" : ""}。`);
}
