// Plants: grow when the soil is wet enough and it is warm, wilt and die when
// it stays too dry (or too flooded) for too long, and spread to neighbours.

import { PLANT, SPECIES } from './params.ts';
import type { World } from './world.ts';

const DEAD_DECAY = 0.06; // per day

export function plantStep(w: World, dt: number): void {
  const n = w.n;
  const p = w.params;
  const { plant, bio, stress, moist, water, soil, rock, snow } = w;
  const rng = w.rng;
  const air = w.airTemp;
  const lapse = w.climate.lapse / 100;

  for (let i = 0; i < w.size; i++) {
    const k = plant[i];
    const g = rock[i] + soil[i];
    const T = air - lapse * (g > 0 ? g : 0);
    const cap = p.porosity * (soil[i] < p.rootDepth ? soil[i] : p.rootDepth);
    const sat = cap > 1e-4 ? moist[i] / cap : 0;
    const d = water[i];

    if (k === PLANT.NONE) {
      // Wind-blown seed takes on bare, damp ground; reeds on wet margins.
      if (soil[i] < 0.1 || snow[i] > 0.01 || T < 5 || g < p.seaLevel) continue;
      const r = rng.next();
      if (d < 0.02) {
        if (sat > 0.25 && r < 0.005 * dt) plantAt(w, i, PLANT.GRASS, 0.05);
      } else if (d < 0.8 && r < 0.01 * dt) {
        plantAt(w, i, PLANT.REED, 0.05);
      }
      continue;
    }
    if (k === PLANT.DEAD) {
      bio[i] -= DEAD_DECAY * dt;
      if (bio[i] <= 0) {
        plant[i] = PLANT.NONE;
        bio[i] = 0;
        stress[i] = 0;
      }
      continue;
    }

    const sp = SPECIES[k];
    if (T < sp.frostKill) {
      kill(w, i);
      continue;
    }
    let stressed = false;
    if (d > sp.drownDepth) {
      stress[i] += dt * 1.5;
      stressed = true;
    } else if (snow[i] > 0.01 || T < sp.minTemp) {
      // Dormant: neither grows nor suffers.
    } else if (sat < sp.needSat) {
      stress[i] += dt * (1 + (sp.needSat - sat) / sp.needSat);
      if (!(k === PLANT.CROP && bio[i] >= 1)) bio[i] = Math.max(0.02, bio[i] - 0.01 * dt);
      stressed = true;
    } else {
      const vigour = Math.min(1, 0.3 + (sat - sp.needSat) / 0.25);
      const warmth = Math.min(1, (T - sp.minTemp) / 8);
      bio[i] = Math.min(1, bio[i] + sp.grow * dt * vigour * warmth);
      stress[i] = Math.max(0, stress[i] - 2 * dt);
    }
    if (stress[i] > sp.tolerance) {
      kill(w, i);
      continue;
    }

    if (!stressed && sp.spread > 0 && bio[i] > 0.5 && rng.next() < sp.spread * dt) {
      const x = i % n;
      const y = (i - x) / n;
      const tx = x + rng.int(5) - 2;
      const ty = y + rng.int(5) - 2;
      if (tx < 0 || ty < 0 || tx >= n || ty >= n) continue;
      const j = ty * n + tx;
      const pj = plant[j];
      const dj = water[j];
      if (soil[j] < 0.1 || rock[j] + soil[j] < p.seaLevel) continue;
      if (k === PLANT.GRASS) {
        if (pj === PLANT.NONE && dj < 0.05) plantAt(w, j, PLANT.GRASS, 0.05);
      } else if (k === PLANT.TREE) {
        if ((pj === PLANT.NONE || pj === PLANT.GRASS) && dj < 0.05 && soil[j] > 0.3) plantAt(w, j, PLANT.TREE, 0.05);
      } else if (k === PLANT.REED) {
        const cj = p.porosity * Math.min(soil[j], p.rootDepth);
        const wet = dj > 0.02 || (cj > 1e-4 && moist[j] / cj > 0.8);
        if ((pj === PLANT.NONE || pj === PLANT.GRASS) && wet && dj < 1.2) plantAt(w, j, PLANT.REED, 0.05);
      }
    }
  }
  w.plantVersion++;
}

export function plantAt(w: World, i: number, kind: number, b: number): void {
  w.plant[i] = kind;
  w.bio[i] = b;
  w.stress[i] = 0;
}

export function kill(w: World, i: number): void {
  w.plant[i] = PLANT.DEAD;
  w.bio[i] = 0.6;
  w.stress[i] = 0;
}
