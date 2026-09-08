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

export const PRESETS: Preset[] = [
  {
    key: 'apartment',
    name: 'Concrete apartment',
    blurb: 'Concrete walls, closed doors, a hallway in the middle. Router hiding in the far bedroom — the classic mistake.',
    plan: {
      wM: 12, hM: 8, trace: null,
      strokes: [
        rect('concrete', 0.4, 0.4, 11.6, 7.6),
        // windows set into the shell
        seg('glass', [[1.2, 0.4], [4.8, 0.4]], T('concrete')),
        seg('glass', [[7.4, 0.4], [10.4, 0.4]], T('concrete')),
        seg('glass', [[4.0, 7.6], [6.6, 7.6]], T('concrete')),
        seg('glass', [[11.6, 4.6], [11.6, 6.8]], T('concrete')),
        seg('glass', [[0.4, 5.2], [0.4, 6.0]], T('concrete')),
        // hallway (y 3.3 → 4.5) — top wall with living & kitchen doorways
        seg('concrete', [[0.4, 3.3], [3.0, 3.3]], 0.15),
        seg('concrete', [[3.9, 3.3], [6.6, 3.3]], 0.15),
        seg('concrete', [[7.5, 3.3], [8.0, 3.3]], 0.15),
        // hallway bottom wall with bathroom & bedroom doorways
        seg('concrete', [[0.4, 4.5], [1.2, 4.5]], 0.15),
        seg('concrete', [[2.1, 4.5], [4.6, 4.5]], 0.15),
        seg('concrete', [[5.5, 4.5], [8.0, 4.5]], 0.15),
        // hallway end → bedroom 2 doorway
        seg('concrete', [[8.0, 3.3], [8.0, 3.5]], 0.15),
        seg('concrete', [[8.0, 4.3], [8.0, 4.5]], 0.15),
        // room partitions
        seg('concrete', [[6.0, 0.4], [6.0, 3.3]], 0.15),
        seg('concrete', [[2.6, 4.5], [2.6, 7.6]], 0.15),
        seg('concrete', [[8.0, 4.5], [8.0, 7.6]], 0.15),
        seg('concrete', [[8.0, 3.3], [11.6, 3.3]], 0.15),
        // doors (closed) — kitchen left open
        seg('wood', [[3.0, 3.3], [3.9, 3.3]]),
        seg('wood', [[1.2, 4.5], [2.1, 4.5]]),
        seg('wood', [[4.6, 4.5], [5.5, 4.5]]),
        seg('wood', [[8.0, 3.5], [8.0, 4.3]]),
        // kitchen fridge, radiator under the living-room window, bathroom water heater
        blob('metal', 11.05, 1.1, 0.5, 0.7, true),
        blob('metal', 3.0, 0.75, 2.6, 0.12),
        blob('water', 0.9, 6.9, 0.5, 0.5, true),
      ],
    },
    router: [11.1, 7.1],
    probe: [1.8, 1.9],
  },
  {
    key: 'studio',
    name: 'Studio',
    blurb: 'Brick walls, one bathroom, a fridge next to the router. Small but full of reflections.',
    plan: {
      wM: 8, hM: 6, trace: null,
      strokes: [
        rect('brick', 0.4, 0.4, 7.6, 5.6),
        seg('glass', [[2.0, 0.4], [4.5, 0.4]], T('brick')),
        seg('drywall', [[5.4, 3.4], [7.6, 3.4]]),
        seg('drywall', [[5.4, 3.4], [5.4, 4.6]]),
        seg('wood', [[5.4, 4.6], [5.4, 5.6]]),
        blob('metal', 0.85, 1.4, 0.7, 0.7, true),
        blob('metal', 3.25, 0.75, 2.0, 0.12),
        blob('wood', 2.6, 3.9, 1.8, 0.9),
      ],
    },
    router: [0.9, 0.9],
    probe: [6.6, 4.9],
  },
  {
    key: 'office',
    name: 'Open office',
    blurb: 'Glass meeting rooms, drywall corridors, metal cabinets. Guess where the AP should go.',
    plan: {
      wM: 14, hM: 9, trace: null,
      strokes: [
        rect('concrete', 0.4, 0.4, 13.6, 8.6),
        // glass meeting rooms along the top
        rect('glass', 0.4, 0.4, 3.6, 3.2, 0.03),
        rect('glass', 3.6, 0.4, 6.8, 3.2, 0.03),
        rect('glass', 10.4, 0.4, 13.6, 3.2, 0.03),
        // server room (drywall + metal racks)
        rect('drywall', 6.8, 0.4, 10.4, 3.2),
        blob('metal', 7.6, 1.8, 2.0, 0.6, true),
        blob('metal', 8.6, 1.8, 2.0, 0.6, true),
        blob('metal', 9.6, 1.8, 2.0, 0.6, true),
        // corridor wall with openings
        seg('drywall', [[0.4, 5.6], [4.0, 5.6]]),
        seg('drywall', [[5.2, 5.6], [9.0, 5.6]]),
        seg('drywall', [[10.2, 5.6], [13.6, 5.6]]),
        // filing cabinets
        blob('metal', 2.2, 7.6, 3.0, 0.5),
        blob('metal', 11.8, 7.6, 3.0, 0.5),
        // kitchenette fridge
        blob('metal', 13.0, 4.4, 0.7, 0.7, true),
      ],
    },
    router: [1.0, 8.0],
    probe: [12.6, 1.6],
  },
  {
    key: 'bunker',
    name: 'Concrete bunker',
    blurb: 'Half-metre concrete everywhere. The waves have to find the doors.',
    plan: {
      wM: 12, hM: 8, trace: null,
      strokes: [
        rect('concrete', 0.5, 0.5, 11.5, 7.5, 0.5),
        seg('concrete', [[4.5, 0.5], [4.5, 4.6]], 0.5),
        seg('concrete', [[4.5, 5.8], [4.5, 7.5]], 0.5),
        seg('concrete', [[8.0, 0.5], [8.0, 2.4]], 0.5),
        seg('concrete', [[8.0, 3.6], [8.0, 7.5]], 0.5),
        seg('concrete', [[8.0, 4.0], [11.5, 4.0]], 0.5),
      ],
    },
    router: [1.3, 1.3],
    probe: [10.4, 6.6],
  },
  {
    key: 'faraday',
    name: 'Faraday cage',
    blurb: 'A metal box with a slot cut in it. Wrap your router in foil and this is your life.',
    plan: {
      wM: 12, hM: 8, trace: null,
      strokes: [
        seg('metal', [[3.5, 2.0], [8.5, 2.0], [8.5, 6.0], [3.5, 6.0], [3.5, 3.6]], 0.04),
        seg('metal', [[3.5, 2.0], [3.5, 2.8]], 0.04),
      ],
    },
    router: [6.0, 4.0],
    probe: [1.5, 4.0],
  },
  {
    key: 'empty',
    name: 'Blank canvas',
    blurb: 'Draw your own place.',
    plan: { wM: 12, hM: 8, trace: null, strokes: [] },
    router: [6.0, 4.0],
  },
];


