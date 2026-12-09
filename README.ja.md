# qwenese-engine

文章に別の言語の語が混ざる Qwenese の文体を再現する非公式 JavaScript エンジンです。[Web デモ](https://qwenese.localllm.cloud/)で試せます。

```mermaid
flowchart LR
  A[入力文] --> B[単語に分割]
  B --> C[符号ビットの距離と行ノルムで候補を評価]
  C --> D[強さと seed に従って抽選]
  D --> E[変換結果]
```

配布アーカイブには、Qwen の語彙、入力埋め込みと LM Head の符号ビット、量子化した LM Head の行ノルムだけを収録しています。候補はその場で計算します。対訳表・辞書・コーパスの参照や追加学習、モデル推論は行いません。

## インストールとデータ取得

`npm install qwenese-engine` でインストールできます。ソースからインストールする場合は `npm install /path/to/qwenese-engine` を実行します。

[Release data-v1](https://github.com/GrEarl/qwenese-engine/releases/tag/data-v1) から `qwenese-engine-data-v1.tar.gz` と `.sha256` をダウンロードします。約 56 MiB のアーカイブを検証して展開します。

```sh
sha256sum -c qwenese-engine-data-v1.tar.gz.sha256 &&
mkdir -p data &&
tar -xzf qwenese-engine-data-v1.tar.gz -C data
```

Node.js 22.24.0 と 26.13.1（いずれも full ICU 78.3）、Chrome 158.0.8127.88 で動作を確認しました。

## Node.js

次のコードを `.mjs` ファイルに保存し、同じディレクトリに `data/` を置きます。

```js
import {readFile} from "node:fs/promises";
import {load} from "qwenese-engine";

const data = new URL("./data/", import.meta.url);
const editor = await load({
  async read(file) {
    const bytes = await readFile(new URL(file, data));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
});
console.log(editor.translate("東京の空気と今日の天気。", {strength: 120, seed: 42}));
```

## ブラウザ

`node_modules/qwenese-engine/src/engine.js`（ソースから使う場合は `src/engine.js`）を `engine.js` としてページと同じディレクトリにコピーし、ページと `data/` を HTTPS または localhost で配信します。エンジンへ圧縮済みのバイト列を渡すため、`.gz` はそのまま配信します。別オリジンで配信する場合は CORS を設定します。

```html
<!doctype html>
<meta charset="utf-8">
<script type="module">
  import {load} from "./engine.js";

  const data = new URL("./data/", import.meta.url);
  const editor = await load({
    async read(file) {
      const response = await fetch(new URL(file, data));
      if (!response.ok) throw new Error("Could not read " + file);
      return response.arrayBuffer();
    }
  });
  console.log(editor.translate("東京の空気と今日の天気。", {strength: 120, seed: 42}));
</script>
```

## API と制約

`load(source, {onProgress})` は `manifest.json` を読み込み、部品のサイズ・SHA-256・形式を検証します。信頼できるリリースのデータを使用してください。`read(file)` は `ArrayBuffer` を返す Promise です。任意の `onProgress(loadedBytes, totalBytes)` は manifest を除いた検証済み部品のバイト数を通知します。

`translate(text, {strength, seed})` は同期処理です。強さは 0〜200 で、既定は 80、0 なら原文を返します。seed は 0〜4,294,967,295 の整数です。指定すると呼び出しごとに乱数列を初期化するので、同じエンジン・データ・実行環境で結果を再現できます。省略時は `Math.random` を使います。

候補の得点は文脈によらず、複数トークンにまたがる語は途中だけが置き換わることがあります。単語分割や文字コードの実装によって、実行環境が変わると結果が変わる場合があります。

## テストとライセンス

ソースのディレクトリで `npm test` を実行します。`data/` があるか、`QWENESE_DATA_DIR` に展開先を指定すると、実データでも動作を確認します。

エンジンと別配布のデータは Apache-2.0 です。それぞれに LICENSE と出典を記載した NOTICE が付属します。
