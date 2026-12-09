# qwenese-engine

An unofficial JavaScript engine that rewrites text in the language-mixing style of Qwenese. [Try the web demo](https://qwenese.localllm.cloud/).

```mermaid
flowchart LR
  A[Input text] --> B[Word segmentation]
  B --> C[Rank candidates by sign-bit distance and row norms]
  C --> D[Sample using strength and seed]
  D --> E[Rewritten text]
```

The data archive contains the Qwen vocabulary, sign bits from the input embeddings and LM Head, and quantized LM Head row norms. The engine ranks candidates on demand without translation tables, dictionaries, a corpus, extra training, or model inference.

## Install and get the data

Install with `npm install qwenese-engine`. To install from a source checkout, run `npm install /path/to/qwenese-engine`.

Download `qwenese-engine-data-v1.tar.gz` and its `.sha256` file from [Release data-v1](https://github.com/GrEarl/qwenese-engine/releases/tag/data-v1). In the download directory, verify and extract the approximately 56 MiB archive:

```sh
sha256sum -c qwenese-engine-data-v1.tar.gz.sha256 &&
mkdir -p data &&
tar -xzf qwenese-engine-data-v1.tar.gz -C data
```

Verified with Node.js 22.24.0 and 26.13.1 (both with full ICU 78.3), and Chrome 158.0.8127.88.

## Node.js

Save this as an `.mjs` file alongside `data/`.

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

## Browser

Copy `node_modules/qwenese-engine/src/engine.js` (or `src/engine.js` from a source checkout) as `engine.js` alongside the page and serve the page and `data/` over HTTPS or localhost. Serve the `.gz` parts as raw files so the engine receives the compressed bytes. When data is on another origin, allow cross-origin reads with CORS.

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

## API and limits

`load(source, {onProgress})` reads `manifest.json` and checks each part's size, SHA-256, and format against it. Use the data from a trusted release. `read(file)` returns a promise for an `ArrayBuffer`. The optional `onProgress(loadedBytes, totalBytes)` reports validated part bytes, excluding the manifest.

`translate(text, {strength, seed})` is synchronous. Strength is 0–200, defaults to 80, and returns the input at 0. A seed is an integer from 0 to 4,294,967,295. Each call with a seed resets the random stream for repeatable results with the same engine, data, and runtime. Omitting the seed uses `Math.random`.

The engine scores tokens without sentence context. A word made up of several tokens can be replaced only in part. Results can vary across runtimes because word boundaries and character decoding can differ.

## Tests and license

Run `npm test` from the source checkout. The real-data smoke test runs when `data/` exists or `QWENESE_DATA_DIR` points to the extracted files.

The engine and the separately distributed data are licensed under Apache-2.0. Each distribution includes its own LICENSE and NOTICE with attribution.
