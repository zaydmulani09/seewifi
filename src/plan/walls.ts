/**
 * Floor plan model: a list of vector strokes in metres (y down), plus an
 * optional traced bitmap from an uploaded floor-plan image. Rasterised to a
 * material-id grid whenever the solver grid or the plan changes.
 */
import { AIR_ID } from '../sim/materials';

export interface Stroke {
  /** material id */
  m: number;
  /** width in metres */
  w: number;
  /** points in metres, y down */
  pts: [number, number][];
}

export interface TraceLayer {
  w: number;
  h: number;
  /** 1 = wall, covers the whole room rectangle */
  bits: Uint8Array;
  /** material id to paint */
  m: number;
}
