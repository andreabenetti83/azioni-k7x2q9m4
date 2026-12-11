'use strict';
// Cifratura dei dati con la password (AES-256-GCM, chiave derivata con PBKDF2).
// Il browser decifra con le stesse regole (Web Crypto), vedi docs/index.html.
const c = require('crypto');
const ITER = 250000;

function encrypt(obj, password) {
  const salt = c.randomBytes(16);
  const iv = c.randomBytes(12);
  const key = c.pbkdf2Sync(password, salt, ITER, 32, 'sha256');
  const ci = c.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([ci.update(JSON.stringify(obj), 'utf8'), ci.final()]);
  const tag = ci.getAuthTag();
  return { v: 1, iter: ITER, salt: salt.toString('base64'), iv: iv.toString('base64'), data: Buffer.concat([ct, tag]).toString('base64') };
}

function decrypt(box, password) {
  const salt = Buffer.from(box.salt, 'base64');
  const iv = Buffer.from(box.iv, 'base64');
  const buf = Buffer.from(box.data, 'base64');
  const key = c.pbkdf2Sync(password, salt, box.iter, 32, 'sha256');
  const d = c.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(buf.subarray(buf.length - 16));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()]).toString('utf8'));
}

module.exports = { encrypt, decrypt };
