/**
 * Router placement search.
 *
 * Simulating every candidate router position is expensive, so we use Lorentz
 * reciprocity: the field a phone at X receives from a router at Y equals the
 * field a router at X would deliver to Y. So we run one solve per *phone*
 * position (a lattice of ~20 points across the home) and read the result at
 * every cell. Each cell's score is the fraction of phone positions it would
 * serve at ≥ goodDbm — a full-resolution map of "where the router should go".
 */
import { Engine, planGrid, type GridSpec } from './engine';
import { rasterize, type Plan } from '../plan/walls';
import { AIR_ID } from './materials';
