'use strict';
// Scarica i dati veri: prezzi (Yahoo Finance), notizie (Google News RSS), fondi (SEC EDGAR, documenti 13F).
const fs = require('fs');
const path = require('path');
const { FUNDS } = require('./universe');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
// La SEC chiede di dichiararsi nello User-Agent. Uso personale.
const SEC_UA = 'AzioniApp/1.0 uso-personale azioni-app@example.com';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(url, ua) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': ua || UA, Accept: '*/*' }, signal: AbortSignal.timeout(20000) });
      if (r.ok) return r;
      last = new Error('HTTP ' + r.status + ' ' + url);
      if (r.status !== 429 && r.status < 500) break; // inutile riprovare
    } catch (e) { last = e; }
    await sleep(1200 * attempt);
  }
  throw last;
}
const getJSON = async (u, ua) => (await http(u, ua)).json();
const getText = async (u, ua) => (await http(u, ua)).text();

// ---------- Prezzi ----------
// Seconda fonte se Yahoo blocca (succede spesso dai server): Stooq, file CSV.
async function getPricesStooq(ticker) {
  const csv = await getText(`https://stooq.com/q/d/l/?s=${encodeURIComponent(ticker.toLowerCase())}.us&i=d`);
  const lines = csv.trim().split(/\r?\n/);
  if (!/^date,/i.test(lines[0])) throw new Error('Stooq: risposta non valida per ' + ticker);
  const out = { dates: [], close: [], volume: [] };
  for (const l of lines.slice(1).slice(-130)) {
    const [d, , , , c, v] = l.split(',');
    if (!d || !(Number(c) > 0)) continue;
    out.dates.push(d);
    out.close.push(Number(c));
    out.volume.push(Number(v) || 0);
  }
  if (out.close.length < 30) throw new Error('Stooq: pochi dati per ' + ticker);
  return out;
}

async function getPrices(ticker) {
  try { return await getPricesYahoo(ticker); }
  catch (e) { return await getPricesStooq(ticker); }
}

async function getPricesYahoo(ticker) {
  const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=6mo&interval=1d`);
  const res = j.chart && j.chart.result && j.chart.result[0];
  if (!res) throw new Error('Nessun dato prezzi per ' + ticker);
  const ts = res.timestamp || [];
  const q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
  const out = { dates: [], close: [], volume: [] };
  ts.forEach((t, i) => {
    const c = q.close && q.close[i];
    if (c == null) return;
    out.dates.push(new Date(t * 1000).toISOString().slice(0, 10));
    out.close.push(c);
    out.volume.push((q.volume && q.volume[i]) || 0);
  });
  if (out.close.length < 30) throw new Error('Pochi dati per ' + ticker);
  return out;
}

// ---------- Notizie ----------
const TRUSTED = /reuters|bloomberg|financial times|wall street journal|wsj|cnbc|marketwatch|barron|associated press|\bap news\b|the economist/i;

function decode(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
}

function parseRss(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[1];
    const title = decode((/<title>([\s\S]*?)<\/title>/.exec(b) || [])[1]);
    const source = decode((/<source[^>]*>([\s\S]*?)<\/source>/.exec(b) || [])[1]);
    const date = (/<pubDate>([\s\S]*?)<\/pubDate>/.exec(b) || [])[1] || '';
    if (title) items.push({ title: title.replace(/\s+-\s+[^-]+$/, ''), source, date });
  }
  return items;
}

// Restituisce solo gli articoli di fonti affidabili (ultimi 3 giorni).
async function getNews(stock) {
  const q = encodeURIComponent(`${stock.n} (${stock.t}) stock when:3d`);
  const xml = await getText(`https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`);
  return parseRss(xml).filter((i) => TRUSTED.test(i.source)).slice(0, 8);
}

// ---------- Fondi (13F) ----------
function normName(s) {
  return decode(s).toUpperCase().replace(/[^A-Z0-9& ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseInfoTable(xml) {
  const out = {};
  const parts = xml.split(/<(?:\w+:)?infoTable>/i).slice(1);
  for (const p of parts) {
    if (/<(?:\w+:)?putCall>/i.test(p)) continue; // salto le opzioni
    const name = (/<(?:\w+:)?nameOfIssuer>([^<]*)</i.exec(p) || [])[1];
    const sh = (/<(?:\w+:)?sshPrnamt>([^<]*)</i.exec(p) || [])[1];
    if (!name || !sh) continue;
    const k = normName(name);
    out[k] = (out[k] || 0) + Number(sh.replace(/,/g, ''));
  }
  return out;
}

async function getHoldings(cik, acc) {
  const base = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, '')}/`;
  const idx = await getJSON(base + 'index.json', SEC_UA);
  const files = ((idx.directory && idx.directory.item) || []).filter((i) => /\.xml$/i.test(i.name) && !/primary_doc/i.test(i.name));
  if (!files.length) throw new Error('Tabella titoli non trovata');
  files.sort((a, b) => Number(b.size || 0) - Number(a.size || 0));
  const xml = await getText(base + files[0].name, SEC_UA);
  return parseInfoTable(xml);
}

async function loadFund(f) {
  const sub = await getJSON(`https://data.sec.gov/submissions/CIK${String(f.cik).padStart(10, '0')}.json`, SEC_UA);
  const r = sub.filings.recent;
  const list = [];
  for (let i = 0; i < r.form.length; i++) {
    if (r.form[i] === '13F-HR') list.push({ acc: r.accessionNumber[i], period: r.reportDate[i] });
  }
  if (list.length < 2) throw new Error('Meno di due documenti 13F');
  await sleep(150);
  const cur = await getHoldings(f.cik, list[0].acc);
  await sleep(150);
  const prev = await getHoldings(f.cik, list[1].acc);
  return { name: f.name, period: list[0].period, cur, prev };
}

async function getFunds(dataDir) {
  const cf = path.join(dataDir, 'funds.json');
  try {
    const c = JSON.parse(fs.readFileSync(cf, 'utf8'));
    if (Date.now() - c.fetchedAt < 7 * 864e5 && c.funds.length) return c;
  } catch (e) { /* nessuna cache */ }
  const funds = [];
  for (const f of FUNDS) {
    try { funds.push(await loadFund(f)); } catch (e) { console.log('Fondo saltato:', f.name, '-', e.message); }
    await sleep(250);
  }
  const c = { fetchedAt: Date.now(), funds };
  if (funds.length) { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(cf, JSON.stringify(c)); }
  return c;
}

module.exports = { getPrices, getNews, getFunds, parseRss, parseInfoTable, normName };
