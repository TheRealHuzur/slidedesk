// Umzug der Speicherdatei: zwei Freigaben (Ablage + Speicherordner) mit bestehendem Stand, falscher Ordner,
// fehlende, leere und beschaedigte Datei. Laeuft ohne ?ablage=demo ueber den echten Startweg;
// die Ordnerauswahl liefert Ordner aus dem Browserspeicher, die wie im Drive nebeneinander liegen.
import assert from 'node:assert/strict';
import { chromium, server, BASE, SHOTS, ablageFiles, watch, sleep } from './helpers.mjs';

const ABLAGE = 'drive/03 - Operatives Geschäft';
const ALT = ABLAGE + '/SlideDESK';
const NEU = 'drive/04 - Infrastruktur/01 Apps/SlideDESK';
const DATEI = '/slidedesk.json';
const step = (s) => console.log('·', s);

const ref = (path, page) => ({ path, page });
const bestand = {
  version: 1,
  seminars: [
    { id: 'sem1', name: 'Bestehendes Seminar', items: [
      { id: 'a', path: 'Seminarunterlagen/Duisburg/Einstieg Duisburg.pdf' }, { id: 'b', path: 'Module/BPMN Diagramme.pdf' }],
    links: [{ id: 'l', name: 'PICTURE', url: 'https://example.org/a?b=1#c' }], hotkeys: { 1: ref('Module/BPMN Diagramme.pdf', 3) },
    pause: { slides: [ref('Marketing/Pause Newsletter.pdf', 2)] }, protocols: [{ start: 1, end: 2, mode: 'dual', shown: [] }], created: 1, updated: 2, custom: 'behalten' },
    { id: 'sem2', name: 'Zweites Seminar', items: [], links: [], hotkeys: {}, pause: null, protocols: [], created: 1, updated: 2 },
  ],
  pause: { slides: [ref('Marketing/Pause Newsletter.pdf', 1)], interval: 7 },
  settings: { dwell: 9, mode: 'mirror', lastSeminar: 'sem1', lastDir: 'Module' },
};
const bestandText = JSON.stringify(bestand, null, 2);

const put = (page, path, text) => page.evaluate(async ({ path, text }) => {
  const parts = path.split('/'); let dir = await navigator.storage.getDirectory();
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
  const w = await (await dir.getFileHandle(parts.at(-1), { create: true })).createWritable();
  await w.write(text); await w.close();
}, { path, text });
/** Dateiinhalt oder null, wenn Datei oder Ordner fehlt. */
const get = (page, path) => page.evaluate(async (path) => {
  const parts = path.split('/'); let dir = await navigator.storage.getDirectory();
  try {
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
    return await (await (await dir.getFileHandle(parts.at(-1))).getFile()).text();
  } catch { return null; }
}, path);
const remove = (page, path) => page.evaluate(async (path) => {
  const parts = path.split('/'); let dir = await navigator.storage.getDirectory();
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
  await dir.removeEntry(parts.at(-1), { recursive: true });
}, path);
/** Naechste Ordnerauswahl beantworten. */
const willPick = (page, path) => page.evaluate((p) => { window.__pick = p; }, path);

async function geraet(browser, { files = [], rootBekannt = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  await ctx.addInitScript(() => {
    window.showDirectoryPicker = async () => {
      let dir = await navigator.storage.getDirectory();
      for (const p of window.__pick.split('/')) dir = await dir.getDirectoryHandle(p, { create: true });
      return dir;
    };
    // Gesperrte Ordner simulieren: Namen in localStorage, requestPermission gibt je Klick nur einen frei.
    const locked = () => JSON.parse(localStorage.getItem('test-locked') || '[]');
    FileSystemHandle.prototype.queryPermission = async function () { return locked().includes(this.name) ? 'prompt' : 'granted'; };
    FileSystemHandle.prototype.requestPermission = async function () {
      if (window.__activation === false) throw new DOMException('keine Nutzeraktion', 'SecurityError');
      window.__activation = false; setTimeout(() => { window.__activation = true; }, 100);
      localStorage.setItem('test-locked', JSON.stringify(locked().filter((n) => n !== this.name)));
      return 'granted';
    };
  });
  const page = await ctx.newPage();
  const errors = []; watch(page, errors);
  await page.goto(BASE + 'hilfe.html');
  await page.evaluate(async (files) => {
    for (const [path, b64] of files) {
      const parts = path.split('/'); let dir = await navigator.storage.getDirectory();
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1), { create: true })).createWritable();
      await w.write(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); await w.close();
    }
  }, files.map(([p, b]) => [`${ABLAGE}/${p}`, b]));
  if (rootBekannt) { // Stand eines Geraets mit 1.3.0: nur die Ablage ist gemerkt
    await page.evaluate(async (path) => {
      let dir = await navigator.storage.getDirectory();
      for (const p of path.split('/')) dir = await dir.getDirectoryHandle(p, { create: true });
      await new Promise((res, rej) => {
        const r = indexedDB.open('slidedesk', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onerror = () => rej(r.error);
        r.onsuccess = () => { const tx = r.result.transaction('kv', 'readwrite'); tx.objectStore('kv').put(dir, 'root'); tx.oncomplete = () => { r.result.close(); res(); }; };
      });
    }, ABLAGE);
  }
  return { ctx, page, errors };
}
const titel = (page, text) => page.waitForSelector(`.welcome h1:has-text("${text}")`, { timeout: 5000 });
const bereit = (page) => page.waitForFunction(() => /bereit/.test(document.querySelector('.start-status')?.textContent || ''), null, { timeout: 15000 });

