// Where saved worlds are kept. Two places, one interface:
//   AccountStore  the artifact's database, in the viewer's private subtree:
//                 survives a cleared browser and follows them between devices.
//   BrowserStore  IndexedDB in this browser: always tried, used for autosave
//                 and whenever the account store is missing or refuses.

import { cleanName, fromBase64, SaveError, toBase64 } from '../core/save.ts';

export interface SaveMeta {
  id: string;
  name: string;
  /** Epoch milliseconds. */
  savedAt: number;
  /** In-game date and climate, for the list. */
  label: string;
  bytes: number;
  /** Small JPEG data URL, or ''. */
  thumb: string;
}

export interface SaveStore {
  readonly kind: 'account' | 'browser';
  list(): Promise<SaveMeta[]>;
  read(id: string): Promise<Uint8Array<ArrayBuffer>>;
  write(meta: SaveMeta, packed: Uint8Array<ArrayBuffer>): Promise<void>;
  remove(id: string): Promise<void>;
}

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

function cleanMeta(id: string, o: Record<string, unknown>): SaveMeta {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    id,
    name: cleanName(o.name) || 'Unnamed world',
    savedAt: n(o.savedAt),
    label: cleanName(o.label),
    bytes: n(o.bytes),
    thumb: typeof o.thumb === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(o.thumb) ? o.thumb : '',
  };
}

// ---------- This browser ----------

