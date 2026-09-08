import type { Plan, Stroke } from './walls';
import { MATERIAL_BY_KEY } from '../sim/materials';

export interface Preset {
  key: string;
  name: string;
  blurb: string;
  plan: Plan;
  /** router position in metres */
  router: [number, number];
  /** suggested probe ("your phone") position */
  probe?: [number, number];
}

const M = (k: string) => MATERIAL_BY_KEY[k].id;
const T = (k: string) => MATERIAL_BY_KEY[k].thickness;

function seg(m: string, pts: [number, number][], w = T(m)): Stroke {
  return { m: M(m), w, pts };
}
function rect(m: string, x0: number, y0: number, x1: number, y1: number, w = T(m)): Stroke {
  return seg(m, [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], w);
}
function blob(m: string, x: number, y: number, len: number, w: number, vertical = false): Stroke {
  // a thick rounded stroke → fridge, radiator, cabinet
  return vertical ? seg(m, [[x, y - len / 2], [x, y + len / 2]], w) : seg(m, [[x - len / 2, y], [x + len / 2, y]], w);
}
