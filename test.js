// Run with: node test.js
const assert = require('node:assert');
const S = require('./sheepl.js');

(async () => {
  // Every byte must round-trip unambiguously
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  const words = S.bytesToSheeplish(all).split(' ');
  assert.strictEqual(new Set(words).size, 256);
  assert.deepStrictEqual(S.sheeplishToBytes(words.join(' ')), all);

  const secret = 'sk-test-ÄÖü-🐑-1234567890';
  const sheep = await S.encrypt(secret, 'korrekt pferd batterie');
  assert.match(sheep, /^[a-z ]+$/);
  assert.strictEqual(await S.decrypt(sheep, 'korrekt pferd batterie'), secret);

  // Tolerates line breaks, punctuation and capitalisation
  const messy = sheep.toUpperCase().replace(/ /g, ',\n ');
  assert.strictEqual(await S.decrypt(messy, 'korrekt pferd batterie'), secret);

  // Every dialect round-trips, survives NFD, and is detected automatically
  for (const [d, re] of [['en', /^[a-z ]+$/], ['de', /^[bmlhktwäö ]+$/], ['fr', /^[bmlhktwêè ]+$/]]) {
    assert.deepStrictEqual(S.sheeplishToBytes(S.bytesToSheeplish(all, d)), all);
    const out = await S.encrypt(secret, 'pw', d);
    assert.match(out, re);
    assert.strictEqual(await S.decrypt(out.normalize('NFD'), 'pw'), secret);
    console.log(d + ':', out.split(' ').slice(0, 8).join(' '), '…');
  }

  assert.strictEqual(S.looksLikeSheeplish(sheep), true);
  assert.strictEqual(S.looksLikeSheeplish('bah meh baa'), false);
  assert.strictEqual(S.looksLikeSheeplish('hello this is my key'), false);

  // Same text gives different Sheeplish every time
  assert.notStrictEqual(await S.encrypt(secret, 'pw'), await S.encrypt(secret, 'pw'));

  await assert.rejects(S.decrypt(sheep, 'falsch'), /Wrong password/);
  const w = sheep.split(' ');
  w[40] = w[40] === 'meh' ? 'baa' : 'meh';
  await assert.rejects(S.decrypt(w.join(' '), 'korrekt pferd batterie'), /changed/);
  await assert.rejects(S.decrypt('hallo welt', 'pw'), /not Sheeplish/);

  console.log('All tests passed.\nExample:', sheep.split(' ').slice(0, 12).join(' '), '…');
})().catch(e => { console.error(e); process.exit(1); });
