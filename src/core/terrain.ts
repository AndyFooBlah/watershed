// Starting landscapes. North (y = 0) is high ground, the sea is to the south.

import { makeClimate, seasonal } from './climate.ts';
import { PLANT, type SimParams } from './params.ts';
import { fbm, ridged } from './rng.ts';
import { buildGate } from './tools.ts';
import { World } from './world.ts';

export const TERRAIN_PRESETS: Record<string, { label: string; note: string }> = {
  valley: { label: 'Mountain valley', note: 'Snowy peaks drain through a winding valley to the sea.' },
  plains: { label: 'River plains', note: 'A broad, gentle floodplain: good farmland, easy to flood.' },
  highlands: { label: 'Highland lakes', note: 'Rugged hills full of basins that fill into lakes.' },
};

export interface NewWorldOptions {
  n?: number;
  seed?: number;
  terrain?: string;
  climate?: string;
  params?: Partial<SimParams>;
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

interface Shape {
  coast: (u: number) => number;
  riverX: (v: number) => number;
  height: (u: number, v: number, du: number, coast: number) => number;
  springs: { v: number; rate: number }[];
}

function shapeFor(kind: string, seed: number): Shape {
  const ph = (seed % 1000) * 0.37;
  if (kind === 'plains') {
    return {
      coast: (u) => 0.88 + 0.04 * fbm(u * 3, 0.5, seed + 3, 3),
      riverX: (v) => 0.5 + 0.18 * Math.sin(v * 6 + ph) + 0.06 * fbm(v * 4, 1.5, seed + 9, 3),
      height: (u, v, du, coast) => {
        const land = 4 + 70 * Math.pow(clamp((coast - v) / coast, 0, 1), 1.3);
        const hills = 10 * fbm(u * 5, v * 5, seed + 11, 5) + 8 * fbm(u * 2, v * 2, seed + 12, 3);
        const rims = 90 * Math.pow(clamp(1 - Math.min(u, 1 - u) / 0.1, 0, 1), 2) * (v < coast ? 1 : 0);
        const valley = 1 - 0.9 * Math.exp(-((du / 0.2) ** 2));
        return land + (hills + rims) * valley + 40 * smoothstep(0.25, 0, v);
      },
      springs: [{ v: 0.04, rate: 48 }],
    };
  }
  if (kind === 'highlands') {
    return {
      coast: (u) => 0.93 + 0.04 * fbm(u * 3, 0.5, seed + 3, 3),
      riverX: (v) => 0.5 + 0.15 * Math.sin(v * 5 + ph) + 0.1 * fbm(v * 3, 1.5, seed + 9, 3),
      height: (u, v, du, coast) => {
        const land = 6 + 160 * Math.pow(clamp((coast - v) / coast, 0, 1), 0.8);
        const rough = 70 * ridged(u * 3, v * 3, seed + 21, 5) + 30 * fbm(u * 6, v * 6, seed + 22, 4);
        // Basins: dimples that hold lakes.
        const basins = -45 * Math.max(0, fbm(u * 3.2, v * 3.2, seed + 23, 3) - 0.1);
        const valley = 1 - 0.75 * Math.exp(-((du / 0.1) ** 2));
        return land + (rough + basins) * valley * smoothstep(coast, coast - 0.2, v);
      },
      springs: [{ v: 0.06, rate: 36 }],
    };
  }
  // Mountain valley
  return {
    coast: (u) => 0.85 + 0.05 * fbm(u * 3, 0.5, seed + 3, 3),
    riverX: (v) => 0.5 + 0.17 * Math.sin(v * 5.5 + ph) + 0.08 * fbm(v * 3, 1.5, seed + 9, 3),
    height: (u, v, du, coast) => {
      const land = 3 + 45 * Math.pow(clamp((coast - v) / coast, 0, 1), 1.5);
      const mtnMask = smoothstep(0.7, 0.1, v);
      const peaks = 300 * ridged(u * 2.6, v * 2.6, seed + 31, 6) * mtnMask;
      const hills = 22 * fbm(u * 4, v * 4, seed + 32, 5) * smoothstep(coast, coast - 0.15, v);
      const rims = 140 * Math.pow(clamp(1 - Math.min(u, 1 - u) / 0.14, 0, 1), 2) * smoothstep(coast, coast - 0.3, v);
      const valley = 1 - 0.85 * Math.exp(-((du / (0.08 + 0.12 * v)) ** 2));
      const lake = -14 * Math.exp(-(((u - 0.24) ** 2 + (v - 0.5) ** 2) / 0.004));
      return land + (peaks + hills + rims) * valley + lake * smoothstep(0.1, 0.2, Math.abs(u - 0.5));
    },
    springs: [{ v: 0.05, rate: 40 }],
  };
}

export function generateWorld(opts: NewWorldOptions = {}): World {
  const n = opts.n ?? 256;
  const seed = opts.seed ?? 1;
  const kind = opts.terrain ?? 'valley';
  const climate = makeClimate(opts.climate ?? 'temperate');
  const w = new World(n, { seed, params: opts.params, climate });
  const p = w.params;
  const shape = shapeFor(kind, seed);
  const elev = new Float32Array(n * n);

  for (let y = 0; y < n; y++) {
    const v = y / (n - 1);
    const rx = shape.riverX(v);
    for (let x = 0; x < n; x++) {
      const u = x / (n - 1);
      const coast = shape.coast(u);
      const i = y * n + x;
      if (v > coast) {
        const t = (v - coast) / (1 - coast);
        elev[i] = -1.5 - 26 * t + 2 * fbm(u * 8, v * 8, seed + 41, 3);
        continue;
      }
      const du = Math.abs(u - rx);
      // Land rises gently away from the river, so the river is the low line
      // across the valley and does not spill sideways where it meanders.
      const cross = 28 * Math.pow(Math.min(1, du / 0.35), 1.3) * smoothstep(coast, coast - 0.12, v);
      const h = shape.height(u, v, du, coast) + cross;
      // Beach: blend the last strip of land down to the waterline.
      const beach = smoothstep(coast, coast - 0.03, v);
      elev[i] = -1.5 + (h + 1.5) * beach;
    }
  }

  // River path from the spring to the sea, with a bed that always runs downhill.
  const sc = n / 256;
  const path: { x: number; y: number; bed: number }[] = [];
  {
    let prev = Infinity;
    const steps = n * 3;
    let last = -1;
    for (let s = 0; s <= steps; s++) {
      const v = 0.02 + (s / steps) * 0.98;
      const y = Math.round(v * (n - 1));
      const x = Math.round(shape.riverX(v) * (n - 1));
      if (x < 1 || x > n - 2) continue;
      const i = y * n + x;
      if (i === last) continue;
      last = i;
      const bed = Math.max(p.seaLevel - 1.5, Math.min(elev[i] - 2, prev - 0.01));
      prev = bed;
      path.push({ x, y, bed });
    }
  }

  // Floodplain: flat land a little above the river, level across the valley,
  // so fields beside the river can be watered by gravity and get flooded in storms.
  {
    const fp = new Float32Array(n * n).fill(NaN);
    const fd = new Float32Array(n * n).fill(Infinity);
    for (const c of path) {
      const v = c.y / (n - 1);
      const W = Math.max(3, Math.round(sc * (4 + 18 * smoothstep(0.12, 0.5, v))));
      for (let oy = -W; oy <= W; oy++) {
        for (let ox = -W; ox <= W; ox++) {
          const xx = c.x + ox;
          const yy = c.y + oy;
          if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
          const d = Math.hypot(ox, oy) / W;
          if (d > 1) continue;
          const j = yy * n + xx;
          if (d < fd[j]) {
            fd[j] = d;
            fp[j] = c.bed + 2;
          }
        }
      }
    }
    for (let i = 0; i < n * n; i++) {
      if (!(fd[i] <= 1) || elev[i] < p.seaLevel - 1) continue;
      const x = i % n;
      const y = (i - x) / n;
      const flat = fp[i] + 0.35 * fbm(x * 0.08, y * 0.08, seed + 71, 3);
      const t = smoothstep(0.55, 1, fd[i]);
      elev[i] = flat + (elev[i] - flat) * t;
    }
  }

  // Carve the channel: rounded, a few cells wide.
  const R = Math.max(2, Math.round(4 * sc));
  const carve = (cx: number, cy: number, bed: number, r: number, depth: number) => {
    const ri = Math.ceil(r);
    for (let oy = -ri; oy <= ri; oy++) {
      for (let ox = -ri; ox <= ri; ox++) {
        const xx = cx + ox;
        const yy = cy + oy;
        if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
        const dist = Math.hypot(ox, oy) / r;
        if (dist > 1) continue;
        const j = yy * n + xx;
        const bank = bed + depth * dist * dist;
        if (elev[j] > bank) elev[j] = bank;
      }
    }
  };
  for (const c of path) carve(c.x, c.y, c.bed, R, 3);

  // Starter farm on the floodplain, fed by a ditch from upstream with a closed gate.
  const fy = Math.round((kind === 'plains' ? 0.55 : 0.64) * (n - 1));
  const atRow = (y: number) => path.find((c) => c.y >= y) ?? path[path.length - 1];
  const rc = atRow(fy);
  const side = rc.x > n / 2 ? -1 : 1;
  const fw = Math.max(4, Math.round(12 * sc));
  const fh = Math.max(5, Math.round(15 * sc));
  const near = rc.x + side * Math.max(3, Math.round(7 * sc));
  const fx0 = side > 0 ? near : near - fw + 1;
  const farm = { x0: fx0, y0: fy, w: fw, h: fh };
  const intake = atRow(fy - Math.round(16 * sc));
  const ditch: { x: number; y: number }[] = [];
  const furrows: { x: number; y: number }[] = [];
  const furrowBeds: number[] = [];
  {
    // Intake → the river-side corner of the field → along the field's river-side edge.
    const pts = [
      { x: intake.x + side * (R - 1), y: intake.y },
      { x: near - side, y: fy },
      { x: near - side, y: fy + fh - 1 },
    ];
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      const len = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      for (let t = 0; t <= len; t++) {
        const x = Math.round(a.x + ((b.x - a.x) * t) / Math.max(1, len));
        const y = Math.round(a.y + ((b.y - a.y) * t) / Math.max(1, len));
        const lastD = ditch[ditch.length - 1];
        if (lastD && lastD.x === x && lastD.y === y) continue;
        // Water flows between edge neighbours only, so fill in diagonal steps.
        if (lastD && lastD.x !== x && lastD.y !== y) ditch.push({ x, y: lastD.y });
        ditch.push({ x, y });
      }
    }
    // Beds first (from the untouched ground), then carve, so cuts don't compound.
    let bed = intake.bed - 0.3;
    const beds = ditch.map((d) => (bed = Math.min(bed - 0.02, elev[d.y * n + d.x] - 0.9)));
    // Furrows across the field every few rows, branching off the edge ditch.
    const step = Math.max(3, Math.round(4 * sc));
    for (let y = fy + 1; y < fy + fh; y += step) {
      const k0 = ditch.findIndex((d) => d.y === y && d.x === near - side);
      if (k0 < 0) continue;
      let fb = beds[k0];
      for (let t = 1; t <= fw; t++) {
        const x = near - side + side * t;
        fb = Math.min(fb - 0.01, elev[y * n + x] - 0.6);
        furrows.push({ x, y });
        furrowBeds.push(fb);
      }
    }
    ditch.forEach((d, k) => carve(d.x, d.y, beds[k], 1.5, 0.9));
    furrows.forEach((d, k) => carve(d.x, d.y, furrowBeds[k], 1, 0.6));
  }
  // Soil: thick on gentle low ground, thin on steep or high ground.
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const e = elev[i];
      const ex = elev[y * n + Math.min(n - 1, x + 1)] - elev[y * n + Math.max(0, x - 1)];
      const ey = elev[Math.min(n - 1, y + 1) * n + x] - elev[Math.max(0, y - 1) * n + x];
      const slope = Math.sqrt(ex * ex + ey * ey) / (2 * p.cell);
      let s = 2.4 - 3.2 * slope + 0.6 * fbm(x * 0.05, y * 0.05, seed + 51, 3) - Math.max(0, e - 180) / 80;
      if (e < 0) s = 2;
      s = clamp(s, 0.05, 3);
      w.soil[i] = s;
      w.rock[i] = e - s;
    }
  }

  // Springs at the head of the river.
  for (const sp of shape.springs) {
    const yWant = Math.round(sp.v * (n - 1));
    const c = path.find((q) => q.y >= yWant) ?? path[0];
    w.springs.push({ x: c.x, y: c.y, rate: sp.rate * sc });
  }

  // Sea water, initial snowpack, soil moisture and vegetation.
  const winter = seasonal(climate, climate.yearDays * 0.875).temp;
  const dryness = climate.seasons.reduce((a, s) => a + s.rain, 0) / 4;
  const sat0 = clamp(0.25 + dryness / 10, 0.2, 0.7);
  for (let i = 0; i < w.size; i++) {
    const g = w.rock[i] + w.soil[i];
    if (g < p.seaLevel) w.water[i] = p.seaLevel - g;
    const tw = winter - (climate.lapse * Math.max(0, g)) / 100;
    if (tw < 0) w.snow[i] = Math.min(0.6, -tw * 0.06);
    w.moist[i] = w.capacity(i) * sat0;
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const g = w.rock[i] + w.soil[i];
      if (g < 1 || w.soil[i] < 0.2 || w.water[i] > 0) continue;
      const forest = fbm(x * 0.03, y * 0.03, seed + 61, 4);
      const meadow = fbm(x * 0.05, y * 0.05, seed + 62, 3);
      const treeline = 150 + 40 * fbm(x * 0.02, y * 0.02, seed + 63, 2);
      // Drier climates start with less forest and sparser grass.
      if (g < treeline && forest > 0.12 + Math.max(0, 3 - dryness) * 0.12 && w.soil[i] > 0.5) {
        w.plant[i] = PLANT.TREE;
        w.bio[i] = 0.5 + 0.5 * clamp(forest * 2, 0, 1);
      } else if (g < treeline + 40 && meadow > -0.25 + Math.max(0, 2.5 - dryness) * 0.25) {
        w.plant[i] = PLANT.GRASS;
        w.bio[i] = 0.4 + 0.3 * clamp(meadow + 0.5, 0, 1);
      }
    }
  }

  for (let y = farm.y0; y < farm.y0 + farm.h && y < n - 1; y++) {
    for (let x = farm.x0; x < farm.x0 + farm.w; x++) {
      if (x < 1 || x > n - 2) continue;
      const i = y * n + x;
      if (w.water[i] > 0 || w.soil[i] < 0.3) continue;
      w.plant[i] = PLANT.CROP;
      w.bio[i] = 0.08;
    }
  }
  for (const d of ditch) {
    const i = d.y * n + d.x;
    if (w.plant[i] === PLANT.TREE || w.plant[i] === PLANT.CROP) w.plant[i] = PLANT.GRASS;
  }
  for (const d of furrows) {
    const i = d.y * n + d.x;
    w.plant[i] = PLANT.NONE;
    w.bio[i] = 0;
  }
  // The gate sits a few cells down the ditch, across it.
  const gk = Math.min(ditch.length - 2, Math.max(2, Math.round(3 * sc)));
  const g = ditch[gk];
  const dx = ditch[gk + 1].x - ditch[gk - 1].x;
  const dy = ditch[gk + 1].y - ditch[gk - 1].y;
  const dl = Math.hypot(dx, dy) || 1;
  const gateCells = [-1.5, -1, -0.5, 0, 0.5, 1, 1.5].map((k) => ({ x: g.x - (dy / dl) * k, y: g.y + (dx / dl) * k }));
  buildGate(w, gateCells, 1.5);
  w.landmarks = { farm, ditch: [...ditch, ...furrows] };
  return w;
}
