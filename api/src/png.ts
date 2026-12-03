// Strict PNG check for uploaded drawings. Browsers' canvas.toDataURL('image/png')
// only ever produces a handful of chunk types, so anything else is rejected —
// that keeps polyglot files and hidden payloads out of storage.
import { crc32 } from 'node:zlib';

export const MAX_PNG_BYTES = 3_000_000;
export const MAX_WIDTH = 1300; // widest box: 431.3 pt × 3 px/pt
export const MAX_HEIGHT = 800;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ALLOWED_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'sRGB', 'gAMA', 'pHYs', 'cHRM', 'iCCP', 'sBIT']);

export type PngCheck = { ok: true; width: number; height: number } | { ok: false; reason: string };

export function checkPng(buf: Uint8Array): PngCheck {
  if (buf.byteLength < 57) return { ok: false, reason: 'too_small' };
  if (buf.byteLength > MAX_PNG_BYTES) return { ok: false, reason: 'too_large' };
  for (let i = 0; i < 8; i++) if (buf[i] !== SIGNATURE[i]) return { ok: false, reason: 'not_png' };

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let first = true;
  let sawData = false;

  while (pos + 12 <= buf.byteLength) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    const end = pos + 12 + len;
    if (len > buf.byteLength || end > buf.byteLength) return { ok: false, reason: 'truncated' };
    if (!ALLOWED_CHUNKS.has(type)) return { ok: false, reason: 'unexpected_chunk' };
    if (first && type !== 'IHDR') return { ok: false, reason: 'missing_header' };

    const crc = view.getUint32(pos + 8 + len);
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== crc) return { ok: false, reason: 'bad_checksum' };

    if (type === 'IHDR') {
      if (!first || len !== 13) return { ok: false, reason: 'bad_header' };
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      const depth = buf[pos + 16];
      const colour = buf[pos + 17];
      if (width < 1 || height < 1 || width > MAX_WIDTH || height > MAX_HEIGHT) return { ok: false, reason: 'bad_dimensions' };
      if (![1, 2, 4, 8, 16].includes(depth) || ![0, 2, 3, 4, 6].includes(colour)) return { ok: false, reason: 'bad_header' };
      if (buf[pos + 18] !== 0 || buf[pos + 19] !== 0 || buf[pos + 20] > 1) return { ok: false, reason: 'bad_header' };
    }
    if (type === 'IDAT') sawData = true;
    if (type === 'IEND') {
      if (len !== 0 || !sawData) return { ok: false, reason: 'bad_end' };
      if (end !== buf.byteLength) return { ok: false, reason: 'trailing_data' };
      return { ok: true, width, height };
    }
    first = false;
    pos = end;
  }
  return { ok: false, reason: 'truncated' };
}
