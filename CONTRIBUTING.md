# Contributing to tokyo-nova-axleration

このプロジェクトへの関心をありがとうございます。

本プロジェクトは個人主導の開発です。Pull Request やバグ報告は歓迎しますが、マージ判断は慎重に行います。

## 開発の進め方

今後の予定は [llm-wiki/02_System/Roadmap.md](./llm-wiki/02_System/Roadmap.md) を参照してください。

予定にない機能追加の PR は、設計の整合性の観点からマージできない場合があります。大きな変更を提案する前に、まず Issue で相談してください。

## バグ報告

バグを発見した場合は、GitHub Issues に以下の情報を添えて報告してください。

- Foundry VTT のバージョン
- 本システムのバージョン
- 再現手順
- 期待される動作と実際の動作
- 関連すると思われるコンソールエラー(あれば)

既知の不具合は [llm-wiki/01_Wiki/Issues/Active_Issues.md](./llm-wiki/01_Wiki/Issues/Active_Issues.md) にまとめられているので、報告前にご確認ください。

## Pull Request の方針

### 受け付ける PR

- 既知の不具合(`llm-wiki/01_Wiki/Issues/Active_Issues.md` 記載)の修正
- ドキュメントの誤字・脱字修正、表現改善
- 翻訳の追加・改善(`lang/` 配下)

### 慎重に検討する PR

- 既存機能の挙動を変更するもの
- データモデル(`scripts/data/` の DataModel)に手を加えるもの
- 新規機能の追加

これらは、まず Issue で設計意図を相談してから着手することを強くおすすめします。一方的に大きな変更を含む PR を送られても、マージできない可能性があります。

### 受け付けられない PR

- **ゲームルールのテキストやデータの追加**(後述の著作権上の理由)
- システム全体のリファクタリング・書き換え
- 動作確認なしの大規模変更

## 著作権に関する重要な注意

本プロジェクトは「トーキョーN◎VA THE AXLERATION」の二次創作物です。元ゲームの著作権者(「鈴吹太郎」「有限会社ファー・イースト・アミューズメント・リサーチ」および「株式会社KADOKAWA」)の権利を尊重するため、本リポジトリには以下を含めない方針を取っています。

- ルールブックからの転載・引用(数値表・特技説明・神業効果文・シナリオ等を含む)
- スタイル名・特技名等の網羅的なリスト(構造的な enum として最小限必要なものを除く)
- 公式書籍掲載のイラスト・画像
- 公式書籍掲載のフレーバーテキスト

Pull Request にこれらを含めないでください。意図せず含まれていた場合、レビュー時に削除を依頼します。

判断に迷う場合は、PR を出す前に Issue で相談してください。

## コーディング規約

- ファイル名: kebab-case (`tnx-cast-sheet.mjs`)
- クラス名: PascalCase (`TokyoNovaCastSheet`)
- パッケージID・フラグスコープは `system.json` を踏襲

詳しくは [llm-wiki/02_System/Development_Rules.md](./llm-wiki/02_System/Development_Rules.md) を参照してください。

## コミットメッセージ規約

本プロジェクトは [Conventional Commits](https://www.conventionalcommits.org/ja/v1.0.0/) に従います。

形式:

```
<type>: <description>
```

主なタイプ:
- `feat`: 新機能の追加
- `fix`: バグ修正
- `docs`: ドキュメントのみの変更
- `chore`: ビルド・設定・依存関係など
- `refactor`: 動作を変えないコード変更
- `test`: テストの追加・修正
- `style`: コードスタイルの変更

description は日本語で簡潔に記述してください。

## テストとリント

開発時には以下のコマンドが利用できます:

- `npm install` — 初回および package.json 更新時に依存パッケージをインストール
- `npm test` — テストを1回実行
- `npm run test:watch` — テストをウォッチモードで起動(開発中の継続実行に便利)
- `npm run lint` — コードのリントチェック
- `npm run lint:fix` — 自動修正可能なリント問題を修正

新規機能の実装には可能な範囲でテストを併設してください。テストファイルは `tests/` 配下に `*.test.mjs` の命名で配置します。

## ライセンス

Pull Request をマージすることで、あなたの貢献は本リポジトリの [MIT License](./LICENSE) の下で配布されることに同意したものとみなします。
