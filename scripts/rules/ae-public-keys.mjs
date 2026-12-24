import { QUALIFICATION_LABELS, QUALIFICATION_FLAG_ROOT, VEHICLE_SWITCHED_ACTIONS, VEHICLE_ACTION_FLAG_ROOT,
    VEHICLE_ACTION_LABELS } from "./action-qualifications.mjs";

/** AEの公開キーと既存の適用パスの対応。保存データの構造には依存しない。 */
const ABILITIES = ["reason", "passion", "life", "mundane"];

/** 条件式を保持してキー本体だけを変換する。 */
function mapKey(key, convert) {
    if (typeof key !== "string") return key;
    const condition = key.match(/\[[^\]]*\]/)?.[0] ?? "";
    const bare = condition ? key.replace(condition, "") : key;
    const next = convert(bare);
    // 条件の元の位置に意味はない。末尾ならどの名前空間でも復元できる。
    return next === bare ? key : next + condition;
}

// 使うときの消費を変えるキー(uses.free・uses.bountyCost)。アイテムの使用回数の欄(system.uses.max など)とは別
const CONSUME_KEY = "uses\\.(?:free|bountyCost)(?=\\.|$)";
const TO_PUBLIC = new RegExp(`^(?:(?:check|controlCheck|damage|ignore)\\.|${CONSUME_KEY})`);
const TO_RUNTIME = new RegExp(`^system\\.(?:(?:check|controlCheck|damage|ignore)\\.|${CONSUME_KEY})`);

/** 識別キーによるアウトフィット指定はここで自己付与へ変換しない。 */
export function toPublicEffectKey(key) {
    return mapKey(key, k => {
        if (TO_PUBLIC.test(k)) return `system.${k}`;
        if (k === "name") return "system.name";
        if (k === "system.slot.normal.capacity") return "system.slot.capacity";
        const ability = k.match(/^system\.(ability|control)\.(reason|passion|life|mundane)$/);
        if (ability) return `system.abilities.${ability[2]}.${ability[1] === "ability" ? "value" : "control"}`;
        const body = k.match(/^system\.partSlot\.(.+)$/);
        if (body) return `system.bodySlot.${body[1]}.capacity`;
        if (/^system\.guardValue(?:\.(?:value|total))?$/.test(k)) return "system.guard.value";
        if (k === "system.guardValue.mode") return "system.guard.mode";
        if (/^system\.attack(?:\.total)?$/.test(k)) return "system.attack.value";
        return k;
    });
}

/** 新公開キーを既存の適用処理へ橋渡しする。旧キーは移行互換として受理。 */
export function toRuntimeEffectKey(key) {
    return mapKey(key, k => {
        if (TO_RUNTIME.test(k)) return k.slice(7);
        if (k === "system.name") return "name";
        const ability = k.match(/^system\.abilities\.(reason|passion|life|mundane)\.(value|control)$/);
        if (ability) return `system.${ability[2] === "value" ? "ability" : "control"}.${ability[1]}`;
        const body = k.match(/^system\.bodySlot\.(.+)\.capacity$/);
        if (body) return `system.partSlot.${body[1]}`;
        if (k === "system.guard.value") return "system.guardValue";
        if (k === "system.guard.mode") return "system.guardValue.mode";
        return k;
    });
}

/** 所持技能の識別キーから、入力可能な実キーと検索ラベルを生成する。 */
export function actorEffectKeySuggestions(actor) {
    const entries = new Map();
    const add = (key, label) => { if (!entries.has(key)) entries.set(key, { key, label }); };
    const group = (kind, key, name) => {
        if (!key) return;
        add(`system.check.${kind}.${key}`, `${name} 判定補正 ${key}`);
        const title = kind === "style" ? "Style" : "Works";
        for (const direction of ["vs", "from"]) add(`system.damage.${direction}${title}.${key}`, `${name} ダメージ補正 ${key}`);
    };
    for (const item of (actor?.items ?? [])) {
        const sys = item.system ?? {};
        const key = String(sys.identificationKey ?? "").trim();
        if (["generalSkill", "styleSkill"].includes(item.type)) {
            if (key) {
                for (const attr of ["level", "usesBounty", "suits.spade", "suits.heart", "suits.diamond", "suits.club"]) {
                    add(`system.skill.${key}.${attr}`, `${item.name} ${attr === "level" ? "技能レベル" : attr} ${key}`);
                }
                // 使用回数の制限を変える(〈ハヤブサⅢ〉「〈ハヤブサ〉の使用回数制限を1カットに1回に変更する」)
                add(`system.skill.${key}.uses.max`, `${item.name} 使用回数の最大値 ${key}`);
                add(`system.skill.${key}.uses.type`, `${item.name} 使用回数の種別 ${key}`);
                // 行動資格のオン/オフ: 〈獣の巣〉の〈自我〉のように、効果が続く間その技能に資格を与える
                for (const [qualification, label] of Object.entries(QUALIFICATION_LABELS)) {
                    add(`system.skill.${key}.${QUALIFICATION_FLAG_ROOT}.${qualification}`, `${item.name} 行動資格：${label} ${key}`);
                }
                // ヴィークルを準備しているときに、その行動をこの技能で行うか: グライド「〈操縦〉ではなく〈回避〉でドッジを行なう」
                if (item.type === "generalSkill") for (const action of VEHICLE_SWITCHED_ACTIONS) {
                    add(`system.skill.${key}.${VEHICLE_ACTION_FLAG_ROOT}.${action}`, `${item.name} ヴィークル準備時：${VEHICLE_ACTION_LABELS[action]} ${key}`);
                }
                add(`system.check.${key}`, `${item.name} 判定補正 ${key}`);
                // タイミング限定・特殊判定バフの動的サジェスト
                for (const action of ["major", "minor", "reaction", "move", "auto"]) {
                    add(`system.check.${key}.${action}`, `${item.name} ${action}アクション判定補正 ${key}`);
                }
                add(`system.check.${key}.appearance`, `${item.name} 登場判定補正 ${key}`);
                // ［ダメージ軽減技能］の軽減量: その技能が参加したときだけ足す
                if (sys.unique === "damageReduction") add(`system.damage.reductionSkill.${key}`, `${item.name} ダメージ軽減技能の軽減量 ${key}`);
                add(`system.check.${key}.information`, `${item.name} 情報収集判定補正 ${key}`);
            }
            group("style", sys.style, sys.style);
            group("works", sys.special?.works?.organization, sys.special?.works?.organization);
        }
        if (item.type === "style") group("style", key, item.name);
    }
    return [...entries.values()];
}

/** 計算用辞書。実効値の参照と素値の参照を分離する。 */
export function publicAbilityData(system = {}) {
    return Object.fromEntries(ABILITIES.map(k => [k, {
        value: system[k]?.total, base: system[k]?.value,
        control: system[k]?.totalControl,
    }]));
}
