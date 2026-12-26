/**
 * @fileoverview 規約の回帰テスト(ソーステキスト検査)。
 *
 * 既存の仕組み(置き場・レジストリ・共通定数)が目の前の形に少し合わないとき、それを
 * 広げずに**隣へ新しい答えを置く**という崩れ方が起きやすい。規約はコードのどこにも
 * 書かれておらず、破っても何も言われないため、時間が経つと失われる。
 * usage-list-wiring.test.mjs が「自前バインドの再導入をソーステキストで検知する」のと
 * 同じ作法で、規約そのものをテストに固定する。
 *
 * 各検査は**現状を上限とするラチェット**で、既知の違反は EXCEPTIONS に明示する。
 * 新しい違反は落ちる。既存の違反を直したら EXCEPTIONS からも消す(消し忘れも落ちる)。
 * 一覧はそのまま「返済すべき負債の目録」になる。
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** ディレクトリ配下の .mjs を再帰収集する(パス区切りは / に正規化)。 */
function collect(dir) {
  const out = [];
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) out.push(...collect(rel));
    else if (name.endsWith(".mjs")) out.push(rel);
  }
  return out;
}

const SELF = "tests/conventions.test.mjs";
const SRC = collect("scripts");
// 本ファイルは EXCEPTIONS に識別子を**文字列として**含むため、参照の集計から必ず除く
// (自分の一覧が「参照あり」に化けて、死んだ export を見逃す)
const TST = collect("tests").filter(p => p !== SELF);
const text = new Map([...SRC, ...TST].map(p => [p, readFileSync(join(root, p), "utf8")]));

const countIn = (files, re) =>
  files.reduce((n, p) => n + (text.get(p).match(re)?.length ?? 0), 0);

// ─────────────────────────────────────────────────────────────────────────────

