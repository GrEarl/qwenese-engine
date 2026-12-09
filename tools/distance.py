"""距離を求める WebAssembly を組み立て、engine.js のバイト列を更新する。"""
import base64
from pathlib import Path
import re


def size_prefix(data):
    size = len(data)
    prefix = bytearray()
    while size >= 128:
        prefix.append((size & 127) | 128)
        size >>= 7
    return prefix + bytes([size]) + data


def section(number, data):
    return bytes([number]) + size_prefix(data)


def get(local):
    return bytes([0x20, local])  # local.get


def put(local):
    return bytes([0x21, local])  # local.set


def load64(local, offset):
    return get(local) + bytes([0x29, 3, offset])  # i64.load align=8


def module():
    # scan は [slot, end) に並ぶ行番号を、それぞれの距離で上書きする。
    source_e, table_bytes, slot, end = range(4)
    source_w, target_e, target_w = range(4, 7)
    add = b'\x6a'  # i32.add
    body = bytearray([1, 3, 0x7f])  # i32 のローカル変数 3 個
    body += get(source_e) + get(table_bytes) + add + put(source_w)
    body += b'\x02\x40\x03\x40'  # block, loop
    body += get(slot) + get(end) + b'\x4f\x0d\x01'  # slot >= end なら終了
    body += get(slot) + b'\x28\x02\x00\x41\x07\x74' + put(target_e)  # load(row) << 7
    body += get(target_e) + get(table_bytes) + add + put(target_w)
    body += get(slot) + b'\x42\x00'  # 書き戻す番地と i64 の初期値
    for offset in range(0, 128, 8):
        for source, target in ((source_e, target_e), (source_w, target_w)):
            body += load64(source, offset) + load64(target, offset)
            body += b'\x85\x7b\x7c'  # i64.xor, i64.popcnt, i64.add
    body += b'\xa7\x36\x02\x00'  # i32.wrap_i64, i32.store
    body += get(slot) + b'\x41\x04' + add + put(slot)
    body += b'\x0c\x00\x0b\x0b\x0b'  # br loop, end loop/block/function
    return (b'\0asm\x01\0\0\0'
            + section(1, b'\x01\x60\x04' + b'\x7f' * 4 + b'\0')  # (i32 × 4) → ()
            + section(2, b'\x01\x03env\x06memory\x02\x00\x01')  # import memory
            + section(3, b'\x01\x00')  # scan の型
            + section(7, b'\x01\x04scan\x00\x00')  # export scan
            + section(10, b'\x01' + size_prefix(body)))


if __name__ == "__main__":
    path = Path(__file__).resolve().parents[1] / "src" / "engine.js"
    encoded = base64.b64encode(module()).decode("ascii")
    source, count = re.subn(r'(?<=const distanceCode = ")[^"]*(?=";)', encoded, path.read_text())
    if count != 1:
        raise ValueError("engine.js の distanceCode を特定できません")
    path.write_text(source)
