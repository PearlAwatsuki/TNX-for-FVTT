import { describe, it, expect } from "vitest";
import { TNX_BOUNDARIES, planConditionRecovery, actionRecoveryPrompt, planActEndDamageCleanup,
         buildIncapableEffectData, planSceneDeadlineExpiry, appearanceBlockOf,
         collectLostCharacters, planPoisonTicks, planSceneDeferredFiring, planTreatedDamageExpiry, durationExpiresAt,
         planEffectExpiry, planActionRecovery, recoveryHold } from "../../scripts/rules/time-boundary.mjs";

const SCOPE = "tokyo-nova-axleration";

/** BS の AE(状態のみ)。`extra` は flags 直下に載る(woundSource 等)。 */
const bs = (id, kind, extra = {}) => ({
    id, statuses: [kind], flags: { [SCOPE]: { conditionKind: kind, ...extra } },
});

/** 「治療するまで回復しない」BS（負傷 woundId に紐づく） */
const untilTreated = (id, kind, woundId) => ({
    id, statuses: [kind],
    flags: { [SCOPE]: { conditionKind: kind, woundSource: woundId, conditions: { [kind]: { durationNote: "治療まで" } } } },
});

/** 負傷そのもの（ダメージチャートの結果） */
const wound = (id, kind) => ({ id, statuses: [kind], flags: { [SCOPE]: { conditionKind: kind } } });

const plan = (effects, boundary, opts) => planConditionRecovery(effects, boundary, opts);

