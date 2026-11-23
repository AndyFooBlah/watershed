// Headless balance harness: run a world for a while and print what happened.
//   node scripts/sim.ts [--terrain valley] [--climate temperate] [--n 256] [--days 96] [--seed 1]
import { generateWorld } from '../src/core/terrain.ts';
import { PLANT } from '../src/core/params.ts';

const args = process.argv.slice(2);
const arg = (k: string, d: string) => {
  const i = args.indexOf('--' + k);
  return i >= 0 ? args[i + 1] : d;
};
const n = Number(arg('n', '256'));
const days = Number(arg('days', '96'));
const every = Number(arg('every', '6'));
const w = generateWorld({ n, seed: Number(arg('seed', '1')), terrain: arg('terrain', 'valley'), climate: arg('climate', 'temperate') });
const p = w.params;
const area = p.cell * p.cell;

function report(ms: number) {
  const c = w.calendar();
  let river = 0, maxD = 0, wetCells = 0, snowVol = 0, satSum = 0, satN = 0, soil = 0, sed = 0;
  for (let i = 0; i < w.size; i++) {
    const g = w.rock[i] + w.soil[i];
    soil += w.soil[i];
    sed += w.sed[i];
    if (g < p.seaLevel) continue;
    const d = w.water[i];
    if (d > 0.05) wetCells++;
    if (d > 0.3 && Math.hypot(w.vx[i], w.vy[i]) > 0.3) river++;
    if (d > maxD) maxD = d;
    snowVol += w.snow[i];
    const cap = w.capacity(i);
    if (cap > 0.01) { satSum += w.moist[i] / cap; satN++; }
  }
  const pc = w.countPlants();
  const L = w.ledger;
  console.log(
    `Y${c.year} ${c.seasonName.padEnd(11)} d${String(c.seasonDay).padStart(2)} T=${w.airTemp.toFixed(1).padStart(5)} storms=${w.weather.storms.length}` +
    ` | water ${(w.waterVolume() / 1e3).toFixed(0).padStart(6)}k m3 wet=${wetCells} river=${river} maxD=${maxD.toFixed(1)}` +
    ` snow=${(snowVol * area / 1e3).toFixed(0)}k sat=${(satSum / satN).toFixed(2)}` +
    ` | grass=${pc[PLANT.GRASS]} tree=${pc[PLANT.TREE]} crop=${pc[PLANT.CROP]} ripe=${pc.ripe} reed=${pc[PLANT.REED]} dead=${pc[PLANT.DEAD]}` +
    ` | soil+sed=${((soil + sed) * area / 1e6).toFixed(3)}M out=${(L.outflow / 1e3).toFixed(0)}k sea=${(L.sedimentToSea).toFixed(0)}` +
    ` | ${ms.toFixed(2)} ms/tick`,
  );
}

const total = days * p.ticksPerDay;
const chunk = every * p.ticksPerDay;
let t0 = performance.now();
report(0);
for (let t = 0; t < total; t += chunk) {
  t0 = performance.now();
  for (let k = 0; k < chunk; k++) w.step();
  report((performance.now() - t0) / chunk);
}
