import assert from "node:assert/strict";
import {makeDistanceTables, makeEditor, readVocab} from "../src/engine.js";

const bits = 1024, rowBytes = bits / 8;
const last = 2 * bits + 1;
const tables = makeDistanceTables(last + 1, bits);

// 各ビットを単独で立てた行を置き、読み飛ばしと二重計上を検出する。
for (let bit = 0; bit < 2 * bits; bit++) {
  const table = bit < bits ? tables.input : tables.output;
  table[(bit + 1) * rowBytes + Math.floor((bit % bits) / 8)] = 1 << (bit % 8);
}
for (const table of [tables.input, tables.output]) table.fill(255, last * rowBytes);
const capacity = tables.batch.byteLength / 4;
for (const source of [0, last]) {
  for (let first = 0; first <= last; first += capacity) {
    const count = Math.min(capacity, last + 1 - first);
    for (let i = 0; i < count; i++) tables.batch.setUint32(i * 4, first + i, true);
    tables.measure(source, count);
    for (let i = 0; i < count; i++) {
      const id = first + i;
      const ones = id === 0 ? 0 : id === last ? 2 * bits : 1;
      assert.equal(tables.batch.getUint32(i * 4, true), source === 0 ? ones : 2 * bits - ones);
    }
  }
}
[1, 2, bits + 1].forEach((id, i) => tables.batch.setUint32(i * 4, id, true));
tables.measure(1, 3);
assert.deepEqual([0, 1, 2].map(i => tables.batch.getUint32(i * 4, true)), [0, 2, 2]);
tables.measure(1, 0);
assert.equal(tables.batch.getUint32(0, true), 0);

// 得点は圧縮行のノルム比を使い、返す ID は元の語彙のもの。
const tokens = ["!", "a", "?", "c", "b", "明"];
const packed = Uint8Array.from(tokens.flatMap(s => {
  const bytes = new TextEncoder().encode(s);
  return [bytes.length, ...bytes];
}));
const vocab = readVocab(packed, tokens.length, 4);
const compact = makeDistanceTables(4, bits);
for (const row of [0, 2, 3]) {
  for (const table of [compact.input, compact.output]) table.fill(255, row * rowBytes, (row + 1) * rowBytes);
}
const options = makeEditor(vocab, compact, [1, 1, 2, 1]).candidates("明");
assert.deepEqual(options.map(({id, score}) => [id, score]), [[4, 2], [1, 1], [3, -1]]);

// 512 ビットだけ異なる行の S は 1/2。符号一致度を sin で補正してからノルム比を掛ける。
compact.input.fill(0, 2 * rowBytes, 2 * rowBytes + rowBytes / 2);
const intermediate = makeEditor(vocab, compact, [1, 1, 2, 1]).candidates("明").find(o => o.id === 4);
assert.ok(Math.abs(intermediate.score - Math.SQRT2) < Number.EPSILON * 2);

function sampleEditor(tokens, norms = new Array(tokens.length).fill(1)) {
  const packed = Uint8Array.from(tokens.flatMap(s => {
    const bytes = new TextEncoder().encode(s);
    return [bytes.length, ...bytes];
  }));
  return makeEditor(readVocab(packed, tokens.length, tokens.length),
    makeDistanceTables(tokens.length, bits), norms);
}

const pair = sampleEditor(["aa", "bb"]);
const observed = pair.candidates("aa");
assert.equal(observed[0].target, "bb");
observed.pop();
assert.equal(pair.candidates("aa").length, 1);
// 同じ文字種の後続 ID も候補。直前の対象語で当たると、次の同じ乱数でも結果が変わる。
assert.equal(pair.convert("aa! bb", 50, () => 0.2), "aa! bb");
const rolls = [0.99, 0.2];
assert.equal(pair.convert("aa! bb", 50, () => rolls.shift()), "bb! aa");
assert.equal(pair.convert("aa", 0, () => assert.fail()), "aa");
// 改行や保護区間の後では、二語目に継続の倍率を掛けない。
for (const gap of ["\n", "\r\n", "\n \n", " `code` ", " file_name "]) {
  const sequence = [0.99, 0.2];
  assert.equal(pair.convert("aa" + gap + "aa", 50, () => sequence.shift()), "bb" + gap + "aa");
}