const srv = await server();
const browser = await chromium.launch();
let page;
try {
  const pc = await geraet(browser, { files: ablageFiles() });
  page = pc.page;
  await put(page, ALT + DATEI, bestandText);

  step('Bestehendes Gerät: neue Version fragt nur nach dem Speicherordner');
  await page.goto(BASE);
  await titel(page, 'Speicherordner freigeben');
  await page.screenshot({ path: SHOTS + '/70-speicherordner.png' });

  step('Alter Ort und die Ablage selbst werden abgelehnt');
  for (const p of [ALT, ABLAGE]) {
    await willPick(page, p);
    await page.click('text=Speicherordner wählen');
    await page.waitForSelector('.welcome .error:has-text("gehört zur PDF-Ablage")');
    await page.reload(); await titel(page, 'Speicherordner freigeben');
  }

  step('Datei noch nicht kopiert: Meldung statt leerem Start');
  await willPick(page, NEU);
  await page.click('text=Speicherordner wählen');
  await titel(page, 'Speicherdatei nicht gefunden');
  await page.screenshot({ path: SHOTS + '/71-nicht-gefunden.png' });
  await page.click('text=Neue Speicherdatei anlegen');
  await page.click('.modal >> text=Abbrechen');
  assert.equal(await get(page, NEU + DATEI), null, 'ohne Bestätigung wird nichts angelegt');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await sleep(700);
  assert.equal(await get(page, NEU + DATEI), null, 'auch im Hintergrund wird nichts angelegt');

  step('Datei kopiert: vollständiger Stand, PDFs öffnen sich');
  await put(page, NEU + DATEI, bestandText);
  await page.click('text=Erneut prüfen');
  await bereit(page);
  assert.deepEqual(await page.evaluate(() => window.app.store.data), bestand, 'Stand vollständig übernommen');
  assert.match(await page.textContent('.start-status'), /2 PDFs bereit/);
  assert.equal(await page.locator('.start-status .chip.err').count(), 0);

  step('Änderung geht nur an den neuen Ort');
  await page.click('.side-item:has-text("Zweites Seminar")');
  await sleep(900);
  assert.deepEqual(JSON.parse(await get(page, NEU + DATEI)), { ...bestand, settings: { ...bestand.settings, lastSeminar: 'sem2' } });
  assert.equal(await get(page, ALT + DATEI), bestandText, 'alte Datei unverändert');

  step('Alter Ordner gelöscht: Neustart ohne Rückfrage, nichts wird dort angelegt');
  await remove(page, ALT);
  await page.reload();
  await page.waitForSelector('.sem-name');
  await page.click('.side-item:has-text("Bestehendes Seminar")');
  await bereit(page);
  await page.click('text=Präsentieren');
  await page.waitForFunction(() => window.app.show.active && !window.app.show.loading);
  await page.keyboard.press('1'); await sleep(300);
  assert.deepEqual(await page.evaluate(() => [window.app.show.pos.i, window.app.show.pos.page ?? window.app.show.pos.p]), [1, 3], 'Schnelltaste springt auf die gespeicherte Folie');
  await page.keyboard.press('x'); await page.keyboard.press('Enter'); await sleep(900);
  assert.equal(await page.evaluate(async (p) => {
    let dir = await navigator.storage.getDirectory();
    for (const x of p.split('/')) dir = await dir.getDirectoryHandle(x);
    for await (const n of dir.keys()) if (n === 'SlideDESK') return true;
    return false;
  }, ABLAGE), false, 'alter Ordner entsteht nicht neu');

  step('Einstellungen nennen beide Orte');
  await page.click('.side-item:has-text("Einstellungen")');
  assert.match(await page.textContent('.content'), /PDFs: „03 - Operatives Geschäft“/);
  assert.match(await page.textContent('.content'), /Speicherdatei: „SlideDESK\/slidedesk\.json“/);

  step('Falscher Ordner in den Einstellungen: zurück zum bisherigen');
  await willPick(page, 'drive/04 - Infrastruktur/01 Apps');
  await page.click('text=Anderen Speicherordner wählen');
  await titel(page, 'Speicherdatei nicht gefunden');
  await page.click('text=Zurück zum bisherigen Ordner');
  await page.waitForSelector('.sem-name');

  step('Datei verschwindet im Betrieb: bleibender Hinweis, nichts wird neu angelegt, Änderung geht nicht verloren');
  const vorher = await get(page, NEU + DATEI);
  await remove(page, NEU + DATEI);
  await page.fill('.sem-name', 'Umbenannt'); await page.press('.sem-name', 'Tab');
  await page.waitForSelector('.data-warning:has-text("nicht gefunden")', { timeout: 4000 });
  await page.screenshot({ path: SHOTS + '/72-hinweis.png' });
  assert.equal(await get(page, NEU + DATEI), null);
  await put(page, NEU + DATEI, vorher);
  await page.click('.data-warning >> text=Erneut prüfen');
  // Dateistand wie zuletzt gelesen: die offene Änderung wird nachgespeichert
  await page.waitForFunction(() => !document.querySelector('.data-warning').childElementCount);
  assert.ok(JSON.parse(await get(page, NEU + DATEI)).seminars.some((s) => s.name === 'Umbenannt'), 'offene Änderung nachgespeichert');

  step('Beschädigte und leere Datei: anhalten, Datei nicht anfassen');
  for (const [text, t] of [['{"version":1,"semin', 'beschädigt'], ['{}', 'beschädigt'], ['', 'leer']]) {
    await put(page, NEU + DATEI, text);
    await page.evaluate(() => window.app.store?.save()); // laufende App ueberschreibt sie nicht
    assert.equal(await get(page, NEU + DATEI), text);
    await page.reload();
    await titel(page, 'Speicherdatei ist ' + t);
    assert.equal(await page.locator('text=Neue Speicherdatei anlegen').count(), 0);
    await sleep(600);
    assert.equal(await get(page, NEU + DATEI), text);
  }
  await put(page, NEU + DATEI, vorher);
  await page.click('text=Erneut prüfen');
  await page.waitForSelector('.sem-name');

  step('Zugriff bestätigen, wenn der Browser je Klick nur einen Ordner freigibt');
  await page.evaluate(() => localStorage.setItem('test-locked', JSON.stringify(['03 - Operatives Geschäft', 'SlideDESK'])));
  await page.reload();
  await titel(page, 'Willkommen zurück');
  assert.match(await page.textContent('.welcome'), /„03 - Operatives Geschäft“ und „SlideDESK“/);
  await page.click('text=Zugriff bestätigen');
  await page.waitForFunction(() => /Zugriff auf „SlideDESK“ bestätigen/.test(document.querySelector('.welcome')?.textContent || ''));
  await sleep(150);
  await page.click('text=Zugriff bestätigen');
  await page.waitForSelector('.sem-name');
  assert.deepEqual(pc.errors.filter((e) => !/willReadFrequently|Speichern fehlgeschlagen/.test(e)), []);
  await pc.ctx.close();

  step('Neues Gerät ohne Daten: beide Schritte, Neuanlage nur nach Bestätigung');
  const neu = await geraet(browser, { rootBekannt: false });
  page = neu.page;
  await page.goto(BASE);
  await willPick(page, ABLAGE);
  await page.click('text=Ablage freigeben');
  await titel(page, 'Speicherordner freigeben');
  await willPick(page, NEU);
  await page.click('text=Speicherordner wählen');
  await titel(page, 'Speicherdatei nicht gefunden');
  await page.click('text=Neue Speicherdatei anlegen');
  await page.click('text=Leer neu anfangen');
  await page.waitForSelector('text=Lege dein erstes Seminar an');
  assert.deepEqual(JSON.parse(await get(page, NEU + DATEI)).seminars, []);
  await neu.ctx.close();
  console.log('ALLES OK: Umzug mit bestehendem Stand, alter Ort bleibt unberührt, kein stiller Leerstart');
} catch (e) {
  console.log('FEHLER', e.stack);
  await page?.screenshot({ path: SHOTS + '/err-umzug.png' }).catch(() => {});
  process.exitCode = 1;
} finally { await browser.close(); srv.kill(); }
