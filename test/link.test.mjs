// Tests for one-time links: link format, fingerprint, API client and the full round trip
// from sender to recipient through the real Worker code.
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import Link from '../public/link.js';
import Sheepl from '../public/sheepl.js';
import worker from '../src/worker.mjs';
import { createTestD1 } from './d1-sqlite.mjs';

const ORIGIN = 'https://www.sheepl.world';
const ID = 'abcdefghijklmnopqrstuv';
const HALF_A = 'ABCDEFGHIJKLMNOPQRSTUV';

let env;

beforeEach(() => {
  env = { DB: createTestD1(), ASSETS: { fetch: async () => new Response('') }, CANONICAL_HOST: 'www.sheepl.world' };
});

/**
 * A `fetch` stand-in that sends the page's API calls to the Worker, with the Origin
 * header a browser would add.
 *
 * @param {string} path - API path.
 * @param {RequestInit} init - Request options from the page code.
 * @returns {Promise<Response>} The Worker's response.
 */
function workerFetch(path, init) {
  return worker.fetch(new Request(ORIGIN + path, { ...init, headers: { ...init.headers, Origin: ORIGIN } }), env);
}

/**
 * A `fetch` stand-in that always answers with the given status and JSON body.
 *
 * @param {number} status - HTTP status.
 * @param {object} body - JSON body.
 * @returns {() => Promise<Response>} The stand-in.
 */
function answer(status, body) {
  return async () => new Response(JSON.stringify(body), { status });
}

