'use strict';
// Lavoro giornaliero (lo avvia GitHub da solo): sceglie le azioni, chiude le previsioni scadute,
// e salva tutto CIFRATO in data.enc.json. La password arriva dal segreto APP_PASSWORD.
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'azioni-'));
process.env.DATA_DIR = tmp;

const crypto = require('./crypto');
const svc = require('./service');

const ROOT = process.env.APP_ROOT || __dirname;
const ENC = path.join(ROOT, 'data.enc.json');

(async () => {
  const pw = process.env.APP_PASSWORD;
  if (!pw || pw.length < 8) {
    console.error('Manca il segreto APP_PASSWORD (almeno 8 caratteri). Vedi le istruzioni.');
    process.exit(1);
  }

  let prev = null;
  if (fs.existsSync(ENC)) {
    try { prev = crypto.decrypt(JSON.parse(fs.readFileSync(ENC, 'utf8')), pw); }
    catch (e) {
      console.error('La password nel segreto APP_PASSWORD non apre i dati salvati. Se l\'hai cambiata, cancella il file data.enc.json e riparti (si perde lo storico).');
      process.exit(1);
    }
    fs.writeFileSync(path.join(tmp, 'previsioni.json'), JSON.stringify(prev.history.items));
  }
  const fundsCache = path.join(ROOT, 'funds-cache.json');
  if (fs.existsSync(fundsCache)) fs.copyFileSync(fundsCache, path.join(tmp, 'funds.json'));

  let error = null;
  try { await svc.resolveDue(); } catch (e) { console.log('Chiusura previsioni non riuscita:', e.message); }
  try { await svc.generateToday(); } catch (e) { error = e.message; console.error('Analisi non riuscita:', e.message); }

  const day = svc.today();
  const history = svc.getHistory();
  const metaFile = path.join(tmp, 'stato.json');
  let status = prev && prev.date === day ? prev.status : null;
  if (fs.existsSync(metaFile)) status = JSON.parse(fs.readFileSync(metaFile, 'utf8')).status;
  const picks = history.items.filter((p) => p.madeOn === day);

  // Se oggi l'analisi è fallita, tengo l'ultimo suggerimento buono e segno l'errore.
  const keep = !error || picks.length ? { date: day, picks, status } : { date: prev ? prev.date : day, picks: prev ? prev.picks : [], status: prev ? prev.status : null };
  const payload = { v: 1, generatedAt: new Date().toISOString(), ...keep, error, history };

  fs.writeFileSync(ENC, JSON.stringify(crypto.encrypt(payload, pw)));
  const f = path.join(tmp, 'funds.json');
  if (fs.existsSync(f)) fs.copyFileSync(f, fundsCache);

  console.log(`Fatto. Data ${payload.date}: ${payload.picks.length} suggerimenti, ${history.items.length} previsioni totali, ${history.stats.total} chiuse.`);
  if (error) process.exitCode = 1;
})();
