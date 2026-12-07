// RNF2 measurement (0.7 Fase 6): full-text search over 200 thousand transcript items, the extra insert cost of
// the FTS triggers and the background backfill of a pre-0.7 database (with the event-loop lag it causes).
// Loads the real TypeScript store through Vite. Writes only to a temp folder, removed at the end.
// Usage: node tools/perf-search.mjs [items=200000]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createServer } from 'vite';

const ITEMS = Number(process.argv[2] ?? 200_000);
const PER_PANE = 2000; // TRANSCRIPT_MAX_ITEMS
const PANES = Math.ceil(ITEMS / PER_PANE);
const root = resolve(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'quadro-perf-search-'));

const vite = await createServer({ root, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true } });
const load = (p) => vite.ssrLoadModule(p);
const { openDb } = await load('/src/daemon/store/db.ts');
const { createStore } = await load('/src/daemon/store/index.ts');
const { MIGRATIONS } = await load('/src/daemon/store/migrations.ts');
const { SearchIndexer } = await load('/src/daemon/store/searchIndexer.ts');
const { DatabaseSync } = await import('node:sqlite');

// deterministic pseudo-text: Portuguese-ish words, some with accents
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const syll = ['ca', 'ção', 'de', 'ma', 'ri', 'to', 'pé', 'lu', 'na', 'si', 'vo', 'gê', 'bra', 'fi', 'que', 'lo'];
const vocab = Array.from({ length: 3000 }, () => Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => syll[Math.floor(rnd() * syll.length)]).join(''));
const common = ['agente', 'arquivo', 'teste', 'erro', 'função'];
const sentence = () => {
  const n = 8 + Math.floor(rnd() * 25);
  const words = Array.from({ length: n }, () => (rnd() < 0.1 ? common[Math.floor(rnd() * common.length)] : vocab[Math.floor(rnd() * vocab.length)]));
  return words.join(' ');
};
const texts = Array.from({ length: 5000 }, sentence);
const item = (i) => ({ kind: i % 2 ? 'text' : 'user', text: `${texts[i % texts.length]} n${i}` });

const rows = [];
const report = (label, value) => {
  rows.push([label, value]);
  console.log(`${label}: ${value}`);
};

function fill(store, projectId) {
  const t0 = performance.now();
  let n = 0;
  for (let p = 0; p < PANES && n < ITEMS; p++) {
    const pane = store.panes.create({ projectId, kind: 'agent', rect: { x: 0, y: 0, w: 1, h: 1 }, config: { agent: 'claude', role: 'solo', permissionMode: 'auto' } });
    for (let b = 0; b < PER_PANE && n < ITEMS; b += 500) {
      const batch = [];
      for (let k = 0; k < 500 && n < ITEMS; k++) batch.push(item(n++));
      store.transcript.append(pane.id, batch, n);
    }
  }
  return performance.now() - t0;
}

let failed = false;
try {
  // 1. insert cost with triggers vs. without
  const withDb = openDb(join(tmp, 'with.db'));
  const withStore = createStore(withDb);
  const msWith = fill(withStore, withStore.projects.open(join(tmp, 'proj')).id);
  const noDb = openDb(join(tmp, 'without.db'));
  noDb.exec('DROP TRIGGER transcript_fts_ai; DROP TRIGGER transcript_fts_ad;');
  const noStore = createStore(noDb);
  const msWithout = fill(noStore, noStore.projects.open(join(tmp, 'proj')).id);
  noDb.close();
  report(`insert ${ITEMS} itens com gatilhos`, `${(msWith / 1000).toFixed(1)} s`);
  report(`insert ${ITEMS} itens sem gatilhos`, `${(msWithout / 1000).toFixed(1)} s`);
  report('custo extra por item', `${(((msWith - msWithout) * 1000) / ITEMS).toFixed(0)} µs`);

  // 2. search latency (median of 5)
  const projectId = withStore.projects.listOpen()[0].id;
  const queries = ['agente', 'funcao teste', 'erro arquivo agente', 'n199999', 'cação', 'ma', 'zzzinexistente'];
  let worst = 0;
  for (const q of queries) {
    const times = [];
    let hits = 0;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      hits = withStore.search.search(projectId, q).length;
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const med = times[2];
    worst = Math.max(worst, med);
    report(`busca "${q}" (${hits} resultados)`, `${med.toFixed(1)} ms`);
  }
  report('pior mediana de busca', `${worst.toFixed(1)} ms (meta < 300 ms)`);
  if (worst >= 300) failed = true;
  withDb.close();

  // 3. backfill of a v3 database: total time and the longest event-loop stall
  const oldPath = join(tmp, 'old.db');
  const old = new DatabaseSync(oldPath);
  old.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  old.exec('BEGIN');
  for (const m of MIGRATIONS.slice(0, 3)) old.exec(m);
  old.exec('PRAGMA user_version = 3');
  old.exec('COMMIT');
  old.close();
  const oldDb = openDb(oldPath); // migrates to the current version (v4 sets the backfill cursor)
  // put the old rows in with the triggers off, as a 0.6 database would have them
  oldDb.exec('DROP TRIGGER transcript_fts_ai;');
  const oldStore = createStore(oldDb);
  const oldProject = oldStore.projects.open(join(tmp, 'proj'));
  fill(oldStore, oldProject.id);
  oldDb.exec(`CREATE TRIGGER transcript_fts_ai AFTER INSERT ON transcript
    WHEN new.kind IN ('user', 'text', 'error') AND json_extract(new.json, '$.text') IS NOT NULL
    BEGIN INSERT INTO transcript_fts(rowid, text) VALUES (new.rowid, json_extract(new.json, '$.text')); END;`);
  const maxRow = oldDb.prepare('SELECT MAX(rowid) AS m FROM transcript').get().m;
  oldStore.settings.set('search.backfill', { transcript: maxRow, archive: 0, notes: 0 });
  const ix = new SearchIndexer(oldDb, oldStore.settings);
  let maxLag = 0;
  let last = performance.now();
  const probe = setInterval(() => {
    const now = performance.now();
    maxLag = Math.max(maxLag, now - last);
    last = now;
  }, 1);
  const t0 = performance.now();
  const steps = [];
  for (;;) {
    const s0 = performance.now();
    if (!ix.step()) break;
    steps.push(performance.now() - s0);
    await new Promise((r) => setImmediate(r));
  }
  const backfillMs = performance.now() - t0;
  clearInterval(probe);
  steps.sort((a, b) => a - b);
  report('lote do backfill (mediana / p99 / máx.)', `${steps[steps.length >> 1].toFixed(0)} / ${steps[Math.floor(steps.length * 0.99)].toFixed(0)} / ${steps.at(-1).toFixed(0)} ms`);
  report(`backfill de ${ix.status().total} itens`, `${(backfillMs / 1000).toFixed(1)} s`);
  report('maior bloqueio do event loop no backfill', `${maxLag.toFixed(0)} ms`);
  const hits = oldStore.search.search(oldProject.id, 'agente').length;
  report('busca após o backfill ("agente")', `${hits} resultados`);
  if (hits === 0) failed = true;
  oldDb.close();
} finally {
  await vite.close();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? 'FALHOU' : 'OK');
process.exit(failed ? 1 : 0);
