'use strict';
// Trasforma notizie, mosse dei fondi e andamento del prezzo in un punteggio da -1 a +1.
const { normName } = require('./sources');

const clip = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));
const fmtPct = (x, d = 1) =>
  (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d }) + '%';

const POS = new Set(['beat', 'beats', 'surge', 'surges', 'soar', 'soars', 'jump', 'jumps', 'rally', 'rallies', 'upgrade', 'upgraded', 'record', 'strong', 'growth', 'gain', 'gains', 'rise', 'rises', 'raises', 'raised', 'outperform', 'profit', 'boost', 'boosts', 'bullish', 'wins', 'approval', 'approved', 'expands', 'buy', 'higher', 'tops', 'optimism']);
const NEG = new Set(['miss', 'misses', 'missed', 'plunge', 'plunges', 'fall', 'falls', 'drop', 'drops', 'slump', 'slumps', 'downgrade', 'downgraded', 'cut', 'cuts', 'lawsuit', 'probe', 'investigation', 'recall', 'weak', 'loss', 'losses', 'warning', 'warns', 'bearish', 'layoffs', 'fine', 'fined', 'ban', 'tumble', 'tumbles', 'sink', 'sinks', 'concern', 'concerns', 'fears', 'risk', 'lower', 'slides', 'selloff']);

function scoreNews(items) {
  if (!items || !items.length) return null;
  let sum = 0;
  for (const it of items) {
    const w = it.title.toLowerCase().match(/[a-z']+/g) || [];
    let p = 0, n = 0;
    for (const x of w) { if (POS.has(x)) p++; else if (NEG.has(x)) n++; }
    sum += clip(p - n, -1, 1);
  }
  const avg = sum / items.length;
  const score = clip(avg * Math.min(1, items.length / 3));
  const tono = score > 0.15 ? 'tono positivo' : score < -0.15 ? 'tono negativo' : 'tono neutro';
  return { score, text: `${items.length} articoli di fonti affidabili, ${tono}` };
}

function scoreFunds(stock, funds) {
  if (!funds || !funds.funds || !funds.funds.length) return null;
  let inc = 0, dec = 0, hold = 0, period = '';
  const sumMatch = (pos) => {
    let t = 0;
    for (const k of Object.keys(pos)) if (stock.m.some((m) => k.includes(normName(m)))) t += pos[k];
    return t;
  };
  for (const f of funds.funds) {
    const a = sumMatch(f.cur), b = sumMatch(f.prev);
    if (a > 0) hold++;
    if (a > b * 1.02 && a > 0) inc++;
    else if (a < b * 0.98 && b > 0) dec++;
    period = f.period || period;
  }
  const score = clip(Math.tanh((inc - dec) / 2));
  const when = period ? ` (dati al ${new Date(period + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })})` : '';
  let text;
  if (!inc && !dec) text = hold ? `Nessun cambio rilevante tra i ${hold} fondi che la detengono${when}` : `Nessuno dei fondi seguiti la detiene${when}`;
  else text = `${inc} ${inc === 1 ? 'fondo ha aumentato' : 'fondi hanno aumentato'} la quota, ${dec} ${dec === 1 ? "l'ha ridotta" : "l'hanno ridotta"}${when}`;
  return { score, text };
}

function scorePrice(prices) {
  const c = prices.close, n = c.length;
  const last = c[n - 1];
  const r5 = last / c[n - 6] - 1;
  const r20 = last / c[n - 21] - 1;
  const rets = [];
  for (let i = n - 30; i < n; i++) rets.push(Math.log(c[i] / c[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1)) || 0.01;
  const z5 = r5 / (sd * Math.sqrt(5));
  const z20 = r20 / (sd * Math.sqrt(20));
  let score = Math.tanh((z5 + z20) / 2);
  const v = prices.volume;
  const avg20 = v.slice(n - 20).reduce((a, b) => a + b, 0) / 20;
  const avg5 = v.slice(n - 5).reduce((a, b) => a + b, 0) / 5;
  const volRatio = avg20 > 0 ? avg5 / avg20 : 1;
  if (volRatio > 1.2 && score > 0) score *= 1.1;
  score = clip(score);
  return {
    score, sd, last,
    text: `Prezzo ${fmtPct(r5 * 100)} in 5 giorni e ${fmtPct(r20 * 100)} in 20, volumi ${volRatio.toLocaleString('it-IT', { maximumFractionDigits: 1, minimumFractionDigits: 1 })}× la media`,
  };
}

// Pesi: notizie 40%, fondi 30%, prezzo 30% (si ricalcolano se manca un segnale).
function evaluate(stock, prices, newsItems, funds) {
  const px = scorePrice(prices);
  const news = scoreNews(newsItems);
  const fnd = scoreFunds(stock, funds);
  const parts = [
    { key: 'news', w: 0.4, s: news },
    { key: 'funds', w: 0.3, s: fnd },
    { key: 'price', w: 0.3, s: px },
  ].filter((p) => p.s);
  const wsum = parts.reduce((a, p) => a + p.w, 0);
  const score = parts.reduce((a, p) => a + p.w * p.s.score, 0) / wsum;
  const sigma10 = px.sd * Math.sqrt(10);
  const predictedPct = clip(score * sigma10 * 0.8 * 100, -12, 12);
  const agree = parts.filter((p) => Math.sign(p.s.score) === Math.sign(score) && Math.abs(p.s.score) > 0.15).length;
  const confidence = agree >= 3 && Math.abs(score) > 0.45 ? 'high' : agree >= 2 ? 'medium' : 'low';
  const n = prices.close.length;
  return {
    ticker: stock.t,
    name: stock.n,
    score,
    predictedPct: Math.round(predictedPct * 10) / 10,
    confidence,
    entryPrice: px.last,
    entryDate: prices.dates[n - 1],
    series: prices.close.slice(-30).map((x) => Math.round(x * 100) / 100),
    reasons: {
      news: news ? news.text : 'Notizie non disponibili oggi',
      funds: fnd ? fnd.text : 'Dati dei fondi non disponibili',
      price: px.text,
    },
  };
}

module.exports = { evaluate, scoreNews, scoreFunds, scorePrice, fmtPct };
