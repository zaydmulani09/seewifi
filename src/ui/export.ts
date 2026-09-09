import { quality, toast } from './toast';

export interface ExportOptions {
  gl: HTMLCanvasElement;
  wM: number;
  hM: number;
  router: [number, number];
  probe: [number, number] | null;
  fGHz: number;
  mode: number;
  split: number;
  goodPct: number;
  deadPct: number;
  naiveGoodPct: number;
  probeDbm: { phys: number; naive: number } | null;
}