describe('link format', () => {
  test('builds a one-time link and reads it back', () => {
    const url = Link.buildLink(ORIGIN + '/', { id: ID, halfA: HALF_A, fingerprint: 'f1ngerpr' });
    assert.equal(url, `${ORIGIN}/#id=${ID}&k=${HALF_A}&f=f1ngerpr`);
    assert.deepEqual(Link.parseLinkHash(new URL(url).hash), { kind: 'onetime', id: ID, halfA: HALF_A, fingerprint: 'f1ngerpr' });
  });

  test('opens old reusable links as a chat', () => {
    // Synthetic key in the format of the old links (base64url), not taken from a real message.
    const key = 'oldReusableLink_TestKey-0123456';
    assert.deepEqual(Link.parseLinkHash('#k=' + key), { kind: 'chat', key });
  });

  test('builds a chat link with a 256-bit key and reads it back', () => {
    const key = Link.randomChatKey();
    assert.match(key, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(key, Link.randomChatKey());
    const url = Link.buildChatLink(ORIGIN + '/', key);
    assert.equal(url, `${ORIGIN}/#chat=${key}`);
    assert.deepEqual(Link.parseLinkHash(new URL(url).hash), { kind: 'chat', key });
  });

  test('ignores chat links with a malformed key', () => {
    for (const hash of ['#chat=', '#chat=short', '#chat=' + 'A'.repeat(42), '#chat=' + 'A'.repeat(44),
      '#chat=' + 'A'.repeat(42) + '+']) {
      assert.equal(Link.parseLinkHash(hash), null, hash);
    }
  });

  test('ignores addresses without a complete, well-formed link', () => {
    for (const hash of ['', '#', '#hello', `#id=${ID}&k=${HALF_A}`, `#id=${ID}&f=f1ngerpr`,
      `#id=short&k=${HALF_A}&f=f1ngerpr`, `#id=${ID}&k=${HALF_A}&f=toolongfp`, `#id=${ID}&k=${HALF_A}+&f=f1ngerpr`]) {
      assert.equal(Link.parseLinkHash(hash), null, hash);
    }
  });

  test('creates random 128-bit key halves', () => {
    const a = Link.randomHalf();
    assert.match(a, /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(a, Link.randomHalf());
  });
});

describe('fingerprint', () => {
  test('is the same for every dialect and spacing of one message', async () => {
    const bytes = Sheepl.sheeplishToBytes(await Sheepl.encrypt('sk-123', 'pw', 'en'));
    const fp = await Link.fingerprint(bytes);
    assert.match(fp, /^[A-Za-z0-9_-]{8}$/);
    const german = Sheepl.bytesToSheeplish(bytes, 'de').toUpperCase().replace(/ /g, '\n');
    assert.equal(await Link.fingerprint(Sheepl.sheeplishToBytes(german)), fp);
  });

  test('differs between messages', async () => {
    const one = Sheepl.sheeplishToBytes(await Sheepl.encrypt('sk-123', 'pw'));
    const two = Sheepl.sheeplishToBytes(await Sheepl.encrypt('sk-123', 'pw'));
    assert.notEqual(await Link.fingerprint(one), await Link.fingerprint(two));
  });
});

describe('round trip through the Worker', () => {
  test('the recipient decrypts once, a second attempt is refused', async () => {
    // Sender: encrypt with both halves, store half B, build the link.
    const halfA = Link.randomHalf();
    const halfB = Link.randomHalf();
    const sheep = await Sheepl.encrypt('sk-live-1234', Link.combineKey(halfA, halfB), 'de');
    const { id, expiresAt } = await Link.createLink(workerFetch, halfB, 86400);
    assert.ok(expiresAt > Date.now());
    const fp = await Link.fingerprint(Sheepl.sheeplishToBytes(sheep));
    const url = Link.buildLink(ORIGIN + '/', { id, halfA, fingerprint: fp });
    assert.ok(!url.includes(halfB), 'half B must never be part of the link');

    // Recipient: read the link, check the fingerprint, claim half B, decrypt.
    const link = Link.parseLinkHash(new URL(url).hash);
    assert.equal(await Link.fingerprint(Sheepl.sheeplishToBytes(sheep)), link.fingerprint);
    const claimed = await Link.claimLink(workerFetch, link.id);
    assert.equal(await Sheepl.decrypt(sheep, Link.combineKey(link.halfA, claimed)), 'sk-live-1234');

    // Anyone else, later: the link is used up.
    await assert.rejects(Link.claimLink(workerFetch, link.id),
      e => e.code === 'used' && /already been used/.test(e.message) && /replace it/.test(e.message));
  });

  test('a chat key works for many messages in both directions, without any server', async () => {
    const link = Link.parseLinkHash(new URL(Link.buildChatLink(ORIGIN + '/', Link.randomChatKey())).hash);
    const fromMe = await Sheepl.encrypt('hi, here is the plan', link.key, 'de');
    const fromFriend = await Sheepl.encrypt('sounds good', link.key, 'fr');
    assert.equal(await Sheepl.decrypt(fromMe, link.key), 'hi, here is the plan');
    assert.equal(await Sheepl.decrypt(fromFriend, link.key), 'sounds good');
    assert.equal(await Sheepl.decrypt(fromMe, link.key), 'hi, here is the plan', 'no limit on reading');
    await assert.rejects(Sheepl.decrypt(fromMe, Link.randomChatKey()), /Wrong password/);
  });

  test('half A alone cannot decrypt the Sheeplish', async () => {
    const halfA = Link.randomHalf();
    const sheep = await Sheepl.encrypt('sk-live-1234', Link.combineKey(halfA, Link.randomHalf()));
    await assert.rejects(Sheepl.decrypt(sheep, halfA), /Wrong password/);
  });
});

describe('API client errors', () => {
  test('explains an expired, unknown or rate-limited link', async () => {
    await assert.rejects(Link.claimLink(answer(410, { error: 'expired', expiresAt: 1 }), ID), { code: 'expired' });
    await assert.rejects(Link.claimLink(answer(404, { error: 'not_found' }), ID), { code: 'not_found' });
    await assert.rejects(Link.claimLink(answer(429, { error: 'rate_limited' }), ID), { code: 'rate_limited' });
    await assert.rejects(Link.claimLink(async () => new Response('<html>Bad gateway', { status: 502 }), ID), { code: 'server' });
  });

  test('reports an unreachable server instead of failing silently', async () => {
    const offline = async () => { throw new TypeError('Failed to fetch'); };
    await assert.rejects(Link.claimLink(offline, ID), { code: 'offline' });
    await assert.rejects(Link.createLink(offline, HALF_A, 3600), { code: 'offline' });
  });

  test('reports refused link creation', async () => {
    await assert.rejects(Link.createLink(answer(429, {}), HALF_A, 3600), { code: 'rate_limited' });
    await assert.rejects(Link.createLink(answer(500, {}), HALF_A, 3600), { code: 'server' });
    await assert.rejects(Link.createLink(answer(201, { id: 'bad' }), HALF_A, 3600), { code: 'server' });
  });
});
