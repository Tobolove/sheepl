// Tests for the Worker: one-time-link API, guards, redirect, headers and clean-up.
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import { TOMBSTONE_MS } from '../src/api.mjs';
import * as workerModule from '../src/worker.mjs';
import worker from '../src/worker.mjs';
import { createTestD1 } from './d1-sqlite.mjs';

test('the main module exports only the handler, or the Workers runtime refuses to start', () => {
  assert.deepEqual(Object.keys(workerModule), ['default']);
});

const ORIGIN = 'https://www.sheepl.world';
const HALF = 'AAAAAAAAAAAAAAAAAAAAAA';
const UNKNOWN_ID = 'ZZZZZZZZZZZZZZZZZZZZZZ';

let env;

beforeEach(() => {
  env = {
    DB: createTestD1(),
    ASSETS: { fetch: async () => new Response('<!DOCTYPE html>', { headers: { 'Content-Type': 'text/html' } }) },
    CANONICAL_HOST: 'www.sheepl.world',
  };
});

/**
 * Sends a request to the Worker the way the Sheepl page would.
 *
 * @param {string} path - Path on the canonical host.
 * @param {{method?: string, origin?: string | null, body?: unknown, rawBody?: string,
 *          headers?: Record<string, string>}} [options] - Request details; `origin: null`
 *        leaves the Origin header out.
 * @returns {Promise<Response>} The Worker's response.
 */
function call(path, { method = 'POST', origin = ORIGIN, body, rawBody, headers = {} } = {}) {
  const allHeaders = { 'Content-Type': 'application/json', ...headers };
  if (origin) allHeaders.Origin = origin;
  const init = { method, headers: allHeaders };
  if (method !== 'GET') init.body = rawBody ?? JSON.stringify(body ?? {});
  return worker.fetch(new Request(ORIGIN + path, init), env);
}

/**
 * Creates a link through the API and returns its ID.
 *
 * @param {number} [ttl] - Lifetime in seconds.
 * @returns {Promise<string>} The new link ID.
 */
async function createLink(ttl = 3600) {
  const res = await call('/api/links', { body: { half: HALF, ttl } });
  assert.equal(res.status, 201);
  return (await res.json()).id;
}

/**
 * Reads a link's row straight from the database.
 *
 * @param {string} id - Link ID.
 * @returns {object | undefined} The row.
 */
function row(id) {
  return env.DB.raw.prepare('SELECT * FROM links WHERE id = ?').get(id);
}

describe('creating a link', () => {
  test('stores half B with the chosen lifetime and returns an unguessable ID', async () => {
    const before = Date.now();
    const res = await call('/api/links', { body: { half: HALF, ttl: 86400 } });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    const { id, expiresAt } = await res.json();
    assert.match(id, /^[A-Za-z0-9_-]{22}$/);
    const stored = row(id);
    assert.equal(stored.half, HALF);
    assert.equal(stored.used_at, null);
    assert.equal(stored.expires_at, expiresAt);
    assert.ok(expiresAt >= before + 86400 * 1000 && expiresAt <= Date.now() + 86400 * 1000);
  });

  test('gives every link its own ID', async () => {
    assert.notEqual(await createLink(), await createLink());
  });

  test('accepts only the three offered lifetimes', async () => {
    for (const ttl of [3600, 86400, 604800]) {
      assert.equal((await call('/api/links', { body: { half: HALF, ttl } })).status, 201);
    }
    for (const ttl of [0, 60, 999999, '3600', null]) {
      assert.equal((await call('/api/links', { body: { half: HALF, ttl } })).status, 400, `ttl ${ttl}`);
    }
  });

  test('rejects key halves of the wrong form', async () => {
    for (const half of ['', 'short', HALF + 'A', 'AAAAAAAAAAAAAAAAAAAAA+', 42, null]) {
      assert.equal((await call('/api/links', { body: { half, ttl: 3600 } })).status, 400, `half ${half}`);
    }
  });

  test('rejects broken JSON, other content types and oversized bodies', async () => {
    assert.equal((await call('/api/links', { rawBody: '{not json' })).status, 400);
    assert.equal((await call('/api/links', { rawBody: 'null' })).status, 400);
    const asText = await call('/api/links', { body: { half: HALF, ttl: 3600 }, headers: { 'Content-Type': 'text/plain' } });
    assert.equal(asText.status, 415);
    const big = await call('/api/links', { body: { half: HALF, ttl: 3600, padding: 'x'.repeat(1000) } });
    assert.equal(big.status, 413);
  });
});

