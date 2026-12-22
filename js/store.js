// Ablage und Speicherdatei.
// Die App bekommt zwei Ordner freigegeben:
// 1. die Ablage (z. B. "03 - Operatives Geschäft"): PDFs, nur ueber relative Pfade referenziert.
// 2. den Speicherordner (z. B. "04 - Infrastruktur/01 Apps/SlideDESK"): darin direkt slidedesk.json.
// Die Speicherdatei wird nie stillschweigend angelegt; nur createDataFile() erzeugt sie.

import { debounce, uid } from './util.js';

const DB = 'slidedesk';
const DATA_FILE = 'slidedesk.json';
/** Bis 1.3.0 lag die Speicherdatei in diesem Unterordner der Ablage. */
const OLD_DATA_DIR = 'slidedesk';
export const DATA_VERSION = 1;

// ---------- IndexedDB fuer den Ordner-Handle (nur auf diesem Geraet) ----------
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function kv(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', mode);
    const req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => res(req?.result);
    tx.onerror = () => rej(tx.error);
  });
}
export const kvGet = (k) => kv('readonly', (s) => s.get(k));
export const kvSet = (k, v) => kv('readwrite', (s) => s.put(v, k));

export const fsSupported = () => typeof window.showDirectoryPicker === 'function';

/** Demo-Ablage im Browserspeicher (fuer Tests und zum Ausprobieren ohne Freigabe). */
export const isDemo = () => new URLSearchParams(location.search).get('ablage') === 'demo';

async function demoDir(name) {
  const opfs = await navigator.storage.getDirectory();
  return opfs.getDirectoryHandle(name, { create: true });
}

export async function storedRoot() {
  if (isDemo()) return demoDir('demo-ablage');
  try { return (await kvGet('root')) || null; } catch { return null; }
}

export async function storedDataDir() {
  if (isDemo()) return demoDir('demo-speicher');
  try { return (await kvGet('dataDir')) || null; } catch { return null; }
}

/** 'granted' | 'prompt' | 'denied' */
export async function permissionState(handle) {
  if (!handle.queryPermission) return 'granted'; // OPFS
  return handle.queryPermission({ mode: 'readwrite' });
}

/** Muss aus einer Nutzeraktion heraus aufgerufen werden. */
export async function requestPermission(handle) {
  if (!handle.requestPermission) return 'granted';
  return handle.requestPermission({ mode: 'readwrite' });
}

export async function pickRoot() {
  const handle = await window.showDirectoryPicker({ id: 'slidedesk-ablage', mode: 'readwrite' });
  await kvSet('root', handle);
  return handle;
}

/** Nur auswaehlen; gemerkt wird der Speicherordner erst nach erfolgreichem Laden (rememberDataDir). */
export const pickDataDir = () => window.showDirectoryPicker({ id: 'slidedesk-speicher', mode: 'readwrite' });

export async function rememberDataDir(handle) { if (!isDemo()) await kvSet('dataDir', handle); }

/** Ist das der Ort, an dem die Speicherdatei bis 1.3.0 lag, oder die Ablage selbst? */
export async function isOldDataPlace(root, dir) {
  const parts = await root.resolve(dir).catch(() => null);
  return !!parts && (parts.length === 0 || (parts.length === 1 && parts[0].toLowerCase() === OLD_DATA_DIR));
}

// ---------- Pfade ----------
export async function fileByPath(root, path) {
  const parts = path.split('/').filter(Boolean);
  let dir = root;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
  return dir.getFileHandle(parts[parts.length - 1]);
}

/** Relativer Pfad eines Handles innerhalb der Ablage, oder null wenn ausserhalb. */
export async function relPath(root, handle) {
  try {
    const parts = await root.resolve(handle);
    return parts ? parts.join('/') : null;
  } catch { return null; }
}

/** Inhalt eines Ordners: Unterordner und PDFs, sortiert. */
export async function listDir(root, path = '') {
  let dir = root;
  for (const p of path.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(p);
  const dirs = [];
  const files = [];
  for await (const [name, handle] of dir.entries()) {
    if (name.startsWith('.') || name.startsWith('~$')) continue;
    if (handle.kind === 'directory') dirs.push(name);
    else if (/\.pdf$/i.test(name)) files.push(name);
  }
  const cmp = (a, b) => a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' });
  return { dirs: dirs.sort(cmp), files: files.sort(cmp) };
}

/** Rekursive Suche nach PDFs (begrenzt, damit grosse Drive-Ordner nicht ewig laufen). */
export async function findPdfs(root, query, { maxDepth = 7, limit = 300, signal } = {}) {
  const q = query.toLowerCase();
  const out = [];
  async function walk(dir, prefix, depth) {
    if (depth > maxDepth || out.length >= limit || signal?.aborted) return;
    const subs = [];
    for await (const [name, handle] of dir.entries()) {
      if (name.startsWith('.') || name.startsWith('~$')) continue;
      const p = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === 'directory') subs.push([handle, p]);
      else if (/\.pdf$/i.test(name) && p.toLowerCase().includes(q)) out.push(p);
      if (out.length >= limit) return;
    }
    for (const [h, p] of subs) await walk(h, p, depth + 1);
  }
  await walk(root, '', 0);
  return out.sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
}

