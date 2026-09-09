import { Engine, benchmark, calibrate, planGrid, TX_1M_DBM, type GridSpec, type RenderMode, type StatsFrame } from './sim/engine';
import { MATERIALS, AIR_ID, bulkAttenuationDbPerM } from './sim/materials';
import { rasterize, simplify, snapToEndpoints, type Plan, type Raster, type Stroke } from './plan/walls';
import { DEFAULT_PRESET, PRESETS, type Preset } from './plan/presets';
import { decodeState, encodeState } from './plan/encode';
import { findBestSpot, type ScoreMap } from './sim/optimizer';
import { drawBits, loadImage, prepareTrace, traceBits, type TraceSource } from './plan/trace';
import { $, fmtInt, fmtSig, quality, toast } from './ui/toast';
import { exportImage } from './ui/export';

type Tool = 'wall' | 'room' | 'draw' | 'erase' | 'probe';
/** what undo/redo restores: the drawing, not the camera */
interface Snapshot { strokes: Stroke[]; trace: Plan['trace']; }

export const STORAGE_KEY = 'seewifi:state';
const GOOD_DBM = -67;
const DEAD_DBM = -80;
const FREQS = [2.4, 5, 6];

export class App {
  private gl: WebGL2RenderingContext;
  private engine!: Engine;
  private spec!: GridSpec;
  private raster!: Raster;
  private plan: Plan;
  private router: [number, number];
  private probe: [number, number] | null;
  private fGHz: number;
  private mode: RenderMode = 2;
  private split = 0.5;
  private tool: Tool = 'wall';
  private material = 1;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private paused = false;
  private stepsPerFrame = 8;
  private maxSteps: number;
  private maxCells: number;
  private p1mCache = new Map<string, number>();
  private stats: StatsFrame | null = null;
  private lastStatsAt = 0;
  private lastFrame = 0;
  private frameEma = 16.7;
  private refresh = 16.7;
  private frameCount = 0;
  private goodFrames = 0;
  private optimizing: AbortController | null = null;
  private optMap: ScoreMap | null = null;
  private optPhones: [number, number][] = [];
  private optCanvas: HTMLCanvasElement | null = null;
  private optFade = 0;
  private optHoldUntil = 0;
  private hashTimer = 0;
  private coachShown = true;
  private cssW = 900;
  private cssH = 600;
  private dpr = 1;
  private bgImage: HTMLCanvasElement | null = null;
  private traceSrc: TraceSource | null = null;
  private lastCoverage = { good: NaN, dead: NaN, naiveGood: NaN };
  private settleHist: number[] = [];
  private settled = false;
  private pulseUntil = -1;
  private speed = 1;
  private roomLabels: { x: number; y: number; dbm: number; naive: number; areaM2: number }[] = [];
  private showLabels = true;

  // DOM
  private frame = $('frame');
  private glCanvas = $<HTMLCanvasElement>('gl');
  private ink = $<HTMLCanvasElement>('ink');
  private inkCtx = this.ink.getContext('2d')!;
  private routerEl = $('router');
  private probeEl = $('probe');
  private probeTip = $('probeTip');
  private dividerEl = $('divider');
  private cmpLabels = $('cmpLabels');
  private coach = $('coach');
