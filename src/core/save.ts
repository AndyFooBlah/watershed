// Saved worlds: everything needed to carry on tick for tick from where a world
// left off. Derived fields (velocity, precipitation) are rebuilt, and
// parameters and climate tables come from the current code, so balance changes
// also reach old saves. Only what the player can set is stored.

import { CLIMATE_PRESETS, makeClimate, type Storm } from './climate.ts';
import { PLANT } from './params.ts';
import { World } from './world.ts';

const MAGIC = 'WSHD';
export const SAVE_VERSION = 1;
const MIN_N = 16;
const MAX_N = 512;
/** Largest unpacked save accepted, so a hostile file cannot fill memory. */
const MAX_RAW = 20 * 1024 * 1024;
const MAX_HEADER = 256 * 1024;

const FLOATS = ['rock', 'soil', 'water', 'sed', 'snow', 'moist', 'fL', 'fR', 'fT', 'fB', 'bio', 'stress', 'gateTop'] as const;

export interface CameraState {
  pos: [number, number, number];
  target: [number, number, number];
}
export interface SaveExtras {
  camera?: CameraState;
  overlay?: string;
}

export class SaveError extends Error {}
const damaged = (why: string) => new SaveError(`This save is damaged or not a Watershed world (${why}).`);

/** Snapshot a world as raw bytes. Synchronous, so the snapshot is consistent. */
export function encodeWorld(w: World, extras: SaveExtras = {}): Uint8Array<ArrayBuffer> {
  const c = w.climate;
  const header = new TextEncoder().encode(
    JSON.stringify({
      n: w.n,
      seed: w.seed,
      tick: w.tick,
      rng: w.rng.s,
      airTemp: w.airTemp,
      climate: { preset: c.preset, rainMult: c.rainMult, tempOffset: c.tempOffset, stormMult: c.stormMult, windDeg: c.windDeg },
      erosion: w.params.erosion,
      weather: w.weather,
      springs: w.springs,
      gates: w.gates.map((g) => g.open),
      ledger: w.ledger,
      extras,
    }),
  );
  const out = new Uint8Array(12 + header.length + w.size * (FLOATS.length * 4 + 1 + 4));
  const view = new DataView(out.buffer);
  for (let k = 0; k < 4; k++) out[k] = MAGIC.charCodeAt(k);
  view.setUint32(4, SAVE_VERSION, true);
  view.setUint32(8, header.length, true);
  out.set(header, 12);
  let at = 12 + header.length;
  for (const k of FLOATS) at = putPlanes(out, at, w[k]);
  out.set(w.plant, at);
  putPlanes(out, at + w.size, w.gateId);
  return out;
}

/** Store each byte of the values together: the bytes of neighbouring values
 *  resemble each other far more than the bytes within one value. */
function putPlanes(out: Uint8Array, at: number, a: Float32Array | Int32Array): number {
  const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const n = a.length;
  for (let p = 0; p < 4; p++) for (let i = 0; i < n; i++) out[at + p * n + i] = b[i * 4 + p];
  return at + n * 4;
}
function getPlanes(src: Uint8Array, at: number, a: Float32Array | Int32Array): number {
  const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const n = a.length;
  for (let p = 0; p < 4; p++) for (let i = 0; i < n; i++) b[i * 4 + p] = src[at + p * n + i];
  return at + n * 4;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const list = (v: unknown, max: number): unknown[] => {
  if (!Array.isArray(v)) return [];
  if (v.length > max) throw damaged('too many entries');
  return v;
};
function num(v: unknown, lo: number, hi: number, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw damaged(name);
  return v;
}
function int(v: unknown, lo: number, hi: number, name: string): number {
  const x = num(v, lo, hi, name);
  if (!Number.isInteger(x)) throw damaged(name);
  return x;
}
function triple(v: unknown): [number, number, number] | undefined {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e5)
    ? (v as [number, number, number])
    : undefined;
}

/** Rebuild a world. Throws SaveError for anything that is not a sound save;
 *  files come from outside, so every field is checked. */