// 強さで据え置きとの境界が動いても、2 候補の重みの比は exp(11 × 得点差) のまま。
const unequal = sampleEditor(["aa", "bb", "cc"], [1, 1, 0.8]);
for (const strength of [20, 80, 200]) {
  const weight = Math.exp(-1.6) * 10 ** (strength / 50);
  const total = 1 + weight * (1 + Math.exp(11 * (0.8 - 1)));
  const stay = 1 / total, first = (1 + weight) / total;
  assert.equal(unequal.convert("aa", strength, () => stay - 1e-10), "aa");
  assert.equal(unequal.convert("aa", strength, () => stay + 1e-10), "bb");
  assert.equal(unequal.convert("aa", strength, () => first - 1e-10), "bb");
  assert.equal(unequal.convert("aa", strength, () => first + 1e-10), "cc");

  const afterHit = 1 / (1 + weight * 4.37);
  for (const [roll, output] of [[afterHit - 1e-10, "bb bb"], [afterHit + 1e-10, "bb aa"]]) {
    const sequence = [0.99, roll];
    assert.equal(pair.convert("aa bb", strength, () => sequence.shift()), output);
  }
}

const mixed = sampleEditor(["東京", "かな", "京か", "京a", "あ", "аа", "月", " 良"]);
assert.deepEqual(mixed.candidates("東京", "東京とかな").map(o => o.id), [3, 5]);
assert.deepEqual(mixed.candidates("東京", "аа").map(o => o.id), [1, 2, 3, 4, 6, 7]);
const profiled = sampleEditor(["aa", "бб", "cc"]);
const quoted = "aa `бб`";
assert.deepEqual(profiled.candidates("aa", "aa бб").map(o => o.target), ["cc"]);
assert.deepEqual(profiled.candidates("aa", quoted), profiled.candidates("aa"));
assert.equal(profiled.convert(quoted, 50, () => 0.4), "бб `бб`");
const prolonged = sampleEditor(["東京", "かなー", "a"]);
assert.deepEqual(prolonged.candidates("東京", "東京のかな").map(o => o.id), [2]);
const many = sampleEditor(Array.from({length: 24}, (_, i) => String.fromCharCode(65 + i).repeat(2)));
assert.deepEqual(many.candidates("AA").map(o => o.id), Array.from({length: 20}, (_, i) => i + 1));

const repeats = sampleEditor(["aa", "bb", "cc"]);
const repeatRolls = [0.25, 0, 0.99];
assert.equal(repeats.convert("aa aa aa", 200, () => repeatRolls.shift()), "bb aa bb");

// ラテンは空白付きが過半数。空白なしを土台にでき、混在語は最初に当たる区分に従う。
const majority = sampleEditor(["aa", " aa", " bb", " cc", "fragment", "漢a", "仮"]);
assert.deepEqual(majority.candidates("仮").map(o => o.id), [0, 1, 2, 3, 5]);
assert.deepEqual(majority.candidates("fragment").map(o => o.id), [0, 1, 2, 3, 5, 6]);
assert.equal(majority.convert("!仮", 100, () => 0.1), "!aa");
assert.equal(majority.convert("!仮", 100, () => 0.3), "! aa");
// UTF-8 が異なる同形語、または空白付きで語形の長さを超える ID は対にならない。
const longWord = "a".repeat(32);
const exact = sampleEditor(["é", " e\u0301", longWord, " " + longWord, " aa", " bb", "仮"]);
assert.deepEqual(exact.candidates("仮").map(o => o.id), [1, 4, 5]);
const tied = sampleEditor(["aa", " bb", "仮"]);
assert.deepEqual(tied.candidates("仮").map(o => o.id), [0, 1]);

const splitHan = sampleEditor(["東", "京", "𠀀", "𠀁"]);
// 単語の一部は同点最小 ID の一字のみ。独立した一字の語では二番手にも当たり得る。
assert.equal(splitHan.convert("東", 200, () => 0.99), "𠀁");
assert.equal(splitHan.convert("東京", 20, () => 0.65), "東京");
assert.equal(splitHan.convert("東京", 200, () => 0.99), "𠀀𠀀");

const spaced = sampleEditor(["東京", " Rome", "今日", " 今日"]);
const spacedRolls = [0.99, 0];
assert.equal(spaced.convert("東京今日", 200, () => spacedRolls.shift()), "Rome 今日");
const joined = sampleEditor(["東京", "Rome"]);
assert.equal(joined.convert("x東京", 200, () => 0.99), "x Rome");
const air = sampleEditor(["空気", "air", "English"]);
const rightRolls = [0.4, 0], leftRolls = [0, 0.4], separatedRolls = [0.4, 0];
assert.equal(air.convert("空気English", 200, () => rightRolls.shift()), "air English");
assert.equal(air.convert("English空気", 200, () => leftRolls.shift()), "English air");
assert.equal(air.convert("空気 English", 200, () => separatedRolls.shift()), "air English");
const originalContact = sampleEditor(["éété", " air"]);
assert.equal(originalContact.convert("12abcéété", 200, () => 0.99), "12abcair");
assert.equal(originalContact.convert("éétéabc12", 200, () => 0.99), "airabc12");
