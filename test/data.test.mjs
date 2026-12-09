import assert from "node:assert/strict";
import {access, readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {load} from "qwenese-engine";

const configuredDir = process.env.QWENESE_DATA_DIR;
const directory = configuredDir ?? fileURLToPath(new URL("../data/", import.meta.url));

test("data-v1 loads and produces a repeatable translation", async context => {
  if (!configuredDir) {
    try {
      await access(directory);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      context.skip("Extract data-v1 into data/ or set QWENESE_DATA_DIR");
      return;
    }
  }

  const {translate} = await load({
    async read(file) {
      const bytes = await readFile(resolve(directory, file));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
  });

  const text = "東京の空気と今日の天気。";
  const options = {strength: 200, seed: 0};
  const result = translate(text, options);
  assert.notEqual(result, text);
  assert.equal(translate(text, {strength: 0}), text);
  assert.equal(translate(text, options), result);
});
