"""Pack data from two official tensors for qwenese-engine. No model execution."""
import argparse
import base64
import gzip
import hashlib
import json
import re
import struct
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import requests

REV = "e45bb9529f2e6c3f4c2c91984926a3e1619f296d"
ROOT = f"https://huggingface.co/Qwen/Qwen4-35B-A3B/resolve/{REV}/"
SHARD = "model-00032-of-00033.safetensors"
ROWS, WIDTH, BASE = 248320, 2048, 248044
KEYS = {"input": "model.language_model.embed_tokens.weight", "output": "lm_head.weight"}
VOCAB_HASH = "0962a705e31bbe4a227efd28017240ad97378a5aeb16ea0fa0b818048dda7315"
LICENSE_HASH = "bbedc3fda3305820b977265f01b8619d87570a6739de3a5582c3464840f1e57a"


def source_file(dest, filename, digest):
    path = dest / filename
    if path.exists():
        data = path.read_bytes()
    else:
        response = requests.get(ROOT + filename, timeout=30)
        response.raise_for_status()
        data = response.content
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(filename)
    return data


def write_part(stage, stem, suffix, data):
    digest = hashlib.sha256(data).hexdigest()
    file = f"{stem}-{digest[:12]}.{suffix}"
    (stage / file).write_bytes(data)
    return {"file": file, "bytes": len(data), "sha256": digest}


def pack_vocab(source, stage):
    packed = bytearray()
    kept = []
    lines = source.splitlines()
    if len(lines) != BASE:
        raise ValueError("Unexpected vocabulary size")
    for rank, line in enumerate(lines):
        encoded, number = line.split(b" ")
        token = base64.b64decode(encoded, validate=True)
        if number != str(rank).encode() or not 0 < len(token) <= 255:
            raise ValueError(f"Invalid token at rank {rank}")
        packed.append(len(token))
        packed.extend(token)
        try:
            token.decode("utf-8")
        except UnicodeDecodeError:
            continue
        if re.fullmatch(rb" {0,2}[A-Za-z\x80-\xff]+", token):
            kept.append(rank)
    vocab = write_part(stage, "vocab", "gz", gzip.compress(bytes(packed), compresslevel=6, mtime=0))
    return vocab, np.array(kept)


def read_range(start, stop):
    with requests.get(ROOT + SHARD, params={"bytes": f"{start}-{stop}"},
                      headers={"Range": f"bytes={start}-{stop - 1}"}, timeout=(15, 90), stream=True) as r:
        if r.status_code != 206 or not r.headers.get("Content-Range", "").startswith(f"bytes {start}-{stop - 1}/"):
            raise ValueError(f"Unexpected range response {r.status_code} for {start}..{stop}")
        data = r.content
        if len(data) != stop - start:
            raise ValueError("Incomplete tensor data")
        return data


def row_norms(data, indices):
    bf16 = np.frombuffer(data, dtype="<u2").reshape(-1, WIDTH)[indices]
    values = (bf16.astype(np.uint32) << 16).view(np.float32)
    return np.sqrt(np.einsum("ij,ij->i", values, values, dtype=np.float64)).astype(np.float32)


def pack_norms(norms, stage):
    lo, hi = float(norms.min()), float(norms.max())
    codes = np.rint((norms.astype(np.float64) - lo) * 255 / (hi - lo)).astype(np.uint8)
    part = write_part(stage, "output-norm", "gz", gzip.compress(codes.tobytes(), compresslevel=6, mtime=0))
    return {**part, "lo": lo, "hi": hi}


def pack_table(name, spec, offset, stage, kept, norms=None):
    assert spec["dtype"] == "BF16" and spec["shape"] == [ROWS, WIDTH]
    start, end = spec["data_offsets"]
    assert end - start == ROWS * WIDTH * 2
    parts = []
    for first in range(0, len(kept), 16384):
        ids = kept[first:first + 16384]
        begin = int(ids[0])
        stop = int(ids[-1]) + 1
        data = read_range(offset + start + begin * WIDTH * 2, offset + start + stop * WIDTH * 2)
        if norms is not None:
            norms[first:first + len(ids)] = row_norms(data, ids - begin)
        signs = np.frombuffer(data, dtype=np.uint8).reshape(-1, WIDTH, 2)[ids - begin, ::2, 1] >> 7
        block = np.packbits(signs, axis=1, bitorder="little").tobytes()
        parts.append(write_part(stage, f"{name}-{first}", "bin", block))
    return parts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Directory for the packed data")
    dest = parser.parse_args().output
    dest.mkdir(parents=True, exist_ok=True)
    prefix = read_range(0, 65536)
    size, = struct.unpack_from("<Q", prefix)
    header = json.loads(prefix[8:8 + size])
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        stage = Path(tmp)
        (stage / "LICENSE").write_bytes(source_file(dest, "LICENSE", LICENSE_HASH))
        (stage / "NOTICE").write_bytes(Path(__file__).with_name("data-NOTICE").read_bytes())
        vocab, kept = pack_vocab(source_file(dest, "tiktoken.model", VOCAB_HASH), stage)
        norms = np.empty(len(kept), dtype=np.float32)
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = {name: pool.submit(pack_table, name, header[key], size + 8, stage, kept,
                                      norms if name == "output" else None) for name, key in KEYS.items()}
            tables = {name: job.result() for name, job in jobs.items()}
        manifest = {"model": "Qwen/Qwen4-35B-A3B", "revision": REV, "sourceShard": SHARD,
                    "tensorKeys": KEYS, "format": "sign bits of even BF16 dimensions, little bit order",
                    "rows": BASE, "tableRows": len(kept), "bitsPerTable": 1024, "sourceVocabSha256": VOCAB_HASH,
                    "vocabFormat": "gzip of uint8 length + token bytes in rank order", "vocab": vocab, "tables": tables,
                    "norms": pack_norms(norms, stage)}
        for part in stage.iterdir():
            part.replace(dest / part.name)
        manifest_file = stage / "manifest.json"
        manifest_file.write_text(json.dumps(manifest, indent=2) + "\n")
        manifest_file.replace(dest / "manifest.json")


if __name__ == "__main__":
    main()
