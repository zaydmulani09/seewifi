import { describe, expect, it } from 'vitest';
import { MATERIALS, MATERIAL_BY_KEY, bulkAttenuationDbPerM, computeCoefs, conductivity } from '../src/sim/materials';
import { COURANT, planGrid } from '../src/sim/engine';

describe('materials (ITU-R P.2040)', () => {
  it('conductivity rises with frequency for lossy dielectrics', () => {
    for (const m of MATERIALS) {
      if (m.pec || m.sigC === 0) continue;
      expect(conductivity(m, 5)).toBeGreaterThan(conductivity(m, 2.4));
    }
  });

  it('concrete is in the measured range (~50–150 dB/m across WiFi bands)', () => {
    const c = MATERIAL_BY_KEY.concrete;
    expect(bulkAttenuationDbPerM(c, 2.4)).toBeGreaterThan(40);
    expect(bulkAttenuationDbPerM(c, 2.4)).toBeLessThan(90);
    expect(bulkAttenuationDbPerM(c, 6)).toBeGreaterThan(100);
    expect(bulkAttenuationDbPerM(c, 6)).toBeLessThan(170);
  });

  it('drywall is much more transparent than concrete', () => {
    expect(bulkAttenuationDbPerM(MATERIAL_BY_KEY.drywall, 2.4)).toBeLessThan(bulkAttenuationDbPerM(MATERIAL_BY_KEY.concrete, 2.4) / 3);
  });

  it('produces stable FDTD coefficients', () => {
    const co = computeCoefs(5, 0.01, COURANT);
    for (const m of MATERIALS) {
      expect(co.a[m.id]).toBeGreaterThanOrEqual(0);
      if (m.pec) {
        expect(co.invEps[m.id]).toBe(0);
      } else {
        expect(co.invEps[m.id]).toBeCloseTo(COURANT / m.epsR, 6); // Float32 storage
        // (1 − a)/(1 + a) must stay in (−1, 1] for the leapfrog to be stable
        const ca = (1 - co.a[m.id]) / (1 + co.a[m.id]);
        expect(Math.abs(ca)).toBeLessThanOrEqual(1);
      }
    }
    expect(co.a[MATERIAL_BY_KEY.concrete.id]).toBeGreaterThan(co.a[MATERIAL_BY_KEY.drywall.id]);
  });
});
