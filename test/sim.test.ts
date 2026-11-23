import { describe, expect, it } from 'vitest';
import { makeClimate } from '../src/core/climate.ts';
import { PLANT } from '../src/core/params.ts';
import { generateWorld } from '../src/core/terrain.ts';
import { applyBrush, buildGate, toggleGateNear } from '../src/core/tools.ts';
import { World } from '../src/core/world.ts';

/** A dry, still world: no rain, no evaporation, no soil uptake, walled edges. */
function lab(n = 32, extra: Partial<World['params']> = {}): World {
  const climate = makeClimate('temperate');
  climate.rainMult = 0;
  climate.stormMult = 0;
  climate.tempNoise = 0;
  const w = new World(n, {
    seed: 3,
    climate,
    params: {
      boundary: 'closed', evapWater: 0, etSoil: 0, infilRate: 0, deepDrain: 0, lateralFlow: 0, bankSeep: 0,
      erosion: 0, ...extra,
    },
  });
  w.soil.fill(1);
  return w;
}

const sum = (a: Float32Array) => a.reduce((s, v) => s + v, 0);

describe('water', () => {
  it('conserves volume in a closed basin', () => {
    const w = lab();
    for (let y = 0; y < w.n; y++) for (let x = 0; x < w.n; x++) w.rock[y * w.n + x] = 0.05 * x + 0.02 * y;
    for (let i = 0; i < w.size; i++) w.water[i] = 0.5;
    const v0 = sum(w.water);
    for (let k = 0; k < 3000; k++) w.step();
    expect(Math.abs(sum(w.water) - v0) / v0).toBeLessThan(1e-4);
  });

  it('runs downhill and settles flat', () => {
    const w = lab();
    for (let y = 0; y < w.n; y++) for (let x = 0; x < w.n; x++) w.rock[y * w.n + x] = 0.3 * x;
    // Pour a block of water at the high end.
    for (let y = 0; y < w.n; y++) for (let x = w.n - 6; x < w.n; x++) w.water[y * w.n + x] = 4;
    for (let k = 0; k < 6000; k++) w.step();
    const low = w.water[16 * w.n + 1];
    const high = w.water[16 * w.n + w.n - 2];
    expect(low).toBeGreaterThan(1);
    expect(high).toBeLessThan(low);
    // Surface is level once it settles.
    const s1 = w.rock[16 * w.n + 1] + w.soil[16 * w.n + 1] + low;
    const s2 = w.rock[16 * w.n + 5] + w.soil[16 * w.n + 5] + w.water[16 * w.n + 5];
    expect(Math.abs(s1 - s2)).toBeLessThan(0.05);
  });

  it('a closed gate holds water back, an open one lets it through', () => {
    const w = lab(32);
    // A channel along x with a gate across it at x = 16.
    for (let y = 0; y < w.n; y++) for (let x = 0; x < w.n; x++) w.rock[y * w.n + x] = y >= 14 && y <= 17 ? 0 : 10;
    for (let y = 14; y <= 17; y++) for (let x = 0; x < 10; x++) w.water[y * w.n + x] = 3;
    buildGate(w, [14, 15, 16, 17].map((y) => ({ x: 16, y })));
    for (let k = 0; k < 2000; k++) w.step();
    const beyond = () => {
      let v = 0;
      for (let y = 14; y <= 17; y++) for (let x = 18; x < w.n; x++) v += w.water[y * w.n + x];
      return v;
    };
    expect(beyond()).toBeLessThan(1e-3);
    const g = toggleGateNear(w, 16, 15);
    expect(g?.open).toBe(true);
    for (let k = 0; k < 2000; k++) w.step();
    expect(beyond()).toBeGreaterThan(5);
  });
});

describe('erosion', () => {
  it('moves soil downstream without creating or losing any', () => {
    const w = lab(32, { erosion: 1 });
    for (let y = 0; y < w.n; y++) for (let x = 0; x < w.n; x++) w.rock[y * w.n + x] = 0.4 * (w.n - x);
    w.soil.fill(2);
    const s0 = sum(w.soil) + sum(w.sed);
    // A steady stream down the slope.
    w.springs.push({ x: w.n - 2, y: 16, rate: 20 });
    w.params.boundary = 'closed';
    for (let k = 0; k < 4000; k++) w.step();
    const s1 = sum(w.soil) + sum(w.sed);
    expect(Math.abs(s1 - s0) / s0).toBeLessThan(1e-4);
    // The stream bed upstream lost soil.
    expect(w.soil[16 * w.n + w.n - 6]).toBeLessThan(2);
  });
});

