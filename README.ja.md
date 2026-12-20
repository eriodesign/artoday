<h1 align="center"><img src="docs/showcase/mark.svg" alt="" width="36" height="36"> Artoday</h1>

<p align="center">
  <strong>1 枚のリファレンス写真やクリップから、商品画像とショート動画を生成。</strong><br>
  すぐ使えるアプリ、無限キャンバス、ショット単位のエディターを備えたオープンソースの AI スタジオ。
</p>

<p align="center">
  <a href="https://github.com/eriodesign/artoday/actions/workflows/ci.yml"><img src="https://github.com/eriodesign/artoday/actions/workflows/ci.yml/badge.svg?branch=main" alt="main ブランチの CI"></a>
  <a href="https://github.com/eriodesign/artoday/releases/latest"><img src="https://img.shields.io/github/v/release/eriodesign/artoday?color=556b12" alt="最新リリース"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-202712" alt="AGPL-3.0-or-later"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <strong>日本語</strong> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a></p>

<p align="center">
  <a href="#クイックスタート"><strong>クイックスタート</strong></a> · <a href="INSTALL.md#ai-installation">AI でインストール</a> · <a href="#スタジオの中を見る">キャンバス</a> · <a href="https://artoday.app">オンライン版</a>
</p>

<a href="docs/showcase/lune.mp4"><img src="docs/showcase/lune.gif" alt="左は暖色光のオリジナル香水動画、右はクールなブルーのスタジオに背景を差し替えた 5 秒の AI 編集動画。両方で水滴が水面に落ちます。" width="100%"></a>

**リファレンス動画 · LUNE 07** &nbsp; 左がオリジナル、右が AI 編集後です。水面の波紋と、ボトル底面の反射にご注目ください。

[オリジナル · 5 秒](docs/showcase/lune-source.mp4) &nbsp; / &nbsp; [音声付き比較 · MP4](docs/showcase/lune.mp4) &nbsp; / &nbsp; [ショット延長 · 10 秒](docs/showcase/lune-extended.mp4)

<details>
<summary>2 つの動画プロンプトを試す</summary>

どちらのタスクも上記のオリジナルクリップを使用します。対応する動画入力をサポートするモデルを選択してください。

**シーンを編集する**

> 香水ボトルとカメラの動きを維持したまま、背景をクールなブルーのスタジオに変更する。

**ショットを延長する**

> 同じショットをシームレスに続ける。カメラがゆっくりと引き、水面の波紋が静まっていく。

これらは保存済みの生成例です。結果はモデルによって異なります。公開前にラベルの文字、動き、カットを確認してください。

</details>

| スケッチからレンダリング | 商品の色変更 | バーチャル試着 |
| :---: | :---: | :---: |
| [![線画とレンダリングされたオレンジ色のテーブルランプ](frontend/public/market/sketch_render-example.webp)](frontend/public/market/sketch_render-example.webp) | [![同じハンドバッグの青色とオレンジ色バージョン](frontend/public/market/product_recolor-cover.webp)](frontend/public/market/product_recolor-cover.webp) | [![赤いジャケットとそれを着用したモデル](frontend/public/market/outfit_series-cover.webp)](frontend/public/market/outfit_series-cover.webp) |

**リファレンス画像** · 各ペアはアプリセンターの組み込みサンプルです。手元の写真をアップロードし、「アングルと金属の留め具はそのままにして、青いレザーだけをオレンジ色に変更する」のように変更点を指定してみてください。

## クイックスタート

**モデルキーなしですぐ試せます。** デモモードではプレースホルダー画像、サンプルクリップ、模擬レスポンスを使ってワークフローを体験できます。上記のサンプルは実際のモデルで生成したものです。

### コーディングアシスタントにインストールを任せる

お手元のパソコンでコマンドを実行できるアシスタントに、以下をそのままコピーして渡してください。

> https://github.com/eriodesign/artoday から Artoday を取得し、INSTALL.md の AI installation 手順に従ってローカルにインストールしてください。既存データは保持し、認証情報は出力しないでください。デモモードで /api/health と /login を確認し、ローカル URL、パスワードファイルのパス、停止コマンドを教えてください。有料モデルは使用しないでください。

### ローカルインストーラー

Python 3.9+ を備えた macOS または Linux で動作します。インストーラーは利用可能なネイティブツールを優先し、不足している場合は起動中の Docker エンジンと Compose v2 を使用します。初回ビルドにはインターネット接続が必要です。

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
./install.sh auto
```

1. ターミナルに表示されたログイン URL を開きます。インストーラーは空きポートを自動で見つけ、準備完了した項目と未設定の項目（モデルキーや任意機能など）のチェックリストを表示します。
2. お手元のマシン上の `.artoday/.env` で `ADMIN_EMAIL` と `ADMIN_PASSWORD` を確認してください。このファイルは他者と共有しないでください。
3. **アプリセンター**を開くか、新しいキャンバスを作成します。実際のモデルを使う場合は、`.artoday/.env` で [SuanXi](https://suanxi.app) または[ご自身のキー](docs/providers.md)を設定して再起動します（`./install.sh stop && ./install.sh`）。実際の呼び出しには料金が発生する場合があります。

URL や未設定項目の確認には `./install.sh status`、前提環境の診断には `./install.sh doctor`、停止には `./install.sh stop`、再開には `./install.sh` を使います。詳しくは[インストール・バックアップ・アップデート手順](INSTALL.md)をご覧ください。

<details>
<summary>Docker を使わずネイティブで実行する</summary>

Go 1.24+、Node.js 22.13+ と npm、MySQL 8 サーバーおよびクライアント、Redis 6+（または Valkey）、FFmpeg、ffprobe をインストールしてください。`./install.sh doctor` を実行した後、新規ネイティブインストールとして `./install.sh` を実行します。インストーラーがマシン上に独立したデータベースサービスを起動します。

</details>

### Docker Compose を直接使う

Docker のみの環境で新規インストールする場合は Compose v2 を使います。この方式は独自のデータボリュームを持ち、ホスト側に Python は不要です。既存のインスタンスでは必ず同じ管理方式を使い続けてください。

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
docker compose up -d --build --wait
docker compose logs backend
```

