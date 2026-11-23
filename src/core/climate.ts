// Climate: four seasons of temperature, rainfall and storminess, smoothly
// blended through the year, plus moving storm cells.

import type { Rng } from './rng.ts';

export interface Season {
  name: string;
  /** Mean air temperature at sea level, °C. */
  temp: number;
  /** Mean precipitation, mm per day (game-scaled). */
  rain: number;
  /** Storms per day. */
  storms: number;
}

export interface Climate {
  preset: string;
  /** Days in a game year; each season is a quarter of it. */
  yearDays: number;
  seasons: [Season, Season, Season, Season];
  /** Temperature drop per 100 m of elevation, °C. */
  lapse: number;
  /** Direction storms travel toward, degrees (0 = east, 90 = south). */
  windDeg: number;
  /** Storm radius in cells. */
  stormRadius: number;
  /** Day-to-day temperature noise, °C. */
  tempNoise: number;
  // Player knobs
  rainMult: number;
  tempOffset: number;
  stormMult: number;
}

const S = (name: string, temp: number, rain: number, storms: number): Season => ({ name, temp, rain, storms });

export const CLIMATE_PRESETS: Record<string, { label: string; note: string; climate: Omit<Climate, 'preset' | 'rainMult' | 'tempOffset' | 'stormMult'> }> = {
  temperate: {
    label: 'Temperate',
    note: 'Rain in every season, snowy winters on the peaks, spring melt.',
    climate: {
      yearDays: 96, lapse: 1.6, windDeg: 60, stormRadius: 34, tempNoise: 3,
      seasons: [S('Spring', 11, 5, 0.45), S('Summer', 21, 3, 0.3), S('Autumn', 12, 5, 0.5), S('Winter', 1, 4, 0.4)],
    },
  },
  mediterranean: {
    label: 'Mediterranean',
    note: 'Wet mild winters, long hot dry summers. Irrigate or lose the crops.',
    climate: {
      yearDays: 96, lapse: 1.6, windDeg: 45, stormRadius: 36, tempNoise: 2.5,
      seasons: [S('Spring', 15, 2.5, 0.25), S('Summer', 27, 0.2, 0.03), S('Autumn', 18, 3, 0.35), S('Winter', 9, 7, 0.6)],
    },
  },
  monsoon: {
    label: 'Monsoon',
    note: 'A dry half-year, then torrential summer storms and floods.',
    climate: {
      yearDays: 96, lapse: 1.4, windDeg: 100, stormRadius: 40, tempNoise: 2,
      seasons: [S('Pre-monsoon', 28, 0.6, 0.08), S('Monsoon', 26, 14, 1.4), S('Retreat', 23, 3, 0.35), S('Dry', 18, 0.3, 0.04)],
    },
  },
  alpine: {
    label: 'Alpine',
    note: 'Long frozen winters build a snowpack; the thaw sends a flood down the valley.',
    climate: {
      yearDays: 96, lapse: 2.2, windDeg: 80, stormRadius: 34, tempNoise: 3,
      seasons: [S('Spring', 7, 4, 0.35), S('Summer', 17, 4, 0.4), S('Autumn', 6, 4, 0.4), S('Winter', -7, 5, 0.5)],
    },
  },
  arid: {
    label: 'Arid',
    note: 'Almost no rain, then rare violent cloudbursts and flash floods.',
    climate: {
      yearDays: 96, lapse: 1.6, windDeg: 20, stormRadius: 24, tempNoise: 3,
      seasons: [S('Spring', 20, 0.4, 0.06), S('Summer', 32, 0.6, 0.08), S('Autumn', 22, 0.5, 0.07), S('Winter', 11, 0.6, 0.06)],
    },
  },
};

export function makeClimate(preset: string): Climate {
  const p = CLIMATE_PRESETS[preset] ?? CLIMATE_PRESETS.temperate;
  return {
    preset,
    ...structuredClone(p.climate),
    rainMult: 1,
    tempOffset: 0,
    stormMult: 1,
  };
}

/** Season values blended smoothly; each season's value peaks mid-season. */
export function seasonal(c: Climate, day: number): { temp: number; rain: number; storms: number; season: number; seasonDay: number } {
  const len = c.yearDays / 4;
  const d = ((day % c.yearDays) + c.yearDays) % c.yearDays;
  const season = Math.floor(d / len);
  const pos = d / len - 0.5; // 0 at the middle of season 0
  const k = Math.floor(pos);
  const t = pos - k;
  const a = c.seasons[((k % 4) + 4) % 4];
  const b = c.seasons[(((k + 1) % 4) + 4) % 4];
  const w = 0.5 - 0.5 * Math.cos(Math.PI * t);
  return {
    temp: a.temp + (b.temp - a.temp) * w,
    rain: a.rain + (b.rain - a.rain) * w,
    storms: a.storms + (b.storms - a.storms) * w,
    season,
    seasonDay: Math.floor(d - season * len) + 1,
  };
}