describe('snow', () => {
  it('falls when it is cold and melts when it warms', () => {
    const w = lab(16, { hydroEvery: 4 });
    w.climate.rainMult = 1;
    w.climate.stormMult = 0;
    w.climate.tempOffset = -40;
    for (let k = 0; k < 4 * w.params.ticksPerDay; k++) w.step();
    const snow = sum(w.snow);
    expect(snow).toBeGreaterThan(0);
    expect(sum(w.water)).toBeLessThan(1e-6);
    w.climate.rainMult = 0;
    w.climate.tempOffset = 30;
    for (let k = 0; k < 20 * w.params.ticksPerDay; k++) w.step();
    expect(sum(w.snow)).toBeLessThan(snow * 0.05);
  });
});

describe('plants', () => {
  it('crops grow in wet soil and die in a drought', () => {
    const w = lab(16, { etSoil: 0.02 });
    w.climate.tempOffset = 10; // warm spring
    for (let i = 0; i < w.size; i++) {
      w.plant[i] = PLANT.CROP;
      w.bio[i] = 0.1;
    }
    const half = w.size / 2;
    for (let i = 0; i < w.size; i++) w.moist[i] = i < half ? w.capacity(i) : 0;
    w.params.lateralFlow = 0;
    // Keep the wet half wet.
    for (let d = 0; d < 20; d++) {
      for (let i = 0; i < half; i++) w.moist[i] = w.capacity(i);
      for (let k = 0; k < w.params.ticksPerDay; k++) w.step();
    }
    expect(w.plant[0]).toBe(PLANT.CROP);
    expect(w.bio[0]).toBeGreaterThan(0.6);
    expect([PLANT.DEAD, PLANT.NONE]).toContain(w.plant[w.size - 1]);
  });
});

describe('tools', () => {
  it('raise adds soil and dig takes it away', () => {
    const w = lab(32);
    const s0 = sum(w.soil);
    applyBrush(w, 'raise', 16, 16, { radius: 4, strength: 1, seconds: 0.5 });
    expect(sum(w.soil)).toBeGreaterThan(s0);
    applyBrush(w, 'lower', 16, 16, { radius: 4, strength: 1, seconds: 2 });
    expect(sum(w.soil)).toBeLessThan(s0);
  });
});

describe('world', () => {
  it('is deterministic for a seed', () => {
    const a = generateWorld({ n: 64, seed: 9 });
    const b = generateWorld({ n: 64, seed: 9 });
    for (let k = 0; k < 800; k++) {
      a.step();
      b.step();
    }
    expect(sum(a.water)).toBe(sum(b.water));
    expect(sum(a.soil)).toBe(sum(b.soil));
    expect(Array.from(a.plant)).toEqual(Array.from(b.plant));
  });

  it('every landscape has a river that reaches the sea', () => {
    for (const terrain of ['valley', 'plains', 'highlands']) {
      const w = generateWorld({ n: 128, seed: 4, terrain });
      w.climate.rainMult = 0;
      w.climate.stormMult = 0;
      for (let k = 0; k < 16000; k++) w.step();
      const toSea = w.ledger.outflow - w.ledger.seaExchange;
      expect(toSea, terrain).toBeGreaterThan(0.4 * w.ledger.springs);
    }
  }, 60_000);

  it('opening the starter gate irrigates the starter farm through a drought', () => {
    const run = (open: boolean) => {
      const w = generateWorld({ n: 192, seed: 1, climate: 'mediterranean' });
      w.climate.rainMult = 0;
      w.climate.tempOffset = 8;
      if (open) w.gates[0].open = true;
      for (let k = 0; k < 40 * w.params.ticksPerDay; k++) w.step();
      const f = w.landmarks.farm!;
      let alive = 0;
      for (let y = f.y0; y < f.y0 + f.h; y++) for (let x = f.x0; x < f.x0 + f.w; x++) if (w.plant[y * w.n + x] === PLANT.CROP) alive++;
      return alive;
    };
    const closed = run(false);
    const open = run(true);
    expect(open).toBeGreaterThan(closed + 10);
  }, 60_000);
});
