// Player tools. Brushes take a centre in fractional cell coordinates, a
// radius in cells, a strength (0..1) and the real seconds the button was held.

import { spawnStorm } from './climate.ts';
import { PLANT } from './params.ts';
import { kill, plantAt } from './plants.ts';
import type { World } from './world.ts';

export type ToolId =
  | 'look' | 'raise' | 'lower' | 'flatten' | 'smooth' | 'rock'
  | 'water' | 'drain' | 'spring' | 'gate' | 'toggle'
  | 'grass' | 'tree' | 'crop' | 'clear' | 'harvest' | 'storm';

export interface ToolInfo {
  id: ToolId;
  label: string;
  key: string;
  group: 'view' | 'earth' | 'water' | 'life' | 'sky';
  brush: boolean;
  hint: string;
}

export const TOOLS: ToolInfo[] = [
  { id: 'look', label: 'Look', key: 'V', group: 'view', brush: false, hint: 'Drag to orbit, Shift-drag to pan, scroll to zoom.' },
  { id: 'raise', label: 'Raise', key: 'R', group: 'earth', brush: true, hint: 'Pile up soil. A thin brush makes levees; soil erodes if water overtops it.' },
  { id: 'lower', label: 'Dig', key: 'D', group: 'earth', brush: true, hint: 'Dig soil away, then slowly into rock. Cut channels and ditches.' },
  { id: 'flatten', label: 'Level', key: 'F', group: 'earth', brush: true, hint: 'Level to the height where you started dragging. Good for fields and reservoir floors.' },
  { id: 'smooth', label: 'Smooth', key: 'S', group: 'earth', brush: true, hint: 'Soften bumps and sharp edges.' },
  { id: 'rock', label: 'Stone', key: 'B', group: 'earth', brush: true, hint: 'Build stone walls and dams. Stone barely erodes.' },
  { id: 'gate', label: 'Gate', key: 'G', group: 'water', brush: false, hint: 'Drag a line across a channel to build a sluice gate. It starts closed. Clear removes gates.' },
  { id: 'toggle', label: 'Open/close', key: 'O', group: 'water', brush: false, hint: 'Click a gate to open or close it.' },
  { id: 'spring', label: 'Spring', key: 'P', group: 'water', brush: false, hint: 'Click to add a spring; Shift-click removes the nearest one.' },
  { id: 'water', label: 'Pour', key: 'W', group: 'water', brush: true, hint: 'Pour water onto the land.' },
  { id: 'drain', label: 'Pump out', key: 'X', group: 'water', brush: true, hint: 'Pump water away.' },
  { id: 'crop', label: 'Crops', key: 'C', group: 'life', brush: true, hint: 'Sow crops. They need wet soil and warmth, and die after a few dry days.' },
  { id: 'harvest', label: 'Harvest', key: 'H', group: 'life', brush: true, hint: 'Harvest ripe (golden) crops and resow.' },
  { id: 'grass', label: 'Grass', key: 'Y', group: 'life', brush: true, hint: 'Sow grass. Roots hold soil against erosion.' },
  { id: 'tree', label: 'Trees', key: 'T', group: 'life', brush: true, hint: 'Plant forest. Slow to grow, hardy, holds slopes.' },
  { id: 'clear', label: 'Clear', key: 'E', group: 'life', brush: true, hint: 'Clear plants and gates.' },
  { id: 'storm', label: 'Storm', key: 'Z', group: 'sky', brush: false, hint: 'Click to summon a storm here. Strength sets how hard it rains.' },
];

function falloff(r2: number, R2: number): number {
  if (r2 >= R2) return 0;
  const t = 1 - r2 / R2;
  return t * t;
}

function forBrush(w: World, cx: number, cy: number, R: number, fn: (i: number, f: number, x: number, y: number) => void): void {
  const n = w.n;
  const R2 = R * R;
  const x0 = Math.max(0, Math.floor(cx - R));
  const x1 = Math.min(n - 1, Math.ceil(cx + R));
  const y0 = Math.max(0, Math.floor(cy - R));
  const y1 = Math.min(n - 1, Math.ceil(cy + R));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const f = falloff(dx * dx + dy * dy, R2);
      if (f > 0) fn(y * n + x, f, x, y);
    }
  }
}

