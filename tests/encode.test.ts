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