export function decodeWorld(src: Uint8Array): { world: World; extras: SaveExtras } {
  if (src.length < 12 || String.fromCharCode(...src.subarray(0, 4)) !== MAGIC) throw damaged('wrong file type');
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const version = view.getUint32(4, true);
  if (version > SAVE_VERSION) throw new SaveError('This save was made by a newer version of Watershed. Reload the page and try again.');
  if (version < 1) throw damaged('version');
  const hlen = view.getUint32(8, true);
  if (hlen > MAX_HEADER || 12 + hlen > src.length) throw damaged('header');
  let h: Rec;
  try {
    h = rec(JSON.parse(new TextDecoder().decode(src.subarray(12, 12 + hlen))));
  } catch {
    throw damaged('header');
  }
  const n = int(h.n, MIN_N, MAX_N, 'size');
  const size = n * n;
  if (src.length !== 12 + hlen + size * (FLOATS.length * 4 + 5)) throw damaged('length');

  const hc = rec(h.climate);
  const preset = typeof hc.preset === 'string' && Object.hasOwn(CLIMATE_PRESETS, hc.preset) ? hc.preset : 'temperate';
  const climate = makeClimate(preset);
  climate.rainMult = num(hc.rainMult, 0, 10, 'climate');
  climate.tempOffset = num(hc.tempOffset, -50, 50, 'climate');
  climate.stormMult = num(hc.stormMult, 0, 10, 'climate');
  climate.windDeg = num(hc.windDeg, -360, 720, 'climate');

  const w = new World(n, { seed: int(h.seed, 0, 2 ** 32, 'seed'), climate });
  w.params.erosion = num(h.erosion, 0, 10, 'erosion');
  w.tick = int(h.tick, 0, 2 ** 40, 'tick');
  w.rng.s = int(h.rng, 0, 2 ** 32 - 1, 'random state');
  w.airTemp = num(h.airTemp, -200, 200, 'temperature');

  const hw = rec(h.weather);
  w.weather = {
    anomaly: num(hw.anomaly, -200, 200, 'weather'),
    drizzle: num(hw.drizzle, 0, 1e6, 'weather'),
    airTemp: num(hw.airTemp, -200, 200, 'weather'),
    drought: hw.drought === true,
    storms: list(hw.storms, 500).map((v): Storm => {
      const s = rec(v);
      return {
        x: num(s.x, -1e5, 1e5, 'storm'), y: num(s.y, -1e5, 1e5, 'storm'),
        vx: num(s.vx, -1e5, 1e5, 'storm'), vy: num(s.vy, -1e5, 1e5, 'storm'),
        radius: num(s.radius, 0.1, 1e4, 'storm'), peak: num(s.peak, 0, 1e6, 'storm'),
        age: num(s.age, 0, 1e4, 'storm'), life: num(s.life, 0.001, 1e4, 'storm'),
        summoned: s.summoned === true,
      };
    }),
  };
  w.springs = list(h.springs, 10000).map((v) => {
    const s = rec(v);
    return { x: int(s.x, 0, n - 1, 'spring'), y: int(s.y, 0, n - 1, 'spring'), rate: num(s.rate, 0, 1e4, 'spring') };
  });
  w.gates = list(h.gates, 20000).map((open, k) => ({ id: k + 1, open: open === true }));
  const hl = rec(h.ledger);
  for (const k of Object.keys(w.ledger) as (keyof typeof w.ledger)[]) w.ledger[k] = num(hl[k] ?? 0, -1e15, 1e15, 'ledger');

  let at = 12 + hlen;
  for (const k of FLOATS) {
    const a = w[k];
    at = getPlanes(src, at, a);
    for (let i = 0; i < size; i++) if (!(Math.abs(a[i]) < 1e7)) throw damaged(k);
  }
  w.plant.set(src.subarray(at, at + size));
  getPlanes(src, at + size, w.gateId);
  for (let i = 0; i < size; i++) {
    if (w.plant[i] > PLANT.DEAD) throw damaged('plants');
    if (w.gateId[i] < 0 || w.gateId[i] > w.gates.length) throw damaged('gates');
  }
  rebuildVelocity(w);

  const he = rec(h.extras);
  const cam = rec(he.camera);
  const pos = triple(cam.pos);
  const target = triple(cam.target);
  return {
    world: w,
    extras: {
      camera: pos && target ? { pos, target } : undefined,
      overlay: typeof he.overlay === 'string' ? he.overlay : undefined,
    },
  };
}

/** Velocities for display until the first tick recomputes them. */
function rebuildVelocity(w: World): void {
  const n = w.n;
  const L = w.params.cell;
  const clamp = (v: number) => Math.max(-9, Math.min(9, v));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const d = w.water[i];
      if (d <= 1e-4) continue;
      const inL = x > 0 ? w.fR[i - 1] : 0;
      const inR = x < n - 1 ? w.fL[i + 1] : 0;
      const inT = y > 0 ? w.fB[i - n] : 0;
      const inB = y < n - 1 ? w.fT[i + n] : 0;
      w.vx[i] = clamp((0.5 * (inL - w.fL[i] + w.fR[i] - inR)) / (L * d));
      w.vy[i] = clamp((0.5 * (inT - w.fT[i] + w.fB[i] - inB)) / (L * d));
    }
  }
}

// ---------- Compression ----------

async function drain(s: ReadableStream<Uint8Array<ArrayBuffer>>, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  let len = 0;
  const reader = s.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    len += value.length;
    if (len > max) {
      await reader.cancel();
      throw damaged('too large');
    }
    parts.push(value);
  }
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function pack(raw: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return drain(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')), Infinity);
}

export async function unpack(packed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return await drain(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip')), MAX_RAW);
  } catch (e) {
    throw e instanceof SaveError ? e : damaged('cannot be unpacked');
  }
}

// ---------- Base64 and files ----------

export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  let t: string;
  try {
    t = atob(s);
  } catch {
    throw damaged('encoding');
  }
  const b = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i);
  return b;
}

export function toFileText(name: string, packed: Uint8Array): string {
  return JSON.stringify({ format: 'watershed-save', version: SAVE_VERSION, name, data: toBase64(packed) });
}
export function fromFileText(text: string): { name: string; packed: Uint8Array<ArrayBuffer> } {
  let o: Rec;
  try {
    o = rec(JSON.parse(text));
  } catch {
    throw damaged('wrong file type');
  }
  if (o.format !== 'watershed-save' || typeof o.data !== 'string') throw damaged('wrong file type');
  return { name: cleanName(o.name), packed: fromBase64(o.data) };
}

/** A one-line name of at most 60 characters. */
export function cleanName(v: unknown): string {
  return (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60);
}
