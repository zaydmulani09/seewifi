import { Engine, benchmark, calibrate, planGrid, TX_1M_DBM, type GridSpec, type RenderMode, type StatsFrame } from './sim/engine';
import { MATERIALS, AIR_ID, bulkAttenuationDbPerM } from './sim/materials';
import { rasterize, simplify, snapToEndpoints, type Plan, type Raster, type Stroke } from './plan/walls';
import { DEFAULT_PRESET, PRESETS, type Preset } from './plan/presets';
import { decodeState, encodeState } from './plan/encode';
import { findBestSpot, type ScoreMap } from './sim/optimizer';
import { drawBits, loadImage, prepareTrace, traceBits, type TraceSource } from './plan/trace';
import { $, fmtInt, fmtSig, quality, toast } from './ui/toast';
import { exportImage } from './ui/export';
