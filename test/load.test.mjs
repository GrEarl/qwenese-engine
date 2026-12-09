import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {gzipSync} from "node:zlib";
import {load} from "qwenese-engine";

function fixture() {
  const files = new Map();
  function add(stem, suffix, data) {
    const sha256 = createHash("sha256").update(data).digest("hex");
    const file = stem + "-" + sha256.slice(0, 12) + "." + suffix;
    files.set(file, Uint8Array.from(data).buffer);
    return {file, bytes: data.byteLength, sha256};
  }
  const meta = {
    format: "sign bits of even BF16 dimensions, little bit order",
    vocabFormat: "gzip of uint8 length + token bytes in rank order",
    rows: 3, tableRows: 3, bitsPerTable: 1024,
    vocab: add("vocab", "gz", gzipSync(Uint8Array.of(2, 97, 97, 2, 98, 98, 2, 99, 99))),
    norms: {...add("output-norm", "gz", gzipSync(new Uint8Array(3))), lo: 1, hi: 1},
    tables: {
      input: [add("input-0", "bin", new Uint8Array(3 * 128))],
      output: [add("output-0", "bin", new Uint8Array(3 * 128))]
    }
  };
  const source = {
    async read(file) {
      if (file === "manifest.json") return new TextEncoder().encode(JSON.stringify(meta)).buffer;
      assert.ok(files.has(file), file);
      return files.get(file);
    }
  };
  return {source, files, meta, add};
}

test("translate resets the seeded stream and preserves unseeded draws", async () => {
  const {source, files} = fixture();
  const progress = [];
  const {translate} = await load(source, {onProgress: (...bytes) => progress.push(bytes)});
  const total = [...files.values()].reduce((sum, data) => sum + data.byteLength, 0);
  assert.equal(progress.length, files.size);
  assert.deepEqual(progress.at(-1), [total, total]);
  assert.ok(progress.every(([loaded, size], i) => size === total && loaded > (progress[i - 1]?.[0] ?? 0)));

  assert.equal(translate("aa", {seed: 0}), "bb");
  assert.equal(translate("aa", {seed: 1}), "cc");
  assert.equal(translate("aa", {seed: 0, strength: 80}), "bb");
  assert.equal(translate("aa", {seed: 0xffffffff}).length, 2);
  assert.equal(translate("aa", {strength: 0, seed: 0}), "aa");
  assert.equal(translate(" \t\n"), " \t\n");
  for (const seed of [-1, 1.5, 0x100000000, NaN, "0", null]) {
    assert.throws(() => translate("aa", {seed}), RangeError);
  }
  assert.throws(() => translate("aa", {strength: 201}), RangeError);
  assert.throws(() => translate(null), TypeError);

  const original = Math.random;
  try {
    const rolls = [0, 0.99];
    Math.random = () => rolls.shift();
    assert.equal(translate("aa aa", {strength: 200}), "aa cc");
    assert.equal(rolls.length, 0);
  } finally {
    Math.random = original;
  }
});

test("load rejects invalid manifests, corrupt parts and malformed packed data", async () => {
  const {source, files, meta, add} = fixture();
  const part = meta.tables.input[0];
  const data = files.get(part.file);
  const oldFile = part.file;

  part.file = "../" + oldFile;
  await assert.rejects(load(source), /manifest\.json part/);
  part.file = oldFile;
  part.bytes--;
  await assert.rejects(load(source), /table part size/);
  part.bytes++;

  files.set(oldFile, data.slice(0, -1));
  await assert.rejects(load(source), /input-0-.*Unexpected byte count/);
  files.set(oldFile, data);
  new Uint8Array(data)[0] = 1;
  await assert.rejects(load(source), /input-0-.*SHA-256 mismatch/);
  new Uint8Array(data)[0] = 0;

  const norms = meta.norms;
  meta.norms = {...norms, ...add("output-norm", "gz", Uint8Array.of(1))};
  await assert.rejects(load(source), /Failed to load output-norm-/);
  meta.norms = {...norms, ...add("output-norm", "gz", gzipSync(new Uint8Array(4)))};
  await assert.rejects(load(source), /Decompressed data exceeds its row count/);
  meta.norms = norms;
  meta.vocab = add("vocab", "gz", gzipSync(new Uint8Array(3)));
  await assert.rejects(load(source), /Failed to load vocab-/);
});