/** Remove `amt` metres of ground: soil first, then rock at a slower rate. */
function dig(w: World, i: number, amt: number): void {
  const s = w.soil[i];
  if (amt <= s) {
    w.soil[i] = s - amt;
  } else {
    w.soil[i] = 0;
    w.rock[i] -= (amt - s) * 0.5;
  }
}

export interface BrushOptions {
  radius: number;
  strength: number;
  /** Seconds the brush was applied for. */
  seconds: number;
  /** Target ground height for 'flatten'. */
  level?: number;
}

const EARTH_RATE = 12; // m/s at full strength, brush centre
const WATER_RATE = 3; // m/s

export function applyBrush(w: World, tool: ToolId, cx: number, cy: number, o: BrushOptions): void {
  const k = o.strength * o.seconds;
  const area = w.params.cell * w.params.cell;
  switch (tool) {
    case 'raise':
      forBrush(w, cx, cy, o.radius, (i, f) => {
        w.soil[i] += EARTH_RATE * k * f;
        if (w.plant[i] !== PLANT.NONE && w.plant[i] !== PLANT.TREE) w.plant[i] = PLANT.NONE;
      });
      w.terrainVersion++;
      break;
    case 'lower':
      forBrush(w, cx, cy, o.radius, (i, f) => {
        dig(w, i, EARTH_RATE * k * f);
        if (w.plant[i] !== PLANT.NONE) w.plant[i] = PLANT.NONE;
      });
      w.terrainVersion++;
      break;
    case 'rock':
      forBrush(w, cx, cy, o.radius, (i, f) => {
        w.rock[i] += EARTH_RATE * k * f;
        w.plant[i] = PLANT.NONE;
        // Stone sheds soil so the wall stays stone.
        w.soil[i] *= 1 - Math.min(1, 4 * k * f);
      });
      w.terrainVersion++;
      break;
    case 'flatten': {
      const target = o.level ?? 0;
      forBrush(w, cx, cy, o.radius, (i, f) => {
        const g = w.rock[i] + w.soil[i];
        const step = (target - g) * Math.min(1, 6 * k * f);
        if (step > 0) w.soil[i] += step;
        else dig(w, i, -step);
      });
      w.terrainVersion++;
      break;
    }
    case 'smooth': {
      const n = w.n;
      const tmp: [number, number][] = [];
      forBrush(w, cx, cy, o.radius, (i, f, x, y) => {
        let sum = 0;
        let cnt = 0;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const xx = x + ox;
            const yy = y + oy;
            if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
            const j = yy * n + xx;
            sum += w.rock[j] + w.soil[j];
            cnt++;
          }
        }
        tmp.push([i, (sum / cnt - (w.rock[i] + w.soil[i])) * Math.min(1, 8 * k * f)]);
      });
      for (const [i, d] of tmp) {
        if (d > 0) w.soil[i] += d;
        else dig(w, i, -d);
      }
      w.terrainVersion++;
      break;
    }
    case 'water':
      forBrush(w, cx, cy, o.radius, (i, f) => {
        const a = WATER_RATE * k * f;
        w.water[i] += a;
        w.ledger.poured += a * area;
      });
      break;
    case 'drain':
      forBrush(w, cx, cy, o.radius, (i, f) => {
        const a = Math.min(w.water[i], WATER_RATE * 2 * k * f);
        w.water[i] -= a;
        w.ledger.poured -= a * area;
      });
      break;
    case 'grass':
    case 'tree':
    case 'crop': {
      const kind = tool === 'grass' ? PLANT.GRASS : tool === 'tree' ? PLANT.TREE : PLANT.CROP;
      forBrush(w, cx, cy, o.radius, (i, f) => {
        if (f < 0.15) return;
        if (w.soil[i] < 0.1 || w.water[i] > 0.15) return;
        const cur = w.plant[i];
        if (cur === kind) return;
        if (kind === PLANT.CROP || cur === PLANT.NONE || cur === PLANT.DEAD || (kind === PLANT.TREE && cur === PLANT.GRASS)) {
          plantAt(w, i, kind, kind === PLANT.TREE ? 0.1 : 0.05);
        }
      });
      w.plantVersion++;
      break;
    }
    case 'clear':
      forBrush(w, cx, cy, o.radius, (i, f) => {
        if (f < 0.15) return;
        w.plant[i] = PLANT.NONE;
        w.bio[i] = 0;
        w.stress[i] = 0;
      });
      w.plantVersion++;
      break;
    case 'harvest':
      forBrush(w, cx, cy, o.radius, (i, f) => {
        if (f < 0.1) return;
        if (w.plant[i] === PLANT.CROP && w.bio[i] >= 1) {
          w.ledger.harvested++;
          plantAt(w, i, PLANT.CROP, 0.05);
        }
      });
      w.plantVersion++;
      break;
    default:
      break;
  }
}

