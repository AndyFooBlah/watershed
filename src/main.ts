import './style.css';
import { CLIMATE_PRESETS, makeClimate } from './core/climate.ts';
import { PLANT, PLANT_NAMES, SPECIES } from './core/params.ts';
import { generateWorld, TERRAIN_PRESETS } from './core/terrain.ts';
import {
  addSpring, applyBrush, buildGate, removeGatesNear, removeNearestSpring, summonStorm,
  type ToolId, TOOLS, toggleGateNear,
} from './core/tools.ts';
import type { World } from './core/world.ts';
import { OVERLAYS, type Overlay } from './render/colors.ts';
import { View } from './render/view.ts';
import { drawClimograph } from './ui/climograph.ts';
import { Saves } from './ui/saves.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Ticks per real second at 1× (one game day is 200 ticks). */
const TICKS_PER_SEC = 150;
const FRAME_BUDGET_MS = 14;

const state = {
  tool: 'look' as ToolId,
  radius: 4,
  strength: 0.5,
  speed: 1,
  paused: false,
  /** A dialog or a load is in progress: the clock stands still. */
  held: false,
  drawing: false,
  level: 0,
  stroke: [] as { x: number; y: number }[],
  hover: null as { x: number; y: number } | null,
  lastStamp: null as { x: number; y: number } | null,
  pointer: { x: 0, y: 0, shift: false },
  tickDebt: 0,
  ticksThisSecond: 0,
  measuredRate: 0,
};

let world: World = makeWorld(1, 'valley', 'temperate', 256);
const view = new View($('stage'));
view.setWorld(world);

function makeWorld(seed: number, terrain: string, climate: string, n: number): World {
  return generateWorld({ seed, terrain, climate, n });
}

// ---------- Tool palette ----------
const toolbar = $('toolbar');
const groups: Record<string, string> = { view: 'View', earth: 'Earth', water: 'Water', life: 'Plants', sky: 'Sky' };
for (const g of Object.keys(groups)) {
  const box = document.createElement('div');
  box.className = 'tgroup';
  const h = document.createElement('h3');
  h.textContent = groups[g];
  box.appendChild(h);
  for (const t of TOOLS.filter((t) => t.group === g)) {
    const b = document.createElement('button');
    b.className = 'btn tool';
    b.dataset.tool = t.id;
    b.dataset.group = t.group;
    b.title = `${t.label} (${t.key}): ${t.hint}`;
    b.innerHTML = `<span>${t.label}</span><kbd>${t.key}</kbd>`;
    b.addEventListener('click', () => setTool(t.id));
    box.appendChild(b);
  }
  toolbar.appendChild(box);
}
const brush = document.createElement('div');
brush.className = 'brush';
brush.innerHTML = `
  <label class="slider"><span>Brush size</span><input id="brush-size" type="range" min="1" max="20" step="0.5" value="4" /><output id="brush-size-out"></output></label>
  <label class="slider"><span>Strength</span><input id="brush-strength" type="range" min="0.05" max="1" step="0.05" value="0.5" /><output id="brush-strength-out"></output></label>`;
toolbar.appendChild(brush);

function setTool(id: ToolId): void {
  state.tool = id;
  for (const b of toolbar.querySelectorAll<HTMLButtonElement>('.tool')) b.classList.toggle('active', b.dataset.tool === id);
  const info = TOOLS.find((t) => t.id === id)!;
  $('hint').textContent = info.hint;
  $('stage').style.cursor = id === 'look' ? 'grab' : 'crosshair';
}
setTool('look');

function bindRange(id: string, fmt: (v: number) => string, on: (v: number) => void): HTMLInputElement {
  const input = $<HTMLInputElement>(id);
  const out = $<HTMLOutputElement>(id + '-out');
  const apply = () => {
    const v = Number(input.value);
    out.textContent = fmt(v);
    on(v);
  };
  input.addEventListener('input', apply);
  apply();
  return input;
}
const sizeInput = bindRange('brush-size', (v) => `${(v * 2 * world.params.cell).toFixed(0)} m`, (v) => (state.radius = v));
bindRange('brush-strength', (v) => `${Math.round(v * 100)}%`, (v) => (state.strength = v));

