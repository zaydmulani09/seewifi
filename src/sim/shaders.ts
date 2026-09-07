/**
 * GLSL for the solver and the renderer.
 *
 * Grid layout (Yee lattice, TMz polarisation):
 *   Ez(i, j)   at cell centres            → texture E, channel r (channel g = running mean of Ez²)
 *   Hx(i, j+½) on the top edge of a cell  → texture H, channel r
 *   Hy(i+½, j) on the right edge          → texture H, channel g
 *
 * Units are normalised: c = 1, Δx = 1, η0 = 1, so Δt = S (the Courant number).
 */