// ---------- Speicherdatei ----------
export function emptyData() {
  return {
    version: DATA_VERSION,
    seminars: [],
    pause: { slides: [], interval: 15 },
    settings: { dwell: 5, mode: 'mirror' },
  };
}

export function newSeminar(name) {
  return { id: uid(), name, items: [], links: [], hotkeys: {}, pause: null, protocols: [], created: Date.now(), updated: Date.now() };
}

function normalizeData(d) {
  const e = emptyData();
  const out = { ...e, ...d, pause: { ...e.pause, ...(d.pause || {}) }, settings: { ...e.settings, ...(d.settings || {}) } };
  out.seminars = (out.seminars || []).map((s) => ({ hotkeys: {}, pause: null, protocols: [], items: [], ...s, links: Array.isArray(s.links) ? s.links : [] }));
  return out;
}

/** Die Speicherdatei ist nicht benutzbar. code: 'missing' | 'empty' | 'broken' */
export class DataError extends Error {
  constructor(code) {
    super({
      missing: 'Die Speicherdatei slidedesk.json wurde nicht gefunden.',
      empty: 'Die Speicherdatei slidedesk.json ist leer.',
      broken: 'Die Speicherdatei slidedesk.json ist beschädigt oder keine SlideDESK-Datei.',
    }[code]);
    this.name = 'DataError';
    this.code = code;
  }
}

function parseData(text) {
  if (!text.trim()) throw new DataError('empty');
  let d;
  try { d = JSON.parse(text); } catch { throw new DataError('broken'); }
  if (!d || !Array.isArray(d.seminars)) throw new DataError('broken');
  return d;
}

async function existingFile(dir) {
  try { return await dir.getFileHandle(DATA_FILE); } catch (e) {
    throw e.name === 'NotFoundError' ? new DataError('missing') : e;
  }
}

async function writeText(fh, text) {
  const w = await fh.createWritable();
  await w.write(text);
  await w.close();
}

/** Einziger Weg, eine Speicherdatei anzulegen. Eine vorhandene bleibt unangetastet. */
export async function createDataFile(dir) {
  try { await existingFile(dir); return; } catch (e) { if (e.code !== 'missing') throw e; }
  await writeText(await dir.getFileHandle(DATA_FILE, { create: true }), JSON.stringify(emptyData(), null, 2));
}

export class Store {
  /** dir: der freigegebene Speicherordner */
  constructor(dir) {
    this.dir = dir;
    this.data = emptyData();
    this.unsaved = false; // letztes Speichern fehlgeschlagen
    this.saveSoon = debounce(() => this.save(), 400);
    this.saving = Promise.resolve();
  }

  /** Wirft DataError, wenn die Datei fehlt, leer oder beschaedigt ist; this.data bleibt dann unveraendert. */
  async load() {
    const file = await (await existingFile(this.dir)).getFile();
    const text = await file.text();
    this.data = normalizeData(parseData(text));
    this.fileModified = file.lastModified;
    this.lastText = text;
    this.unsaved = false;
    return this.data;
  }

  /** Prueft, ob die Datei inzwischen von einem anderen Geraet geaendert wurde (Drive-Sync). Wirft, wenn sie fehlt. */
  async changedElsewhere() {
    await this.saving;
    const file = await (await existingFile(this.dir)).getFile();
    if (file.lastModified === this.fileModified) return false;
    return (await file.text()) !== this.lastText;
  }

  /** Schreibt nur auf eine vorhandene, intakte Speicherdatei; legt nie eine neue an. */
  save() {
    this.saving = this.saving.then(async () => {
      const fh = await existingFile(this.dir);
      parseData(await (await fh.getFile()).text());
      const text = JSON.stringify(this.data, null, 2);
      await writeText(fh, text);
      this.lastText = text;
      this.unsaved = false;
      try { this.fileModified = (await fh.getFile()).lastModified; } catch {}
      this.onSaved?.();
    }).catch((e) => {
      console.warn('Speichern fehlgeschlagen', e);
      this.unsaved = true;
      this.onError?.(e);
    });
    return this.saving;
  }

  seminar(id) { return this.data.seminars.find((s) => s.id === id); }

  touch(sem) {
    if (sem) sem.updated = Date.now();
    this.saveSoon();
  }
}