// ---------- Time controls ----------
const playBtn = $<HTMLButtonElement>('btn-play');
function setPaused(p: boolean): void {
  state.paused = p;
  playBtn.textContent = p ? '▶' : '❚❚';
  playBtn.setAttribute('aria-label', p ? 'Run' : 'Pause');
  playBtn.classList.toggle('active', p);
}
playBtn.addEventListener('click', () => setPaused(!state.paused));
function setSpeed(s: number): void {
  state.speed = s;
  for (const b of document.querySelectorAll<HTMLButtonElement>('.speed')) b.classList.toggle('active', Number(b.dataset.speed) === s);
  setPaused(false);
}
for (const b of document.querySelectorAll<HTMLButtonElement>('.speed')) b.addEventListener('click', () => setSpeed(Number(b.dataset.speed)));

// ---------- Climate & world settings ----------
const climateSel = $<HTMLSelectElement>('climate-preset');
for (const [k, v] of Object.entries(CLIMATE_PRESETS)) climateSel.add(new Option(v.label, k));
const terrainSel = $<HTMLSelectElement>('terrain-preset');
for (const [k, v] of Object.entries(TERRAIN_PRESETS)) terrainSel.add(new Option(v.label, k));
const overlaySel = $<HTMLSelectElement>('overlay');
for (const o of OVERLAYS) overlaySel.add(new Option(o.label, o.id));
overlaySel.addEventListener('change', () => (view.overlay = overlaySel.value as Overlay));

