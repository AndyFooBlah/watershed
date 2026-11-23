// Per-cell colours for the land and water surfaces.

import { PLANT, SPECIES } from '../core/params.ts';
import type { World } from '../core/world.ts';

export type Overlay = 'none' | 'moisture' | 'soil' | 'elevation' | 'flow' | 'health';

export const OVERLAYS: { id: Overlay; label: string }[] = [
  { id: 'none', label: 'Natural' },
  { id: 'moisture', label: 'Soil moisture' },
  { id: 'health', label: 'Plant health' },
  { id: 'flow', label: 'Water speed' },
  { id: 'soil', label: 'Soil depth' },
  { id: 'elevation', label: 'Contours' },
];

type RGB = [number, number, number];
const ROCK: RGB = [0.47, 0.45, 0.42];
const SOIL_DRY: RGB = [0.66, 0.55, 0.38];
const SOIL_WET: RGB = [0.33, 0.25, 0.17];
const SAND: RGB = [0.84, 0.77, 0.56];
const GRASS: RGB = [0.36, 0.56, 0.2];
const GRASS_DRY: RGB = [0.7, 0.64, 0.33];
const FOREST: RGB = [0.17, 0.32, 0.14];
const CROP_YOUNG: RGB = [0.42, 0.68, 0.24];
const CROP_RIPE: RGB = [0.9, 0.72, 0.24];
const REED: RGB = [0.44, 0.52, 0.28];
const DEAD: RGB = [0.52, 0.43, 0.31];
const SNOW: RGB = [0.95, 0.97, 1.0];

function mix(out: RGB, a: RGB, b: RGB, t: number): RGB {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
}

const tmp: RGB = [0, 0, 0];
const base: RGB = [0, 0, 0];

function ramp(stops: RGB[], t: number, out: RGB): RGB {
  const x = Math.max(0, Math.min(0.9999, t)) * (stops.length - 1);
  const k = Math.floor(x);
  return mix(out, stops[k], stops[k + 1], x - k);
}

const MOIST_RAMP: RGB[] = [[0.82, 0.7, 0.48], [0.62, 0.72, 0.5], [0.3, 0.62, 0.72], [0.12, 0.3, 0.75]];
const SOIL_RAMP: RGB[] = [[0.75, 0.3, 0.25], [0.85, 0.65, 0.35], [0.55, 0.42, 0.25], [0.3, 0.2, 0.12]];
const HEALTH_RAMP: RGB[] = [[0.85, 0.2, 0.15], [0.9, 0.7, 0.2], [0.3, 0.7, 0.25]];
const HYPSO: RGB[] = [[0.35, 0.55, 0.35], [0.65, 0.7, 0.45], [0.8, 0.7, 0.5], [0.65, 0.55, 0.45], [0.92, 0.92, 0.92]];