export class BrowserStore implements SaveStore {
  readonly kind = 'browser' as const;
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((ok, fail) => {
      const r = indexedDB.open('watershed', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('meta', { keyPath: 'id' });
        r.result.createObjectStore('data');
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    this.db.catch(() => (this.db = null));
    return this.db;
  }

  private async tx<T>(mode: IDBTransactionMode, run: (meta: IDBObjectStore, data: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
    const db = await this.open();
    return new Promise<T>((ok, fail) => {
      const t = db.transaction(['meta', 'data'], mode);
      const r = run(t.objectStore('meta'), t.objectStore('data'));
      t.oncomplete = () => ok(r ? r.result : (undefined as T));
      t.onerror = t.onabort = () => fail(t.error ?? new Error('storage failed'));
    });
  }

  async list(): Promise<SaveMeta[]> {
    const rows = await this.tx<Record<string, unknown>[]>('readonly', (m) => m.getAll());
    return rows.map((r) => cleanMeta(String(r.id), r));
  }
  async read(id: string): Promise<Uint8Array<ArrayBuffer>> {
    const b = await this.tx<Uint8Array<ArrayBuffer> | undefined>('readonly', (_, d) => d.get(id));
    if (!b) throw new SaveError('That save is no longer here.');
    return b;
  }
  async write(meta: SaveMeta, packed: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.tx('readwrite', (m, d) => {
      m.put(meta);
      d.put(packed, meta.id);
    });
  }
  async remove(id: string): Promise<void> {
    await this.tx('readwrite', (m, d) => {
      m.delete(id);
      d.delete(id);
    });
  }
}

// ---------- The viewer's account (artifact `db` capability) ----------

interface DocSnap {
  id: string;
  exists: boolean;
  data(): Record<string, unknown> | undefined;
}
interface DocRef {
  get(): Promise<DocSnap>;
  set(data: Record<string, unknown>): Promise<void>;
  delete(): Promise<void>;
  collection(path: string): { doc(id: string): DocRef };
}
export interface Db {
  doc(path: string): DocRef;
  collection(path: string): { get(): Promise<{ docs: DocSnap[] }> };
}

/** Bytes per chunk: 180 kB is 240 kB of base64, under the 256 KiB document cap. */
const CHUNK = 180_000;

/** One retry for a hiccup; a patient back-off when told to slow down. */
async function retry<T>(f: () => Promise<T>): Promise<T> {
  for (let k = 0; ; k++) {
    try {
      return await f();
    } catch (e) {
      const code = (e as { code?: string })?.code;
      const tries = code === 'resource_exhausted' ? 4 : code === 'unavailable' ? 1 : 0;
      if (k >= tries) throw e;
      await new Promise((r) => setTimeout(r, 2 ** k * (600 + Math.random() * 400)));
    }
  }
}

export class AccountStore implements SaveStore {
  readonly kind = 'account' as const;
  private db: Db;
  private root: string;
  constructor(db: Db, userId: string) {
    this.db = db;
    this.root = `data/users/${userId}`;
  }

  private doc(id: string): DocRef {
    return this.db.doc(`${this.root}/save-${id}`);
  }

  async list(): Promise<SaveMeta[]> {
    const { docs } = await retry(() => this.db.collection(this.root).get());
    return docs.filter((d) => d.exists && d.id.startsWith('save-')).map((d) => cleanMeta(d.id.slice(5), d.data() ?? {}));
  }

  async read(id: string): Promise<Uint8Array<ArrayBuffer>> {
    const ref = this.doc(id);
    const head = await retry(() => ref.get());
    const h = head.data();
    if (!head.exists || !h) throw new SaveError('That save is no longer here.');
    const chunks = Number(h.chunks);
    if (!Number.isInteger(chunks) || chunks < 1 || chunks > 200) throw new SaveError('That save is damaged.');
    const parts: Uint8Array[] = [];
    let len = 0;
    for (let k = 0; k < chunks; k++) {
      const s = await retry(() => ref.collection('chunks').doc(`${h.gen}-${k}`).get());
      const b64 = s.data()?.b64;
      if (!s.exists || typeof b64 !== 'string') throw new SaveError('That save is incomplete.');
      const b = fromBase64(b64);
      parts.push(b);
      len += b.length;
    }
    const out = new Uint8Array(len);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  /** Chunks first, then the head that points at them, then the old chunks go:
   *  a save cut off half way leaves the previous one intact. */
  async write(meta: SaveMeta, packed: Uint8Array<ArrayBuffer>): Promise<void> {
    const ref = this.doc(meta.id);
    const old = (await retry(() => ref.get())).data();
    const gen = newId();
    const chunks = Math.ceil(packed.length / CHUNK);
    let written = 0;
    try {
      for (; written < chunks; written++) {
        const b64 = toBase64(packed.subarray(written * CHUNK, (written + 1) * CHUNK));
        await retry(() => ref.collection('chunks').doc(`${gen}-${written}`).set({ b64 }));
      }
    } catch (e) {
      await this.dropChunks(ref, gen, written);
      throw e;
    }
    // If this fails the head may still have landed, so leave the chunks be.
    const { id: _, ...rest } = meta;
    await retry(() => ref.set({ ...rest, gen, chunks }));
    if (old) await this.dropChunks(ref, String(old.gen), Number(old.chunks) || 0);
  }

  async remove(id: string): Promise<void> {
    const ref = this.doc(id);
    const h = (await retry(() => ref.get())).data();
    await retry(() => ref.delete());
    if (h) await this.dropChunks(ref, String(h.gen), Number(h.chunks) || 0);
  }

  private async dropChunks(ref: DocRef, gen: string, count: number): Promise<void> {
    for (let k = 0; k < Math.min(count, 200); k++) {
      try {
        await ref.collection('chunks').doc(`${gen}-${k}`).delete();
      } catch {
        // A leftover chunk is harmless: nothing points at it.
      }
    }
  }
}

interface ClaudeHost {
  use(name: string): Promise<unknown>;
}
const host = () => (globalThis as { claude?: ClaudeHost }).claude;
export const inArtifact = () => typeof host()?.use === 'function';

export async function openAccountStore(): Promise<AccountStore | null> {
  try {
    const h = host();
    if (!h?.use) return null;
    const [db, user] = await Promise.all([h.use('db'), h.use('user')]);
    if (!db || !user) return null;
    const id = await (user as { id(): Promise<string | null> }).id();
    return id ? new AccountStore(db as Db, id) : null;
  } catch {
    return null;
  }
}

type Downloads = { save(r: { filename: string; data: string }): Promise<unknown> };
/** How to hand the player a file, or null where that is impossible. */
export async function openDownloads(): Promise<((filename: string, text: string) => Promise<void>) | null> {
  const h = host();
  if (h?.use) {
    try {
      const d = (await h.use('downloads')) as Downloads | null;
      return d ? async (filename, data) => void (await d.save({ filename, data })) : null;
    } catch {
      return null;
    }
  }
  return async (filename, text) => {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
}

/** What to tell the player when storing failed. */
export function explain(e: unknown): string {
  if (e instanceof SaveError) return e.message;
  const code = (e as { code?: string })?.code;
  if (code === 'quota_exceeded') return 'The storage for this page is full. Delete an old save and try again.';
  if (code === 'invalid_argument') return 'You have view-only access here, so worlds cannot be kept with the page.';
  if (code === 'declined') return 'The file was not saved.';
  if ((e as { name?: string })?.name === 'QuotaExceededError') return 'This browser has no room left. Delete an old save and try again.';
  return 'Storage did not answer. Try again in a moment.';
}
