import assert from "node:assert/strict";
import { crc32 } from "node:zlib";

export function readZipEntries(bytes: Buffer) {
  const result = new Map<string, Buffer>(); let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0);
    const length = bytes.readUInt32LE(offset + 18), names = bytes.readUInt16LE(offset + 26), extra = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + names).toString("utf8"); const start = offset + 30 + names + extra;
    const entry = bytes.subarray(start, start + length);
    assert.equal(crc32(entry), bytes.readUInt32LE(offset + 14));
    assert.ok(!result.has(name));
    result.set(name, entry);
    offset = start + length;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50); assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 12), result.size);
  return result;
}
