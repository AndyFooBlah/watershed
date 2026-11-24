import { describe, expect, it } from 'vitest';
import { decodeWorld, encodeWorld, fromFileText, pack, SaveError, toFileText, unpack } from '../src/core/save.ts';
import { generateWorld } from '../src/core/terrain.ts';
import { addSpring, buildGate, summonStorm, toggleGateNear } from '../src/core/tools.ts';
import type { World } from '../src/core/world.ts';
import { AccountStore, type Db, type SaveMeta } from '../src/ui/stores.ts';

function lived(): World {
  const w = generateWorld({ n: 96, seed: 5, terrain: 'valley', climate: 'alpine' });
  Object.assign(w.climate, { rainMult: 1.4, tempOffset: -2, stormMult: 2, windDeg: 135 });
  w.params.erosion = 1.5;
  for (let t = 0; t < 1503; t++) w.step();
  addSpring(w, 30, 40, 12);
  buildGate(w, [{ x: 50, y: 50 }, { x: 51, y: 50 }, { x: 52, y: 50 }]);
  toggleGateNear(w, 51, 50, 3);
  summonStorm(w, 40, 40, 0.8);
  for (let t = 0; t < 101; t++) w.step();
  return w;
}
const FIELDS = ['rock', 'soil', 'water', 'sed', 'snow', 'moist', 'fL', 'fR', 'fT', 'fB', 'vx', 'vy', 'bio', 'stress', 'plant', 'gateId', 'gateTop', 'precip'] as const;

describe('saving', () => {
  it('a loaded world carries on exactly like the one that was saved', async () => {
    const a = lived();
    const { world: b, extras } = decodeWorld(
      await unpack(await pack(encodeWorld(a, { camera: { pos: [1, 2, 3], target: [4, 5, 6] }, overlay: 'flow' }))),
    );
    expect(extras).toEqual({ camera: { pos: [1, 2, 3], target: [4, 5, 6] }, overlay: 'flow' });
    expect(b.tick).toBe(a.tick);
    for (let t = 0; t < 1200; t++) {
      a.step();
      b.step();
    }
    for (const f of FIELDS) expect(Buffer.compare(Buffer.from(a[f].buffer), Buffer.from(b[f].buffer)), f).toBe(0);
    expect(b.weather).toEqual(a.weather);
    expect(b.ledger).toEqual(a.ledger);
    expect(b.gates).toEqual(a.gates);
    expect(b.springs).toEqual(a.springs);
    expect(b.climate).toEqual(a.climate);
    expect(b.rng.s).toBe(a.rng.s);
  }, 60_000);

  it('survives the trip through a file', async () => {
    const a = generateWorld({ n: 64, seed: 2, terrain: 'plains', climate: 'arid' });
    const packed = await pack(encodeWorld(a));
    const f = fromFileText(toFileText('My "world"\n', packed));
    expect(f.name).toBe('My "world"');
    expect(Buffer.compare(Buffer.from(f.packed), Buffer.from(packed))).toBe(0);
    expect(decodeWorld(await unpack(f.packed)).world.climate.preset).toBe('arid');
  });

  it('refuses damaged, foreign and hostile saves', async () => {
    const raw = encodeWorld(generateWorld({ n: 64, seed: 2, terrain: 'plains', climate: 'arid' }));
    expect(() => fromFileText('{"a":1}')).toThrow(SaveError);
    expect(() => fromFileText('nope')).toThrow(SaveError);
    await expect(unpack(new Uint8Array([1, 2, 3]))).rejects.toThrow(SaveError);
    await expect(unpack(await pack(new Uint8Array(30 * 1024 * 1024)))).rejects.toThrow(/too large/);
    expect(() => decodeWorld(raw.slice(0, raw.length - 1))).toThrow(SaveError);
    expect(() => decodeWorld(new Uint8Array(40))).toThrow(SaveError);
    const newer = raw.slice();
    newer[4] = 99;
    expect(() => decodeWorld(newer)).toThrow(/newer version/);
    const nan = raw.slice();
    nan.fill(0xff, 12 + new DataView(raw.buffer).getUint32(8, true), 12 + new DataView(raw.buffer).getUint32(8, true) + 4096 * 4);
    expect(() => decodeWorld(nan)).toThrow(/rock/);
    const gates = raw.slice();
    gates.fill(0x7f, gates.length - 4);
    expect(() => decodeWorld(gates)).toThrow(/gates/);
  });
});

/** A stand-in for the artifact database that enforces its documented limits. */
function fakeDb() {
  const docs = new Map<string, Record<string, unknown>>();
  let failAt = Infinity;
  let sets = 0;
  const doc = (path: string): ReturnType<Db['doc']> => {
    const seg = path.split('/');
    if (seg.length % 2 || seg.some((s) => !/^[\w\-.~:@+]+$/.test(s))) throw new TypeError(path);
    return {
      get: async () => ({ id: seg[seg.length - 1], exists: docs.has(path), data: () => docs.get(path) }),
      set: async (d) => {
        if (++sets >= failAt) throw { code: 'quota_exceeded', message: 'full' };
        if (JSON.stringify(d).length > 256 * 1024) throw { code: 'invalid_argument', message: 'big' };
        docs.set(path, structuredClone(d));
      },
      delete: async () => void docs.delete(path),
      collection: (c) => ({ doc: (id) => doc(`${path}/${c}/${id}`) }),
    };
  };
  const db: Db = {
    doc,
    collection: (path) => ({
      get: async () => ({
        docs: [...docs].filter(([k]) => k.slice(0, k.lastIndexOf('/')) === path).map(([k, v]) => ({ id: k.slice(path.length + 1), exists: true, data: () => v })),
      }),
    }),
  };
  return { db, docs, failAfter: (n: number) => (failAt = sets + n) };
}

describe('the account store', () => {
  const meta = (name: string): SaveMeta => ({ id: 'abc', name, savedAt: 5, label: 'Year 1', bytes: 9, thumb: '' });
  const blob = (len: number, seed: number) => Uint8Array.from({ length: len }, (_, i) => (i * 31 + seed) & 255);

  it('splits, rejoins, overwrites and deletes without leaving anything behind', async () => {
    const { db, docs } = fakeDb();
    const s = new AccountStore(db, 'u_1');
    const first = blob(900_001, 1);
    await s.write(meta('One'), first);
    expect(Buffer.compare(await s.read('abc'), first)).toBe(0);
    const second = blob(200_000, 2);
    await s.write(meta('Two'), second);
    expect(Buffer.compare(await s.read('abc'), second)).toBe(0);
    expect((await s.list()).map((m) => m.name)).toEqual(['Two']);
    expect(docs.size).toBe(3); // the head and two chunks
    await s.remove('abc');
    expect(docs.size).toBe(0);
  });

  it('keeps the previous save when a new one is cut off', async () => {
    const { db, docs, failAfter } = fakeDb();
    const s = new AccountStore(db, 'u_1');
    const first = blob(400_000, 1);
    await s.write(meta('One'), first);
    const before = docs.size;
    failAfter(3);
    await expect(s.write(meta('Two'), blob(900_000, 2))).rejects.toMatchObject({ code: 'quota_exceeded' });
    expect(Buffer.compare(await s.read('abc'), first)).toBe(0);
    expect((await s.list())[0].name).toBe('One');
    expect(docs.size).toBe(before);
  });
});