// ---------- side views: multi-storey homes ----------
// The same solver, cut vertically: floors are slabs, the stairwell is a gap in them.

PRESETS.push({
  key: 'house-section',
  name: 'Two-storey house · side view',
  blurb: 'Wood-frame house cut down the middle. Router on the floor behind the TV; bedroom upstairs on the far side.',
  plan: {
    wM: 12, hM: 8, trace: null, section: true,
    strokes: [
      seg('concrete', [[0.4, 7.45], [11.6, 7.45]], 0.3),            // ground slab
      seg('wood', [[0.4, 2.1], [0.4, 7.6]], 0.15),                   // exterior walls
      seg('wood', [[11.6, 2.1], [11.6, 7.6]], 0.15),
      seg('glass', [[0.4, 5.6], [0.4, 6.6]], 0.15),                  // windows
      seg('glass', [[11.6, 5.6], [11.6, 6.6]], 0.15),
      seg('glass', [[0.4, 2.9], [0.4, 3.9]], 0.15),
      seg('glass', [[11.6, 2.9], [11.6, 3.9]], 0.15),
      seg('wood', [[0.4, 4.85], [7.0, 4.85]], 0.28),                 // first floor (joists + boards), stairwell gap
      seg('wood', [[8.3, 4.85], [11.6, 4.85]], 0.28),
      seg('drywall', [[0.4, 2.1], [11.6, 2.1]], 0.012),              // ceiling
      seg('wood', [[0.4, 2.1], [6.0, 0.5], [11.6, 2.1]], 0.12),      // roof
      seg('drywall', [[4.2, 4.85], [4.2, 6.4]]),                     // ground-floor wall with a doorway
      seg('drywall', [[8.3, 4.85], [8.3, 6.0]]),                     // wall beside the stairs
      seg('drywall', [[3.8, 2.1], [3.8, 3.9]]),                      // upstairs walls
      seg('drywall', [[8.3, 2.1], [8.3, 3.9]]),
      seg('wood', [[7.0, 7.3], [8.3, 4.85]], 0.05),                  // the stairs
      blob('metal', 10.9, 6.9, 0.8, 0.7, true),                      // fridge
      blob('metal', 0.72, 6.9, 0.6, 0.08, true),                     // radiator
      blob('metal', 2.2, 6.6, 1.3, 0.04, false),                     // the TV
    ],
  },
  router: [1.0, 7.1],
  probe: [10.4, 3.4],
});

