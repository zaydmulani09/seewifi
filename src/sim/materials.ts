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
