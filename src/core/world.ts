// The world: a square heightfield of cells, each holding bedrock, loose soil,
// surface water, suspended sediment, snow, soil moisture and a plant.

import { type Climate, makeClimate, newWeather, seasonal, type WeatherState, weatherStep } from './climate.ts';
import { erosionStep, thermalStep } from './erosion.ts';
import { hydrologyStep } from './hydrology.ts';
import { defaultParams, PLANT, type SimParams } from './params.ts';
import { plantStep } from './plants.ts';
import { Rng } from './rng.ts';
import { waterStep } from './water.ts';

export interface Spring {
  x: number;
  y: number;
  /** m³/s */
  rate: number;
}

export interface Gate {
  id: number;
  open: boolean;
}

export interface Ledger {
  rain: number; // m³ fallen as rain or snow
  springs: number; // m³ added by springs
  poured: number; // m³ added/removed by tools (net)
  outflow: number; // m³ left over the map edge (land edges)
  seaExchange: number; // m³ added to hold the sea level (net)
  evaporated: number; // m³ evaporated from open water
  transpired: number; // m³ evaporated/transpired from soil
  drained: number; // m³ lost to deep groundwater
  sedimentToSea: number; // m³ of soil carried off the map
  harvested: number; // crop cells harvested
}

export class World {
  readonly n: number;
  readonly size: number;
  params: SimParams;
  climate: Climate;
  weather: WeatherState;
  rng: Rng;
  seed: number;

  rock: Float32Array;
  soil: Float32Array;
  water: Float32Array;
  sed: Float32Array;
  snow: Float32Array;
  moist: Float32Array;
  /** Outflow fluxes to the left/right/top/bottom neighbour, m³/s. */
  fL: Float32Array;
  fR: Float32Array;
  fT: Float32Array;
  fB: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  /** Current precipitation rate, m/day, for display. */
  precip: Float32Array;

  plant: Uint8Array;
  bio: Float32Array;
  stress: Float32Array;

  gateId: Int32Array;
  gateTop: Float32Array;
  gates: Gate[] = [];
  springs: Spring[] = [];

  // Scratch buffers
  surf: Float32Array;
  water2: Float32Array;
  sed2: Float32Array;
  scratch: Float32Array;

  /** Notable places made by the landscape generator. */
  landmarks: { farm?: { x0: number; y0: number; w: number; h: number }; ditch?: { x: number; y: number }[] } = {};

  tick = 0;
  /** Bumped whenever terrain changes shape enough that renderers should rebuild normals. */
  terrainVersion = 0;
  plantVersion = 0;
  ledger: Ledger = { rain: 0, springs: 0, poured: 0, outflow: 0, seaExchange: 0, evaporated: 0, transpired: 0, drained: 0, sedimentToSea: 0, harvested: 0 };
  /** Air temperature at sea level after the last hydrology step. */
  airTemp = 10;

  constructor(n: number, opts: { seed?: number; params?: Partial<SimParams>; climate?: Climate } = {}) {
    this.n = n;
    this.size = n * n;
    this.seed = opts.seed ?? 1;
    this.params = { ...defaultParams(), ...opts.params };
    this.climate = opts.climate ?? makeClimate('temperate');
    this.weather = newWeather();
    this.rng = new Rng(this.seed * 7919 + 17);
    const f = () => new Float32Array(this.size);
    this.rock = f();
    this.soil = f();
    this.water = f();
    this.sed = f();
    this.snow = f();
    this.moist = f();
    this.fL = f();
    this.fR = f();
    this.fT = f();
    this.fB = f();
    this.vx = f();
    this.vy = f();
    this.precip = f();
    this.plant = new Uint8Array(this.size);
    this.bio = f();
    this.stress = f();
    this.gateId = new Int32Array(this.size);
    this.gateTop = f();
    this.surf = f();
    this.water2 = f();
    this.sed2 = f();
    this.scratch = f();
  }

  get dayFloat(): number {
    return this.tick / this.params.ticksPerDay;
  }

  calendar() {
    const day = this.dayFloat;
    const s = seasonal(this.climate, day);
    return {
      year: Math.floor(day / this.climate.yearDays) + 1,
      season: s.season,
      seasonName: this.climate.seasons[s.season].name,
      seasonDay: s.seasonDay,
      seasonLength: this.climate.yearDays / 4,
      day,
    };
  }

  ground(i: number): number {
    return this.rock[i] + this.soil[i];
  }

  /** Soil water capacity of a cell, m. */
  capacity(i: number): number {
    return this.params.porosity * Math.min(this.soil[i], this.params.rootDepth);
  }

  /** Air temperature at a cell, °C. */
  tempAt(i: number): number {
    const g = Math.max(0, this.rock[i] + this.soil[i]);
    return this.airTemp - (this.climate.lapse * g) / 100;
  }

  isGateClosed(i: number): boolean {
    const id = this.gateId[i];
    return id > 0 && !this.gates[id - 1].open;
  }

  /** One tick of the simulation. */
  step(): void {
    const p = this.params;
    // Springs
    const area = p.cell * p.cell;
    for (const s of this.springs) {
      const i = s.y * this.n + s.x;
      const v = s.rate * p.dt;
      this.water[i] += v / area;
      this.ledger.springs += v;
    }

    waterStep(this);
    if (p.erosion > 0) erosionStep(this);

    this.tick++;
    if (this.tick % p.hydroEvery === 0) {
      const dtDays = p.hydroEvery / p.ticksPerDay;
      weatherStep(this.weather, this.climate, this.n, this.dayFloat, dtDays, this.rng);
      this.airTemp = this.weather.airTemp;
      hydrologyStep(this, dtDays);
    }
    if (p.erosion > 0 && this.tick % p.thermalEvery === 0) thermalStep(this);
    if (this.tick % p.plantEvery === 0) plantStep(this, p.plantEvery / p.ticksPerDay);
  }

  /** Total surface water on land (excludes cells whose ground is below sea level). */
  waterVolume(includeSea = false): number {
    const area = this.params.cell * this.params.cell;
    let v = 0;
    for (let i = 0; i < this.size; i++) {
      if (!includeSea && this.rock[i] + this.soil[i] < this.params.seaLevel) continue;
      v += this.water[i];
    }
    return v * area;
  }

  countPlants(): Record<number, number> & { ripe: number } {
    const c: Record<number, number> & { ripe: number } = { ripe: 0 };
    for (let k = 0; k <= PLANT.DEAD; k++) c[k] = 0;
    for (let i = 0; i < this.size; i++) {
      c[this.plant[i]]++;
      if (this.plant[i] === PLANT.CROP && this.bio[i] >= 1) c.ripe++;
    }
    return c;
  }
}
