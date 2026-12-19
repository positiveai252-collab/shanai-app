# positive stretch 社内アプリ

店舗スタッフ向けの社内アプリ（お知らせ・予定・研修動画）。Cloudflare Workers で動きます。

- 画面：`public/index.html`（編集は `index.src.html`。`__LOGO__` にロゴの data URI を入れて `public/index.html` を作る）
- サーバー：`src/worker.js`（データは Workers KV `DATA` に JSON で保存。キー news / events / training / stores / log）
- 設定：`wrangler.jsonc`（KV は初回 deploy で自動作成）

## Cloudflare への置き方
Workers & Pages → 作成 → 「リポジトリをインポート」→ このリポジトリ → デプロイコマンド `npx wrangler deploy` → デプロイ。
URL は `https://shanai-app.<アカウント>.workers.dev`。

- main に push すると Cloudflare が自動で公開します（GitHub の Cloudflare アプリに shanai-app の許可が必要）。