describe('claiming a link', () => {
  test('hands out half B exactly once and wipes it', async () => {
    const id = await createLink();
    const first = await call(`/api/links/${id}/claim`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await first.json(), { half: HALF });
    assert.equal(row(id).half, null);
    assert.ok(row(id).used_at > 0);

    const second = await call(`/api/links/${id}/claim`);
    assert.equal(second.status, 410);
    const body = await second.json();
    assert.equal(body.error, 'used');
    assert.equal(body.usedAt, row(id).used_at);
  });

  test('lets only one of two simultaneous claims succeed', async () => {
    const id = await createLink();
    const results = await Promise.all([call(`/api/links/${id}/claim`), call(`/api/links/${id}/claim`)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 410]);
  });

  test('refuses an expired link without handing out half B', async () => {
    const id = await createLink();
    env.DB.raw.prepare('UPDATE links SET expires_at = ? WHERE id = ?').run(Date.now() - 1, id);
    const res = await call(`/api/links/${id}/claim`);
    assert.equal(res.status, 410);
    assert.equal((await res.json()).error, 'expired');
    assert.equal(row(id).half, HALF, 'claim must not touch an expired link; the clean-up wipes it');
  });

  test('answers 404 for unknown and malformed IDs', async () => {
    assert.equal((await call(`/api/links/${UNKNOWN_ID}/claim`)).status, 404);
    assert.equal((await call('/api/links/short/claim')).status, 404);
    assert.equal((await call('/api/nothing')).status, 404);
  });
});

describe('guards', () => {
  test('allows only POST, so link previews cannot use a link up', async () => {
    const id = await createLink();
    const res = await call(`/api/links/${id}/claim`, { method: 'GET' });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('Allow'), 'POST');
    assert.equal(row(id).half, HALF);
  });

  test('refuses requests from other websites and without an Origin header', async () => {
    const id = await createLink();
    assert.equal((await call(`/api/links/${id}/claim`, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await call(`/api/links/${id}/claim`, { origin: null })).status, 403);
    assert.equal((await call('/api/links', { origin: 'https://sheepl.world.evil.example', body: { half: HALF, ttl: 3600 } })).status, 403);
    assert.equal(row(id).half, HALF);
  });

  test('applies the rate limits per client IP', async () => {
    const seen = [];
    const refuse = { limit: async ({ key }) => { seen.push(key); return { success: false }; } };
    env.CREATE_LIMITER = refuse;
    env.CLAIM_LIMITER = refuse;
    const headers = { 'CF-Connecting-IP': '203.0.113.7' };
    assert.equal((await call('/api/links', { body: { half: HALF, ttl: 3600 }, headers })).status, 429);
    assert.equal((await call(`/api/links/${UNKNOWN_ID}/claim`, { headers })).status, 429);
    assert.deepEqual(seen, ['203.0.113.7', '203.0.113.7']);
  });

  test('answers a database outage with a JSON error, not a crash', async () => {
    env.DB.fail = true;
    const res = await call('/api/links', { body: { half: HALF, ttl: 3600 } });
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'server_error' });
  });
});

describe('page delivery', () => {
  test('redirects the bare domain to www and keeps path and query', async () => {
    const res = await worker.fetch(new Request('https://sheepl.world/some/path?x=1'), env);
    assert.equal(res.status, 301);
    assert.equal(res.headers.get('Location'), 'https://www.sheepl.world/some/path?x=1');
  });

  test('does not redirect other hosts or when no canonical host is set', async () => {
    assert.equal((await worker.fetch(new Request('http://localhost:8787/'), env)).status, 200);
    assert.equal((await worker.fetch(new Request('https://sheepl.example.workers.dev/'), env)).status, 200);
    delete env.CANONICAL_HOST;
    assert.equal((await worker.fetch(new Request('https://sheepl.world/'), env)).status, 200);
  });

  test('serves the page with a strict Content Security Policy', async () => {
    const res = await worker.fetch(new Request(ORIGIN + '/'), env);
    assert.equal(res.status, 200);
    const csp = res.headers.get('Content-Security-Policy');
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(res.headers.get('Content-Type'), 'text/html');
  });
});

describe('clean-up', () => {
  test('wipes expired halves, deletes old tombstones and keeps live links', async () => {
    const live = await createLink();
    const expired = await createLink();
    const ancient = await createLink();
    const now = Date.now();
    env.DB.raw.prepare('UPDATE links SET expires_at = ? WHERE id = ?').run(now - 1000, expired);
    env.DB.raw.prepare('UPDATE links SET expires_at = ? WHERE id = ?').run(now - TOMBSTONE_MS - 1000, ancient);

    await worker.scheduled({ scheduledTime: now }, env);

    assert.equal(row(live).half, HALF);
    assert.equal(row(expired).half, null);
    assert.equal(row(ancient), undefined);
    const claim = await call(`/api/links/${expired}/claim`);
    assert.equal((await claim.json()).error, 'expired');
  });
});
