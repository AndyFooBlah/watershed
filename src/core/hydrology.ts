// Slow water processes on the game calendar: rain and snow, snowmelt,
// infiltration, evaporation, transpiration, deep drainage and the slow
// sideways seep of soil water.

import { stormIntensity } from './climate.ts';
import { PLANT, SPECIES } from './params.ts';
import type { World } from './world.ts';

/** Orographic lift: higher ground catches more rain. */
function orographic(g: number): number {
  return 1 + Math.max(0, g) / 220;
}

/** Fill w.precip (m/day) from drizzle and storms. */
export function precipitationField(w: World): void {
  const n = w.n;
  const { rock, soil, precip } = w;
  const scale = w.params.rainScale / 1000;
  const drizzle = w.weather.drizzle * scale;
  for (let i = 0; i < w.size; i++) precip[i] = drizzle * orographic(rock[i] + soil[i]);
  for (const st of w.weather.storms) {
    const peak = stormIntensity(st) * scale;
    if (peak <= 0) continue;
    const R = st.radius;
    const reach = R * 2.6;
    const x0 = Math.max(0, Math.floor(st.x - reach));
    const x1 = Math.min(n - 1, Math.ceil(st.x + reach));
    const y0 = Math.max(0, Math.floor(st.y - reach));
    const y1 = Math.min(n - 1, Math.ceil(st.y + reach));
    const inv = 1 / (R * R);
    for (let y = y0; y <= y1; y++) {
      const dy = y - st.y;
      for (let x = x0; x <= x1; x++) {
        const dx = x - st.x;
        const r2 = (dx * dx + dy * dy) * inv;
        if (r2 > 6.8) continue;
        const i = y * n + x;
        precip[i] += peak * Math.exp(-r2) * orographic(rock[i] + soil[i]);
      }
    }
  }
}

export function hydrologyStep(w: World, dtDays: number): void {
  const n = w.n;
  const p = w.params;
  const area = p.cell * p.cell;
  const { rock, soil, water, sed, snow, moist, precip, plant, bio } = w;
  precipitationField(w);

  const air = w.airTemp;
  const lapse = w.climate.lapse / 100;
  const sea = p.seaLevel;
  // Warmth factor for evaporation: 0 at -5 °C, 1 at 25 °C.
  const warm = (t: number) => (t <= -5 ? 0 : (t + 5) / 30);

  let rainVol = 0;
  let evapVol = 0;
  let etVol = 0;
  let drainVol = 0;

  for (let i = 0; i < w.size; i++) {
    const g = rock[i] + soil[i];
    const T = air - lapse * (g > 0 ? g : 0);
    let d = water[i];

    // Precipitation
    const pr = precip[i] * dtDays;
    if (pr > 0) {
      rainVol += pr;
      if (T < p.snowTemp) snow[i] += pr;
      else d += pr;
    }

    // Snowmelt (degree-day)
    if (snow[i] > 0 && T > 0) {
      let m = p.meltRate * T * dtDays;
      if (m > snow[i]) m = snow[i];
      snow[i] -= m;
      d += m;
    }

    // Soil water
    const cap = p.porosity * (soil[i] < p.rootDepth ? soil[i] : p.rootDepth);
    let m = moist[i];
    if (m > cap) {
      // Soil was dug away: the water it held comes out.
      d += m - cap;
      m = cap;
    }
    if (g < sea) {
      // Seabed: always saturated, exchanges nothing.
      m = cap;
    } else if (cap > 1e-4) {
      if (d > 0 && T > -2) {
        const dry = 1 - m / cap;
        let inf = p.infilRate * dtDays * dry * dry;
        if (inf > d) inf = d;
        if (inf > cap - m) inf = cap - m;
        if (inf > 0) {
          d -= inf;
          m += inf;
        }
      }
      const sat = m / cap;
      // Evapotranspiration, driven by warmth, plants and wetness.
      const pk = plant[i];
      let use = 0.5;
      if (pk !== PLANT.NONE && pk !== PLANT.DEAD) use += SPECIES[pk].thirst * Math.min(1, bio[i]);
      if (snow[i] > 0.005) use *= 0.1;
      let et = p.etSoil * warm(T) * use * sat * dtDays;
      if (et > m) et = m;
      m -= et;
      etVol += et;
      // Deep drainage to groundwater
      const dr = p.deepDrain * sat * sat * dtDays;
      m -= dr;
      drainVol += dr;
      if (m < 0) m = 0;
    } else {
      m = 0;
    }
    moist[i] = m;

    // Open-water evaporation (not from the sea itself).
    if (d > 0 && g >= sea) {
      let e = p.evapWater * warm(T) * dtDays;
      if (e > d) e = d;
      d -= e;
      evapVol += e;
    }

    // A dried-out puddle leaves its sediment behind.
    if (d < 1e-5) {
      if (sed[i] > 0) {
        soil[i] += sed[i];
        sed[i] = 0;
      }
      d = 0;
    }
    water[i] = d;
  }

  // Standing or flowing water soaks into the banks beside it: this is what
  // makes a ditch irrigate the field next to it.
  const seep = p.bankSeep * dtDays;
  if (seep > 0) {
    const pr = p.porosity;
    const rd = p.rootDepth;
    for (let y = 1; y < n - 1; y++) {
      for (let x = 1; x < n - 1; x++) {
        const i = y * n + x;
        let d = water[i];
        if (d < 0.02 || rock[i] + soil[i] < sea) continue;
        for (let k = 0; k < 4; k++) {
          const j = k === 0 ? i - 1 : k === 1 ? i + 1 : k === 2 ? i - n : i + n;
          if (water[j] > 0.02) continue;
          const cj = pr * (soil[j] < rd ? soil[j] : rd);
          if (cj < 1e-3) continue;
          const room = cj - moist[j];
          if (room <= 0) continue;
          let a = seep * (room / cj);
          if (a > room) a = room;
          if (a > d * 0.25) a = d * 0.25;
          moist[j] += a;
          d -= a;
        }
        water[i] = d;
      }
    }
  }

  // Sideways seep of soil water toward drier neighbours.
  const k = Math.min(0.24, p.lateralFlow * dtDays);
  if (k > 0) {
    const delta = w.scratch;
    delta.fill(0);
    const pr = p.porosity;
    const rd = p.rootDepth;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        const ci = pr * (soil[i] < rd ? soil[i] : rd);
        if (ci < 1e-4) continue;
        const si = moist[i] / ci;
        if (x < n - 1) {
          const j = i + 1;
          const cj = pr * (soil[j] < rd ? soil[j] : rd);
          if (cj >= 1e-4) {
            const f = k * (si - moist[j] / cj) * (ci < cj ? ci : cj) * 0.5;
            delta[i] -= f;
            delta[j] += f;
          }
        }
        if (y < n - 1) {
          const j = i + n;
          const cj = pr * (soil[j] < rd ? soil[j] : rd);
          if (cj >= 1e-4) {
            const f = k * (si - moist[j] / cj) * (ci < cj ? ci : cj) * 0.5;
            delta[i] -= f;
            delta[j] += f;
          }
        }
      }
    }
    for (let i = 0; i < w.size; i++) {
      const v = moist[i] + delta[i];
      moist[i] = v > 0 ? v : 0;
    }
  }

  w.ledger.rain += rainVol * area;
  w.ledger.evaporated += evapVol * area;
  w.ledger.transpired += etVol * area;
  w.ledger.drained += drainVol * area;
}