describe("planConditionRecovery()（BS の回復タイミング）", () => {
    describe("本人のメインプロセスに紐づく回復", () => {
        it("恐慌は本人のメインプロセスの直前に回復する", () => {
            const e = [bs("a", "panic")];
            expect(plan(e, TNX_BOUNDARIES.mainProcessStart, { isMainActor: true }).removeIds).toEqual(["a"]);
        });

        it("恐慌は他人のメインプロセスの直前では回復しない", () => {
            const e = [bs("a", "panic")];
            expect(plan(e, TNX_BOUNDARIES.mainProcessStart, { isMainActor: false }).removeIds).toEqual([]);
        });

        it("萎縮・憎悪は本人のメインプロセス終了で回復する", () => {
            const e = [bs("a", "fear"), bs("b", "hatred")];
            expect(plan(e, TNX_BOUNDARIES.mainProcessEnd, { isMainActor: true }).removeIds).toEqual(["a", "b"]);
        });

        it("萎縮・憎悪は他人のメインプロセス終了では回復しない", () => {
            const e = [bs("a", "fear"), bs("b", "hatred")];
            expect(plan(e, TNX_BOUNDARIES.mainProcessEnd, { isMainActor: false }).removeIds).toEqual([]);
        });
    });

    describe("クリンナップの回復", () => {
        it("酩酊(小)と電子妨害はクリンナップで回復する", () => {
            const e = [bs("a", "doped-minor"), bs("b", "interference")];
            expect(plan(e, TNX_BOUNDARIES.cleanup).removeIds).toEqual(["a", "b"]);
        });

        it("酩酊(大)はクリンナップで酩酊(小)に変わる", () => {
            const out = plan([bs("a", "doped-major")], TNX_BOUNDARIES.cleanup);
            expect(out.removeIds).toEqual(["a"]);
            expect(out.downgrades).toEqual([{ id: "a", toKind: "doped-minor" }]);
        });

        it("小と大を同時に受けている場合、小は回復し大が小に変わる（結果は小が1つ）", () => {
            const out = plan([bs("a", "doped-major"), bs("b", "doped-minor")], TNX_BOUNDARIES.cleanup);
            expect(out.removeIds).toEqual(["a", "b"]);
            expect(out.downgrades).toEqual([{ id: "a", toKind: "doped-minor" }]);
        });

        it("恐慌はクリンナップでは回復しない（本人のメインの直前が回復条件）", () => {
            expect(plan([bs("a", "panic")], TNX_BOUNDARIES.cleanup).removeIds).toEqual([]);
        });
    });

    describe("BS の全解除（カット進行終了・シーンが変わる＝退場）", () => {
        it("カット進行終了で BS が全部解除される", () => {
            const e = [bs("a", "panic"), bs("b", "weakness"), bs("c", "doped-major")];
            expect(plan(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).toEqual(["a", "b", "c"]);
        });

        it("全解除では酩酊(大)を小に変換しない（カットを跨がないため）", () => {
            expect(plan([bs("a", "doped-major")], TNX_BOUNDARIES.cutProgressionEnd).downgrades).toEqual([]);
        });

        it("退場でも BS が全部解除される", () => {
            expect(plan([bs("a", "weakness")], TNX_BOUNDARIES.exit).removeIds).toEqual(["a"]);
        });

        it("カット終了（次カットへ続く）では全解除しない", () => {
            expect(plan([bs("a", "weakness")], TNX_BOUNDARIES.cutEnd).removeIds).toEqual([]);
        });

        // 気絶/失神は同じ境界で回復するが、それは**自分の回復条件**による。
        // 全解除の対象はバッドステータスだけ、という切り分けは仮死で確かめる
        it("負傷と、その境界に回復条件を持たない戦闘不能は、BS の全解除では消えない", () => {
            const e = [wound("w", "phys-10"), bs("c", "coma")];
            expect(plan(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).toEqual([]);
        });
    });

    describe("「治療するまで回復しない」BS", () => {
        it("元の負傷が残っている間は全解除でも消えない", () => {
            const e = [wound("w1", "phys-12"), untilTreated("a", "confusion", "w1")];
            expect(plan(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).toEqual([]);
        });

        it("元の負傷が治療されて消えていれば、通常どおり全解除で消える", () => {
            const e = [untilTreated("a", "confusion", "w1")];
            expect(plan(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).toEqual(["a"]);
        });

        it("元の負傷が残っていてもアクト終了では消える", () => {
            const e = [wound("w1", "phys-12"), untilTreated("a", "confusion", "w1")];
            expect(plan(e, TNX_BOUNDARIES.actEnd).removeIds).toEqual(["a"]);
        });
    });

    describe("行動を支払って回復する BS は境界では回復しない", () => {
        it("重圧・捕縛・邪毒はクリンナップでもメインプロセスでも回復しない", () => {
            const e = [bs("a", "pressure"), bs("b", "capture"), bs("c", "poison")];
            expect(plan(e, TNX_BOUNDARIES.cleanup).removeIds).toEqual([]);
            expect(plan(e, TNX_BOUNDARIES.mainProcessEnd, { isMainActor: true }).removeIds).toEqual([]);
        });

        it("ただし全解除（カット進行終了・退場）では他の BS と同じく消える", () => {
            const e = [bs("a", "pressure"), bs("b", "capture"), bs("c", "poison")];
            expect(plan(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).toEqual(["a", "b", "c"]);
        });
    });

    it("効果が無くても落ちない", () => {
        expect(planConditionRecovery(null, TNX_BOUNDARIES.exit)).toEqual({ removeIds: [], downgrades: [] });
    });
});

describe("actionRecoveryPrompt()（行動を支払って回復する BS の確認文・BS カードの左クリック）", () => {
    it("重圧・狼狽はマイナーアクションの使用。重圧は受けている分を全て回復する", () => {
        expect(actionRecoveryPrompt("pressure", "重圧(生命)")).toEqual({ pay: "マイナーアクションを使用して、", recover: "受けている［BS：重圧］をすべて回復します。" });
        expect(actionRecoveryPrompt("confusion", "狼狽")).toEqual({ pay: "マイナーアクションを使用して、", recover: "［BS：狼狽］を回復します。" });
    });
    it("捕縛はメジャーアクションの放棄で、受けている分を全て回復する", () => {
        expect(actionRecoveryPrompt("capture", "捕縛")).toEqual({ pay: "メジャーアクションを放棄して、", recover: "受けている［BS：捕縛］をすべて回復します。" });
    });
    it("邪毒はマイナー・メジャー両方の放棄を一度に宣言する（強度は押したカードの表示のまま）", () => {
        expect(actionRecoveryPrompt("poison", "邪毒3")).toEqual({ pay: "マイナーアクションとメジャーアクションを放棄して、", recover: "［BS：邪毒3］を回復します。" });
    });
    it("境界で回復する BS（恐慌・酩酊）と負傷は対象外", () => {
        expect(actionRecoveryPrompt("panic", "恐慌")).toBeNull();
        expect(actionRecoveryPrompt("doped-minor", "酩酊(小)")).toBeNull();
        expect(actionRecoveryPrompt("unknown", "x")).toBeNull();
    });
});

describe("戦闘不能の回復とアクト終了の後始末", () => {
    it("気絶・失神はカット進行終了で回復する", () => {
        const e = [bs("a", "faint"), bs("b", "swoon")];
        expect(planConditionRecovery(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).toEqual(["a", "b"]);
    });

    it("気絶・失神はカット終了（次カットへ続く）では回復しない", () => {
        expect(planConditionRecovery([bs("a", "faint")], TNX_BOUNDARIES.cutEnd).removeIds).toEqual([]);
    });

    it("仮死・昏睡はカット進行終了では回復しない（治療が要る）", () => {
        const e = [bs("a", "coma"), bs("b", "stupor")];
        expect(planConditionRecovery(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).toEqual([]);
    });

    it("アクト終了で負傷が消える", () => {
        expect(planActEndDamageCleanup([wound("w", "phys-10")])).toEqual(["w"]);
    });

    it("負傷に紐づく戦闘不能も一緒に消える", () => {
        const e = [wound("w", "phys-11"), bs("f", "faint", { woundSource: "w" })];
        expect(planActEndDamageCleanup(e).sort()).toEqual(["f", "w"]);
    });

    it("終端状態（完全死亡・精神崩壊・抹殺）は消さない＝キャラロストは残る", () => {
        const e = [bs("a", "dead"), bs("b", "mind-break"), bs("c", "erased")];
        expect(planActEndDamageCleanup(e)).toEqual([]);
    });

    it("負傷に紐づいていても終端状態は消さない", () => {
        const e = [wound("w", "soc-21"), bs("x", "erased", { woundSource: "w" })];
        expect(planActEndDamageCleanup(e)).toEqual(["w"]);
    });

    it("負傷でも戦闘不能でもない効果は触らない", () => {
        expect(planActEndDamageCleanup([{ id: "z", flags: {} }])).toEqual([]);
    });
});

describe("仮死・昏睡の死亡判定（シーン終了＝退場）", () => {
    it("シーン終了までに治療されなければ完全死亡になる", () => {
        const out = planConditionRecovery([bs("a", "coma")], TNX_BOUNDARIES.exit);
        expect(out.removeIds).toEqual(["a"]);
        expect(out.downgrades).toEqual([{ id: "a", toKind: "dead" }]);
    });

    it("昏睡も同じく完全死亡になる（Damage_Rules の表記どおり）", () => {
        const out = planConditionRecovery([bs("a", "stupor")], TNX_BOUNDARIES.exit);
        expect(out.downgrades).toEqual([{ id: "a", toKind: "dead" }]);
    });

    it("シーンが終わる前（カット進行終了）では死なない", () => {
        expect(planConditionRecovery([bs("a", "coma")], TNX_BOUNDARIES.cutProgressionEnd).removeIds)
            .toEqual([]);
    });

    it("治療されて仮死が消えていれば何も起きない", () => {
        expect(planConditionRecovery([wound("w", "phys-15")], TNX_BOUNDARIES.exit).removeIds).toEqual([]);
    });
});

describe("行動不可（仮死/昏睡の治療後2シーン）", () => {
    const incapable = (id, from) => ({
        id, statuses: ["incapable"],
        flags: { [SCOPE]: { conditionKind: "incapable", conditions: { incapable: { freeFromScene: from } } } },
    });

    it("治療したシーンの2つ後から行動できる", () => {
        expect(buildIncapableEffectData(3).flags[SCOPE].conditions.incapable.freeFromScene).toBe(5);
    });

    it("期限に届くまでは行動不可のまま", () => {
        expect(planSceneDeadlineExpiry([incapable("a", 5)], 4)).toEqual([]);
    });

    it("期限のシーンに入ったら行動不可が外れる", () => {
        expect(planSceneDeadlineExpiry([incapable("a", 5)], 5)).toEqual(["a"]);
    });

    it("期限を過ぎていても外れる（シーンが飛んでも取り残さない）", () => {
        expect(planSceneDeadlineExpiry([incapable("a", 5)], 9)).toEqual(["a"]);
    });

    it("行動不可でない効果は触らない", () => {
        expect(planSceneDeadlineExpiry([bs("a", "faint")], 9)).toEqual([]);
    });

    it("行動不可を受けているかを判定できる", () => {
        expect(appearanceBlockOf([incapable("a", 5)])).toBe("incapable");
        expect(appearanceBlockOf([bs("a", "faint")])).toBeNull();
    });
});

describe("ポストアクトのロスト確認（Scenario_Progress）", () => {
    const chr = (name, effects) => ({ name, effects });

    it("終端状態を持つキャラクターを、状態名つきで挙げる", () => {
        const list = [chr("A", [bs("x", "dead")]), chr("B", [bs("y", "erased")])];
        expect(collectLostCharacters(list)).toEqual([
            { name: "A", labels: ["完全死亡"] },
            { name: "B", labels: ["抹殺"] },
        ]);
    });

    it("複数の終端状態はまとめて挙げる", () => {
        const list = [chr("A", [bs("x", "erased"), bs("y", "dominated")])];
        expect(collectLostCharacters(list)).toEqual([{ name: "A", labels: ["抹殺"] }]);
    });

    it("終端状態が無いキャラクターは挙げない", () => {
        expect(collectLostCharacters([chr("A", [bs("x", "faint")])])).toEqual([]);
    });

    it("誰も居なくても落ちない", () => {
        expect(collectLostCharacters(null)).toEqual([]);
    });
});

describe("邪毒の継続ダメージ（クリンナップごと）", () => {
    const poison = (id, magnitude) => ({
        id, statuses: ["poison"],
        flags: { [SCOPE]: { conditionKind: "poison", conditions: { poison: { magnitude } } } },
    });

    it("受けている邪毒とその強度を返す", () => {
        expect(planPoisonTicks([poison("a", 3)])).toEqual([{ id: "a", magnitude: 3 }]);
    });

    it("強度が無ければ 0 として扱う（数字なしの邪毒）", () => {
        expect(planPoisonTicks([poison("a", undefined)])).toEqual([{ id: "a", magnitude: 0 }]);
    });

    it("邪毒でない状態は返さない", () => {
        expect(planPoisonTicks([bs("a", "pressure"), bs("b", "faint")])).toEqual([]);
    });

    it("無効化されている邪毒は発動しない", () => {
        const disabled = { ...poison("a", 3), disabled: true };
        expect(planPoisonTicks([disabled])).toEqual([]);
    });

    it("効果が無くても落ちない", () => {
        expect(planPoisonTicks(null)).toEqual([]);
    });
});

describe("シーン番号の期限（行動不可・逮捕令状で共用）", () => {
    const deadline = (id, kind, from) => ({
        id, statuses: [kind],
        flags: { [SCOPE]: { conditionKind: kind, conditions: { [kind]: { freeFromScene: from } } } },
    });

    it("種別を問わず、期限に達した効果を落とす", () => {
        const e = [deadline("a", "incapable", 5), deadline("b", "soc-17", 4)];
        expect(planSceneDeadlineExpiry(e, 4)).toEqual(["b"]);
        expect(planSceneDeadlineExpiry(e, 5)).toEqual(["a", "b"]);
    });

    it("期限を持たない効果は落とさない", () => {
        expect(planSceneDeadlineExpiry([bs("a", "faint")], 99)).toEqual([]);
    });
});

describe("登場を塞ぐ状態", () => {
    const arrest = (id, from) => ({
        id, statuses: ["soc-17"],
        flags: { [SCOPE]: { conditionKind: "soc-17", conditions: { "soc-17": { freeFromScene: from } } } },
    });
    const incap = (id) => ({ id, statuses: ["incapable"], flags: { [SCOPE]: { conditionKind: "incapable" } } });

    it("行動不可は登場を塞ぐ", () => {
        expect(appearanceBlockOf([incap("a")])).toBe("incapable");
    });

    it("逮捕令状は登場を塞ぐ", () => {
        expect(appearanceBlockOf([arrest("a", 5)])).toBe("arrested");
    });

    it("行動不可のほうを先に理由として返す（より広い制限）", () => {
        expect(appearanceBlockOf([arrest("a", 5), incap("b")])).toBe("incapable");
    });

    it("塞ぐ状態が無ければ null", () => {
        expect(appearanceBlockOf([bs("a", "faint")])).toBeNull();
        expect(appearanceBlockOf(null)).toBeNull();
    });
});

describe("社会ダメージの「次のシーン」効果の発火", () => {
    const social = (id, kind, fired) => ({
        id, statuses: [kind],
        flags: { [SCOPE]: { conditionKind: kind, ...(fired ? { conditions: { [kind]: { sceneFired: true } } } : {}) } },
    });

    it("休眠している「次のシーン」効果を発火対象として挙げる", () => {
        expect(planSceneDeferredFiring([social("a", "soc-6"), social("b", "soc-7")]))
            .toEqual([{ id: "a", kind: "soc-6" }, { id: "b", kind: "soc-7" }]);
    });

    it("発火済みのものは二度挙げない", () => {
        expect(planSceneDeferredFiring([social("a", "soc-6", true)])).toEqual([]);
    });

    it("「次のシーン」効果でない負傷は挙げない", () => {
        expect(planSceneDeferredFiring([social("a", "soc-17")])).toEqual([]);
    });

    it("効果が無くても落ちない", () => {
        expect(planSceneDeferredFiring(null)).toEqual([]);
    });
});

describe("〈凶刃〉の衰弱: 付けたダメージのカードの負傷を治療するまで回復しない", () => {
    const fromDamage = (id, messageId) => ({ id, statuses: ["weakness"],
        flags: { [SCOPE]: { conditionKind: "weakness", untreatedDamage: messageId, conditions: { weakness: { durationNote: "治療まで", magnitude: 3 } } } } });
    const damageWound = (id, application) => ({ id, statuses: ["physical-7"],
        flags: { [SCOPE]: { conditionKind: "physical-7", woundCategory: "physical", damageApplication: application } } });
    it("そのダメージのカードの負傷が残っている間は、カット進行の終わりでも回復しない", () => {
        const e = [fromDamage("a", "MSG1"), damageWound("w", "MSG1:0")];
        expect(plan(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).not.toContain("a");
    });
    it("負傷が治療されて消えていれば回復する", () => {
        const e = [fromDamage("a", "MSG1"), damageWound("w", "MSG2:0")];
        expect(plan(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).toContain("a");
    });
});

describe("この効果が終わるまで回復しない状態(〈侵蝕暴走〉「効果中は［BS：恐慌］は回復できない」・〈クローズブレイン〉・ブラックプレート)", () => {
    const untilEnd = (id, kind, duration = "scene") => ({ id, name: `${kind}の効果`, statuses: [kind],
        flags: { [SCOPE]: { conditionKind: kind, tnxDuration: duration, conditions: { [kind]: { durationNote: "効果の終了まで" } } } } });
    it("自分のメインプロセスの直前にも、クリンナップにも、カット進行の終わりにも回復しない", () => {
        const e = [untilEnd("a", "panic"), untilEnd("b", "interference"), bs("c", "panic")];
        expect(plan(e, TNX_BOUNDARIES.mainProcessStart, { isMainActor: true }).removeIds).toEqual(["c"]);
        expect(plan(e, TNX_BOUNDARIES.cleanup).removeIds).toEqual([]);
        expect(plan(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).toEqual(["c"]);
    });
    it("効果の続く長さが終わると消える(シーン終了まで＝退場)", () => {
        expect(planEffectExpiry([untilEnd("a", "panic")], TNX_BOUNDARIES.exit)).toEqual(["a"]);
    });
    it("続く長さを決めていなければ、シーンが変わっても残り、アクトの終わりに消える(ブラックプレート「スタイル技能で解除できるまで回復できない」)", () => {
        const e = [untilEnd("a", "pressure", "")];
        expect(plan(e, TNX_BOUNDARIES.exit).removeIds).toEqual([]);
        expect(plan(e, TNX_BOUNDARIES.actEnd).removeIds).toEqual(["a"]);
    });
    it("アクションを支払っても回復しない。ほかの同じ状態だけが回復する", () => {
        const e = [untilEnd("a", "pressure"), bs("b", "pressure"), bs("c", "capture")];
        expect(planActionRecovery(e, "pressure")).toEqual({ removeIds: ["b"], held: [{ name: "pressureの効果", reason: "この効果が終わるまで回復しない" }] });
    });
    it("「治療するまで回復しない」状態も、元の負傷が残っている間は、アクションを支払っても回復しない", () => {
        const gated = { ...untilTreated("a", "pressure", "w1"), name: "襲撃" };
        expect(planActionRecovery([wound("w1", "soc-16"), gated], "pressure")).toEqual({ removeIds: [], held: [{ name: "襲撃", reason: "元のダメージを治療するまで回復しない" }] });
        expect(planActionRecovery([gated], "pressure")).toEqual({ removeIds: ["a"], held: [] });
    });
    it("ふつうの状態は、止める理由が無い", () => {
        const e = bs("a", "panic");
        expect(recoveryHold(e, [e])).toBe("");
    });
});

describe("持続「与えたダメージを治療するまで」(〈封印〉〈アタッチメント〉)", () => {
    const lasting = (id, messageId) => ({ id, statuses: [], flags: { [SCOPE]: { tnxDuration: "damageTreated", untreatedDamage: messageId } } });
    const wound = (id, application) => ({ id, statuses: ["social-9"], flags: { [SCOPE]: { conditionKind: "social-9", woundCategory: "social", damageApplication: application } } });
    it("そのダメージの負傷が治療されて消えたら終わる", () => {
        expect(planTreatedDamageExpiry([lasting("a", "MSG1"), lasting("b", "MSG2")], wound("w", "MSG1:0"))).toEqual(["a"]);
    });
    it("同じダメージの負傷がまだ残っていれば終わらない", () => {
        expect(planTreatedDamageExpiry([lasting("a", "MSG1"), wound("w2", "MSG1:0")], wound("w", "MSG1:0"))).toEqual([]);
    });
    it("負傷でないものが消えても終わらない", () => {
        expect(planTreatedDamageExpiry([lasting("a", "MSG1")], { id: "x", flags: { [SCOPE]: { damageApplication: "MSG1:0" } } })).toEqual([]);
    });
    it("カットやシーンの終わりでは終わらず、アクトの終わりには終わる", () => {
        for (const b of [TNX_BOUNDARIES.mainProcessEnd, TNX_BOUNDARIES.cutProgressionEnd, TNX_BOUNDARIES.exit]) expect(durationExpiresAt("damageTreated", b)).toBe(false);
        expect(durationExpiresAt("damageTreated", TNX_BOUNDARIES.actEnd)).toBe(true);
    });
    it("BS に付けても、カット進行の終わりに回復しない(〈封印〉の重圧)", () => {
        const e = [{ id: "a", statuses: ["pressure"], flags: { [SCOPE]: { conditionKind: "pressure", tnxDuration: "damageTreated", untreatedDamage: "MSG1" } } }, wound("w", "MSG1:0")];
        expect(plan(e, TNX_BOUNDARIES.cutProgressionEnd).removeIds).not.toContain("a");
    });
});
