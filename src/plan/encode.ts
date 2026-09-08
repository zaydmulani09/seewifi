/**
 * Compact URL state: binary → deflate-raw → base64url, carried in the hash.
 * A typical apartment with 20 walls is ~200 bytes.
 */
import type { Plan, Stroke, TraceLayer } from './walls';

export interface SharedState {
  plan: Plan;
  fGHz: number;
  router: [number, number];
  probe: [number, number] | null;
  mode: number;
}

const VERSION = 1;
const FREQS = [2.4, 5, 6];

class Writer {
  private buf = new Uint8Array(1024);
  private n = 0;
  private ensure(k: number) {
    if (this.n + k <= this.buf.length) return;
    const nb = new Uint8Array(Math.max(this.buf.length * 2, this.n + k));
    nb.set(this.buf); this.buf = nb;
  }
  u8(v: number) { this.ensure(1); this.buf[this.n++] = v & 255; }
  u16(v: number) { this.ensure(2); const x = Math.max(0, Math.min(65535, Math.round(v))); this.buf[this.n++] = x & 255; this.buf[this.n++] = x >> 8; }
  varint(v: number) { let x = Math.max(0, Math.round(v)); while (x >= 128) { this.u8((x & 127) | 128); x >>>= 7; } this.u8(x); }
  bytes(): Uint8Array { return this.buf.slice(0, this.n); }
}
