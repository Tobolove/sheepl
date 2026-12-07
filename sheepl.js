// Sheepl – encrypts text into Sheeplish (sheep sounds) and back.
// Crypto: PBKDF2-SHA256 -> AES-256-GCM. Every byte becomes exactly one sheep sound.
(function (root) {
  'use strict';

  const VERSION = 1;
  const ITERATIONS = 600000;
  const SALT_LEN = 16;
  const IV_LEN = 12;

  // One byte = onset (2 bits) + vowel (1 bit) + vowel length (2 bits) + ending (3 bits)
  const ONSETS = ['b', 'm', 'bl', 'mb'];
  // Each dialect only swaps the two vowels, so decoding works for any dialect.
  const DIALECTS = { en: ['a', 'e'], de: ['ä', 'ö'], fr: ['ê', 'è'] };
  const ENDINGS = ['', 'h', 'hh', 'k', 'hk', 't', 'ht', 'w'];
  const WORD_RE = /^(bl|mb|m|b)([aäê]{1,4}|[eöè]{1,4})(hh|hk|ht|h|k|t|w|)$/;

  const subtle = (root.crypto || require('node:crypto').webcrypto).subtle;
  const rng = root.crypto || require('node:crypto').webcrypto;

  function byteToWord(byte, vowels) {
    return ONSETS[byte >> 6] +
      vowels[(byte >> 5) & 1].repeat(((byte >> 3) & 3) + 1) +
      ENDINGS[byte & 7];
  }

  function wordToByte(word) {
    const m = WORD_RE.exec(word);
    if (!m) throw new Error('This is not Sheeplish: "' + word + '"');
    return (ONSETS.indexOf(m[1]) << 6) |
      ((/[eöè]/.test(m[2][0]) ? 1 : 0) << 5) |
      ((m[2].length - 1) << 3) |
      ENDINGS.indexOf(m[3]);
  }

  function bytesToSheeplish(bytes, dialect) {
    const vowels = DIALECTS[dialect || 'en'];
    if (!vowels) throw new Error('Unknown Sheeplish dialect: ' + dialect);
    return Array.from(bytes, b => byteToWord(b, vowels)).join(' ');
  }

  function sheeplishToBytes(text) {
    const words = text.normalize('NFC').toLowerCase().split(/[^a-zäöêè]+/).filter(Boolean);
    if (!words.length) throw new Error('No Sheeplish found.');
    return Uint8Array.from(words, wordToByte);
  }

  async function deriveKey(password, salt, iterations) {
    const material = await subtle.importKey(
      'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function encrypt(plaintext, password, dialect) {
    if (!password) throw new Error('Please enter a password.');
    const salt = rng.getRandomValues(new Uint8Array(SALT_LEN));
    const iv = rng.getRandomValues(new Uint8Array(IV_LEN));
    const header = Uint8Array.of(VERSION);
    const key = await deriveKey(password, salt, ITERATIONS);
    const ct = new Uint8Array(await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: header },
      key, new TextEncoder().encode(plaintext)));
    const out = new Uint8Array(1 + SALT_LEN + IV_LEN + ct.length);
    out.set(header, 0);
    out.set(salt, 1);
    out.set(iv, 1 + SALT_LEN);
    out.set(ct, 1 + SALT_LEN + IV_LEN);
    return bytesToSheeplish(out, dialect);
  }

  async function decrypt(sheeplish, password) {
    if (!password) throw new Error('Please enter a password.');
    const data = sheeplishToBytes(sheeplish);
    if (data[0] !== VERSION) throw new Error('Unknown Sheepl version.');
    if (data.length < 1 + SALT_LEN + IV_LEN + 16) throw new Error('The Sheeplish is incomplete.');
    const salt = data.slice(1, 1 + SALT_LEN);
    const iv = data.slice(1 + SALT_LEN, 1 + SALT_LEN + IV_LEN);
    const key = await deriveKey(password, salt, ITERATIONS);
    try {
      const pt = await subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: data.slice(0, 1) },
        key, data.slice(1 + SALT_LEN + IV_LEN));
      return new TextDecoder().decode(pt);
    } catch (e) {
      throw new Error('Wrong password, or the Sheeplish was changed.');
    }
  }

  // True if the text is a complete Sheepl message (used to detect the input language).
  function looksLikeSheeplish(text) {
    try {
      const data = sheeplishToBytes(text);
      return data[0] === VERSION && data.length >= 1 + SALT_LEN + IV_LEN + 16;
    } catch (e) {
      return false;
    }
  }

  const api = { encrypt, decrypt, looksLikeSheeplish, bytesToSheeplish, sheeplishToBytes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Sheepl = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
