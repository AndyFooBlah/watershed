// Hydraulic erosion (sediment capacity model) and thermal slumping of soil.

import { PLANT, SPECIES } from './params.ts';
import type { World } from './world.ts';

/** Per-tick erosion and deposition driven by flowing water. */
export function erosionStep(w: World): void {
  const n = w.n;
  const p = w.params;
  const L = p.cell;
  const { rock, soil, water, sed, vx, vy, plant, bio, gateId } = w;
  const kCap = p.kCapacity * p.erosion;
  const kE = p.kErode;
  const kD = p.kDeposit;
  const maxE = p.maxErodePerTick * p.erosion;
  const rockF = p.rockErodeFactor;
  const sea = p.seaLevel;
  const inv2L = 1 / (2 * L);

  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x;
      const d = water[i];
      if (d < 1e-4) continue;
      const s = sed[i];
      const g = rock[i] + soil[i];
      const gx = (rock[i + 1] + soil[i + 1] - rock[i - 1] - soil[i - 1]) * inv2L;
      const gy = (rock[i + n] + soil[i + n] - rock[i - n] - soil[i - n]) * inv2L;
      const g2 = gx * gx + gy * gy;
      let sin = Math.sqrt(g2 / (1 + g2));
      if (sin < 0.004) sin = 0.004;
      const speed = Math.sqrt(vx[i] * vx[i] + vy[i] * vy[i]);
      // Thin films and deep still water carry little.
      const ramp = d < 0.05 ? d / 0.05 : 1;
      let cap = kCap * speed * sin * ramp;
      const pk = plant[i];
      if (pk !== 0 && pk !== PLANT.DEAD) cap *= 1 - SPECIES[pk].protect * Math.min(1, bio[i]);
      // Below sea level the current dies away.
      if (g < sea) cap *= 0.3;

      if (cap > s) {
        if (gateId[i] > 0) continue; // gate sills are concrete
        let amt = kE * (cap - s);
        if (amt > maxE) amt = maxE;
        const fromSoil = amt < soil[i] ? amt : soil[i];
        soil[i] -= fromSoil;
        let taken = fromSoil;
        if (fromSoil < amt) {
          const r = (amt - fromSoil) * rockF;
          rock[i] -= r;
          taken += r;
        }
        sed[i] = s + taken;
      } else {
        let amt = kD * (s - cap);
        // Never build a deposit above the water surface.
        if (amt > d * 0.5) amt = d * 0.5;
        soil[i] += amt;
        sed[i] = s - amt;
      }
    }
  }
}

/** Soil slumps when a slope is steeper than its angle of repose. */
export function thermalStep(w: World): void {
  const n = w.n;
  const p = w.params;
  const { rock, soil, water, gateId } = w;
  const delta = w.scratch;
  delta.fill(0);
  const tDry = p.talusDry;
  const tWet = p.talusWet;
  const rate = 0.2;
  let moved = false;

  const pair = (i: number, j: number) => {
    const gi = rock[i] + soil[i];
    const gj = rock[j] + soil[j];
    const diff = gi - gj;
    const ad = diff > 0 ? diff : -diff;
    const wet = water[i] > 0.05 || water[j] > 0.05;
    const talus = wet ? tWet : tDry;
    if (ad <= talus) return;
    const hi = diff > 0 ? i : j;
    const lo = diff > 0 ? j : i;
    if (gateId[hi] > 0) return;
    let m = rate * (ad - talus) * 0.5;
    const avail = soil[hi] * 0.25;
    if (m > avail) m = avail;
    if (m <= 0) return;
    delta[hi] -= m;
    delta[lo] += m;
    moved = true;
  };

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      if (x < n - 1) pair(i, i + 1);
      if (y < n - 1) pair(i, i + n);
    }
  }
  if (!moved) return;
  for (let i = 0; i < w.size; i++) {
    if (delta[i] !== 0) {
      let s = soil[i] + delta[i];
      if (s < 0) s = 0;
      soil[i] = s;
    }
  }
}
