// The Saves dialog, quick save and autosave.

import { cleanName, decodeWorld, encodeWorld, fromFileText, pack, SaveError, type SaveExtras, toFileText, unpack } from '../core/save.ts';
import type { World } from '../core/world.ts';
import { type AccountStore, BrowserStore, explain, inArtifact, newId, openAccountStore, openDownloads, type SaveMeta, type SaveStore } from './stores.ts';

export interface SavesHost {
  world(): World;
  extras(): SaveExtras;
  /** Small JPEG data URL of the current view. */
  thumbnail(): string;
  load(world: World, extras: SaveExtras): void;
  /** Stop the clock while a dialog or load is in progress. */
  hold(on: boolean): void;
}

const AUTO = 'auto';
const PREVIOUS = 'previous';
const AUTOSAVE_MS = 60_000;
/** Largest file accepted; a real one is about 2 MB. */
const MAX_FILE = 30 * 1024 * 1024;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const size = (b: number) => `${(b / 1e6).toFixed(1)} MB`;
const isAuto = (id: string) => id === AUTO || id === PREVIOUS;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export class Saves {
  private host: SavesHost;
  private browser = new BrowserStore();
  private account: AccountStore | null = null;
  private accountReady: Promise<void>;
  private download: ((filename: string, text: string) => Promise<void>) | null = null;
  /** The named save this world came from or was last saved to. */
  private current: { store: SaveStore; meta: SaveMeta } | null = null;
  private busy = false;
  private resumed = false;
  private lastMark = '';
  private autosaving = false;
  private toastTimer = 0;
  private listing = 0;

  constructor(host: SavesHost) {
    this.host = host;
    this.accountReady = (async () => {
      [this.account, this.download] = await Promise.all([openAccountStore(), openDownloads()]);
    })();
    $('btn-saves').addEventListener('click', () => this.open());
    // Arrow keys move the caret here, not the camera.
    $('saves').addEventListener('keydown', (e) => {
      if (e.key.startsWith('Arrow')) e.stopPropagation();
    });
    $('saves-close').addEventListener('click', () => this.close());
    $('saves').addEventListener('click', (e) => {
      if (e.target === $('saves')) this.close();
    });
    $('saves-form').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.saveNew();
    });
    $('saves-file').addEventListener('click', () => void this.exportCurrent());
    $('saves-open').addEventListener('click', () => $<HTMLInputElement>('saves-input').click());
    $<HTMLInputElement>('saves-input').addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      const f = input.files?.[0];
      input.value = '';
      if (f) void this.importFile(f);
    });
    setInterval(() => void this.autosave(), AUTOSAVE_MS);
    window.addEventListener('pagehide', () => void this.autosave());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void this.autosave();
    });
  }

  get isOpen(): boolean {
    return !$('saves').hidden;
  }

  // ---------- Snapshots ----------

  private label(): string {
    const c = this.host.world().calendar();
    return `Year ${c.year}, ${c.seasonName}, day ${c.seasonDay}`;
  }

  /** Snapshot now; compression happens off the main thread. */
  private snapshot(id: string, name: string): Promise<{ meta: SaveMeta; packed: Uint8Array<ArrayBuffer> }> {
    const raw = encodeWorld(this.host.world(), this.host.extras());
    const meta = { id, name, savedAt: Date.now(), label: this.label(), bytes: 0, thumb: this.host.thumbnail() };
    return pack(raw).then((packed) => ({ meta: { ...meta, bytes: packed.length }, packed }));
  }

  /** Changes whenever there is something new to save. */
  private mark(): string {
    const w = this.host.world();
    return [w.seed, w.n, w.tick, w.terrainVersion, w.plantVersion, w.ledger.poured, w.springs.length, w.gates.map((g) => +g.open).join('')].join();
  }

  // ---------- Autosave ----------

  async autosave(): Promise<void> {
    if (!this.resumed || this.autosaving) return;
    const mark = this.mark();
    if (mark === this.lastMark) return;
    this.autosaving = true;
    try {
      const s = await this.snapshot(AUTO, 'Autosave');
      await this.browser.write(s.meta, s.packed);
      this.lastMark = mark;
    } catch {
      // No browser storage here: named saves and files still work.
    } finally {
      this.autosaving = false;
    }
  }

  /** On opening the page: pick up where the player left off. */
  async resume(): Promise<void> {
    this.host.hold(true);
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      this.host.hold(false);
    }, 4000);
    try {
      const metas = await this.browser.list();
      const meta = metas.find((m) => m.id === AUTO);
      if (meta) {
        const packed = await this.browser.read(AUTO);
        try {
          const { world, extras } = decodeWorld(await unpack(packed));
          if (late) throw new SaveError('Your last world took too long to open. It is in Saves as “Previous world”.');
          this.host.load(world, extras);
          this.lastMark = this.mark();
          this.toast(`Picked up where you left off: ${meta.label}.`);
        } catch (e) {
          // Keep what could not be opened out of the next autosave's way.
          await this.browser.write({ ...meta, id: PREVIOUS, name: 'Previous world' }, packed);
          this.toast(explain(e), true);
        }
      }
    } catch {
      // No browser storage.
    } finally {
      clearTimeout(timer);
      if (!late && !this.isOpen) this.host.hold(false);
      this.resumed = true;
    }
  }

  /** Call just before the current world is thrown away. */
  keepPrevious(): Promise<boolean> {
    this.current = null;
    if (!this.resumed) return Promise.resolve(false);
    return this.snapshot(PREVIOUS, 'Previous world')
      .then((s) => this.browser.write(s.meta, s.packed))
      .then(() => true, () => false);
  }

  // ---------- Saving ----------

  /** Where new named saves go. */
  private target(): SaveStore {
    return this.account ?? this.browser;
  }

  private async store(id: string, name: string, store: SaveStore, fresh = false): Promise<void> {
    const { meta, packed } = await this.snapshot(id, name);
    let used = store;
    let note = '';
    try {
      await store.write(meta, packed);
    } catch (e) {
      // A fresh save the account refused can still go in this browser.
      if (store.kind !== 'account' || !fresh) throw e;
      note = ` ${explain(e)}`;
      await this.browser.write(meta, packed);
      used = this.browser;
    }
    this.current = { store: used, meta };
    this.toast(`Saved “${name}”${used.kind === 'browser' && note ? ' in this browser.' + note : '.'}`, !!note);
  }

  private async saveNew(): Promise<void> {
    const input = $<HTMLInputElement>('saves-name');
    const name = cleanName(input.value) || this.label();
    await this.run('Saving…', async () => {
      await this.accountReady;
      await this.store(newId(), name, this.target(), true);
    });
  }

  /** Cmd/Ctrl+S: save over the current save, or ask for a name. */
  quickSave(): void {
    const c = this.current;
    if (!c || this.isOpen) {
      if (!this.isOpen) this.open();
      return;
    }
    if (this.busy) return;
    this.busy = true;
    this.toast('Saving…');
    this.store(c.meta.id, c.meta.name, c.store)
      .catch((e) => this.toast(explain(e), true))
      .finally(() => (this.busy = false));
  }

  private async exportPacked(name: string, packed: Uint8Array): Promise<void> {
    if (!this.download) throw new SaveError('Files cannot be saved from here.');
    const base = name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 50) || 'world';
    await this.download(`watershed-${base}.json`, toFileText(name, packed));
  }

  private async exportCurrent(): Promise<void> {
    await this.run('Preparing the file…', async () => {
      const name = cleanName($<HTMLInputElement>('saves-name').value) || this.label();
      await this.exportPacked(name, (await this.snapshot('', name)).packed);
    });
  }

  // ---------- Loading ----------

  /** Swap worlds; returns whether the old one was kept as "Previous world". */
  private async show(packed: Uint8Array<ArrayBuffer>): Promise<boolean> {
    const { world, extras } = decodeWorld(await unpack(packed)); // before touching the current world
    const kept = await this.keepPrevious();
    this.host.load(world, extras);
    return kept;
  }

  private async loadFrom(store: SaveStore, meta: SaveMeta): Promise<void> {
    await this.run('Opening…', async () => {
      const kept = await this.show(await store.read(meta.id));
      this.current = isAuto(meta.id) ? null : { store, meta };
      this.close();
      this.toast(`Opened “${meta.name}”.${kept ? ' The world you were in is in Saves as “Previous world”.' : ''}`);
    });
  }

  private async importFile(f: File): Promise<void> {
    await this.run('Opening…', async () => {
      if (f.size > MAX_FILE) throw new SaveError('That file is too large to be a Watershed world.');
      const { name, packed } = fromFileText(await f.text());
      await this.show(packed);
      this.close();
      this.toast(`Opened “${name || f.name}”. Save it to keep it in your list.`);
    });
  }

  // ---------- Dialog ----------

  open(): void {
    this.host.hold(true);
    $('saves').hidden = false;
    this.status('');
    const input = $<HTMLInputElement>('saves-name');
    input.value = this.current?.meta.name ?? this.label();
    input.focus();
    input.select();
    $('saves-list').replaceChildren(el('p', 'note', 'Looking for your saves…'));
    void this.refresh();
  }

  close(): void {
    $('saves').hidden = true;
    this.host.hold(false);
    $('btn-saves').blur();
  }

  private status(text: string, bad = false): void {
    const s = $('saves-status');
    s.textContent = text;
    s.classList.toggle('bad', bad);
  }

  private async run(doing: string, f: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    $('saves-card').inert = true;
    this.status(doing);
    try {
      await f();
      this.status('');
      if (this.isOpen) await this.refresh();
    } catch (e) {
      this.status(explain(e), true);
    } finally {
      this.busy = false;
      $('saves-card').inert = false;
    }
  }

  private async refresh(): Promise<void> {
    const turn = ++this.listing;
    const read = (s: SaveStore | null) => (s ? s.list().then((m) => m, () => null) : Promise.resolve<SaveMeta[] | null>([]));
    const mineHere = await read(this.browser);
    if (turn !== this.listing) return;
    this.draw(mineHere ?? [], [], inArtifact() && !this.account ? 'Looking for worlds kept with this page…' : '');
    await this.accountReady;
    const acct = await Promise.race([read(this.account), new Promise<null>((r) => setTimeout(() => r(null), 10_000))]);
    if (turn !== this.listing) return;
    this.draw(mineHere ?? [], acct ?? [], acct === null ? 'Worlds kept with this page could not be reached. Close this and try again.' : '');
    $('saves-file').hidden = !this.download;
    $('saves-where').textContent = this.account
      ? 'Saves are kept with this page, visible only to you, and follow you to other devices.'
      : 'Saves are kept in this browser. Save to a file to keep a copy elsewhere.';
  }

  private draw(here: SaveMeta[], acct: SaveMeta[], note: string): void {
    const newest = (a: SaveMeta, b: SaveMeta) => b.savedAt - a.savedAt;
    const box = $('saves-list');
    box.replaceChildren();
    const group = (title: string, store: SaveStore | null, rows: SaveMeta[]) => {
      if (!store || !rows.length) return;
      box.append(el('h3', '', title));
      for (const m of rows.sort(newest)) box.append(this.row(store, m));
    };
    const local = here.filter((m) => !isAuto(m.id));
    group('Your worlds', this.account, acct);
    group(acct.length || this.account ? 'In this browser' : 'Your worlds', this.browser, local);
    group('Kept automatically in this browser', this.browser, here.filter((m) => isAuto(m.id)));
    if (note) box.append(el('p', 'note', note));
    else if (!box.childElementCount) box.append(el('p', 'note', 'No saves yet.'));
  }

  private row(store: SaveStore, m: SaveMeta): HTMLElement {
    const row = el('div', 'save-row');
    if (m.thumb) {
      const img = el('img');
      img.src = m.thumb;
      img.alt = '';
      row.append(img);
    } else row.append(el('div', 'no-thumb'));
    const text = el('div', 'save-text');
    text.append(el('b', '', m.name), el('span', '', m.label), el('span', '', `${when.format(m.savedAt)} · ${size(m.bytes)}`));
    const acts = el('div', 'save-acts');
    const button = (label: string, act: () => void, cls = '') => {
      const b = el('button', `btn ${cls}`, label);
      b.type = 'button';
      b.setAttribute('aria-label', `${label}: ${m.name}`);
      b.addEventListener('click', act);
      acts.append(b);
      return b;
    };
    /** First press arms, second press acts. */
    const twice = (label: string, sure: string, act: () => void) => {
      const b = button(label, () => {
        if (b.dataset.armed) return act();
        b.dataset.armed = '1';
        b.textContent = sure;
        b.classList.add('danger');
        setTimeout(() => {
          delete b.dataset.armed;
          b.textContent = label;
          b.classList.remove('danger');
        }, 4000);
      });
    };
    button('Open', () => void this.loadFrom(store, m), 'primary');
    if (!isAuto(m.id)) {
      twice('Save over', 'Replace it?', () => void this.run('Saving…', () => this.store(m.id, m.name, store)));
    }
    if (this.download) {
      button('To file', () => void this.run('Preparing the file…', async () => this.exportPacked(m.name, await store.read(m.id))));
    }
    if (!isAuto(m.id)) {
      twice('Delete', 'Delete it?', () => void this.run('Deleting…', async () => {
        await store.remove(m.id);
        if (this.current?.meta.id === m.id) this.current = null;
      }));
    }
    row.append(text, acts);
    return row;
  }

  toast(text: string, bad = false): void {
    const t = $('toast');
    t.textContent = text;
    t.classList.toggle('bad', bad);
    t.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (t.hidden = true), bad ? 8000 : 4500);
  }
}
