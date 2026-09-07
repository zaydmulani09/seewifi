/**
 * Building materials for the simulation.
 *
 * Electrical properties follow ITU-R P.2040 ("Effects of building materials and
 * structures on radiowave propagation above about 100 MHz"), Table 3:
 * relative permittivity ε_r is treated as constant, conductivity σ = c · f^d
 * with f in GHz. Metal is modelled as a perfect electric conductor.
 *
 * `naiveLossDb` is what a typical "WiFi planner" app subtracts per wall
 * crossing in its distance-based heatmap. It is used only by the comparison
 * model, never by the field solver.
 */

export interface Material {
  id: number;
  key: string;
  name: string;
  /** relative permittivity */
  epsR: number;
  /** conductivity coefficient c (S/m) in σ = c·f^d */
  sigC: number;
  /** conductivity exponent d */
  sigD: number;
  /** perfect electric conductor */
  pec?: boolean;
  /** default wall thickness in metres */
  thickness: number;
  /** display colour */
  color: string;
  /** dB per wall crossing used by the naive comparison model */
  naiveLossDb: number;
  /** short hint for the UI */
  hint: string;
}

export const AIR_ID = 0;
export const METAL_ID = 6;

export const MATERIALS: readonly Material[] = [
  { id: 0, key: 'air', name: 'Air', epsR: 1, sigC: 0, sigD: 0, thickness: 0.4, color: '#000000', naiveLossDb: 0, hint: 'Eraser' },
  { id: 1, key: 'concrete', name: 'Concrete', epsR: 5.24, sigC: 0.0462, sigD: 0.7822, thickness: 0.22, color: '#b9b4ac', naiveLossDb: 12, hint: 'Exterior & load-bearing walls' },
  { id: 2, key: 'brick', name: 'Brick', epsR: 3.91, sigC: 0.0238, sigD: 0.16, thickness: 0.2, color: '#c4623a', naiveLossDb: 8, hint: 'Older buildings' },
  { id: 3, key: 'drywall', name: 'Drywall', epsR: 2.73, sigC: 0.0085, sigD: 0.9395, thickness: 0.12, color: '#ede6d8', naiveLossDb: 3, hint: 'Interior partition walls' },
  { id: 4, key: 'wood', name: 'Wood', epsR: 1.99, sigC: 0.0047, sigD: 1.0718, thickness: 0.05, color: '#b8834a', naiveLossDb: 3, hint: 'Doors, furniture' },
  { id: 5, key: 'glass', name: 'Glass', epsR: 6.31, sigC: 0.0036, sigD: 1.3394, thickness: 0.02, color: '#7fd4ff', naiveLossDb: 2, hint: 'Windows' },
  { id: 6, key: 'metal', name: 'Metal', epsR: 1, sigC: 1e7, sigD: 0, pec: true, thickness: 0.04, color: '#dfe7f2', naiveLossDb: 30, hint: 'Fridge, radiator, foil' },
  // water: ε' ≈ 77 near 2.4 GHz, σ_eff from the Debye loss (ITU-R P.527 magnitude)
  { id: 7, key: 'water', name: 'Water', epsR: 77, sigC: 0.5, sigD: 1.2, thickness: 0.3, color: '#3f7cff', naiveLossDb: 15, hint: 'Aquarium, people, plants' },
] as const;

export const MATERIAL_BY_KEY: Record<string, Material> = Object.fromEntries(MATERIALS.map((m) => [m.key, m]));

/** conductivity in S/m at frequency f (GHz) */
export function conductivity(m: Material, fGHz: number): number {
  if (m.pec) return Infinity;
  if (m.sigC === 0) return 0;
  return m.sigC * Math.pow(fGHz, m.sigD);
}

/** free-space impedance, ohms */
export const ETA0 = 376.730313668;
export const C0 = 299_792_458;

/**
 * Per-material FDTD update coefficients in the solver's normalised units
 * (c = 1, Δx = 1, η0 = 1). The E-field update is
 *   Ez' = ((1 − a)·Ez + (S/ε_r)·curl H) / (1 + a),   a = σ·Δt / (2 ε0 ε_r)
 * which in normalised form gives a = σ·Δx·η0·S / (2 ε_r).
 */
export interface Coefs {
  /** loss term a per material id */
  a: Float32Array;
  /** S / ε_r per material id (0 for PEC) */
  invEps: Float32Array;
}

export function computeCoefs(fGHz: number, dx: number, courant: number, airLossDbPerM = 0.1): Coefs {
  const a = new Float32Array(MATERIALS.length);
  const invEps = new Float32Array(MATERIALS.length);
  // tiny background loss keeps closed metal boxes from resonating without bound;
  // convert dB/m → σ_n via α = σ_n/2 per cell (η = 1)
  const alphaNpPerM = airLossDbPerM / (20 * Math.LOG10E);
  const sigmaAirN = 2 * alphaNpPerM * dx;
  for (const m of MATERIALS) {
    if (m.pec) { a[m.id] = 0; invEps[m.id] = 0; continue; }
    const sigmaN = conductivity(m, fGHz) * dx * ETA0 + sigmaAirN;
    a[m.id] = (sigmaN * courant) / (2 * m.epsR);
    invEps[m.id] = courant / m.epsR;
  }
  return { a, invEps };
}

/** Bulk attenuation inside a material, dB per metre (for the info panel). */
export function bulkAttenuationDbPerM(m: Material, fGHz: number): number {
  if (m.pec) return Infinity;
  const sigma = conductivity(m, fGHz);
  const w = 2 * Math.PI * fGHz * 1e9;
  const eps0 = 8.8541878128e-12;
  const epsR = m.epsR;
  // exact α for a lossy dielectric
  const tanD = sigma / (w * eps0 * epsR);
  const alpha = (w / C0) * Math.sqrt(epsR) * Math.sqrt((Math.sqrt(1 + tanD * tanD) - 1) / 2);
  return alpha * 20 * Math.LOG10E;
}
