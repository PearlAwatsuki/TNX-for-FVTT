// Vitest 設定ファイル
// 詳細: https://vitest.dev/config/

export default {
  test: {
    // tests/ 配下の *.test.mjs ファイルをテストとして扱う
    include: ["tests/**/*.test.mjs"],
    // Node.js 環境でテストを実行。Foundry の global は tests/setup.mjs が用意する
    environment: "node",
    // 各テストファイルの前に Foundry グローバルのモックを敷く。各テストで
    // `import "../setup.mjs"` を書かなくてよい(書いてあっても害はない)
    setupFiles: ["./tests/setup.mjs"],
    // テスト出力を見やすく
    reporters: ["verbose"],
  },
};