describe("規約: ファイル名は export するクラス名と対応する", () => {
  // tnx-hud.mjs → TnxHud / cast.mjs → CastDataModel / common/base.mjs → BaseTemplate。
  // 接頭辞(Tnx/TokyoNova)と接尾辞(DataModel/Template)を除いた芯を kebab-case にしたものが
  // ファイル名になる。クラス名の Tnx は**コアの同名クラスとの衝突回避**として必要
  // (TnxCombat extends Combat・TokyoNovaItem extends Item 等が CONFIG に載る)。
  const EXCEPTIONS = new Set([
    "scripts/data/abstract.mjs",           // SystemDataModel: ファイル名は役割(抽象基底)を表す
    "scripts/data/card/common/base.mjs",   // CardBaseTemplate: common/ 配下なので base で足りる
    "scripts/ui/tnx-dialog.mjs",       // 複数のダイアログをまとめる置き場(意図的な複数クラス)
    "scripts/app/tnx-subscene-panel.mjs", // TnxSubScenePanel: subscene の綴り差のみ
  ]);

  const kebab = (n) =>
    n.replace(/^(Tnx|TokyoNova)/, "").replace(/(DataModel|Template)$/, "")
      .replace(/(?<!^)(?=[A-Z])/g, "-").toLowerCase();

  it("クラスを export するファイルは名前が一致する(既知の例外を除く)", () => {
    const violations = [];
    for (const p of SRC) {
      const classes = [...text.get(p).matchAll(/^export (?:default )?class (\w+)/gm)].map(m => m[1]);
      if (!classes.length || EXCEPTIONS.has(p)) continue;
      const stem = basename(p, ".mjs").replace(/^tnx-/, "");
      if (!classes.some(c => kebab(c) === stem)) violations.push(`${p} (${classes.join(", ")})`);
    }
    expect(violations).toEqual([]);
  });

  it("EXCEPTIONS は実在するファイルだけを挙げる(直したら消す)", () => {
    expect([...EXCEPTIONS].filter(p => !SRC.includes(p))).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe("規約: 参照されない export を残さない", () => {
  // 死んだ export は手で洗い出すと tests/ からの参照を見落としやすいので、機械的に見る。
  const EXPORT = /^export\s+(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)|class\s+(\w+)|let\s+(\w+))/gm;

  /** 全 export を {場所, 名前, 本番参照数, テスト参照数} で数える。 */
  const survey = () => {
    const rows = [];
    for (const p of SRC) {
      for (const m of text.get(p).matchAll(EXPORT)) {
        const name = m[1] ?? m[2] ?? m[3] ?? m[4];
        const re = new RegExp(`\\b${name}\\b`, "g");
        const inSrc = SRC.reduce((n, q) =>
          n + (text.get(q).match(re)?.length ?? 0) - (q === p ? 1 : 0), 0);
        const inTst = countIn(TST, re);
        rows.push({ id: `${p}::${name}`, inSrc, inTst });
      }
    }
    return rows;
  };
  const rows = survey();

  // どこからも参照されない export。撤去できないものだけを理由つきで挙げる。
  const UNREFERENCED = new Set([
    // 段の部品の JS 版。対応するパーシャル(tnxCardFold/tnxCardText)はテンプレート 8 箇所で
    // 使用中で、cardField/cardResult は JS からも使う。6 段のうち 2 段だけ JS 側に無いと
    // 次に必要になった人が自前で書くため、対称形として残す
    "scripts/chat/chat-card.mjs::cardFold",
    "scripts/chat/chat-card.mjs::cardText",
  ]);

  // 本番から呼ばれず、テストだけが生かしている export。
  // テストが**使われていない実装の仕様を固定し続ける**状態なので、増やさない。
  const TEST_ONLY = new Set([]);

  it("どこからも参照されない export が増えていない", () => {
    const found = rows.filter(r => r.inSrc === 0 && r.inTst === 0).map(r => r.id);
    expect(found.filter(id => !UNREFERENCED.has(id))).toEqual([]);
  });

  it("テストからしか参照されない export が増えていない", () => {
    const found = rows.filter(r => r.inSrc === 0 && r.inTst > 0).map(r => r.id);
    expect(found.filter(id => !TEST_ONLY.has(id))).toEqual([]);
  });

  it("除外リストは現存する export だけを挙げる(直したら消す)", () => {
    const ids = new Set(rows.map(r => r.id));
    expect([...UNREFERENCED, ...TEST_ONLY].filter(id => !ids.has(id))).toEqual([]);
  });

  // 「直したら除外リストからも消す」を強制する。片方向(新しい違反だけ)の検査では、繋いだ後も
  // 一覧に残り続けて負債の目録として嘘をつく
  it("除外リストに、既に解消したものが残っていない", () => {
    const stillUnreferenced = new Set(rows.filter(r => r.inSrc === 0 && r.inTst === 0).map(r => r.id));
    const stillTestOnly     = new Set(rows.filter(r => r.inSrc === 0 && r.inTst > 0).map(r => r.id));
    expect([...UNREFERENCED].filter(id => !stillUnreferenced.has(id))).toEqual([]);
    expect([...TEST_ONLY].filter(id => !stillTestOnly.has(id))).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe("規約: 共通の置き場を迂回しない(ラチェット=増やさない)", () => {
  // ダイアログは tnx-dialog.mjs が置き場だが、既存の抽象(TargetSelectionDialog は <select>)が
  // 目の前の形(ラジオ行)に合わないとき、広げずにその場で DialogV2 を書く崩れ方を防ぐ。
  // ラジオ行の選択は ListSelectionDialog が受け持つ。回復の2群選択は形が違う(独立した2つの
  // 複数選択＋全選択の強制)ため寄せていない。
  // 数えるのは**呼び出し箇所**であってファイル数ではない。ファイル数で数えると、DialogV2 を
  // 呼ぶファイルを 2 つに割っただけで違反が増え、逆に 1 ファイルへ寄せ集めれば減る——
  // 「置き場を迂回した回数」という測りたいものと関係のない値になる。
  const DIALOG_LIMIT = 53;
  it(`DialogV2 を直接呼ぶ箇所が ${DIALOG_LIMIT} を超えない`, () => {
    const n = countIn(SRC.filter(p => !p.endsWith("tnx-dialog.mjs")),
      /DialogV2\.(wait|prompt|confirm)\s*\(/g);
    expect(n).toBeLessThanOrEqual(DIALOG_LIMIT);
  });

  // システム ID は scripts/constants.mjs の SYSTEM_ID だけが持つ。ファイルごとに別名で
  // 再宣言したり生文字列で書いたりしないよう、ラチェットでなく**規則**として 0 件を保つ。
  // テンプレートパス(systems/…/templates/…)とパック ID は対象外
  // (前者はファイルパスとして読めることに価値があり、後者は用途ごとの定数へまとまっている)。
  /** 行頭がコメントの行を落とす(説明文中の記述は違反ではない)。 */
  const codeOf = (src) => src.split(/\r?\n/)
    .filter(l => !/^\s*(\*|\/\/|\/\*)/.test(l)).join(" ");

  // 動的 import(await import)は循環参照を避けるためにだけ使う。静的 import は解析が効く
  // (import 整合性テスト・未使用 export の検出)ので、循環しないものは静的にする。ここは**静的 import の循環が
  // 0 のまま**であることを守る(循環が入ると動的 import へ逃がす圧力が生まれる)。
  it("静的 import に循環が無い", () => {
    const graph = new Map();
    for (const p of SRC) {
      const deps = new Set();
      for (const m of text.get(p).matchAll(/^import [^;]*?from\s+["'](\.[^"']+)["']/gm)) {
        const dir = p.slice(0, p.lastIndexOf("/"));
        const parts = (dir + "/" + m[1]).split("/");
        const out = [];
        for (const seg of parts) {
          if (seg === "." || seg === "") continue;
          if (seg === "..") out.pop(); else out.push(seg);
        }
        deps.add(out.join("/"));
      }
      graph.set(p, deps);
    }
    const color = new Map(); const stack = []; const cycles = [];
    const dfs = (u) => {
      color.set(u, 1); stack.push(u);
      for (const v of graph.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) cycles.push(stack.slice(stack.indexOf(v)).concat(v).join(" -> "));
        else if (c === 0 && graph.has(v)) dfs(v);
      }
      stack.pop(); color.set(u, 2);
    };
    for (const p of SRC) if ((color.get(p) ?? 0) === 0) dfs(p);
    expect(cycles).toEqual([]);
  });

  it("システム ID を生の文字列で書かない(constants.mjs の SYSTEM_ID を通す)", () => {
    const offenders = [];
    for (const p of SRC) {
      if (p === "scripts/constants.mjs") continue;
      const code = codeOf(text.get(p));
      if (/"tokyo-nova-axleration"/.test(code)
        || /"system\.tokyo-nova-axleration"/.test(code)
        || /flags\.tokyo-nova-axleration/.test(code)) offenders.push(p);
    }
    expect(offenders).toEqual([]);
  });

  // チャットカードの描画は表(CHAT_CARD_RENDERERS)＋1 回の登録で行い、順序を表で表す。
  // 登録を分けると、メッセージ 1 枚ごとに登録の数だけコールバックが走り、登録順への依存が
  // コメントでしか表せず並べ替えるだけで壊れるため、再分裂を禁じる。
  // DialogV2 はコールバックの戻り値が nullish だとボタンの action 文字列で解決するため、
  // `callback: () => null` はキャンセルを文字列 "cancel" として届けてしまう(truthy)。
  // false を返させる。
  it("キャンセルボタンのコールバックが null を返さない", () => {
    // 空白の数を固定しないこと。`action:   "cancel"` のように桁揃えで空白が複数入る書き方が
    // あり、1 個決め打ちの正規表現では判定フローの Joker 宣言を取りこぼす
    const re = /action:\s*"cancel"[^}]*callback:\s*\(\)\s*=>\s*null/;
    expect(SRC.filter(p => re.test(text.get(p)))).toEqual([]);
  });

  it("renderChatMessageHTML の登録は 1 回だけ(表で順序を表す)", () => {
    const n = countIn(SRC, /Hooks\.on\("renderChatMessageHTML"/g);
    expect(n).toBe(1);
    expect(text.get("scripts/tnx.mjs")).toContain("const CHAT_CARD_RENDERERS = [");
  });

  it("システム ID をファイルごとに再宣言しない", () => {
    const offenders = SRC.filter(p => p !== "scripts/constants.mjs"
      && /const \w+ = "tokyo-nova-axleration";/.test(text.get(p)));
    expect(offenders).toEqual([]);
  });
});

// css/ は役割で複数のファイルに分けているが、CSS は**後ろのファイルほど後勝ち**するので、
// system.json の styles の並びがそのまま見た目を決める。登録漏れ・並びの崩れは実機で
// しか気づけない(テストも lint も CSS の読み込み順を見ない)ため、ここで固定する。
describe("スタイルシートの登録", () => {
  const styles = JSON.parse(readFileSync(join(root, "system.json"), "utf8")).styles;
  const files = readdirSync(join(root, "css")).filter(n => n.endsWith(".css")).sort();

  it("css/ の全ファイルが system.json に登録されている(登録漏れ=無反映)", () => {
    expect([...styles].sort()).toEqual(files.map(n => `css/${n}`));
  });

  it("styles の並びが連番の昇順(カスケードの後勝ちを名前で表す)", () => {
    expect(styles).toEqual([...styles].sort());
    expect(styles.every(p => /^css\/\d\d-[a-z-]+\.css$/.test(p))).toBe(true);
  });
});

describe("規約: RL に代行を頼む種類は、ready で受け口を登録する", () => {
  // 登録を忘れると、プレイヤーが頼んでも RL が応答せず、時間切れまで待って失敗する
  it("requestAuthority と writeOrRequest に書いた種類が、すべて登録されている", () => {
    const kinds = new Set(SRC.flatMap(p => [...text.get(p).matchAll(/(?:requestAuthority\(|writeOrRequest\(\w+, )"(\w+)"/g)].map(m => m[1])));
    const registered = /const handlers = \{([\s\S]*?)\};/.exec(text.get("scripts/core/register-ready.mjs"))[1];
    expect(kinds.size).toBeGreaterThan(5);
    expect([...kinds].filter(kind => !new RegExp(`\\b${kind}:`).test(registered))).toEqual([]);
  });
});
