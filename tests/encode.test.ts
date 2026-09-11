import { describe, expect, it } from 'vitest';
import { decodeState, encodeState } from '../src/plan/encode';
import { PRESETS } from '../src/plan/presets';

describe('share link codec', () => {
  it('round-trips every preset (walls, router, probe, band, mode, section flag)', async () => {
    for (const p of PRESETS) {
      const enc = await encodeState({ plan: p.plan, fGHz: 6, router: p.router, probe: p.probe ?? null, mode: 3 });
      const dec = await decodeState(`#p=${enc}`);
      expect(dec).not.toBeNull();
      expect(dec!.fGHz).toBe(6);
      expect(dec!.mode).toBe(3);
      expect(!!dec!.plan.section).toBe(!!p.plan.section);
      expect(dec!.plan.wM).toBeCloseTo(p.plan.wM, 2);
      expect(dec!.plan.strokes.length).toBe(p.plan.strokes.length);
      dec!.plan.strokes.forEach((s, i) => {
        expect(s.m).toBe(p.plan.strokes[i].m);
        expect(s.w).toBeCloseTo(p.plan.strokes[i].w, 3);
        s.pts.forEach((q, k) => {
          expect(q[0]).toBeCloseTo(p.plan.strokes[i].pts[k][0], 2);
          expect(q[1]).toBeCloseTo(p.plan.strokes[i].pts[k][1], 2);
        });
      });
      expect(dec!.router[0]).toBeCloseTo(p.router[0], 2);
      if (p.probe) expect(dec!.probe![1]).toBeCloseTo(p.probe[1], 2);
      else expect(dec!.probe).toBeNull();
    }
  });

  it('keeps a whole apartment under 400 characters', async () => {
    const p = PRESETS[0];
    const enc = await encodeState({ plan: p.plan, fGHz: 5, router: p.router, probe: p.probe ?? null, mode: 2 });
    expect(enc.length).toBeLessThan(400);
  });

  it('round-trips a traced bitmap layer', async () => {
    const bits = new Uint8Array(40 * 30);
    for (let i = 0; i < bits.length; i++) bits[i] = (i % 40 === 0 || i < 40 || i % 7 === 3) ? 1 : 0;
    const plan = { wM: 8, hM: 6, strokes: [], trace: { w: 40, h: 30, bits, m: 2 } };
    const dec = await decodeState(`#p=${await encodeState({ plan, fGHz: 2.4, router: [1, 1], probe: null, mode: 0 })}`);
    expect(dec!.plan.trace).not.toBeNull();
    expect(dec!.plan.trace!.m).toBe(2);
    expect(Array.from(dec!.plan.trace!.bits)).toEqual(Array.from(bits));
  });

  it('rejects garbage without throwing', async () => {
    expect(await decodeState('#p=zDbGdFI1')).toBeNull();
    expect(await decodeState('#p=r////')).toBeNull();
    expect(await decodeState('')).toBeNull();
    expect(await decodeState('#nothing')).toBeNull();
  });
});
