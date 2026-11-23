// Physical and game constants. Lengths are metres, flow time is seconds,
// slow processes (rain, plants, evaporation) run on the game calendar in days.
//
// Time is compressed: one game day is `ticksPerDay * dt` seconds of water
// flow (80 s by default). Water physics uses real units (gravity, Manning
// friction), so waves and rivers move at believable speeds; rainfall and
// evaporation rates are game-scaled so a season fits in a minute or two.

export const G = 9.81;

export const PLANT = {
  NONE: 0,
  GRASS: 1,
  TREE: 2,
  CROP: 3,
  REED: 4,
  DEAD: 5,
} as const;
export type PlantKind = (typeof PLANT)[keyof typeof PLANT];
export const PLANT_NAMES = ['bare', 'grass', 'forest', 'crop', 'reeds', 'dead'];

export interface SimParams {
  /** Cell size in metres. */
  cell: number;
  /** Seconds of water flow per tick. */
  dt: number;
  ticksPerDay: number;
  /** Manning roughness coefficient (s/m^(1/3)). */
  manningN: number;
  seaLevel: number;
  /** 'open': water leaves at the map edge and the sea holds its level; 'closed': walls. */
  boundary: 'open' | 'closed';

  hydroEvery: number;
  plantEvery: number;
  thermalEvery: number;

  // Erosion
  erosion: number; // multiplier, 0 disables
  kCapacity: number;
  kErode: number;
  kDeposit: number;
  rockErodeFactor: number;
  maxErodePerTick: number;
  talusDry: number; // max stable height difference between neighbours (m) for dry soil
  talusWet: number; // ... for soil under water

  // Soil water
  porosity: number;
  rootDepth: number; // m of soil that holds plant water
  infilRate: number; // m/day
  deepDrain: number; // m/day at saturation
  lateralFlow: number; // fraction per day of saturation difference shared with neighbours
  bankSeep: number; // m/day that water soaks sideways into each dry neighbour

  // Evaporation (m/day at 25 °C)
  evapWater: number;
  etSoil: number;

  // Snow
  meltRate: number; // m water / day / °C
  snowTemp: number; // precipitation falls as snow below this air temperature

  /** Multiplier on all precipitation (game scaling, see top of file). */
  rainScale: number;
}

export function defaultParams(): SimParams {
  return {
    cell: 10,
    dt: 0.4,
    ticksPerDay: 200,
    manningN: 0.035,
    seaLevel: 0,
    boundary: 'open',

    hydroEvery: 4,
    plantEvery: 20,
    thermalEvery: 8,

    erosion: 1,
    kCapacity: 0.04,
    kErode: 0.03,
    kDeposit: 0.04,
    rockErodeFactor: 0.03,
    maxErodePerTick: 0.004,
    talusDry: 8,
    talusWet: 3,

    porosity: 0.35,
    rootDepth: 1.0,
    infilRate: 0.014,
    deepDrain: 0.002,
    lateralFlow: 0.3,
    bankSeep: 0.04,

    evapWater: 0.008,
    etSoil: 0.012,

    meltRate: 0.004,
    snowTemp: 0.5,

    rainScale: 1.8,
  };
}

export interface Species {
  name: string;
  /** Biomass gained per day in ideal conditions. */
  grow: number;
  /** Relative soil saturation below which the plant is thirsty. */
  needSat: number;
  /** Standing water depth (m) above which it starts drowning. */
  drownDepth: number;
  /** Days of stress it survives. */
  tolerance: number;
  /** Below this air temperature it is dormant (no growth, no stress). */
  minTemp: number;
  /** Below this it dies (frost). -Infinity for hardy plants. */
  frostKill: number;
  /** Chance per day that a healthy plant seeds a neighbour. */
  spread: number;
  /** How much its roots protect soil from erosion at full biomass (0..1). */
  protect: number;
  /** Water use relative to bare soil evaporation at full biomass. */
  thirst: number;
}

export const SPECIES: Record<number, Species> = {
  [PLANT.GRASS]: {
    name: 'grass', grow: 0.12, needSat: 0.12, drownDepth: 0.25, tolerance: 16,
    minTemp: 3, frostKill: -Infinity, spread: 0.08, protect: 0.75, thirst: 1.6,
  },
  [PLANT.TREE]: {
    name: 'forest', grow: 0.025, needSat: 0.08, drownDepth: 0.6, tolerance: 40,
    minTemp: 4, frostKill: -Infinity, spread: 0.008, protect: 0.9, thirst: 2.2,
  },
  [PLANT.CROP]: {
    name: 'crop', grow: 0.07, needSat: 0.22, drownDepth: 0.2, tolerance: 8,
    minTemp: 6, frostKill: -1, spread: 0, protect: 0.4, thirst: 2.6,
  },
  [PLANT.REED]: {
    name: 'reeds', grow: 0.1, needSat: 0.7, drownDepth: 1.5, tolerance: 10,
    minTemp: 4, frostKill: -Infinity, spread: 0.06, protect: 0.85, thirst: 2.0,
  },
};
