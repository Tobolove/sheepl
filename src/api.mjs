// One-time-link API of the Sheepl Worker.
//
// The secret never reaches this code. For a one-time link the browser splits the
// encryption key into half A (stays in the link, after the #) and half B (stored here).
// The API hands half B out exactly once and then forgets it. Half B alone decrypts
// nothing, so a leaked database leaks no secrets.

/** Lifetimes a sender can choose for a one-time link, in seconds (1 hour, 1 day, 7 days). */
export const TTL_SECONDS = [3600, 86400, 604800];

/** How long a spent link is kept as a tombstone, so the page can say "already used". */
export const TOMBSTONE_MS = 30 * 24 * 3600 * 1000;

/** Largest request body the API accepts. A valid create request is about 50 bytes. */
const MAX_BODY_BYTES = 512;

/** Link IDs and key halves are 16 random bytes in base64url without padding. */
const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
const CLAIM_PATH_RE = /^\/api\/links\/([A-Za-z0-9_-]{22})\/claim$/;

/**
 * Routes and guards all `/api/` requests.
 *
 * Guards, in this order:
 * - Only POST. Claiming a link changes state, and a GET could be triggered by link
 *   previews or prefetching.
 * - The `Origin` header must equal the API's own origin. Browsers send it on every
 *   POST, so other websites cannot use this API from their pages. Scripts outside a
 *   browser can fake the header; for them the rate limits below are the brake.
 * - Rate limits per client IP, separately for creating and for claiming links. The
 *   limiter bindings are optional, so the Worker still runs where they are missing.
 *
 * Database errors are logged and answered with a JSON 500 instead of an HTML error page,
 * so the page can show a readable message.
 *
 * @param {Request} request - The incoming API request.
 * @param {{DB: D1Database, CREATE_LIMITER?: RateLimit, CLAIM_LIMITER?: RateLimit}} env -
 *        Worker bindings from `wrangler.jsonc`.
 * @param {URL} url - The parsed request URL.
 * @returns {Promise<Response>} The API answer.
 */
export async function handleApi(request, env, url) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
  if (request.headers.get('Origin') !== url.origin) return json({ error: 'forbidden' }, 403);

  const client = request.headers.get('CF-Connecting-IP') || 'unknown';
  try {
    if (url.pathname === '/api/links') {
      if (!(await withinLimit(env.CREATE_LIMITER, client))) return json({ error: 'rate_limited' }, 429);
      return await createLink(request, env.DB);
    }
    const claim = CLAIM_PATH_RE.exec(url.pathname);
    if (claim) {
      if (!(await withinLimit(env.CLAIM_LIMITER, client))) return json({ error: 'rate_limited' }, 429);
      return await claimLink(env.DB, claim[1]);
    }
    return json({ error: 'not_found' }, 404);
  } catch (error) {
    console.error('Sheepl API error', url.pathname, error);
    return json({ error: 'server_error' }, 500);
  }
}

/**
 * Wipes key halves of expired links and deletes old tombstones.
 *
 * Expired links can never be claimed anyway (the claim checks `expires_at`), but their
 * key halves should not stay in the database longer than necessary. Tombstones of spent
 * links are deleted after {@link TOMBSTONE_MS}; until then the page can still tell the
 * recipient "already used" or "expired" instead of "does not exist". Both statements run
 * in one batch, which D1 executes as a single transaction.
 *
 * @param {D1Database} db - The links database.
 * @param {number} now - Current time in milliseconds since the Unix epoch.
 * @returns {Promise<void>} Resolves when the clean-up is committed.
 */
export async function cleanup(db, now) {
  await db.batch([
    db.prepare('UPDATE links SET half = NULL WHERE half IS NOT NULL AND expires_at <= ?1').bind(now),
    db.prepare('DELETE FROM links WHERE expires_at <= ?1').bind(now - TOMBSTONE_MS),
  ]);
}

