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

class Reader {
  private i = 0;
  constructor(private b: Uint8Array) {}
  get eof() { return this.i >= this.b.length; }
  u8() { if (this.i >= this.b.length) throw new Error('eof'); return this.b[this.i++]; }
  u16() { const lo = this.u8(); const hi = this.u8(); return lo | (hi << 8); }
  varint() { let x = 0, s = 0; for (;;) { const b = this.u8(); x |= (b & 127) << s; if (!(b & 128)) return x >>> 0; s += 7; if (s > 35) throw new Error('varint'); } }
}

function serialize(s: SharedState): Uint8Array {
  const w = new Writer();
  w.u8(VERSION);
  w.u16(s.plan.wM * 100); w.u16(s.plan.hM * 100);
  w.u8(Math.max(0, FREQS.indexOf(s.fGHz)));
  w.u16(s.router[0] * 100); w.u16(s.router[1] * 100);
  if (s.probe) { w.u16(s.probe[0] * 100); w.u16(s.probe[1] * 100); } else { w.u16(65535); w.u16(65535); }
  w.u8((s.mode & 15) | (s.plan.section ? 16 : 0));
  w.u16(s.plan.strokes.length);
  for (const st of s.plan.strokes) {
    w.u8(st.m); w.u16(st.w * 1000); w.u16(st.pts.length);
    for (const p of st.pts) { w.u16(p[0] * 100); w.u16(p[1] * 100); }
  }
  const t = s.plan.trace;
  if (t) {
    w.u8(1); w.u16(t.w); w.u16(t.h); w.u8(t.m);
    // run-length encode alternating runs starting with 0
    let cur = 0, run = 0;
    for (let i = 0; i < t.bits.length; i++) {
      const b = t.bits[i] ? 1 : 0;
      if (b === cur) run++; else { w.varint(run); cur = b; run = 1; }
    }
    w.varint(run);
  } else w.u8(0);
  return w.bytes();
}

function deserialize(b: Uint8Array): SharedState {
  const r = new Reader(b);
  const v = r.u8();
  if (v !== VERSION) throw new Error('unsupported version');
  const wM = r.u16() / 100, hM = r.u16() / 100;
  const fGHz = FREQS[Math.min(2, r.u8())];
  const router: [number, number] = [r.u16() / 100, r.u16() / 100];
  const px = r.u16(), py = r.u16();
  const probe: [number, number] | null = px === 65535 ? null : [px / 100, py / 100];
  const flags = r.u8();
  const mode = flags & 15;
  const section = (flags & 16) !== 0;
  const n = r.u16();
  const strokes: Stroke[] = [];
  for (let i = 0; i < n; i++) {
    const m = r.u8(); const w = r.u16() / 1000; const k = r.u16();
    const pts: [number, number][] = [];
    for (let j = 0; j < k; j++) pts.push([r.u16() / 100, r.u16() / 100]);
    strokes.push({ m, w, pts });
  }
  let trace: TraceLayer | null = null;
  if (r.u8() === 1) {
    const w = r.u16(), h = r.u16(), m = r.u8();
    const bits = new Uint8Array(w * h);
    let cur = 0, i = 0;
    while (i < bits.length && !r.eof) {
      const run = r.varint();
      if (cur) bits.fill(1, i, Math.min(bits.length, i + run));
      i += run; cur ^= 1;
    }
    trace = { w, h, bits, m };
  }
  if (!(wM > 0 && hM > 0 && wM < 200 && hM < 200)) throw new Error('bad size');
  return { plan: { wM, hM, strokes, trace, section }, fGHz, router, probe, mode };
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s: string): Uint8Array {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '==='.slice((t.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const rs = new Blob([bytes as BlobPart]).stream().pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(rs).arrayBuffer());
}

export async function encodeState(s: SharedState): Promise<string> {
  const raw = serialize(s);
  if (typeof CompressionStream !== 'undefined') {
    const z = await pipe(raw, new CompressionStream('deflate-raw'));
    return 'z' + b64url(z);
  }
  return 'r' + b64url(raw);
}

export async function decodeState(hash: string): Promise<SharedState | null> {
  const m = /[#&]p=([^&]+)/.exec(hash);
  if (!m) return null;
  const s = m[1];
  try {
    const body = unb64url(s.slice(1));
    const raw = s[0] === 'z' ? await pipe(body, new DecompressionStream('deflate-raw')) : body;
    return deserialize(raw);
  } catch (e) {
    console.warn('could not decode shared plan', e);
    return null;
  }
}
