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
