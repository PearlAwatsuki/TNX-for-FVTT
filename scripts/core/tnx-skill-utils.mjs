import { resolveComboSkillName } from "../dictionary/skill-dictionary.mjs";
import { skillCapState } from "../rules/skill-level-cap.mjs";
import { FORBID_SKILL_LABEL } from "../rules/confrontation.mjs";
import { formatSkillName, GENERAL_SKILL_SORT_PREFIXES, skillSortPosition } from "./identification.mjs";

export class TnxSkillUtils {

    /** キャスト一般技能の正規ソート順（正本は identification.mjs） */
    static GENERAL_SKILL_SORT_PREFIXES = GENERAL_SKILL_SORT_PREFIXES;

    /**
     * identificationKey の正規ソートリスト内位置を返します（identification.mjs へ委譲）。
     * "craft_food" → 4、"craft" → 4、未知文字列・空文字 → Infinity
     */
    static getSkillSortPosition(identificationKey) {
        return skillSortPosition(identificationKey);
    }

    /**
     * 技能シートで使用するドロップダウンの選択肢定義を取得します
     */
    static getSkillOptions() {
        return {
            initialSuit: {
                "default": "-",
                "spade":   "スペード",
                "club":    "クラブ",
                "heart":   "ハート",
                "diamond": "ダイヤ"
            },
            generalSkillCategory: {
                "initialSkill":   "無条件取得技能",
                "onomasticSkill": "固有名詞技能"
            },
            styleSkillCategory: {
                "special":     "特技",
                "performance": "演出特技",
                "secret":      "秘技",
                "mystery":     "奥義"
            },
            unique: {
                "none":             "-",
                "damageIncrease":   "ダメージ増加技能",
                "damageReduction":  "ダメージ軽減技能",
                "additionalAction": "追加行動技能",
                "abilityChange":    "能力値変更技能",
                "clone":            "模造技能",
                "RSC":              "RSC技能",
                "modification":     "改造技能",
                "miracleChange":    "神業書き換え技能",
                "troopAcquire":     "トループ取得技能"
            },
            comboSkill: {
                "blank":       "-",
                "none":        "なし",
                "single":      "単独",
                // 宣言: 判定を行わない宣言型の「技能：宣言」表記(連鎖解決では skillName 以外の値と
                // 同じく葉として扱われる)
                "declaration": "宣言",
                "dodge":       "ドッジ",
                "parry":       "パリー",
                "skillName":   "技能名",
                "any":         "任意",
                "explanation": "解説参照",
                "other":       "その他"
            },
            timing: {
                "blank":           "-",
                "action":          "アクション",
                "process":         "プロセス",
                "initiativeMajor": "イニシアチブ（メジャー）",
                "always":          "常時",
                "alwaysSelect":    "常時（選択）",
                "preCalcDamge":    "ダメージ算出の直前",
                "onCalcDmage":     "ダメージ算出",
                "postClacDamge":   "ダメージ算出の直後",
                "preDamage":       "ダメージ適用の直前",
                "postDamage":      "ダメージ適用の直後",
                "miracle":         "神業",
                "appearance":      "登場判定",
                "backstage":       "舞台裏",
                "explanation":     "解説参照",
                "other":           "その他"
            },
            actions: {
                "blank":       "-",
                "move":        "ムーブ",
                "minor":       "マイナー",
                "major":       "メジャー",
                "reaction":    "リアクション",
                "auto":        "オート",
                "explanation": "解説参照",
                "other":       "その他"
            },
            processes: {
                "blank":       "-",
                "setup":       "セットアップ",
                "initiative":  "イニシアチブ",
                "clean-up":    "クリンナップ",
                "explanation": "解説参照",
                "other":       "その他"
            },
            target: {
                "blank":       "-",
                "self":        "自身",
                "single":      "単体",
                "area":        "範囲",
                "areaSelect":  "範囲（選択）",
                "scene":       "シーン",
                "sceneSelect": "シーン（選択）",
                "team":        "チーム",
                "explanation": "解説参照",
                "other":       "その他"
            },
            range: {
                "blank":       "-",
                "close":       "至近",
                "short":       "近",
                "middle":      "中",
                "long":        "遠",
                "superLong":   "超遠",
                "weapon":      "武器",
                "none":        "なし",
                "explanation": "解説参照",
                "other":       "その他"
            },
            targetValue: {
                "blank":           "-",
                "none":            "なし",
                "number":          "数字",
                "control":         "制御値",
                "total":           "達成値",
                "enterDifficulty": "登場目標値",
                "explanation":     "解説参照",
                "other":           "その他"
            },
            maxLevel: {
                "blank":       "-",
                "number":      "数字",
                "sl":          "SL",
                "explanation": "解説参照",
                "other":       "その他"
            },
            confrontation: {
                "blank":              "-",
                "skillName":          "技能名",
                "skillNameAsterisk":  "技能名※",
                "forbidSkill":        FORBID_SKILL_LABEL,
                "none":               "なし",
                "cannot":             "不可",
                "explanation":        "解説参照",
                "other":              "その他"
            },
            // メインプロセス: 「1メインプロセスに1回」。メインプロセス終了の境界は登場中の全員に起きる
            usesType: {
                "":      "-",
                "act":   "アクト",
                "scene": "シーン",
                "cut":   "カット",
                "mainProcess": "メインプロセス"
            }
        };
    }

