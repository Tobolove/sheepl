// Ausführen mit: node test.js
const assert = require('node:assert');
const S = require('./sheepl.js');

(async () => {
  // Jedes Byte muss eindeutig hin- und zurückgehen
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  const words = S.bytesToSheeplish(all).split(' ');
  assert.strictEqual(new Set(words).size, 256);
  assert.deepStrictEqual(S.sheeplishToBytes(words.join(' ')), all);

  const secret = 'sk-test-ÄÖü-🐑-1234567890';
  const sheep = await S.encrypt(secret, 'korrekt pferd batterie');
  assert.match(sheep, /^[a-zäö ]+$/);
  assert.strictEqual(await S.decrypt(sheep, 'korrekt pferd batterie'), secret);

  // Robust gegen Zeilenumbrüche, Satzzeichen, Grossschreibung, NFD-Umlaute
  const messy = sheep.toUpperCase().replace(/ /g, ',\n ').normalize('NFD');
  assert.strictEqual(await S.decrypt(messy, 'korrekt pferd batterie'), secret);

  // Gleicher Text ergibt jedes Mal anderes Sheeplish
  assert.notStrictEqual(await S.encrypt(secret, 'pw'), await S.encrypt(secret, 'pw'));

  await assert.rejects(S.decrypt(sheep, 'falsch'), /Falsches Passwort/);
  const w = sheep.split(' ');
  w[40] = w[40] === 'mäh' ? 'bäh' : 'mäh';
  await assert.rejects(S.decrypt(w.join(' '), 'korrekt pferd batterie'), /verändert/);
  await assert.rejects(S.decrypt('hallo welt', 'pw'), /kein Sheeplish/);

  console.log('Alle Tests bestanden.\nBeispiel:', sheep.split(' ').slice(0, 12).join(' '), '…');
})().catch(e => { console.error(e); process.exit(1); });
