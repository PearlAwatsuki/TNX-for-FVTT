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

/**
 * キーが判定・攻撃の条件を見るなら、その種類。見ないキーは null(アイテム自身の値の条件を見る)。
 * @param {string} key 変更のキー(公開の綴りでも内部の綴りでもよい。[ ] は外して渡す)
 * @returns {"check"|"dealt"|"taken"|"parry"|"opposing"|"usesFree"|"control"|null}
 */
export function conditionContextOf(key) {
  const k = toRuntimeEffectKey(String(key ?? "").replace(/\[.*$/, "").trim());
  if (/^(check|controlCheck)\./.test(k)) return "check";
  if (/^damage\.(dealt|vs)/.test(k)) return "dealt";
  if (/^damage\.(taken|from)/.test(k)) return "taken";
  // キャラクターの防御力: 攻撃の条件を書くと、ダメージを受けるときに足す(バーチャルアーマー)
  if (/^system\.characterDefence\./.test(k)) return "taken";
  if (k === "system.guard.parry") return "parry";
  if (k === "system.opposingControl") return "opposing";
  // 攻撃を受けるときの制御値(護部): 判定・攻撃の条件は見ない。キャラクターの状態の条件だけ
  if (/^system\.controlAgainst\./.test(k)) return "control";
  if (/^uses\.free\./.test(k)) return "usesFree";
  return null;
}

const ALL = ["check", "dealt", "taken", "parry", "opposing", "usesFree", "control"];
const ATTACKING = ["check", "dealt", "opposing", "usesFree"];

/**
 * 判定・攻撃の条件。on はその条件を出すキーの種類。yes / no は「==1」「==0」のときの説明
 * (数で比べる条件は ops で書き方と説明を持つ)。
 */
const CONTEXT_CONDITIONS = [
  { path: "weapon.self", on: ["check", "dealt", "parry", "opposing"],
    yes: "この攻撃・パリーに使った武器が、この効果を持つアイテム", no: "この攻撃・パリーに使った武器が、この効果を持つアイテムでない" },
  { path: "weapon.parent", on: ["check", "dealt", "parry", "opposing"],
    yes: "この攻撃・パリーに使った武器が、この効果を持つオプションの準備先", no: "この攻撃・パリーに使った武器が、この効果を持つオプションの準備先でない" },
  { path: "weapon.origin", on: ["check", "dealt", "parry", "opposing"],
    yes: "この攻撃・パリーに使った武器が、この効果を用途で付けた元のアイテム", no: "この攻撃・パリーに使った武器が、この効果を用途で付けた元のアイテムでない" },
  { path: "weapon.laser", on: ["check", "dealt", "taken", "parry", "opposing"],
    yes: "攻撃に使った武器がレーザー武器", no: "攻撃に使った武器がレーザー武器でない" },
  { path: "weapon.flesh", on: ["check", "dealt", "taken", "parry", "opposing"],
    yes: "攻撃に使った武器が“生身”", no: "攻撃に使った武器が“生身”でない" },
  { path: "weapon.hack", on: ["check", "dealt", "taken", "parry", "opposing"],
    yes: "攻撃に使った武器に電制がある(「－」は無い・0 は有る)", no: "攻撃に使った武器に電制が無い" },
  ...[["major", "メジャーアクション(イニシアチブのメジャーを含む)"], ["minor", "マイナーアクション"],
    ["reaction", "リアクション"], ["move", "ムーブ"], ["auto", "オートアクション"]].map(([action, label]) => ({
    path: `timing.${action}`, on: ["check"], yes: `この判定のタイミングが${label}`, no: `この判定のタイミングが${label}でない`,
  })),
  { path: "bounty.used", on: ["check"], yes: "この判定で報酬点を使った", no: "この判定で報酬点を使っていない" },
  { path: "stun.declared", on: ["check", "dealt"], yes: "この攻撃でスタン攻撃を宣言した", no: "この攻撃でスタン攻撃を宣言していない" },
  { path: "attack.single", on: ["check", "dealt", "taken"], yes: "攻撃の対象が「単体」", no: "攻撃の対象が「単体」でない" },
  { path: "attack.area", on: ["check", "dealt", "taken"], yes: "攻撃の対象が「範囲」か「範囲（選択）」", no: "攻撃の対象が「範囲」「範囲（選択）」でない" },
  { path: "attack.fullAuto", on: ["check", "dealt", "taken"], yes: "この攻撃がフルオート射撃", no: "この攻撃がフルオート射撃でない" },
  { path: "attack.vehicleCrew", on: ["check"],
    yes: "攻撃の対象にヴィークルの乗員がいる", no: "攻撃の対象にヴィークルの乗員がいない" },
  { path: "covering.self", on: ["taken"],
    yes: "このダメージをカバーで受け、その判定にこの効果を持つ技能を組み合わせた", no: "このダメージをカバーで受けていない(またはこの効果の技能を組み合わせていない)" },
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
  { path: "cut.active", yes: "カット進行中", no: "カット進行中でない" },
  // 数える条件の書き方の例(絞り込みと数は書き換えて使う。絞り込みは Active_Effects.md「数える条件と式」)
  { path: "self.prepared.melee.guard.2", ops: [[">=2", "この効果を持つキャラクターが準備している、受が2以上の白兵武器の数(絞り込みと数は書き換えて使う)"]] },
  { path: "self.prepared.defence.part.skin", ops: [[">=1", "この効果を持つキャラクターが準備している、防御力を持つ「部位：皮膚」のアイテムの数(絞り込みと数は書き換えて使う)"]] },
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
  { path: "company.千早|CHIHAYA", ops: [["==1", "値を変えるアイテムの企業名が「千早」か「CHIHAYA」(企業名は書き換えて使う。| で区切るとどれか)"]] },
];

/** 乗せる先が、この効果を持つアイテム自身か。分類・識別キーで乗せるキーのときだけ出す(ルックアウト「このアウトフィット以外」) */
const SOURCE_CONDITION = { path: "source", yes: "乗せる先が、この効果を持つアイテム自身", no: "乗せる先が、この効果を持つアイテム自身でない" };
/** 乗せる先が、この効果を持つアイテムとコンバインしているか(自身を含む。マイティシルエット「コンバイン後の防具」) */
const COMBINE_CONDITION = { path: "combine", yes: "乗せる先が、この効果を持つアイテムとコンバインしている(自身を含む)", no: "乗せる先が、この効果を持つアイテムとコンバインしていない" };

/** 識別キーで指す判定・攻撃の条件。catalog のどの一覧から識別キーを出すか。on が "item" のものは値を変えるアイテムの条件 */
const KEYED_CONDITIONS = [
  { head: "cat", list: "categories", on: "item",
    entry: "値を変えるアイテムの分類(分類キーを続けて入れる)",
    yes: (name) => `値を変えるアイテムが「${name}」`, no: (name) => `値を変えるアイテムが「${name}」でない` },
  { head: "part", list: "parts", on: "item",
    entry: "値を変えるアイテムの部位(部位キーを続けて入れる)",
    yes: (name) => `値を変えるアイテムの部位が「${name}」`, no: (name) => `値を変えるアイテムの部位が「${name}」でない` },
  { head: "key", list: "outfits", on: "item",
    entry: "値を変えるアイテムの識別キー(識別キーを続けて入れる)",
    yes: (name) => `値を変えるアイテムが${name}`, no: (name) => `値を変えるアイテムが${name}でない` },
  { head: "combined", list: "skills", on: ATTACKING.concat("taken"),
    entry: "組み合わせた技能(識別キーを続けて入れる)",
    yes: (name) => `この判定・攻撃に${name}を組み合わせた`, no: (name) => `この判定・攻撃に${name}を組み合わせていない` },
  { head: "style", list: "styles", on: ATTACKING.concat("taken"),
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
  { head: "self.prepared.key", list: "outfits", on: "any", ops: true,
    entry: "準備しているアイテムの数(識別キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが準備している${name}の数(数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが${name}を準備していない` },
  { head: "self.prepared.cat", list: "categories", on: "any", ops: true,
    entry: "準備しているアイテムのうち、その分類のものの数(分類キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが準備している「${name}」のアイテムの数(数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが「${name}」のアイテムを準備していない` },
  { head: "self.skills.style", list: "styles", on: "any", ops: true,
    entry: "取得しているスタイル技能のうち、そのスタイルのものの数(スタイルの識別キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが取得している${name}のスタイル技能の数(数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが${name}のスタイル技能を取得していない` },
  { head: "cut.others.prepared.key", list: "outfits", on: "any", ops: true,
    entry: "カット進行に参加する、ほかのキャラクターのうち、そのアイテムを準備している人数(識別キーを続けて入れる)",
    yes: (name) => `カット進行に参加する、ほかのキャラクターのうち${name}を準備している人数(数は書き換えて使う)`,
    no: (name) => `カット進行に参加する、ほかのキャラクターに${name}を準備している人がいない` },
  { head: "self.skill", list: "skills", on: "any", ops: true,
    entry: "取得している技能のレベル(識別キーを続けて入れる)",
    yes: (name) => `この効果を持つキャラクターが${name}を取得している(レベルの数は書き換えて使う)`,
    no: (name) => `この効果を持つキャラクターが${name}を取得していない` },
];

/** アウトフィットの分類(大分類・小分類)。条件 self.prepared.cat.<分類キー> の候補 */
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
  const lists = { categories: CATEGORY_LIST, ...catalog };
  const pushEach = (c) => {
    if (c.ops) for (const [op, label] of c.ops) push(`${c.path}${op}`, label);
    else {
      push(`${c.path}==1`, c.yes);
      push(`${c.path}==0`, c.no);
    }
  };
  if (!kind) {
    for (const [path, label] of ITEM_VALUE_CONDITIONS) push(`${path}>=1`, `アイテムの${label}が1以上(数と比べ方は書き換えて使う)`);
    for (const c of ITEM_TARGET_CONDITIONS) pushEach(c);
    if (/^(system\.category\.|item\.)/.test(toRuntimeEffectKey(base.trim()))) { pushEach(SOURCE_CONDITION); pushEach(COMBINE_CONDITION); }
  }
  for (const c of CONTEXT_CONDITIONS) if (kind && c.on.includes(kind)) pushEach(c);
  for (const c of STATE_CONDITIONS) pushEach(c);
  for (const c of KEYED_CONDITIONS) {
    if (c.on === "item" ? !!kind : (c.on !== "any" && !(kind && c.on.includes(kind)))) continue;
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
