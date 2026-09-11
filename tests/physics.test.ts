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
