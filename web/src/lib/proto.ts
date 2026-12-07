/**
 * Minimal proto3 writer for the handful of tm2/gno messages the SDK broadcasts.
 * Amino binary is proto3-compatible for these types (default values omitted).
 */
import { concatBytes, utf8Encode } from './bytes';

const WIRE_VARINT = 0;
const WIRE_LEN = 2;

function varint(value: bigint): Uint8Array {
  if (value < 0n) throw new Error('varint must be non-negative');
  const out: number[] = [];
  let v = value;
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Uint8Array.from(out);
}

function tag(field: number, wire: number): Uint8Array {
  return varint(BigInt((field << 3) | wire));
}

export class ProtoWriter {
  private parts: Uint8Array[] = [];

  /** string field; skipped when empty (proto3 default). */
  string(field: number, value: string | undefined): this {
    if (value) this.bytes(field, utf8Encode(value));
    return this;
  }

  /** repeated string; every element is emitted, including empty strings. */
  repeatedString(field: number, values: readonly string[] | undefined): this {
    for (const v of values ?? []) {
      const b = utf8Encode(v);
      this.parts.push(tag(field, WIRE_LEN), varint(BigInt(b.length)), b);
    }
    return this;
  }

  /** bytes field; skipped when empty. */
  bytes(field: number, value: Uint8Array | undefined): this {
    if (value && value.length) {
      this.parts.push(tag(field, WIRE_LEN), varint(BigInt(value.length)), value);
    }
    return this;
  }

  /** embedded message; skipped when undefined. Empty messages are still emitted. */
  message(field: number, encoded: Uint8Array | undefined): this {
    if (encoded) this.parts.push(tag(field, WIRE_LEN), varint(BigInt(encoded.length)), encoded);
    return this;
  }

  /** sint64 (zigzag) field; skipped when zero. */
  sint64(field: number, value: bigint): this {
    if (value !== 0n) {
      const zz = value >= 0n ? value << 1n : (-value << 1n) - 1n;
      this.parts.push(tag(field, WIRE_VARINT), varint(zz));
    }
    return this;
  }

  /** uint64 field; skipped when zero. */
  uint64(field: number, value: bigint): this {
    if (value !== 0n) this.parts.push(tag(field, WIRE_VARINT), varint(value));
    return this;
  }

  finish(): Uint8Array {
    return concatBytes(...this.parts);
  }
}
