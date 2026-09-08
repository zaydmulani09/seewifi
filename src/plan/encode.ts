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
