/**
 * @fileoverview 効果の設定画面で、変更のキーの [ ] に書ける条件の候補を作る。
 *
 * キーに `[` を打つと、候補を条件に切り替える。候補は「書き終えた条件(; まで)＋次の条件＋]」の
 * キー全体なので、選べばそのまま読めるキーになる。判定・攻撃の条件を見るキー(判定の修正・ダメージ・
 * パリーの受け値・相手の制御値・使用回数を消費しない・キャラクターの防御力)には判定・攻撃の条件を、それ以外のキーには
 * アイテム自身の値の条件を出す。キャラクターの状態の条件(self.*・cut.active)はどのキーにも出す。
 * 条件の意味は helpers.mjs の checkContextValue / evalEffectConditions。
 */

import { toRuntimeEffectKey } from "./ae-public-keys.mjs";
import { OUTFIT_CATEGORIES } from "../data/item/outfit-categories.mjs";
import { CHECK_KINDS } from "./check-kinds.mjs";
import { CONDITION_KINDS } from "./conditions.mjs";

/**
 * キーが判定・攻撃の条件を見るなら、その種類。見ないキーは null(アイテム自身の値の条件を見る)。
 * @param {string} key 変更のキー(公開の綴りでも内部の綴りでもよい。[ ] は外して渡す)
 * @returns {"check"|"dealt"|"taken"|"parry"|"opposing"|"usesFree"|"control"|"reduction"|"grant"|"formula"|"ignore"|null}
 */