/** Kill crops in a brush (used by tests and floods). */
export function blight(w: World, cx: number, cy: number, R: number): void {
  forBrush(w, cx, cy, R, (i) => {
    if (w.plant[i] === PLANT.CROP) kill(w, i);
  });
}

export function addSpring(w: World, x: number, y: number, rate: number): void {
  const n = w.n;
  const xi = Math.max(0, Math.min(n - 1, Math.round(x)));
  const yi = Math.max(0, Math.min(n - 1, Math.round(y)));
  w.springs.push({ x: xi, y: yi, rate });
}

export function removeNearestSpring(w: World, x: number, y: number, maxDist = 8): boolean {
  let best = -1;
  let bd = maxDist * maxDist;
  w.springs.forEach((s, k) => {
    const d = (s.x - x) ** 2 + (s.y - y) ** 2;
    if (d <= bd) {
      bd = d;
      best = k;
    }
  });
  if (best < 0) return false;
  w.springs.splice(best, 1);
  return true;
}

/** Build a closed gate along a line of cells. Its top clears the highest nearby ground by `height` m. */
export function buildGate(w: World, cells: { x: number; y: number }[], height = 2.5): number {
  const n = w.n;
  const id = w.gates.length + 1;
  w.gates.push({ id, open: false });
  const set = new Set<number>();
  for (const c of cells) {
    const x = Math.round(c.x);
    const y = Math.round(c.y);
    if (x < 0 || y < 0 || x >= n || y >= n) continue;
    set.add(y * n + x);
  }
  // Thicken diagonal steps so water cannot slip between corners.
  const list = [...set];
  for (const i of list) {
    const x = i % n;
    const y = (i - x) / n;
    for (const j of list) {
      const xj = j % n;
      const yj = (j - xj) / n;
      if (Math.abs(xj - x) === 1 && Math.abs(yj - y) === 1) set.add(y * n + xj);
    }
  }
  let top = -Infinity;
  for (const i of set) {
    const x = i % n;
    const y = (i - x) / n;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const xx = x + ox;
        const yy = y + oy;
        if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
        const j = yy * n + xx;
        top = Math.max(top, w.rock[j] + w.soil[j]);
      }
    }
  }
  for (const i of set) {
    if (w.gateId[i] > 0) continue;
    w.gateId[i] = id;
    w.gateTop[i] = top + height;
    w.plant[i] = PLANT.NONE;
  }
  w.terrainVersion++;
  return id;
}

/** Toggle the gate nearest to (x, y). Returns the gate or null. */
export function toggleGateNear(w: World, x: number, y: number, maxDist = 4): { id: number; open: boolean } | null {
  const n = w.n;
  let best = 0;
  let bd = maxDist * maxDist + 1;
  const R = Math.ceil(maxDist);
  for (let oy = -R; oy <= R; oy++) {
    for (let ox = -R; ox <= R; ox++) {
      const xx = Math.round(x) + ox;
      const yy = Math.round(y) + oy;
      if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
      const id = w.gateId[yy * n + xx];
      if (id > 0) {
        const d = ox * ox + oy * oy;
        if (d < bd) {
          bd = d;
          best = id;
        }
      }
    }
  }
  if (!best) return null;
  const g = w.gates[best - 1];
  g.open = !g.open;
  w.terrainVersion++;
  return g;
}

/** Remove every gate cell within the brush. */
export function removeGatesNear(w: World, x: number, y: number, R: number): void {
  forBrush(w, x, y, R, (i) => {
    w.gateId[i] = 0;
    w.gateTop[i] = 0;
  });
  w.terrainVersion++;
}

export function summonStorm(w: World, x: number, y: number, strength: number): void {
  const peak = 60 + 340 * strength; // mm/day at the centre
  spawnStorm(w.weather, w.climate, w.n, w.rng, peak, { x, y });
}