ログの `first account` 行に表示される初期パスワードを安全に控えてください。[localhost:5173/login](http://localhost:5173/login) を開き、`admin@localhost` でサインインします。初期アカウントは空のデータベースでの初回起動時のみ作成されます。

<details>
<summary>ポート・モデルキー・データの保護</summary>

- 5173 番ポートが使用中の場合は、ルートの `.env` に `WEB_PORT=5174` を設定して再起動してください。サービスの状態確認には `docker compose ps` を使います。
- 実際のモデルを有効にする前に初期パスワードを控えてください。`.env` がまだない場合のみ `.env.example` を `.env` にコピーし、[プロバイダー設定](docs/providers.md)に従って設定したうえで `docker compose up -d --wait` を実行します。シェルにエクスポート済みの環境変数もご確認ください。
- 停止には `docker compose stop`、再開には `docker compose start` を使います。Compose プロジェクト名と `APP_KEY` は変更せず保持し、アップデート前にはデータベース・ストレージ・キーをバックアップしてください。`docker compose down -v` はボリュームを削除します。

</details>

## スタジオの中を見る

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/canvas-dark.png">
  <img src="docs/showcase/canvas-light.png" alt="1 つの商品ブリーフ、画像生成ノード、そして保存された 2 枚の香水写真を並べた Artoday のキャンバス。" width="100%">
</picture>

**1 つのブリーフ、2 つの仕上がり。** このローカルキャンバスでは、同じプロンプトから生成された 2 つの結果を並べて比較しています。左の柔らかいフロストガラスと、右のくっきりした影を見比べてみてください。[1 枚目の写真を原寸大で開く](docs/showcase/lune-07.webp)。

<details>
<summary>商品撮影プロンプトをコピーする</summary>

> Square premium commercial photograph. On pale cream travertine stands one frosted olive-green glass perfume bottle with a brushed brass cap. Centered white label, exact black typography on two lines: LUNE then 07. Exactly two fresh green pears sit to its right. Long diagonal late-afternoon sunlight, translucent glass caustics, crisp contact shadows, realistic imperfections. No other type, no watermark.

リファレンス編集を試すには、[保存済みの静止画](docs/showcase/lune-07.webp)を画像ノードに添付し、「2 つの洋ナシを 2 つのレモンに置き換えてください。ボトル、ラベル、カメラアングル、影はそのままにしてください。」と入力してみてください。

</details>

- **アプリから始める。** 商品画像をアップロードし、背景差し替え、バーチャル試着、商品一覧用画像の一括生成などのタスクを選びます。タブを閉じてもサーバー側で実行は継続されます。
- **キャンバスで演出する。** チャットで `@` を使ってアセットを参照し、エージェントが作ったノードを確認できます。気に入った結果から分岐して変更部分だけを再実行し、ワークフロー全体を再利用可能なアプリとして保存できます。
- **動画をレビューする。** 元映像と生成結果を並べて比較し、任意のショットへジャンプしてタイムライン上でカットを微調整できます。
- **チームで協働する。** キャンバスを共有してバージョンを振り返り、PNG、PSD、PPTX、DOCX 形式で書き出せます。[API](docs/api.md) や [MCP](mcp/README.md) を通じて外部ツールとも連携できます。

<details>
<summary>アプリセンターを見る</summary>

![動画および画像ワークフローが並ぶローカル環境のアプリセンター](docs/showcase/apps.png)

</details>

## 開発

上記の前提ツールを備えたネイティブ環境のチェックアウトを使用します。開発モードへ切り替える前に、実行中のジョブの完了を待ってからプレビューを停止してください。

```bash
./install.sh dev
```

フロントエンドの変更は Vite によりホットリロードされます。Go のコードを変更した場合は、`./install.sh stop` の後に `./install.sh dev` を実行して再起動してください。詳しくは[コントリビュートとテスト](CONTRIBUTING.md)および[変更履歴](CHANGELOG.md)を参照してください。

| コンポーネント | 実装 | リファレンス |
| --- | --- | --- |
| [スタジオ](frontend/) | React、TypeScript、Vite、React Flow | [キャンバス仕様](docs/canvas-schema.md) |
| [API・ワークフローエンジン](backend/) | Go、MySQL、Redis、FFmpeg | [モデルゲートウェイ](docs/gateway-protocol.md) |
| [キャンバスコネクター](mcp/) | Node.js | [MCP ガイド](mcp/README.md) |

脆弱性の報告は[非公開チャネル](SECURITY.md)からお知らせください。Artoday は [AGPL-3.0-or-later](LICENSE) ライセンスの下で公開されています。[サードパーティ表記](NOTICE)もあわせてご覧ください。
