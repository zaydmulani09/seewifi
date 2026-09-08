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