export function conditionContextOf(key) {
  const k = toRuntimeEffectKey(String(key ?? "").replace(/\[.*$/, "").trim());
  if (/^(check|controlCheck)\./.test(k)) return "check";
  if (/^damage\.(dealt|vs)/.test(k)) return "dealt";
  // ［ダメージ軽減技能］が無効にされない(〈フラッシュガード〉)も、受けるダメージの条件
  if (/^damage\.(taken|from|keepReductionSkill)/.test(k)) return "taken";
  // キャラクターの防御力: 攻撃の条件を書くと、ダメージを受けるときに足す(バーチャルアーマー)
  if (/^system\.characterDefence\./.test(k)) return "taken";
  if (k === "system.guard.parry") return "parry";
  if (k === "system.opposingControl") return "opposing";
  // 判定の対象になったときの制御値(護部・〈継承式〉): 自分の判定・攻撃の条件は見ない。キャラクターの状態と、相手の判定の
  // 技能・スタイル・タイミング(against.*。ブラックリボルバー)の条件だけ
  if (/^system\.controlAgainst\./.test(k)) return "control";
  if (/^uses\.free\./.test(k)) return "usesFree";
  // 与える・受けるBSの強度: 付けた攻撃の武器と、付けた元の効果の条件(Lポイズン)
  if (/^system\.condition\.(dealt|taken)\./.test(k)) return "grant";
  // 式の値に足す効果: 今評価している式がスタイル技能のものかと、判定の条件(ロックンロール)
  if (/^system\.formula\./.test(k)) return "formula";
  // ［ダメージ軽減技能］の軽減量(覚悟「自分に対して行なう」)
  if (/^damage\.reductionSkill/.test(k)) return "reduction";
  // 状態の効果・判定への修正を受けない(この判定についての条件と、効果を持つアイテム自身の値の条件の両方を読む)
  if (/^ignore\./.test(k)) return "ignore";
  return null;
}

const ALL = ["check", "dealt", "taken", "parry", "opposing", "usesFree", "control", "reduction", "grant", "ignore"];
const ATTACKING = ["check", "dealt", "opposing", "usesFree"];

/**
 * 判定・攻撃の条件。on はその条件を出すキーの種類。yes / no は「==1」「==0」のときの説明
 * (数で比べる条件は ops で書き方と説明を持つ)。
 */
const CONTEXT_CONDITIONS = [
  { path: "weapon.self", on: ["check", "dealt", "parry", "opposing"],
    yes: "この攻撃・パリーに使った武器が、この効果を持つアイテム", no: "この攻撃・パリーに使った武器が、この効果を持つアイテムでない" },
  { path: "weapon.parent", on: ["check", "dealt", "parry", "opposing"],
    yes: "この攻撃・パリーに使った武器が、この効果を持つ（用途で付けた効果では、付けた元の）オプションの準備先", no: "この攻撃・パリーに使った武器が、この効果を持つ（用途で付けた効果では、付けた元の）オプションの準備先でない" },
  { path: "weapon.origin", on: ["check", "dealt", "parry", "opposing"],
    yes: "この攻撃・パリーに使った武器が、この効果を用途で付けた元のアイテム", no: "この攻撃・パリーに使った武器が、この効果を用途で付けた元のアイテムでない" },
  { path: "weapon.laser", on: ["check", "dealt", "taken", "parry", "opposing", "grant"],
    yes: "攻撃に使った武器がレーザー武器", no: "攻撃に使った武器がレーザー武器でない" },
  { path: "weapon.flesh", on: ["check", "dealt", "taken", "parry", "opposing", "grant"],
    yes: "攻撃に使った武器が“生身”", no: "攻撃に使った武器が“生身”でない" },
  { path: "parry.flesh", on: ["check", "parry"], yes: "“生身”でパリーした", no: "“生身”でパリーしていない" },
  { path: "formula.styleSkill", on: ["formula"],
    yes: "今評価している式がスタイル技能のもの", no: "今評価している式がスタイル技能のものでない" },
  { path: "grant.styleSkill", on: ["grant"],
    yes: "このBSを付けた効果がスタイル技能のもの", no: "このBSを付けた効果がスタイル技能のものでない" },
  { path: "weapon.hack", on: ["check", "dealt", "taken", "parry", "opposing"],
    yes: "攻撃に使った武器に電制がある(「－」は無い・0 は有る)", no: "攻撃に使った武器に電制が無い" },
  ...[["major", "メジャーアクション(イニシアチブのメジャーを含む)"], ["minor", "マイナーアクション"],
    ["reaction", "リアクション"], ["move", "ムーブ"], ["auto", "オートアクション"]].map(([action, label]) => ({
    path: `timing.${action}`, on: ["check", "ignore"], yes: `この判定のタイミングが${label}`, no: `この判定のタイミングが${label}でない`,
  })),
  { path: "against.timing.major", on: ["check", "control"],
    yes: "リアクションか、判定の対象になったときの制御値で、相手の判定がメジャーアクション",
    no: "リアクションか、判定の対象になったときの制御値で、相手の判定がメジャーアクションでない" },
  { path: "bounty.used", on: ["check"], yes: "この判定で報酬点を使った", no: "この判定で報酬点を使っていない" },
  // 判定の種類(登場・情報収集・購入は判定の始め方で決まる。ほかは判定ダイアログの「判定の種類」で選ぶ)
  ...Object.entries(CHECK_KINDS).map(([kind, label]) => ({
    path: `kind.${kind}`, on: ["check", "ignore"], yes: `この判定が${label}`, no: `この判定が${label}でない`,
  })),
  { path: "stun.declared", on: ["check", "dealt"], yes: "この攻撃でスタン攻撃を宣言した", no: "この攻撃でスタン攻撃を宣言していない" },
  { path: "attack.single", on: ["check", "dealt", "taken"], yes: "攻撃の対象が「単体」", no: "攻撃の対象が「単体」でない" },
  { path: "attack.area", on: ["check", "dealt", "taken"], yes: "攻撃の対象が「範囲」か「範囲（選択）」", no: "攻撃の対象が「範囲」「範囲（選択）」でない" },
  ...[["physical", "肉体"], ["mental", "精神"], ["social", "社会"]].map(([cat, label]) => ({
    path: `attack.category.${cat}`, on: ["check", "dealt", "taken"], yes: `この攻撃が${label}攻撃`, no: `この攻撃が${label}攻撃でない(攻撃でない判定も)`,
  })),
  { path: "check.single", on: ["check"], yes: "この判定の「対象」が「単体」", no: "この判定の「対象」が「単体」でない" },
  { path: "attack.fullAuto", on: ["check", "dealt", "taken"], yes: "この攻撃がフルオート射撃", no: "この攻撃がフルオート射撃でない" },
  { path: "attack.vehicleCrew", on: ["check"],
    yes: "攻撃の対象にヴィークルの乗員がいる", no: "攻撃の対象にヴィークルの乗員がいない" },
  { path: "target.troop", on: ["dealt"], yes: "ダメージを与える対象がトループ", no: "ダメージを与える対象がトループでない" },
  { path: "target.troopClass", on: ["dealt"],
    yes: "ダメージを与える対象がトループのアクター(エニグマ・分身も)", no: "ダメージを与える対象がトループのアクターでない" },
  { path: "target.wet", on: ["dealt"], yes: "ダメージを与える対象がウェット", no: "ダメージを与える対象がウェットでない" },
  ...[["physical", "肉体"], ["mental", "精神"], ["social", "社会"]].map(([cat, label]) => ({
    path: `target.damage.${cat}`, on: ["dealt"], ops: [[">=1", `ダメージを与える対象が${label}ダメージを受けている(数は書き換えて使う)`],
      ["==0", `ダメージを与える対象が${label}ダメージを受けていない`]],
  })),
  { path: "attacker.granter", on: ["taken"],
    yes: "このダメージを与えたのが、この効果を付けたキャラクター", no: "このダメージを与えたのが、この効果を付けたキャラクターでない" },
  { path: "bs.self", on: ALL, ops: [[">=1", "この効果を持つキャラクターがバッドステータスを受けている"],
    ["==0", "この効果を持つキャラクターがバッドステータスを受けていない"]] },
  ...Object.entries(CONDITION_KINDS).filter(([, d]) => d.group === "bs").map(([kind, d]) => ({
    path: `bs.self.${kind}`, on: ALL, yes: `この効果を持つキャラクターが［${d.label}］を受けている`, no: `この効果を持つキャラクターが［${d.label}］を受けていない`,
  })),
  // 攻撃・パリーに使った武器(受けるダメージでは相手の武器)。絞り込みは数える条件と同じ
  { path: "weapon.hack.14", on: ["check", "dealt", "taken", "parry", "opposing"],
    yes: "攻撃に使った武器の電制が14以上(数は書き換えて使う)", no: "攻撃に使った武器の電制が14以上でない" },
  { path: "weapon.hide.15", on: ["check", "dealt", "taken", "parry", "opposing"],
    yes: "攻撃に使った武器の隠匿値が15以上(数は書き換えて使う)", no: "攻撃に使った武器の隠匿値が15以上でない" },
  { path: "weapon.child", on: ["check", "dealt", "parry", "opposing"],
    yes: "攻撃に使った武器が、この効果を持つアイテムに準備したもの", no: "攻撃に使った武器が、この効果を持つアイテムに準備したものでない" },
  { path: "weapon.sibling", on: ["check", "dealt", "parry", "opposing"],
    yes: "攻撃に使った武器が、この効果を持つオプションの準備先に準備したもの", no: "攻撃に使った武器が、この効果を持つオプションの準備先に準備したものでない" },
  { path: "weapon.option.cat.specialAmmo", on: ["check", "dealt", "parry", "opposing"],
    yes: "攻撃に使った武器に「特殊弾」を準備している(絞り込みは書き換えて使う)", no: "攻撃に使った武器に「特殊弾」を準備していない" },
  { path: "weapon.granting", on: ["check", "dealt", "parry", "opposing"],
    yes: "攻撃に使った武器が、この効果を持つキャラクターが受けている効果を付けた元", no: "攻撃に使った武器が、受けている効果を付けた元でない" },
  ...[["S", "S"], ["P", "P"], ["I", "I"], ["X", "X"]].map(([type]) => ({
    path: `attack.damageType.${type}`, on: ["dealt", "taken"], yes: `この攻撃のダメージ種別が${type}`, no: `この攻撃のダメージ種別が${type}でない`,
  })),
  { path: "target.bs", on: ["check", "dealt"], ops: [[">=1", "攻撃の対象がバッドステータスを受けている(判定では対象の全員)"],
    ["==0", "攻撃の対象がバッドステータスを受けていない"]] },
  ...Object.entries(CONDITION_KINDS).filter(([, d]) => d.group === "bs").map(([kind, d]) => ({
    path: `target.bs.${kind}`, on: ["check", "dealt"], ops: [[">=1", `攻撃の対象が［${d.label}］を受けている(判定では対象の全員)`],
      ["==0", `攻撃の対象が［${d.label}］を受けていない`]],
  })),
  { path: "covering.any", on: ["taken"], yes: "このダメージをカバーで代わりに受けている", no: "このダメージをカバーで受けていない" },
  { path: "attacker.any", on: ["taken"], yes: "このダメージが攻撃によるもの", no: "このダメージが攻撃以外から受けるもの" },
  { path: "attacker.troop", on: ["taken"], yes: "このダメージをトループから受ける", no: "このダメージをトループ以外から受ける" },
  { path: "attack.thrown", on: ["check", "dealt", "taken"], yes: "武器を投射した攻撃", no: "武器を投射しない攻撃" },
  { path: "target.self", on: ["check"], yes: "判定の対象が自分", no: "判定の対象が自分以外(他人に使う判定。対象がいなければ当たらない)" },
  { path: "reduction.self", on: ["reduction"], yes: "［ダメージ軽減技能］を自分のダメージに使う", no: "［ダメージ軽減技能］をほかのキャラクターのダメージに使う" },
  { path: "combined.atMax.major", on: ATTACKING, yes: "レベルを上限まで取得している〈タイミング：メジャー〉のスタイル技能を組み合わせた(.major を消すとタイミングを問わない)", no: "レベルを上限まで取得しているメジャーのスタイル技能を組み合わせていない" },
  { path: "card.fromDeck", on: ["check"], yes: "山札から行なった判定", no: "手札から行なった判定" },
  { path: "control.fromDamage", on: ["check"], yes: "肉体・精神ダメージで受けた状態を消すための制御判定", no: "肉体・精神ダメージで受けた状態を消すための制御判定でない" },
];

/**
 * キャラクターの状態の条件。どのキーにも出す(アイテムの値を書き換えるキーでも読む)。
 * 数で比べるものは ops で書き方と説明を持つ。
 */
const STATE_CONDITIONS = [
  { path: "self.wet", yes: "この効果を持つキャラクターがウェット", no: "この効果を持つキャラクターがウェットでない" },
  ...[["physical", "肉体"], ["mental", "精神"], ["social", "社会"], ["physical|mental", "肉体か精神"]].map(([cat, label]) => ({
    path: `self.damage.${cat}`, ops: [[">=1", `この効果を持つキャラクターが${label}ダメージを受けている(数は書き換えて使う)`],
      ["==0", `この効果を持つキャラクターが${label}ダメージを受けていない`]],
  })),
  { path: "self.ar", ops: [["==0", "この効果を持つキャラクターの今の【AR】が0"], [">=1", "この効果を持つキャラクターの今の【AR】が1以上(数は書き換えて使う)"]] },
  { path: "cut.active", yes: "カット進行中", no: "カット進行中でない" },
  { path: "self.appearing", yes: "この効果を持つキャラクターが今のシーンに登場している", no: "この効果を持つキャラクターが今のシーンに登場していない" },
  { path: "self.troops", ops: [[">=1", "この効果を持つキャラクターのトループのうち、今のシーンに登場しているグループの数(数は書き換えて使う)"],
    ["==0", "この効果を持つキャラクターのトループが、今のシーンに登場していない"]] },
  { path: "self.ghost", yes: "この効果を持つキャラクターがゴーストで登場している", no: "この効果を持つキャラクターがゴーストで登場していない" },
  ...[["opening", "オープニング"], ["research", "リサーチ"], ["climax", "クライマックス"], ["ending", "エンディング"]].map(([key, label]) => ({
    path: `scene.phase.${key}`, yes: `今が${label}フェイズ`, no: `今が${label}フェイズでない`,
  })),
  ...[["white", "ホワイト"], ["green", "グリーン"], ["yellow", "イエロー"], ["red", "レッド"], ["sanctuary", "サンクチュアリ"]].map(([key, label]) => ({
    path: `scene.area.${key}`, yes: `今のシーンのエリアが${label}(| で区切るとどれか)`, no: `今のシーンのエリアが${label}でない`,
  })),
  { path: "scene.stage.own", yes: "シーンの舞台が、この効果を持つキャラクターの住宅施設", no: "シーンの舞台が、この効果を持つキャラクターの住宅施設でない" },
  { path: "scene.stage.self", yes: "シーンの舞台が、この効果を持つ住宅施設", no: "シーンの舞台が、この効果を持つ住宅施設でない" },
  { path: "scene.stage.parent", yes: "シーンの舞台が、この効果を持つオプションの準備先の住宅施設", no: "シーンの舞台が、この効果を持つオプションの準備先でない" },
  { path: "scene.backstage", yes: "舞台裏で、この効果を持つキャラクターにスポットが当たっている", no: "舞台裏でスポットが当たっていない" },
  { path: "scene.others", ops: [["==1", "今のシーンに登場している、ほかのキャラクターの人数(数は書き換えて使う)"]] },
  ...[["reason", "理性"], ["passion", "感情"], ["life", "生命"], ["mundane", "外界"]].map(([key, label]) => ({
    path: `self.ability.${key}`, ops: [[">=10", `この効果を持つキャラクターの【${label}】(能力値)が10以上(数は書き換えて使う)`]],
  })),
  // 数える条件の書き方の例(絞り込みと数は書き換えて使う。絞り込みは Active_Effects.md「数える条件と式」)
  { path: "self.prepared.melee.guard.2", ops: [[">=2", "この効果を持つキャラクターが準備している、受が2以上の白兵武器の数(絞り込みと数は書き換えて使う)"]] },
  { path: "self.prepared.defence.part.skin", ops: [[">=1", "この効果を持つキャラクターが準備している、防御力を持つ「部位：皮膚」のアイテムの数(絞り込みと数は書き換えて使う)"]] },
  { path: "self.owned.cat.residence", ops: [[">=1", "この効果を持つキャラクターが持っている(準備していないものも)住居の数(絞り込みと数は書き換えて使う)"]] },
  { path: "self.intact.cat.residence", ops: [[">=1", "この効果を持つキャラクターが持っている、故障・破壊していない住居の数(絞り込みと数は書き換えて使う)"]] },
  { path: "self.partSlot.one-arm", ops: [[">=1", "この効果を持つキャラクターの部位「片腕」の数(部位キーと数は書き換えて使う)"]] },
];

/**
 * 値を変えるアイテムについての条件(判定・攻撃の条件を見ないキー)。分類・識別キーで乗せる効果では、
 * 乗せる先のアイテムを絞る(シャドウコート「携帯している、準備していない武器」など)。
 */
const ITEM_TARGET_CONDITIONS = [
  { path: "prepared", yes: "値を変えるアイテムを準備している(準備の要らないものも)", no: "値を変えるアイテムを準備していない" },
  { path: "carried", yes: "値を変えるアイテムを携帯している", no: "値を変えるアイテムを携帯していない" },
  { path: "melee", yes: "値を変えるアイテムが白兵武器", no: "値を変えるアイテムが白兵武器でない" },
  { path: "ranged", yes: "値を変えるアイテムが射撃武器", no: "値を変えるアイテムが射撃武器でない" },
  { path: "capKnown", yes: "値を変える技能の上限が数で分かる(「-」「解説参照」でない)", no: "値を変える技能の上限が数で分からない" },
  { path: "capSL", yes: "値を変える技能の上限が「SL」", no: "値を変える技能の上限が「SL」でない" },
  { path: "company.千早|CHIHAYA", ops: [["==1", "値を変えるアイテムの企業名が「千早」か「CHIHAYA」(企業名は書き換えて使う。| で区切るとどれか)"]] },
  // not は、その後ろの絞り込みに合わないもの(ヴァイパー「準備した搭載兵器の「電制」がすべて17以上」)
  { path: "child.cat.mounted.not.hack.17", ops: [["==0", "値を変えるアイテムに準備した搭載兵器の電制が、すべて17以上(not はその後ろに合わないものを数える。絞り込みと数は書き換えて使う)"]] },
];

/** 乗せる先が、この効果を持つアイテム自身か。分類・識別キーで乗せるキーのときだけ出す(ルックアウト「このアウトフィット以外」) */
const SOURCE_CONDITION = { path: "source", yes: "乗せる先が、この効果を持つアイテム自身", no: "乗せる先が、この効果を持つアイテム自身でない" };
/** 乗せる先が、この効果を持つアイテムとコンバインしているか(自身を含む。マイティシルエット「コンバイン後の防具」) */
const COMBINE_CONDITION = { path: "combine", yes: "乗せる先が、この効果を持つアイテムとコンバインしている(自身を含む)", no: "乗せる先が、この効果を持つアイテムとコンバインしていない" };

/** 効果を付けるときに決まる、乗せる先の条件(強装弾「この弾を使用した武器」・〈粉砕剣〉「攻撃に使用した武器」) */
const PARENT_CONDITION = { path: "parent", yes: "乗せる先が、この効果を持つオプションの準備先(付けるときに決まる)", no: "乗せる先が、この効果を持つオプションの準備先でない(付けるときに決まる)" };
const USED_CONDITION = { path: "used", yes: "乗せる先が、効果を付けるカードの攻撃に使った武器(付けるときに決まる)", no: "乗せる先が、効果を付けるカードの攻撃に使った武器でない(付けるときに決まる)" };

/** 識別キーで指す判定・攻撃の条件。catalog のどの一覧から識別キーを出すか。on が "item" のものは値を変えるアイテムの条件 */
const KEYED_CONDITIONS = [
  // 付けるときに山札から1枚引く効果(ニンギョウ焼き)の行: 引いたカードのスート(rules/drawn-card.mjs)
  { head: "draw.suit", list: "suits", on: "any",
    entry: "付けるときに引いたカードのスート(「付けるときに山札から1枚引く」の効果。スートを続けて入れる)",
    yes: (name) => `付けるときに引いたカードが${name}`, no: (name) => `付けるときに引いたカードが${name}でない` },
  { head: "cat", list: "categories", on: "item",
    entry: "値を変えるアイテムの分類(分類キーを続けて入れる)",
    yes: (name) => `値を変えるアイテムが「${name}」`, no: (name) => `値を変えるアイテムが「${name}」でない` },
  { head: "part", list: "parts", on: "item",
    entry: "値を変えるアイテムの部位(部位キーを続けて入れる)",
    yes: (name) => `値を変えるアイテムの部位が「${name}」`, no: (name) => `値を変えるアイテムの部位が「${name}」でない` },
  { head: "partChosen", list: "parts", on: "item",
    entry: "値を変えるアイテムを「または」の候補から選んで準備した部位(部位キーを続けて入れる)",
    yes: (name) => `値を変えるアイテムを「${name}」として準備した`, no: (name) => `値を変えるアイテムを「${name}」として準備していない` },
  { head: "key", list: "outfits", on: "item",
    entry: "値を変えるアイテムの識別キー(識別キーを続けて入れる)",
    yes: (name) => `値を変えるアイテムが${name}`, no: (name) => `値を変えるアイテムが${name}でない` },
  { head: "child.cat", list: "categories", on: "item", ops: true,
    entry: "値を変えるアイテムに準備しているもののうち、その分類のものの数(分類キーを続けて入れる)",
    yes: (name) => `値を変えるアイテムに準備している「${name}」の数(数は書き換えて使う)`,
    no: (name) => `値を変えるアイテムに「${name}」を準備していない` },
  { head: "combined", list: "skills", on: ATTACKING.concat("taken", "ignore"),
    entry: "組み合わせた技能(識別キーを続けて入れる)",
    yes: (name) => `この判定・攻撃に${name}を組み合わせた`, no: (name) => `この判定・攻撃に${name}を組み合わせていない` },
  { head: "style", list: "styles", on: ATTACKING.concat("taken", "ignore"),
    entry: "組み合わせたスタイル技能のスタイル(識別キーを続けて入れる)",
    yes: (name) => `この判定・攻撃に${name}のスタイル技能を組み合わせた`, no: (name) => `この判定・攻撃に${name}のスタイル技能を組み合わせていない` },
  { head: "effect", list: "effectSources", on: ALL,
    entry: "受けている効果(付けた技能・アイテムの識別キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが、${name}で付けた効果を受けている`,
    no: (name) => `この効果を持つキャラクターが、${name}で付けた効果を受けていない` },
  { head: "target.effectBySelf", list: "effectSources", on: ["dealt"],
    entry: "ダメージを与える対象が、攻撃する人の付けた効果を受けている(付けた技能・アイテムの識別キーを続けて入れる)",
    yes: (name) => `ダメージを与える対象が、攻撃する人が${name}で付けた効果を受けている`,
    no: (name) => `ダメージを与える対象が、攻撃する人が${name}で付けた効果を受けていない` },
  { head: "target.effect", list: "effectSources", on: ["check", "dealt"],
    entry: "対象が受けている効果(だれが付けたかは見ない。付けた技能・アイテムの識別キーを続けて入れる)",
    yes: (name) => `対象が${name}の効果を受けている(判定では対象の全員)`,
    no: (name) => `対象が${name}の効果を受けていない` },
  { head: "self.prepared.key", list: "outfits", on: "any", ops: true,
    entry: "準備しているアイテムの数(識別キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが準備している${name}の数(数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが${name}を準備していない` },
  { head: "self.prepared.cat", list: "categories", on: "any", ops: true,
    entry: "準備しているアイテムのうち、その分類のものの数(分類キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが準備している「${name}」のアイテムの数(数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが「${name}」のアイテムを準備していない` },
  { head: "self.style", list: "styles", on: "any", ops: true,
    entry: "持っているスタイルのレベル(スタイルの識別キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが${name}のスタイルを持っている(レベルの数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが${name}のスタイルを持っていない` },
  { head: "self.skills.style", list: "styles", on: "any", ops: true,
    entry: "取得しているスタイル技能のうち、そのスタイルのものの数(スタイルの識別キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが取得している${name}のスタイル技能の数(数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが${name}のスタイル技能を取得していない` },
  { head: "cut.others.prepared.key", list: "outfits", on: "any", ops: true,
    entry: "カット進行に参加する、ほかのキャラクターのうち、そのアイテムを準備している人数(識別キーを続けて入れる)",
    yes: (name) => `カット進行に参加する、ほかのキャラクターのうち${name}を準備している人数(数は書き換えて使う)`,
    no: (name) => `カット進行に参加する、ほかのキャラクターに${name}を準備している人がいない` },
  { head: "purchase.cat", list: "categories", on: ["check"],
    entry: "判定で買う・手に入れるアイテムの分類(分類キーを続けて入れる。購入判定だけに絞るときは kind.purchase==1 も書く)",
    yes: (name) => `この判定で買う・手に入れるアイテムが「${name}」`, no: (name) => `この判定で買う・手に入れるアイテムが「${name}」でない` },
  { head: "weapon.cat", list: "categories", on: ["check", "dealt", "taken", "parry", "opposing", "grant"],
    entry: "攻撃に使った武器の分類(分類キーを続けて入れる)",
    yes: (name) => `攻撃に使った武器が「${name}」`, no: (name) => `攻撃に使った武器が「${name}」でない` },
  { head: "weapon.part", list: "parts", on: ["check", "dealt", "taken", "parry", "opposing"],
    entry: "攻撃に使った武器の部位(部位キーを続けて入れる)",
    yes: (name) => `攻撃に使った武器の部位が「${name}」`, no: (name) => `攻撃に使った武器の部位が「${name}」でない` },
  { head: "weapon.key", list: "outfits", on: ["check", "dealt", "taken", "parry", "opposing"],
    entry: "攻撃に使った武器の識別キー(識別キーを続けて入れる)",
    yes: (name) => `攻撃に使った武器が${name}`, no: (name) => `攻撃に使った武器が${name}でない` },
  { head: "target.style", list: "styles", on: ["check", "dealt"],
    entry: "攻撃の対象のスタイル(判定では対象の全員。スタイルの識別キーを続けて入れる)",
    yes: (name) => `攻撃の対象が${name}のスタイルを持つ`, no: (name) => `攻撃の対象が${name}のスタイルを持たない` },
  { head: "target.prepared.cat", list: "categories", on: ["check", "dealt"], ops: true,
    entry: "攻撃の対象が準備しているアイテムのうち、その分類のものの数(分類キーを続けて入れる)",
    yes: (name) => `攻撃の対象が準備している「${name}」の数(数は書き換えて使う)`, no: (name) => `攻撃の対象が「${name}」を準備していない` },
  { head: "reaction.combined", list: "skills", on: ["taken"],
    entry: "このダメージを受ける人が、攻撃へのリアクションに組み合わせた技能(識別キーを続けて入れる)",
    yes: (name) => `攻撃へのリアクションに${name}を組み合わせた`, no: (name) => `攻撃へのリアクションに${name}を組み合わせていない` },
  { head: "against.combined", list: "skills", on: ["check", "control"],
    entry: "リアクションか、判定の対象になったときの制御値で、相手の判定に組み合わせた技能(識別キーを続けて入れる)",
    yes: (name) => `相手の判定に${name}を組み合わせている`, no: (name) => `相手の判定に${name}を組み合わせていない` },
  { head: "against.style", list: "styles", on: ["check", "control"],
    entry: "リアクションか、判定の対象になったときの制御値で、相手の判定に組み合わせたスタイル技能のスタイル(識別キーを続けて入れる)",
    yes: (name) => `相手の判定に${name}のスタイル技能を組み合わせている`, no: (name) => `相手の判定に${name}のスタイル技能を組み合わせていない` },
  { head: "effect.cat", list: "categories", on: ALL, ops: true,
    entry: "受けている効果のうち、その分類のアイテムで付いたものの数(分類キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが受けている「${name}」の効果の数(数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが「${name}」の効果を受けていない` },
  { head: "self.extras.key", list: "outfits", on: "any", ops: true,
    entry: "持っているエキストラのうち、今のシーンに登場しているものの数(識別キーを続けて入れる)",
    yes: (name) => `エキストラ${name}が今のシーンに登場している`, no: (name) => `エキストラ${name}が今のシーンに登場していない` },
  { head: "scene.others.prepared.key", list: "outfits", on: "any", ops: true,
    entry: "今のシーンに登場している、ほかのキャラクターのうち、そのアイテムを準備している人数(識別キーを続けて入れる)",
    yes: (name) => `今のシーンに登場している、ほかのキャラクターのうち${name}を準備している人数(数は書き換えて使う)`,
    no: (name) => `今のシーンに登場している、ほかのキャラクターに${name}を準備している人がいない` },
  { head: "scene.others.style", list: "styles", on: "any", ops: true,
    entry: "今のシーンに登場している、ほかのキャラクターのうち、そのスタイルを持つ人数(識別キーを続けて入れる)",
    yes: (name) => `今のシーンに登場している、ほかのキャラクターのうち${name}を持つ人数(数は書き換えて使う)`,
    no: (name) => `今のシーンに登場している、ほかのキャラクターに${name}を持つ人がいない` },
  { head: "scene.others.effectBySelf", list: "effectSources", on: "any", ops: true,
    entry: "今のシーンに登場している、ほかのキャラクターのうち、この効果を持つキャラクターが付けた効果を受けている人数(付けた技能・アイテムの識別キーを続けて入れる)",
    yes: (name) => `今のシーンに登場している、ほかのキャラクターのうち、この効果を持つキャラクターが${name}で付けた効果を受けている人数(数は書き換えて使う)`,
    no: (name) => `今のシーンに登場している、ほかのキャラクターに、この効果を持つキャラクターが${name}で付けた効果を受けている人がいない` },
  { head: "self.skill", list: "skills", on: "any", ops: true,
    entry: "取得している技能のレベル(識別キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが${name}を取得している(レベルの数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが${name}を取得していない` },
];

/** アウトフィットの分類(大分類・小分類)。条件 self.prepared.cat.<分類キー> の候補 */
const SUIT_LIST = [["spade", "♠"], ["club", "♣"], ["heart", "♥"], ["diamond", "♦"]].map(([key, name]) => ({ key, name }));
const CATEGORY_LIST = Object.entries(OUTFIT_CATEGORIES).flatMap(([major, m]) => [
  { key: major, name: `大分類：${m.label}` },
  ...Object.entries(m.minors).map(([minor, d]) => ({ key: minor, name: `小分類：${d.label}` })),
]);

/** アイテム自身の値の条件(数は書き換えて使う)。名前はシステムの欄の名前 */
const ITEM_VALUE_CONDITIONS = [
  ["level", "レベル"], ["hack", "電脳制御値"], ["buy", "購入値"], ["hide", "隠匿値"],
  ["attack", "攻撃力"], ["guardValue", "受け値"], ["FAValue", "FA値"], ["appearancePenalty", "危険値"],
  ["controlMod", "制御値修正"], ["speedFactor", "移動力"], ["passenger", "乗員数"], ["cycle", "サイクル"],
  ["combatSpeedMod", "CS修正"], ["appearanceTarget", "登場判定目標値"],
  ["cyberSecurity", "サイバーセキュリティ"], ["analogSecurity", "アナログセキュリティ"],
];

/**
 * 入力中のキーに続けて書ける条件の候補。`[` が無ければ空。
 * @param {string} input 入力中のキー
 * @param {{skills?:Array<{key:string,name:string}>, styles?:Array<{key:string,name:string}>,
 *          effectSources?:Array<{key:string,name:string}>, outfits?:Array<{key:string,name:string}>,
 *          parts?:Array<{key:string,name:string}>}} [catalog]
 *   識別キーの一覧(アウトフィットの分類は catalog に無くても出す)
 * @returns {Array<{value:string, label:string}>}
 */
export function conditionSuggestions(input, catalog = {}) {
  const text = String(input ?? "");
  const open = text.indexOf("[");
  if (open < 0) return [];
  const base = text.slice(0, open);
  const inner = text.slice(open + 1).replace(/\].*$/, "");
  const cut = inner.lastIndexOf(";");
  const done = cut < 0 ? "" : inner.slice(0, cut + 1);
  const typing = inner.slice(cut + 1).trim();
  const out = [];
  const push = (cond, label) => out.push({ value: `${base}[${done}${cond}]`, label: `条件: ${label}` });
  const kind = conditionContextOf(base);
  // 式の値に足す効果は、判定の条件も書ける(式を評価する判定・ダメージの文脈で読む)
  const onKind = (on) => !!kind && (on.includes(kind) || (kind === "formula" && on.includes("check")));
  const lists = { categories: CATEGORY_LIST, suits: SUIT_LIST, ...catalog };
  const pushEach = (c) => {
    if (c.ops) for (const [op, label] of c.ops) push(`${c.path}${op}`, label);
    else {
      push(`${c.path}==1`, c.yes);
      push(`${c.path}==0`, c.no);
    }
  };
  if (!kind || kind === "ignore") {
    for (const [path, label] of ITEM_VALUE_CONDITIONS) push(`${path}>=1`, `アイテムの${label}が1以上(数と比べ方は書き換えて使う)`);
  }
  if (!kind) {
    for (const c of ITEM_TARGET_CONDITIONS) pushEach(c);
    if (/^(system\.category\.|item\.)/.test(toRuntimeEffectKey(base.trim()))) for (const c of [SOURCE_CONDITION, COMBINE_CONDITION, PARENT_CONDITION, USED_CONDITION]) pushEach(c);
  }
  for (const c of CONTEXT_CONDITIONS) if (onKind(c.on)) pushEach(c);
  for (const c of STATE_CONDITIONS) pushEach(c);
  for (const c of KEYED_CONDITIONS) {
    if (c.on === "item" ? !!kind : (c.on !== "any" && !onKind(c.on))) continue;
    // 打ち始めるまでは入口だけ(識別キーの数だけ並べない)
    if (!typing.startsWith(`${c.head}.`)) {
      out.push({ value: `${base}[${done}${c.head}.`, label: `条件: ${c.entry}` });
      continue;
    }
    for (const { key, name } of (lists[c.list] ?? [])) {
      if (!key) continue;
      const shown = name ? `${name}(${key})` : key;
      push(`${c.head}.${key}${c.ops ? ">=1" : "==1"}`, c.yes(shown));
      push(`${c.head}.${key}==0`, c.no(shown));
    }
  }
  return out;
}