const compass = (deg: number) => ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
const rainIn = bindRange('rain-mult', (v) => `${Math.round(v * 100)}%`, (v) => (world.climate.rainMult = v));
const stormIn = bindRange('storm-mult', (v) => `${Math.round(v * 100)}%`, (v) => (world.climate.stormMult = v));
const tempIn = bindRange('temp-offset', (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v)} °C`, (v) => (world.climate.tempOffset = v));
const windIn = bindRange('wind-dir', compass, (v) => (world.climate.windDeg = v));
const erosionIn = bindRange('erosion', (v) => `${Math.round(v * 100)}%`, (v) => (world.params.erosion = v));
const droughtIn = $<HTMLInputElement>('drought');
droughtIn.addEventListener('change', () => (world.weather.drought = droughtIn.checked));
$<HTMLInputElement>('show-clouds').addEventListener('change', (e) => (view.showClouds = (e.target as HTMLInputElement).checked));

function syncClimateControls(): void {
  climateSel.value = world.climate.preset;
  $('climate-note').textContent = CLIMATE_PRESETS[world.climate.preset]?.note ?? '';
  const set = (el: HTMLInputElement, v: number) => {
    el.value = String(v);
    el.dispatchEvent(new Event('input'));
  };
  set(rainIn, world.climate.rainMult);
  set(stormIn, world.climate.stormMult);
  set(tempIn, world.climate.tempOffset);
  set(windIn, world.climate.windDeg);
  set(erosionIn, world.params.erosion);
  droughtIn.checked = world.weather.drought;
}
climateSel.addEventListener('change', () => {
  const keep = { rainMult: world.climate.rainMult, stormMult: world.climate.stormMult, tempOffset: world.climate.tempOffset };
  world.climate = { ...makeClimate(climateSel.value), ...keep };
  syncClimateControls();
});
terrainSel.addEventListener('change', () => ($('terrain-note').textContent = TERRAIN_PRESETS[terrainSel.value].note));
terrainSel.dispatchEvent(new Event('change'));
$('btn-random').addEventListener('click', () => ($<HTMLInputElement>('seed').value = String(1 + Math.floor(Math.random() * 99999))));
$('btn-new').addEventListener('click', () => {
  const seed = Math.max(1, Number($<HTMLInputElement>('seed').value) || 1);
  const n = Number($<HTMLSelectElement>('size').value);
  const keep = { rainMult: world.climate.rainMult, stormMult: world.climate.stormMult, tempOffset: world.climate.tempOffset };
  const erosion = world.params.erosion;
  void saves.keepPrevious();
  world = makeWorld(seed, terrainSel.value, climateSel.value, n);
  Object.assign(world.climate, keep);
  world.params.erosion = erosion;
  showWorld();
});

/** Point the view and the controls at a world that has just replaced another. */
function showWorld(): void {
  state.drawing = false;
  state.stroke = [];
  state.lastStamp = null;
  state.hover = null;
  state.tickDebt = 0;
  view.setWorld(world);
  syncClimateControls();
  sizeInput.dispatchEvent(new Event('input'));
  seaFlow = 0;
  lastLedger = snapshotLedger();
}
$('btn-storm').addEventListener('click', () => {
  // A storm that blows in from upwind, heading over the middle of the map.
  const c = world.climate;
  const a = (c.windDeg * Math.PI) / 180;
  const n = world.n;
  summonStorm(world, n / 2 - Math.cos(a) * n * 0.25, n / 2 - Math.sin(a) * n * 0.25, 0.7);
  const s = world.weather.storms[world.weather.storms.length - 1];
  s.vx *= 5;
  s.vy *= 5;
  s.age = 0;
});
syncClimateControls();

const side = $('side');
$('btn-panel').addEventListener('click', () => side.classList.toggle('open'));
const help = $('help');
const toggleHelp = (show?: boolean) => (help.hidden = !(show ?? help.hidden));
$('btn-help').addEventListener('click', () => toggleHelp());
$('btn-help-close').addEventListener('click', () => toggleHelp(false));
help.addEventListener('click', (e) => {
  if (e.target === help) toggleHelp(false);
});
try {
  if (!localStorage.getItem('watershed.seenHelp')) {
    toggleHelp(true);
    localStorage.setItem('watershed.seenHelp', '1');
  }
} catch {
  toggleHelp(true);
}

// ---------- Saves ----------
const saves = new Saves({
  world: () => world,
  extras: () => ({ camera: { pos: view.camera.position.toArray(), target: view.controls.target.toArray() }, overlay: view.overlay }),
  thumbnail() {
    try {
      const c = document.createElement('canvas');
      c.width = 192;
      c.height = 120;
      // Draw and copy in one task: the WebGL buffer is cleared afterwards.
      view.render();
      const src = view.renderer.domElement;
      const s = Math.max(c.width / src.width, c.height / src.height);
      c.getContext('2d')!.drawImage(src, (c.width - src.width * s) / 2, (c.height - src.height * s) / 2, src.width * s, src.height * s);
      return c.toDataURL('image/jpeg', 0.7);
    } catch {
      return '';
    }
  },
  load(w, extras) {
    world = w;
    showWorld();
    if (extras.camera) {
      view.camera.position.fromArray(extras.camera.pos);
      view.controls.target.fromArray(extras.camera.target);
    }
    const o = OVERLAYS.find((x) => x.id === extras.overlay)?.id ?? 'none';
    overlaySel.value = o;
    view.overlay = o;
    updateHud();
  },
  hold: (on) => (state.held = on),
});

// ---------- Pointer input ----------
const stage = $('stage');
const canvas = view.renderer.domElement;

function cellUnder(e: { clientX: number; clientY: number }) {
  return view.pick(e.clientX, e.clientY);
}

// Capture phase on the parent runs before OrbitControls' own listener on the canvas.
stage.addEventListener(
  'pointerdown',
  (e) => {
    state.pointer = { x: e.clientX, y: e.clientY, shift: e.shiftKey };
    if (state.tool === 'look' || e.button !== 0 || e.altKey) return;
    e.stopPropagation();
    e.preventDefault();
    const c = cellUnder(e);
    if (!c) return;
    canvas.setPointerCapture(e.pointerId);
    state.hover = c;
    const i = Math.round(c.y) * world.n + Math.round(c.x);
    switch (state.tool) {
      case 'spring':
        if (e.shiftKey) removeNearestSpring(world, c.x, c.y);
        else addSpring(world, c.x, c.y, 2 + 38 * state.strength);
        return;
      case 'toggle':
        toggleGateNear(world, c.x, c.y, Math.max(3, state.radius));
        return;
      case 'storm':
        summonStorm(world, c.x, c.y, state.strength);
        return;
      case 'gate':
        state.stroke = [c];
        state.drawing = true;
        return;
      case 'flatten':
        state.level = world.rock[i] + world.soil[i];
        break;
      default:
        break;
    }
    state.drawing = true;
  },
  { capture: true },
);
window.addEventListener('pointermove', (e) => {
  state.pointer = { x: e.clientX, y: e.clientY, shift: e.shiftKey };
  if (e.target !== canvas && !state.drawing) {
    state.hover = null;
    return;
  }
  state.hover = cellUnder(e);
  if (state.drawing && state.tool === 'gate' && state.hover) {
    const last = state.stroke[state.stroke.length - 1];
    const d = Math.hypot(state.hover.x - last.x, state.hover.y - last.y);
    const steps = Math.ceil(d / 0.5);
    for (let k = 1; k <= steps; k++) {
      state.stroke.push({ x: last.x + ((state.hover.x - last.x) * k) / steps, y: last.y + ((state.hover.y - last.y) * k) / steps });
    }
  }
});
window.addEventListener('pointerup', () => {
  if (state.drawing && state.tool === 'gate' && state.stroke.length) buildGate(world, state.stroke);
  state.drawing = false;
  state.stroke = [];
  state.lastStamp = null;
});
canvas.addEventListener('pointerleave', () => {
  if (!state.drawing) state.hover = null;
});

// ---------- Keyboard ----------
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saves.quickSave();
    return;
  }
  if (saves.isOpen) {
    if (e.key === 'Escape') saves.close();
    return;
  }
  const t = e.target as HTMLElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
  if (e.metaKey || e.ctrlKey) return;
  const k = e.key;
  if (k === ' ') {
    setPaused(!state.paused);
    e.preventDefault();
    return;
  }
  if (k === 'Escape') {
    if (!help.hidden) toggleHelp(false);
    else setTool('look');
    return;
  }
  if (k === '?' || k === '/') {
    toggleHelp();
    return;
  }
  if (k === '[' || k === ']') {
    sizeInput.value = String(Math.max(1, Math.min(20, state.radius + (k === ']' ? 1 : -1))));
    sizeInput.dispatchEvent(new Event('input'));
    return;
  }
  const speeds = ['1', '2', '3', '4', '5'];
  if (speeds.includes(k)) {
    setSpeed([0.5, 1, 2, 4, 8][speeds.indexOf(k)]);
    return;
  }
  const tool = TOOLS.find((x) => x.key.toLowerCase() === k.toLowerCase());
  if (tool) setTool(tool.id);
});

// ---------- HUD text ----------
const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const fmt1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const ha = (cells: number) => `${fmt1.format((cells * world.params.cell * world.params.cell) / 10000)} ha`;
const vol = (m3: number) => (m3 >= 1e6 ? `${fmt1.format(m3 / 1e6)}M m³` : m3 >= 1e4 ? `${fmt.format(m3 / 1e3)}k m³` : `${fmt.format(m3)} m³`);

function snapshotLedger() {
  return { tick: world.tick, toSea: world.ledger.outflow - world.ledger.seaExchange };
}
let lastLedger = snapshotLedger();
let seaFlow = 0;

function updateHud(): void {
  const c = world.calendar();
  $('date').textContent = `Year ${c.year} · ${c.seasonName}, day ${c.seasonDay} of ${c.seasonLength}`;
  const wx = world.weather;
  let peak = 0;
  for (const s of wx.storms) peak = Math.max(peak, s.peak);
  const sky = wx.drought ? 'Drought' : wx.storms.length ? (world.airTemp < world.params.snowTemp ? 'Snowstorm' : `Storm${wx.storms.length > 1 ? 's' : ''}`) : wx.drizzle > 2 ? (world.airTemp < world.params.snowTemp ? 'Snow showers' : 'Showers') : 'Fair';
  $('weather').textContent = `${sky} · ${fmt1.format(world.airTemp)} °C at sea level`;
  $('speed-actual').textContent = state.paused ? 'paused' : `${fmt1.format(state.measuredRate / world.params.ticksPerDay)} days/s`;

  // Flow to the sea, averaged since the last update.
  const now = snapshotLedger();
  const dTicks = now.tick - lastLedger.tick;
  if (dTicks > 0) {
    const rate = (now.toSea - lastLedger.toSea) / (dTicks * world.params.dt);
    seaFlow = seaFlow * 0.6 + rate * 0.4;
  }
  lastLedger = now;

  const pc = world.countPlants();
  let snowVol = 0;
  let satSum = 0;
  let satN = 0;
  const area = world.params.cell * world.params.cell;
  for (let i = 0; i < world.size; i++) {
    snowVol += world.snow[i];
    const cap = world.capacity(i);
    if (cap > 0.02 && world.rock[i] + world.soil[i] > world.params.seaLevel) {
      satSum += world.moist[i] / cap;
      satN++;
    }
  }
  const rows: [string, string][] = [
    ['Crops growing', ha(pc[PLANT.CROP] - pc.ripe)],
    ['Crops ripe', ha(pc.ripe)],
    ['Harvested', ha(world.ledger.harvested)],
    ['Forest', ha(pc[PLANT.TREE])],
    ['Grassland', ha(pc[PLANT.GRASS])],
    ['Reeds', ha(pc[PLANT.REED])],
    ['Surface water on land', vol(world.waterVolume())],
    ['Snowpack (as water)', vol(snowVol * area)],
    ['Soil moisture, mean', `${Math.round((satSum / Math.max(1, satN)) * 100)}%`],
    ['Flow to the sea', `${fmt.format(Math.max(0, seaFlow))} m³/s`],
    ['Soil washed to sea', vol(world.ledger.sedimentToSea)],
    ['Springs', `${world.springs.length}`],
    ['Gates', `${world.gates.length} (${world.gates.filter((g) => g.open).length} open)`],
  ];
  $('stats').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  drawClimograph($<HTMLCanvasElement>('climograph'), world);
}

function updateReadout(): void {
  const el = $('readout');
  const h = state.hover;
  if (!h) {
    el.textContent = '';
    return;
  }
  const n = world.n;
  const x = Math.round(h.x);
  const y = Math.round(h.y);
  if (x < 0 || y < 0 || x >= n || y >= n) return;
  const i = y * n + x;
  const g = world.rock[i] + world.soil[i];
  const d = world.water[i];
  const sp = Math.hypot(world.vx[i], world.vy[i]);
  const cap = world.capacity(i);
  const k = world.plant[i];
  const lines = [
    `Ground    ${fmt1.format(g)} m  (soil ${fmt1.format(world.soil[i])} m)`,
    d > 0.01 ? `Water     ${d.toFixed(2)} m deep, ${sp.toFixed(1)} m/s` : 'Water     dry',
    `Moisture  ${cap > 0.01 ? Math.round((world.moist[i] / cap) * 100) + '%' : 'bare rock'}`,
    `Air       ${fmt1.format(world.tempAt(i))} °C${world.snow[i] > 0.002 ? `, snow ${Math.round(world.snow[i] * 1000)} mm` : ''}`,
  ];
  if (k !== PLANT.NONE) {
    let s = `Plant     ${PLANT_NAMES[k]}`;
    if (k !== PLANT.DEAD) {
      const b = world.bio[i];
      s += k === PLANT.CROP && b >= 1 ? ', ripe' : `, ${Math.round(Math.min(1, b) * 100)}% grown`;
      const st = world.stress[i];
      if (st > 0.5) s += `, stressed ${st.toFixed(0)}/${SPECIES[k].tolerance} d`;
    }
    lines.push(s);
  }
  if (world.gateId[i]) lines.push(`Gate      ${world.gates[world.gateId[i] - 1].open ? 'open' : 'closed'}`);
  el.textContent = lines.join('\n');
}

// ---------- Main loop ----------
let last = performance.now();
let hudTimer = 0;
let rateTimer = 0;

function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  runFrame(dt);
  requestAnimationFrame(frame);
}

function runFrame(dt: number): void {

  // Tools that paint while held.
  if (state.drawing && state.hover && state.tool !== 'gate') {
    const info = TOOLS.find((t) => t.id === state.tool)!;
    if (info.brush) {
      // Stamp along the path since the last frame so fast strokes leave no gaps.
      const from = state.lastStamp ?? state.hover;
      const to = state.hover;
      const dist = Math.hypot(to.x - from.x, to.y - from.y);
      const steps = Math.max(1, Math.ceil(dist / Math.max(0.5, state.radius * 0.5)));
      for (let k = 1; k <= steps; k++) {
        const x = from.x + ((to.x - from.x) * k) / steps;
        const y = from.y + ((to.y - from.y) * k) / steps;
        if (state.tool === 'clear') removeGatesNear(world, x, y, state.radius * 0.6);
        applyBrush(world, state.tool, x, y, { radius: state.radius, strength: state.strength, seconds: Math.max(dt / steps, 0.03), level: state.level });
      }
      state.lastStamp = to;
      // Re-pick: the ground moved under the brush.
      state.hover = cellUnder({ clientX: state.pointer.x, clientY: state.pointer.y }) ?? state.hover;
    }
  }

  if (!state.paused && !state.held) {
    state.tickDebt += state.speed * TICKS_PER_SEC * dt;
    const start = performance.now();
    while (state.tickDebt >= 1 && performance.now() - start < FRAME_BUDGET_MS) {
      world.step();
      state.tickDebt -= 1;
      state.ticksThisSecond++;
    }
    // Drop any backlog this computer could not keep up with.
    if (state.tickDebt > 4) state.tickDebt = 0;
  }

  view.update(dt);
  const info = TOOLS.find((t) => t.id === state.tool)!;
  if (state.hover && state.tool !== 'look') {
    const r = info.brush ? state.radius : state.tool === 'toggle' ? Math.max(3, state.radius) : 1.2;
    const color = info.group === 'earth' ? 0xffc47a : info.group === 'water' ? 0x7fe0ff : info.group === 'life' ? 0xb6f08a : 0xd0d8ff;
    view.setCursor(state.hover.x, state.hover.y, r, true, color);
  } else {
    view.setCursor(0, 0, 0, false);
  }
  view.render();

  hudTimer += dt;
  rateTimer += dt;
  if (rateTimer >= 1) {
    state.measuredRate = state.ticksThisSecond / rateTimer;
    state.ticksThisSecond = 0;
    rateTimer = 0;
  }
  if (hudTimer > 0.25) {
    hudTimer = 0;
    updateHud();
  }
  updateReadout();
}
updateHud();
requestAnimationFrame(frame);
void saves.resume();

// Debug hook for tests and the browser console.
(window as unknown as { watershed: unknown }).watershed = {
  get world() {
    return world;
  },
  view,
  state,
  saves,
  /** Run whole frames (tools, sim, render) without waiting for the browser. */
  frames(count = 1, dt = 1 / 60) {
    for (let k = 0; k < count; k++) runFrame(dt);
  },
  step(ticks = 200) {
    for (let k = 0; k < ticks; k++) world.step();
    view.update(0.016);
    view.render();
    updateHud();
  },
};
