// Tests for the Sheeplish encoding and the encryption. Run all tests with: npm test
const assert = require('node:assert');
const { test } = require('node:test');
const S = require('../public/sheepl.js');

const all = Uint8Array.from({ length: 256 }, (_, i) => i);
const secret = 'sk-test-ÄÖü-🐑-1234567890';
const password = 'korrekt pferd batterie';

test('every byte maps to its own word and back', () => {
  const words = S.bytesToSheeplish(all).split(' ');
  assert.strictEqual(new Set(words).size, 256);
  assert.deepStrictEqual(S.sheeplishToBytes(words.join(' ')), all);
});

test('encrypts and decrypts with a password, tolerating chat formatting', async () => {
  const sheep = await S.encrypt(secret, password);
  assert.match(sheep, /^[a-z ]+$/);
  assert.strictEqual(await S.decrypt(sheep, password), secret);

  // Line breaks, punctuation and capitalisation from chats must not matter.
  const messy = sheep.toUpperCase().replace(/ /g, ',\n ');
  assert.strictEqual(await S.decrypt(messy, password), secret);
});

test('every dialect round-trips, survives NFD and needs no dialect to decrypt', async () => {
  for (const [dialect, pattern] of [['en', /^[a-z ]+$/], ['de', /^[bmlhktwäö ]+$/], ['fr', /^[bmlhktwêè ]+$/]]) {
    assert.deepStrictEqual(S.sheeplishToBytes(S.bytesToSheeplish(all, dialect)), all);
    const out = await S.encrypt(secret, 'pw', dialect);
    assert.match(out, pattern);
    assert.strictEqual(await S.decrypt(out.normalize('NFD'), 'pw'), secret);
  }
});

test('detects Sheeplish and rejects ordinary text', async () => {
  const sheep = await S.encrypt(secret, password);
  assert.strictEqual(S.looksLikeSheeplish(sheep), true);
  assert.strictEqual(S.looksLikeSheeplish('bah meh baa'), false);
  assert.strictEqual(S.looksLikeSheeplish('hello this is my key'), false);
});

test('the same text gives different Sheeplish every time', async () => {
  assert.notStrictEqual(await S.encrypt(secret, 'pw'), await S.encrypt(secret, 'pw'));
});

test('a wrong password or a changed message fails instead of returning garbage', async () => {
  const sheep = await S.encrypt(secret, password);
  await assert.rejects(S.decrypt(sheep, 'falsch'), /Wrong password/);
  const words = sheep.split(' ');
  words[40] = words[40] === 'meh' ? 'baa' : 'meh';
  await assert.rejects(S.decrypt(words.join(' '), password), /changed/);
  await assert.rejects(S.decrypt('hallo welt', 'pw'), /not Sheeplish/);
});
