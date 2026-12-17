// Sheepl links: one-time links (key splitting, fingerprint, API client) and chat links.
//
// A one-time link looks like  https://www.sheepl.world/#id=<id>&k=<half A>&f=<fingerprint>
//   id  names the stored key half B on the server
//   k   is key half A; the encryption key is half A followed by half B
//   f   is a short hash of the Sheeplish this link belongs to
//
// A chat link looks like      https://www.sheepl.world/#chat=<key>
//   The whole 256-bit key is in the link. It works for any number of messages, in both
//   directions, and never expires. No server is involved.
//
// Everything after the # stays in the browser; it is never sent to any server.
// Old private links (#k=<key>) from before one-time links work exactly like chat links,
// so they open as a chat.
(function (root) {
  'use strict';

  /** Key halves and link IDs: 16 random bytes as 22 base64url characters. */
  const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
  /** Fingerprint: 6 bytes of SHA-256 as 8 base64url characters. */
  const FINGERPRINT_RE = /^[A-Za-z0-9_-]{8}$/;
  /** Chat key: 32 random bytes as 43 base64url characters. */
  const CHAT_KEY_RE = /^[A-Za-z0-9_-]{43}$/;
  /** Key of an old reusable private link. */
  const LEGACY_HASH_RE = /^#k=([\w-]+)$/;

  const webcrypto = root.crypto || require('node:crypto').webcrypto;

  /**
   * Encodes bytes as base64url without padding (URL-safe, no `+`, `/` or `=`).
   *
   * @param {Uint8Array} bytes - Bytes to encode.
   * @returns {string} The base64url text.
   */
  function toBase64Url(bytes) {
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /**
   * Creates one random key half: 16 bytes (128 bits) from the secure random generator.
   *
   * Each half alone is as hard to guess as a full AES-128 key. Someone who reads the chat
   * has half A and is missing half B; someone who reads the database has half B and is
   * missing half A.
   *
   * @returns {string} The key half as 22 base64url characters.
   */
  function randomHalf() {
    return toBase64Url(webcrypto.getRandomValues(new Uint8Array(16)));
  }

  /**
   * Joins both key halves into the secret used for encryption and decryption.
   *
   * The result goes into `Sheepl.encrypt` / `Sheepl.decrypt` in place of a password, so
   * the Sheeplish format stays exactly the same for passwords and links.
   *
   * @param {string} halfA - Key half from the link.
   * @param {string} halfB - Key half stored on the server.
   * @returns {string} The combined secret.
   */
  function combineKey(halfA, halfB) {
    return halfA + halfB;
  }

  /**
   * Computes the fingerprint of a Sheeplish message: the first 6 bytes of the SHA-256 of
   * its decoded bytes, as 8 base64url characters.
   *
   * The link carries this fingerprint so the recipient's page can check that the pasted
   * Sheeplish belongs to the link before asking the server for half B. Without the check,
   * pasting the wrong or an incomplete message would use the link up for nothing.
   * Hashing the decoded bytes makes the fingerprint independent of dialect, spacing and
   * capitalisation.
   *
   * @param {Uint8Array} sheeplishBytes - Output of `Sheepl.sheeplishToBytes`.
   * @returns {Promise<string>} The fingerprint.
   */
  async function fingerprint(sheeplishBytes) {
    const digest = await webcrypto.subtle.digest('SHA-256', sheeplishBytes);
    return toBase64Url(new Uint8Array(digest).slice(0, 6));
  }

  /**
   * Builds a one-time link.
   *
   * @param {string} base - Address of the Sheepl page, e.g. `https://www.sheepl.world/`.
   * @param {{id: string, halfA: string, fingerprint: string}} parts - Link ID from the
   *        server, key half A and fingerprint of the Sheeplish.
   * @returns {string} The full link.
   */
  function buildLink(base, parts) {
    return base + '#id=' + parts.id + '&k=' + parts.halfA + '&f=' + parts.fingerprint;
  }

  /**
   * Creates the key of a new chat: 32 bytes (256 bits) from the secure random generator.
   *
   * Unlike a one-time link, the chat key is not split: the whole key travels in the chat
   * link, so the chat works without any server. The full 256 bits keep the security margin
   * against brute force, quantum computers included.
   *
   * @returns {string} The key as 43 base64url characters.
   */
  function randomChatKey() {
    return toBase64Url(webcrypto.getRandomValues(new Uint8Array(32)));
  }

  /**
   * Builds a chat link.
   *
   * @param {string} base - Address of the Sheepl page, e.g. `https://www.sheepl.world/`.
   * @param {string} key - Chat key from {@link randomChatKey}.
   * @returns {string} The full link.
   */
  function buildChatLink(base, key) {
    return base + '#chat=' + key;
  }

  /**
   * Reads the link information from the part of the address after the #.
   *
   * @param {string} hash - `location.hash`, including the leading `#`.
   * @returns {{kind: 'onetime', id: string, halfA: string, fingerprint: string}
   *          | {kind: 'chat', key: string} | null} A one-time link, a chat link (old
   *          reusable `#k=` links count as chat links), or null when the address carries no
   *          (valid) link.
   */
  function parseLinkHash(hash) {
    const text = String(hash || '');
    const legacy = LEGACY_HASH_RE.exec(text);
    if (legacy) return { kind: 'chat', key: legacy[1] };

    const params = new URLSearchParams(text.replace(/^#/, ''));
    const chat = params.get('chat');
    if (chat !== null) return CHAT_KEY_RE.test(chat) ? { kind: 'chat', key: chat } : null;

    const id = params.get('id');
    const halfA = params.get('k');
    const fp = params.get('f');
    if (TOKEN_RE.test(id || '') && TOKEN_RE.test(halfA || '') && FINGERPRINT_RE.test(fp || '')) {
      return { kind: 'onetime', id, halfA, fingerprint: fp };
    }
    return null;
  }

  /**
   * Error with a message meant for the person using the page.
   */
  class LinkError extends Error {
    /**
     * @param {string} message - Readable explanation of what went wrong and what to do.
     * @param {string} code - Short machine-readable reason, e.g. `used` or `offline`.
     */
    constructor(message, code) {
      super(message);
      this.name = 'LinkError';
      this.code = code;
    }
  }

  /**
   * Sends a POST request with a JSON body and turns network failures into a LinkError.
   *
   * @param {typeof fetch} fetchFn - `fetch`, or a stand-in in tests.
   * @param {string} path - API path, e.g. `/api/links`.
   * @param {object} [body] - Data to send as JSON.
   * @returns {Promise<Response>} The server's response, whatever its status.
   * @throws {LinkError} With code `offline` if the server could not be reached.
   */
  async function post(fetchFn, path, body) {
    try {
      return await fetchFn(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
    } catch (e) {
      throw new LinkError('The Sheepl server cannot be reached. Check your connection and try again.', 'offline');
    }
  }

  /**
   * Stores key half B on the server and returns the new link's ID.
   *
   * @param {typeof fetch} fetchFn - `fetch`, or a stand-in in tests.
   * @param {string} halfB - Key half to store.
   * @param {number} ttlSeconds - Lifetime of the link: 3600, 86400 or 604800.
   * @returns {Promise<{id: string, expiresAt: number}>} Link ID and expiry time (ms).
   * @throws {LinkError} If the server is unreachable, refuses or limits the request.
   */
  async function createLink(fetchFn, halfB, ttlSeconds) {
    const res = await post(fetchFn, '/api/links', { half: halfB, ttl: ttlSeconds });
    if (res.status === 429) {
      throw new LinkError('Too many links in a short time. Wait a minute and try again.', 'rate_limited');
    }
    if (res.status !== 201) {
      throw new LinkError('The Sheepl server could not create a one-time link (error ' + res.status + ').', 'server');
    }
    const data = await res.json();
    if (!TOKEN_RE.test(data.id || '')) throw new LinkError('The Sheepl server sent an invalid answer.', 'server');
    return { id: data.id, expiresAt: data.expiresAt };
  }

  /**
   * Fetches key half B of a one-time link. After this call the link no longer works.
   *
   * The messages for a used link matter most: if the recipient did not open the link
   * before, someone else did, and the sender should replace the secret.
   *
   * @param {typeof fetch} fetchFn - `fetch`, or a stand-in in tests.
   * @param {string} id - Link ID from the address.
   * @returns {Promise<string>} Key half B.
   * @throws {LinkError} With code `used`, `expired`, `not_found`, `rate_limited`,
   *         `offline` or `server`, and a message that explains it.
   */
  async function claimLink(fetchFn, id) {
    const res = await post(fetchFn, '/api/links/' + id + '/claim');
    let data = {};
    try {
      data = await res.json();
    } catch (e) {
      // Not JSON (for example a proxy error page): handled by the status checks below.
    }
    if (res.status === 200 && TOKEN_RE.test(data.half || '')) return data.half;
    if (data.error === 'used') {
      throw new LinkError(
        'This link has already been used (' + new Date(data.usedAt).toLocaleString() + '). ' +
        'If that was not you, someone else has read the secret: ask the sender to replace it.',
        'used');
    }
    if (data.error === 'expired') {
      throw new LinkError('This link has expired. Ask the sender for a new one.', 'expired');
    }
    if (res.status === 404) {
      throw new LinkError('This link does not exist. Check that you opened the complete link.', 'not_found');
    }
    if (res.status === 429) {
      throw new LinkError('Too many attempts in a short time. Wait a minute and try again.', 'rate_limited');
    }
    throw new LinkError('The Sheepl server could not open this link (error ' + res.status + ').', 'server');
  }

  const api = {
    TTL_SECONDS: [3600, 86400, 604800],
    LinkError,
    toBase64Url,
    randomHalf,
    combineKey,
    fingerprint,
    buildLink,
    randomChatKey,
    buildChatLink,
    parseLinkHash,
    createLink,
    claimLink,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SheeplLink = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