PRESETS.push({
  key: 'townhouse-section',
  name: 'Concrete townhouse · side view',
  blurb: 'Three floors of reinforced slab. The only way up is the stairwell, and the doors are shut.',
  plan: {
    wM: 12, hM: 8, trace: null, section: true,
    strokes: [
      seg('concrete', [[0.4, 0.55], [11.6, 0.55]], 0.25),            // roof slab
      seg('concrete', [[0.4, 3.0], [9.6, 3.0]], 0.25),               // floor slabs, stopping at the stairwell
      seg('concrete', [[0.4, 5.4], [9.6, 5.4]], 0.25),
      seg('concrete', [[0.4, 7.7], [11.6, 7.7]], 0.3),               // ground
      seg('concrete', [[0.4, 0.55], [0.4, 7.7]], 0.25),              // exterior walls
      seg('concrete', [[11.6, 0.55], [11.6, 7.7]], 0.25),
      seg('glass', [[0.4, 1.2], [0.4, 2.4]], 0.25),                  // windows
      seg('glass', [[0.4, 3.7], [0.4, 4.9]], 0.25),
      seg('glass', [[0.4, 6.1], [0.4, 7.3]], 0.25),
      seg('concrete', [[9.6, 0.55], [9.6, 2.0]], 0.15),              // stairwell wall with a door per floor
      seg('concrete', [[9.6, 2.9], [9.6, 4.4]], 0.15),
      seg('concrete', [[9.6, 5.3], [9.6, 6.7]], 0.15),
      seg('wood', [[9.6, 2.0], [9.6, 2.9]]),                         // doors (closed)
      seg('wood', [[9.6, 4.4], [9.6, 5.3]]),
      seg('wood', [[9.6, 6.7], [9.6, 7.6]]),
      seg('wood', [[9.75, 7.55], [11.45, 5.45]], 0.05),              // stair flights
      seg('wood', [[11.45, 5.3], [9.75, 3.1]], 0.05),
      seg('wood', [[9.75, 2.9], [11.45, 0.75]], 0.05),
      seg('drywall', [[5.0, 0.55], [5.0, 2.2]]),                     // one partition per floor
      seg('drywall', [[5.0, 3.0], [5.0, 4.6]]),
      seg('drywall', [[5.0, 5.4], [5.0, 7.0]]),
      blob('metal', 7.6, 7.2, 0.6, 0.7, true),                       // fridge, ground floor
    ],
  },
  router: [1.0, 7.4],
  probe: [1.6, 2.6],
});

export const DEFAULT_PRESET = PRESETS[0];
