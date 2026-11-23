# Watershed

A sandbox where you reshape a landscape and the water follows. Rain and snowmelt run downhill,
carve the soil, fill hollows into lakes and reach the sea. Plants grow where the soil stays damp and
die when it dries out. Dig channels, pile up levees, dam a valley with stone, build sluice gates,
irrigate crops through the dry season, or summon a storm and watch the flood.

It runs in the browser: Vite, TypeScript and three.js, with no backend.

## Run it

```bash
pnpm install
pnpm dev        # http://localhost:5195
pnpm test       # simulation tests (vitest)
pnpm sim -- --climate monsoon --days 96   # headless balance harness
pnpm artifact   # single-file build at dist/watershed.html
```

## What is simulated

All of it lives in `src/core/`, which never imports three.js, so it runs headless in tests and in
`scripts/sim.ts`.

| Process | Model | File |
|---|---|---|
| Surface water | Virtual-pipes shallow water (O'Brien & Hodgins; Mei et al. 2007) with Manning friction, on a 256×256 grid of 10 m cells | `water.ts` |
| Sediment | Carried along the same pipe fluxes, so soil is conserved exactly | `water.ts` |
| Erosion | Sediment-capacity model (speed × slope), roots protect soil, stone erodes 30× slower; soil slumps past its angle of repose, more easily when wet | `erosion.ts` |
| Weather | Four seasons blended through the year; drizzle plus moving storm cells sized to deliver the season's mean rainfall; rain heavier on high ground | `climate.ts` |
| Snow | Falls below 0.5 °C (air cools with height), melts by degree-days | `hydrology.ts` |
| Soil water | Infiltration, evapotranspiration, deep drainage, seepage from water into its banks, slow sideways seep | `hydrology.ts` |
| Plants | Grass, forest, crops and reeds grow when wet and warm, go dormant in cold, die after too many dry or drowned days, and spread | `plants.ts` |

Time is compressed: one game day is 80 s of water flow. Water itself moves at physical speeds, so
rivers and floods look right; rain, evaporation and growth rates are scaled so a season lasts about
half a minute at normal speed. Tune balance with `pnpm sim`, not by eye.

## Starting worlds

Three landscapes (mountain valley, river plains, highland lakes), each with a river from a spring to
the sea, a floodplain beside it, and a starter farm fed by a ditch with a closed sluice gate. Five
climates: temperate, Mediterranean, monsoon, alpine and arid.

## License

Code: Apache-2.0.