export interface Storm {
  x: number; // cells
  y: number;
  vx: number; // cells per day
  vy: number;
  radius: number;
  /** Peak rain rate at the centre, mm/day (before rainScale). */
  peak: number;
  age: number; // days
  life: number;
  summoned: boolean;
}

export interface WeatherState {
  storms: Storm[];
  /** Today's temperature anomaly, °C. */
  anomaly: number;
  /** Drizzle rate now, mm/day (before orography). */
  drizzle: number;
  /** Air temperature at sea level now, °C. */
  airTemp: number;
  drought: boolean;
}

export function newWeather(): WeatherState {
  return { storms: [], anomaly: 0, drizzle: 0, airTemp: 10, drought: false };
}

const STORM_SPEED = 70; // cells per day
const STORM_LIFE = 2.2; // days

/** Fraction of mean rain that comes from storms when storms are expected. */
const STORM_SHARE = 0.7;

export function stormIntensity(s: Storm): number {
  return s.peak * Math.sin(Math.PI * Math.min(1, s.age / s.life));
}

export function spawnStorm(w: WeatherState, c: Climate, n: number, rng: Rng, peak: number, at?: { x: number; y: number }): Storm {
  const ang = (c.windDeg * Math.PI) / 180;
  const vx = Math.cos(ang) * STORM_SPEED;
  const vy = Math.sin(ang) * STORM_SPEED;
  let x: number;
  let y: number;
  if (at) {
    x = at.x;
    y = at.y;
  } else {
    // Start upwind of a random point on the map so the storm crosses it.
    const tx = rng.range(0.1, 0.9) * n;
    const ty = rng.range(0.1, 0.9) * n;
    const back = rng.range(0.25, 0.6) * STORM_SPEED * STORM_LIFE;
    x = tx - Math.cos(ang) * back;
    y = ty - Math.sin(ang) * back;
  }
  const s: Storm = {
    x, y,
    // Summoned storms linger over the spot they were called to.
    vx: vx * rng.range(0.7, 1.3) * (at ? 0.2 : 1),
    vy: vy * rng.range(0.7, 1.3) * (at ? 0.2 : 1),
    radius: c.stormRadius * rng.range(0.7, 1.3) * (n / 256),
    peak,
    age: at ? STORM_LIFE * 0.3 : 0,
    life: STORM_LIFE * rng.range(0.7, 1.3),
    summoned: !!at,
  };
  w.storms.push(s);
  return s;
}

/** Advance weather by dtDays and return today's seasonal values. */
export function weatherStep(w: WeatherState, c: Climate, n: number, day: number, dtDays: number, rng: Rng): void {
  const s = seasonal(c, day);
  // Temperature anomaly: AR(1) noise with a ~3 day memory.
  const keep = Math.exp(-dtDays / 3);
  w.anomaly = w.anomaly * keep + c.tempNoise * Math.sqrt(1 - keep * keep) * rng.normal();
  w.airTemp = s.temp + w.anomaly + c.tempOffset;

  const rainMean = w.drought ? 0 : s.rain * c.rainMult;
  const stormRate = s.storms * c.stormMult;
  const share = stormRate > 0.01 ? STORM_SHARE : 0;
  w.drizzle = rainMean * (1 - share);

  if (!w.drought && stormRate > 0 && rng.next() < stormRate * dtDays) {
    // Size the storm so storms deliver `share` of the mean on average:
    // a storm integrates to 2·peak·R²·life (gaussian × sine ramp).
    const R = c.stormRadius * (n / 256);
    const peak = (share * rainMean * n * n) / (stormRate * 2 * R * R * STORM_LIFE);
    spawnStorm(w, c, n, rng, peak * rng.range(0.6, 1.5));
  }

  for (const st of w.storms) {
    st.age += dtDays;
    st.x += st.vx * dtDays;
    st.y += st.vy * dtDays;
  }
  const margin = 3;
  w.storms = w.storms.filter(
    (st) => st.age < st.life && st.x > -margin * st.radius && st.y > -margin * st.radius && st.x < n + margin * st.radius && st.y < n + margin * st.radius,
  );
}