export function terrainColors(w: World, overlay: Overlay, out: Float32Array): void {
  const n = w.n;
  const { rock, soil, moist, plant, bio, stress, snow, water } = w;
  const p = w.params;
  for (let i = 0; i < w.size; i++) {
    const g = rock[i] + soil[i];
    const s = soil[i];
    const cap = p.porosity * (s < p.rootDepth ? s : p.rootDepth);
    const sat = cap > 1e-4 ? moist[i] / cap : 0;
    const c = base;

    if (overlay === 'moisture') {
      if (cap < 0.01) mix(c, ROCK, ROCK, 0);
      else ramp(MOIST_RAMP, sat, c);
    } else if (overlay === 'soil') {
      ramp(SOIL_RAMP, Math.min(1, s / 3), c);
    } else if (overlay === 'elevation') {
      ramp(HYPSO, Math.max(0, g) / 320, c);
      const x = i % n;
      const band = Math.floor(g / 10);
      const right = x < n - 1 ? Math.floor((rock[i + 1] + soil[i + 1]) / 10) : band;
      const down = i + n < w.size ? Math.floor((rock[i + n] + soil[i + n]) / 10) : band;
      if (right !== band || down !== band) {
        const k = band % 5 === 0 ? 0.45 : 0.72;
        c[0] *= k; c[1] *= k; c[2] *= k;
      }
    } else {
      // Natural colours, also the base for 'health' and 'flow'.
      if (g < 1.2 && g > -3) mix(c, SAND, SAND, 0);
      else mix(c, SOIL_DRY, SOIL_WET, Math.min(1, sat * 1.2));
      if (s < 0.25) mix(c, ROCK, c, s / 0.25);
      const k = plant[i];
      if (k !== PLANT.NONE) {
        const b = Math.min(1, bio[i]);
        if (overlay === 'health') {
          if (k === PLANT.DEAD) mix(c, c, DEAD, 0.9);
          else {
            const sp = SPECIES[k];
            ramp(HEALTH_RAMP, 1 - Math.min(1, stress[i] / sp.tolerance), tmp);
            mix(c, c, tmp, 0.35 + 0.6 * b);
          }
        } else if (k === PLANT.GRASS) {
          mix(tmp, GRASS, GRASS_DRY, Math.min(1, stress[i] / 8));
          mix(c, c, tmp, 0.25 + 0.7 * b);
        } else if (k === PLANT.TREE) {
          mix(c, c, FOREST, 0.35 + 0.6 * b);
        } else if (k === PLANT.CROP) {
          if (b >= 1) mix(tmp, CROP_RIPE, CROP_RIPE, 0);
          else mix(tmp, CROP_YOUNG, CROP_RIPE, Math.max(0, (b - 0.6) / 0.4));
          mix(tmp, tmp, GRASS_DRY, Math.min(1, stress[i] / 6) * 0.7);
          mix(c, c, tmp, 0.3 + 0.7 * Math.min(1, b * 1.5));
          // Furrows
          const x = i % n;
          const y = (i - x) / n;
          if ((x + y) % 2 === 0) { c[0] *= 0.86; c[1] *= 0.86; c[2] *= 0.86; }
        } else if (k === PLANT.REED) {
          mix(c, c, REED, 0.3 + 0.6 * b);
        } else if (k === PLANT.DEAD) {
          mix(c, c, DEAD, 0.6 * b + 0.2);
        }
      }
    }
    // Snow cover on every overlay except moisture/soil, which would hide.
    const sn = snow[i];
    if (sn > 0.002 && overlay !== 'moisture' && overlay !== 'soil') {
      mix(c, c, SNOW, Math.min(1, sn / 0.04));
    }
    // Wet sheen on soaked ground just above the water line.
    if (overlay === 'none' && water[i] > 0.005 && water[i] < 0.05) {
      c[0] *= 0.82; c[1] *= 0.86; c[2] *= 0.92;
    }
    const o = i * 3;
    out[o] = c[0];
    out[o + 1] = c[1];
    out[o + 2] = c[2];
  }
}

const DEEP: RGB = [0.05, 0.2, 0.37];
const SHALLOW: RGB = [0.2, 0.47, 0.6];
const MUD: RGB = [0.5, 0.4, 0.26];
const FOAM: RGB = [0.9, 0.95, 0.97];
const ICE: RGB = [0.82, 0.9, 0.96];
const SPEED_RAMP: RGB[] = [[0.15, 0.25, 0.75], [0.15, 0.75, 0.8], [0.95, 0.85, 0.2], [0.95, 0.3, 0.15]];

/** Colour and opacity of the water surface at one cell. */
export function waterColor(w: World, i: number, overlay: Overlay, out: Float32Array, o: number): void {
  const d = w.water[i];
  const c = base;
  const speed = Math.hypot(w.vx[i], w.vy[i]);
  if (overlay === 'flow') {
    ramp(SPEED_RAMP, speed / 4, c);
  } else {
    mix(c, SHALLOW, DEEP, 1 - Math.exp(-d / 2.5));
    const conc = d > 1e-4 ? w.sed[i] / d : 0;
    mix(c, c, MUD, Math.min(0.85, conc * 120));
    if (speed > 2) mix(c, c, FOAM, Math.min(0.55, (speed - 2) / 5));
    const T = w.tempAt(i);
    if (T < -1 && speed < 1) mix(c, c, ICE, Math.min(0.8, (-1 - T) / 5));
  }
  out[o] = c[0];
  out[o + 1] = c[1];
  out[o + 2] = c[2];
  out[o + 3] = 0.42 + 0.5 * (1 - Math.exp(-d / 1.2));
}
