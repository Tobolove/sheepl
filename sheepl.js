// Sheepl – verschlüsselt Text zu Sheeplish (Schaflaute) und zurück.
// Krypto: PBKDF2-SHA256 -> AES-256-GCM. Jedes Byte wird zu genau einem Schaflaut.
(function (root) {
  'use strict';

  const VERSION = 1;
  const ITERATIONS = 600000;
  const SALT_LEN = 16;
  const IV_LEN = 12;

  // Ein Byte = Anlaut (2 Bit) + Vokal (2 Bit) + Vokallänge (2 Bit) + Auslaut (2 Bit)
  const ONSETS = ['m', 'b', 'bl', 'mb'];
  const VOWELS = ['ä', 'e', 'ö', 'a'];
  const ENDINGS = ['h', 'hh', 'k', 'hk'];
  const WORD_RE = /^(bl|mb|m|b)(ä{1,4}|e{1,4}|ö{1,4}|a{1,4})(hh|hk|h|k)$/;

  const subtle = (root.crypto || require('node:crypto').webcrypto).subtle;
  const rng = root.crypto || require('node:crypto').webcrypto;

  function byteToWord(byte) {
    return ONSETS[byte >> 6] +
      VOWELS[(byte >> 4) & 3].repeat(((byte >> 2) & 3) + 1) +
      ENDINGS[byte & 3];
  }

  function wordToByte(word) {
    const m = WORD_RE.exec(word);
    if (!m) throw new Error('Das ist kein Sheeplish: «' + word + '»');
    return (ONSETS.indexOf(m[1]) << 6) |
      (VOWELS.indexOf(m[2][0]) << 4) |
      ((m[2].length - 1) << 2) |
      ENDINGS.indexOf(m[3]);
  }

  function bytesToSheeplish(bytes) {
    return Array.from(bytes, byteToWord).join(' ');
  }

  function sheeplishToBytes(text) {
    const words = text.normalize('NFC').toLowerCase().split(/[^a-zäö]+/).filter(Boolean);
    if (!words.length) throw new Error('Kein Sheeplish gefunden.');
    return Uint8Array.from(words, wordToByte);
  }

  async function deriveKey(password, salt, iterations) {
    const material = await subtle.importKey(
      'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function encrypt(plaintext, password) {
    if (!password) throw new Error('Bitte ein Passwort eingeben.');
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
    return bytesToSheeplish(out);
  }

  async function decrypt(sheeplish, password) {
    if (!password) throw new Error('Bitte ein Passwort eingeben.');
    const data = sheeplishToBytes(sheeplish);
    if (data[0] !== VERSION) throw new Error('Unbekannte Sheepl-Version.');
    if (data.length < 1 + SALT_LEN + IV_LEN + 16) throw new Error('Das Sheeplish ist unvollständig.');
    const salt = data.slice(1, 1 + SALT_LEN);
    const iv = data.slice(1 + SALT_LEN, 1 + SALT_LEN + IV_LEN);
    const key = await deriveKey(password, salt, ITERATIONS);
    try {
      const pt = await subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: data.slice(0, 1) },
        key, data.slice(1 + SALT_LEN + IV_LEN));
      return new TextDecoder().decode(pt);
    } catch (e) {
      throw new Error('Falsches Passwort oder das Sheeplish wurde verändert.');
    }
  }

  const api = { encrypt, decrypt, bytesToSheeplish, sheeplishToBytes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Sheepl = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
