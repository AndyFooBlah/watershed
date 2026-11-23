// Shallow water on a heightfield: the "virtual pipes" model (O'Brien & Hodgins
// 1995; Mei, Decaudin & Hu 2007) with Manning friction, plus conservative
// sediment transport that rides along the same pipe fluxes.

import { G } from './params.ts';
import type { World } from './world.ts';

const MAX_SPEED = 9; // m/s, clamp for erosion stability
const FLUX_MEMORY = 0.995;

export function waterStep(w: World): void {
  const n = w.n;
  const p = w.params;
  const L = p.cell;
  const dt = p.dt;
  const area = L * L;
  const { rock, soil, fL, fR, fT, fB, surf, gateId, gateTop, gates, vx, vy } = w;
  const water = w.water;
  const sed = w.sed;
  const water2 = w.water2;
  const sed2 = w.sed2;
  const outC = w.scratch;
  const A = dt * G * L;
  const fricBase = (dt * G * p.manningN * p.manningN) / L;
  const open = p.boundary === 'open';
  const sea = p.seaLevel;

  // Water surface, with closed gates acting as walls.
  for (let i = 0; i < w.size; i++) {
    let h = rock[i] + soil[i] + water[i];
    const gid = gateId[i];
    if (gid > 0 && !gates[gid - 1].open && gateTop[i] > h) h = gateTop[i];
    surf[i] = h;
  }

  // 1. Update outflow fluxes.
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const d = water[i];
      if (d <= 1e-7) {
        fL[i] = 0; fR[i] = 0; fT[i] = 0; fB[i] = 0;
        continue;
      }
      const h = surf[i];
      const edgeH = open ? Math.max(sea, rock[i] + soil[i] - 1) : Infinity;
      const hl = x > 0 ? surf[i - 1] : edgeH;
      const hr = x < n - 1 ? surf[i + 1] : edgeH;
      const ht = y > 0 ? surf[i - n] : edgeH;
      const hb = y < n - 1 ? surf[i + n] : edgeH;
      const dd = d > 1e-3 ? d : 1e-3;
      const c = fricBase / (dd * dd * Math.cbrt(dd));
      let fl = fL[i] * FLUX_MEMORY + A * (h - hl);
      fl = fl > 0 ? fl / (1 + c * fl) : 0;
      let fr = fR[i] * FLUX_MEMORY + A * (h - hr);
      fr = fr > 0 ? fr / (1 + c * fr) : 0;
      let ft = fT[i] * FLUX_MEMORY + A * (h - ht);
      ft = ft > 0 ? ft / (1 + c * ft) : 0;
      let fb = fB[i] * FLUX_MEMORY + A * (h - hb);
      fb = fb > 0 ? fb / (1 + c * fb) : 0;
      const sum = fl + fr + ft + fb;
      const maxOut = (d * area) / dt;
      if (sum > maxOut) {
        const k = maxOut / sum;
        fl *= k; fr *= k; ft *= k; fb *= k;
      }
      fL[i] = fl; fR[i] = fr; fT[i] = ft; fB[i] = fb;
    }
  }

  // Fraction of a cell's contents that leaves per unit flux.
  for (let i = 0; i < w.size; i++) {
    const d = water[i];
    outC[i] = d > 1e-7 ? dt / (d * area) : 0;
  }

  // 2. Move water and sediment; derive velocities.
  let edgeOut = 0;
  let edgeSed = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const inL = x > 0 ? fR[i - 1] : 0;
      const inR = x < n - 1 ? fL[i + 1] : 0;
      const inT = y > 0 ? fB[i - n] : 0;
      const inB = y < n - 1 ? fT[i + n] : 0;
      const oL = fL[i];
      const oR = fR[i];
      const oT = fT[i];
      const oB = fB[i];
      const out = oL + oR + oT + oB;
      const dOld = water[i];
      let dNew = dOld + (dt * (inL + inR + inT + inB - out)) / area;
      if (dNew < 0) dNew = 0;
      water2[i] = dNew;

      let sIn = 0;
      if (inL > 0) sIn += sed[i - 1] * outC[i - 1] * inL;
      if (inR > 0) sIn += sed[i + 1] * outC[i + 1] * inR;
      if (inT > 0) sIn += sed[i - n] * outC[i - n] * inT;
      if (inB > 0) sIn += sed[i + n] * outC[i + n] * inB;
      const s = sed[i];
      const leave = s * outC[i];
      sed2[i] = s - leave * out + sIn;

      // Off-map losses (fluxes pointing outward at the border).
      if (x === 0 && oL > 0) { edgeOut += oL * dt; edgeSed += leave * oL; }
      if (x === n - 1 && oR > 0) { edgeOut += oR * dt; edgeSed += leave * oR; }
      if (y === 0 && oT > 0) { edgeOut += oT * dt; edgeSed += leave * oT; }
      if (y === n - 1 && oB > 0) { edgeOut += oB * dt; edgeSed += leave * oB; }

      const dAvg = 0.5 * (dOld + dNew);
      if (dAvg > 1e-4) {
        let u = (0.5 * (inL - oL + oR - inR)) / (L * dAvg);
        let v = (0.5 * (inT - oT + oB - inB)) / (L * dAvg);
        if (u > MAX_SPEED) u = MAX_SPEED; else if (u < -MAX_SPEED) u = -MAX_SPEED;
        if (v > MAX_SPEED) v = MAX_SPEED; else if (v < -MAX_SPEED) v = -MAX_SPEED;
        vx[i] = u;
        vy[i] = v;
      } else {
        vx[i] = 0;
        vy[i] = 0;
      }
    }
  }
  w.ledger.outflow += edgeOut;
  w.ledger.sedimentToSea += edgeSed * area;

  w.water = water2;
  w.water2 = water;
  w.sed = sed2;
  w.sed2 = sed;

  if (open) holdSea(w);
}

/** Edge cells below sea level are open ocean: hold their surface at sea level. */
function holdSea(w: World): void {
  const n = w.n;
  const sea = w.params.seaLevel;
  const area = w.params.cell * w.params.cell;
  const { rock, soil, water, sed } = w;
  let exch = 0;
  let sedLost = 0;
  const fix = (i: number) => {
    const g = rock[i] + soil[i];
    if (g >= sea) return;
    const target = sea - g;
    exch += target - water[i];
    water[i] = target;
    sedLost += sed[i];
    sed[i] = 0;
  };
  for (let x = 0; x < n; x++) {
    fix(x);
    fix((n - 1) * n + x);
  }
  for (let y = 1; y < n - 1; y++) {
    fix(y * n);
    fix(y * n + n - 1);
  }
  w.ledger.seaExchange += exch * area;
  w.ledger.sedimentToSea += sedLost * area;
}
