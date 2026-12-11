'use strict';
// Ogni giorno sceglie 2 azioni, le salva, e dopo 14 giorni confronta la previsione con il prezzo vero.
const fs = require('fs');
const path = require('path');
const S = require('./sources');
const E = require('./engine');
const { STOCKS } = require('./universe');

const DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'previsioni.json');
const META = path.join(DIR, 'stato.json');
const HORIZON_DAYS = 14;
const PICKS = 2;

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
const addDays = (iso, n) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const readJSON = (f, def) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return def; } };
const writeJSON = (f, v) => {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
  fs.renameSync(tmp, f);
};

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) { const it = items[i++]; await fn(it); }
  }));
}

// Chiude le previsioni scadute con il prezzo vero.
async function resolveDue() {
  const all = readJSON(FILE, []);
  const day = today();
  let changed = false;
  for (const p of all) {
    if (p.status !== 'open' || day < p.targetDate) continue;
    try {
      const px = await S.getPrices(p.ticker);
      let k = -1;
      for (let i = 0; i < px.dates.length; i++) if (px.dates[i] <= p.targetDate) k = i;
      if (k < 0 || px.dates[k] <= p.entryDate) continue;
      p.exitPrice = px.close[k];
      p.exitDate = px.dates[k];
      p.actualPct = Math.round((p.exitPrice / p.entryPrice - 1) * 1000) / 10;
      p.correct = Math.sign(p.actualPct) === Math.sign(p.predictedPct) && p.actualPct !== 0;
      p.status = 'closed';
      changed = true;
    } catch (e) { console.log('Chiusura rimandata', p.ticker, '-', e.message); }
  }
  if (changed) writeJSON(FILE, all);
}

async function generateToday() {
  const day = today();
  const all = readJSON(FILE, []);
  if (all.some((p) => p.madeOn === day)) { console.log('I suggerimenti di oggi ci sono già.'); return; }
  const status = { prices: 0, news: 0, funds: false, total: STOCKS.length };
  let funds = null;
  try { const c = await S.getFunds(DIR); if (c.funds.length) { funds = c; status.funds = true; } } catch (e) { console.log('Fondi non disponibili:', e.message); }

  const open = new Set(all.filter((p) => p.status === 'open').map((p) => p.ticker));
  const results = [];
  await pool(STOCKS, 4, async (st) => {
    let prices;
    try { prices = await S.getPrices(st.t); } catch (e) { return; }
    status.prices++;
    let news = null;
    try { news = await S.getNews(st); status.news++; } catch (e) { /* notizie non disponibili */ }
    results.push({ st, prices, news });
  });
  if (status.prices < 5) throw new Error('Non riesco a scaricare i prezzi. Controlla la connessione del PC.');

  const scored = results
    .map((r) => E.evaluate(r.st, r.prices, r.news, funds))
    .filter((x) => !open.has(x.ticker))
    .sort((a, b) => b.score - a.score);
  const picks = scored.filter((x) => x.predictedPct >= 0.3).slice(0, PICKS);
  for (const x of picks) {
    all.push({
      id: `${day}-${x.ticker}`,
      madeOn: day,
      ticker: x.ticker,
      name: x.name,
      entryPrice: x.entryPrice,
      entryDate: x.entryDate,
      targetDate: addDays(day, HORIZON_DAYS),
      predictedPct: x.predictedPct,
      confidence: x.confidence,
      reasons: x.reasons,
      series: x.series,
      status: 'open',
    });
  }
  writeJSON(FILE, all);
  writeJSON(META, { lastRun: day, status, picks: picks.length });
}

let working = null;
let lastError = null;
let lastErrorAt = 0;
const RETRY_AFTER_ERROR_MS = 10 * 60 * 1000;

function ensureToday() {
  if (working) return working;
  const meta = readJSON(META, {});
  if (meta.lastRun === today()) return Promise.resolve();
  if (lastError && Date.now() - lastErrorAt < RETRY_AFTER_ERROR_MS) return Promise.resolve();
  working = (async () => {
    lastError = null;
    try { await resolveDue(); } catch (e) { console.log('Errore chiusura previsioni:', e.message); }
    try { await generateToday(); } catch (e) { lastError = e.message; lastErrorAt = Date.now(); console.log('Errore analisi:', e.message); }
  })().finally(() => { working = null; });
  return working;
}

function getToday() {
  const day = today();
  const meta = readJSON(META, {});
  const picks = readJSON(FILE, []).filter((p) => p.madeOn === day);
  const ready = meta.lastRun === day;
  return {
    date: day,
    state: working ? 'working' : ready ? 'ready' : lastError ? 'error' : 'idle',
    error: lastError,
    picks,
    status: ready ? meta.status : null,
  };
}

function getHistory() {
  const all = readJSON(FILE, []).sort((a, b) => (a.madeOn < b.madeOn ? 1 : a.madeOn > b.madeOn ? -1 : 0));
  const closed = all.filter((p) => p.status === 'closed');
  const right = closed.filter((p) => p.correct).length;
  return {
    stats: { total: closed.length, correct: right, pct: closed.length ? Math.round((right / closed.length) * 100) : null },
    items: all,
  };
}

module.exports = { ensureToday, getToday, getHistory, today, addDays, resolveDue, generateToday };