/**
 * Builds a JSON response that is never cached.
 *
 * `no-store` matters for the claim answer: it contains key half B, which must not end
 * up in any browser or proxy cache.
 *
 * @param {object} body - Data to send as JSON.
 * @param {number} status - HTTP status code.
 * @param {Record<string, string>} [extraHeaders] - Additional headers, e.g. `Allow`.
 * @returns {Response} The JSON response.
 */
function json(body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

/**
 * Asks a rate limiter whether this client may make another request.
 *
 * @param {RateLimit | undefined} limiter - Rate-limit binding, or undefined if not
 *        configured (then every request is allowed).
 * @param {string} client - Key to count requests by, here the client IP.
 * @returns {Promise<boolean>} True if the request is within the limit.
 */
async function withinLimit(limiter, client) {
  if (!limiter) return true;
  const { success } = await limiter.limit({ key: client });
  return success;
}

/**
 * Stores key half B of a new one-time link and returns the link's ID.
 *
 * Expects `{"half": "<22 base64url characters>", "ttl": <one of TTL_SECONDS>}`. The ID is
 * chosen by the server from 16 random bytes, so nobody can pick or guess another
 * person's link ID.
 *
 * @param {Request} request - The POST request with a JSON body.
 * @param {D1Database} db - The links database.
 * @returns {Promise<Response>} 201 with `{id, expiresAt}`, or 400, 413 or 415.
 */
async function createLink(request, db) {
  if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) {
    return json({ error: 'unsupported_media_type' }, 415);
  }
  if (Number(request.headers.get('Content-Length') || 0) > MAX_BODY_BYTES) {
    return json({ error: 'too_large' }, 413);
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return json({ error: 'too_large' }, 413);

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  const half = body?.half;
  const ttl = body?.ttl;
  if (typeof half !== 'string' || !TOKEN_RE.test(half) || !TTL_SECONDS.includes(ttl)) {
    return json({ error: 'invalid_request' }, 400);
  }

  const now = Date.now();
  const id = randomToken();
  const expiresAt = now + ttl * 1000;
  await db
    .prepare('INSERT INTO links (id, half, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(id, half, now, expiresAt)
    .run();
  return json({ id, expiresAt }, 201);
}

/**
 * Hands out key half B of a link exactly once.
 *
 * The first statement marks the link as used and returns its half, but only if it is
 * unused and not expired. The second statement wipes the half. D1 runs a batch as one
 * transaction and handles one transaction at a time per database, so two simultaneous
 * claims cannot both receive the half.
 *
 * When nothing was claimed, a second lookup tells the recipient why: the link was
 * already used (and when), it has expired, or it never existed.
 *
 * @param {D1Database} db - The links database.
 * @param {string} id - The link ID from the URL path (already format-checked).
 * @returns {Promise<Response>} 200 with `{half}`, 410 with `{error: 'used', usedAt}` or
 *          `{error: 'expired', expiresAt}`, or 404 with `{error: 'not_found'}`.
 */
async function claimLink(db, id) {
  const now = Date.now();
  const [claimed] = await db.batch([
    db
      .prepare(
        'UPDATE links SET used_at = ?2 WHERE id = ?1 AND used_at IS NULL AND half IS NOT NULL AND expires_at > ?2 RETURNING half',
      )
      .bind(id, now),
    db.prepare('UPDATE links SET half = NULL WHERE id = ?1 AND used_at IS NOT NULL').bind(id),
  ]);
  const half = claimed.results?.[0]?.half;
  if (half) return json({ half }, 200);

  const row = await db.prepare('SELECT used_at, expires_at FROM links WHERE id = ?1').bind(id).first();
  if (!row) return json({ error: 'not_found' }, 404);
  if (row.used_at) return json({ error: 'used', usedAt: row.used_at }, 410);
  return json({ error: 'expired', expiresAt: row.expires_at }, 410);
}

/**
 * Creates a random, unguessable token: 16 bytes from the platform's secure random
 * generator, encoded as 22 base64url characters without padding.
 *
 * @returns {string} The token.
 */
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