    /**
     * タイミング配列({value, actionName, processName, timingOther})を表示用ラベルに整形します。
     * スタイル技能とアウトフィットで共用。
     * @param {Array|Object} timingList timing 配列(オブジェクトマップも許容)
     * @param {Object} options getSkillOptions()で取得したオプション
     * @returns {string} 「、」区切りの表示ラベル
     */
    static formatTimingLabel(timingList, options) {
        const list = Array.isArray(timingList) ? timingList
            : (typeof timingList === "object" && timingList !== null) ? Object.values(timingList)
            : timingList ? [timingList] : [];

        return list.map((t, idx) => {
            let label = "";
            const val = t.value || t;

            if (val === 'other') {
                label = t.timingOther || options.timing.other;
            } else if (val === 'action') {
                label = options.actions[t.actionName] || options.timing.action;
            } else if (val === 'process') {
                label = options.processes[t.processName] || options.timing.process;
            } else {
                label = options.timing[val] || "-";
            }

            if (idx > 0) return `、${label}`;
            return label;
        }).join("");
    }

    /**
     * スタイル技能の表示用データ(view)を生成します
     * @param {Object} systemData アイテムの system データ
     * @param {Object} options getSkillOptions()で取得したオプション
     * @returns {Object} フォーマット済みの view オブジェクト
     */
    static prepareStyleSkillView(systemData, options, skillNames = {}) {
        const view = {};

        // 配列変換・正規化ヘルパー
        const ensureArray = (val) => {
            if (Array.isArray(val)) return val;
            // オブジェクト形式の場合、配列に変換
            if (typeof val === 'object' && val !== null) return Object.values(val);
            // 文字列やその他の場合、空配列を返す（あるいは必要に応じて要素1つの配列にする）
            if (val) return [val]; 
            return [];
        };

        // 1. 技能 (Combo Skill)
        const comboList = ensureArray(systemData.comboSkill);
        view.comboSkill = comboList.map((s, idx) => {
            let label = "";
            // s がオブジェクトでない場合（古いデータなど）のガード
            const val = s.value || s; 
            const name = s.name || "";

            if (val === 'skillName') {
                // name は識別キー。表示時に辞典から技能名へ都度逆引きし、
                // 〈〉付与は formatSkillName で行う(二重〈〉にしない)。未解決は「〈〉」プレースホルダ
                const display = resolveComboSkillName(name, skillNames);
                label = formatSkillName(display) || "〈〉";
            } else if (val === 'other') {
                label = name || "";
            } else {
                label = options.comboSkill[val] || "-";
            }
            
            if (idx > 0) {
                if (val === 'skillName') {
                    return s.isMandatory ? `&${label}` : label;
                } else {
                    return `、${label}`;
                }
            }
            return label;
        }).join("");

        // 2. 対決 (Confrontation)。「組み合わせ不可の技能」はルールブックの対決欄の記載ではない(解説の効果)ので出さない
        const confrontRows = ensureArray(systemData.confrontation).filter(s => s?.value !== "forbidSkill");
        const confrontList = confrontRows.length ? confrontRows : ["blank"];
        view.confrontation = confrontList.map((s, idx) => {
            let label = "";
            const val = s.value || s;
            const name = s.name || "";

            if (val === 'skillName' || val === 'skillNameAsterisk') {
                // name は識別キー。表示時に辞典から技能名へ都度逆引きし、〈〉付与は
                // formatSkillName で行う。※は技能名※の印(〈〉の外に付す)
                const display = resolveComboSkillName(name, skillNames);
                label = formatSkillName(display) || "〈〉";
                if (val === 'skillNameAsterisk') label += "※";
            } else if (val === 'other') {
                label = name || "";
            } else {
                label = options.confrontation[val] || "-";
            }
            
            if (idx > 0) {
                if (val === 'skillName' || val === 'skillNameAsterisk') {
                    return label;
                } else {
                    return `、${label}`;
                }
            }
            return label;
        }).join("");

        // 3. タイミング (Timing) — 整形ロジックは formatTimingLabel に共通化
        view.timing = TnxSkillUtils.formatTimingLabel(ensureArray(systemData.timing), options);

        // 4. 上限 (Max Level)
        if (systemData.maxLevel === 'number') {
            view.maxLevel = systemData.maxLevelNumber;
        } else if(systemData.maxLevel === 'other') {
            view.maxLevel = systemData.maxLevelOther;
        } else {
            view.maxLevel = options.maxLevel[systemData.maxLevel];
        }
        // キャラクターが持つ技能: 効果込みの上限(数字と違うとき・SL などのとき)を並べ、素のレベルが越えていれば印を付ける
        const cap = skillCapState(systemData);
        if (cap.known) {
            const plain = systemData.maxLevel === "number" && Number(systemData.maxLevelNumber) === cap.cap;
            if (!plain) view.maxLevel = `${view.maxLevel}（${cap.cap}）`;
            view.overCap = cap.over;
            if (cap.over) view.overCapTitle = `レベルが上限（${cap.cap}）を越えています`;
        }

        // 5. 対象 (Target)
        let targetLabel = (systemData.target === 'other') 
            ? systemData.targetOther 
            : options.target[systemData.target];
        if (systemData.isFixedTarget) targetLabel += "※";
        view.target = targetLabel;

        // 6. 射程 (Range)
        let rangeLabel = (systemData.range === 'other') 
            ? systemData.rangeOther 
            : options.range[systemData.range];
        if (systemData.isFixedRange) rangeLabel += "※";
        view.range = rangeLabel;

        // 7. 目標値 (Target Value)
        if (systemData.targetValue === 'number') {
            view.targetValue = systemData.targetValueNumber;
        } else if(systemData.targetValue === 'other') {
            view.targetValue = systemData.targetValueOther;
        } else {
            view.targetValue = options.targetValue[systemData.targetValue];
        }

        return view;
    }

    /**
     * スートのチェックボックス変更時にレベルを再計算して更新する共通処理
     * @param {Event} event 発生したイベント
     * @param {ItemSheet} sheet 呼び出し元のアイテムシートインスタンス
     */
    static async onSuitChange(event, sheet) {
        // シート内のチェックされているスートを取得
        const checkedSuits = sheet.form.querySelectorAll('.suit-selection input[type="checkbox"]:checked');
        const newLevel = checkedSuits.length;

        // レベルが変更されていれば更新を実行
        if (sheet.item.system.level !== newLevel) {
            // 非表示になる項目のリセットを通す(アイテムシートの _update)
            await sheet._update({"system.level": newLevel});
        }
    }
}