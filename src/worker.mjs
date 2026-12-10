// Sheepl Worker: serves the static page and the one-time-link API (see api.mjs).
//
// This module may only export the handler object: the Workers runtime treats every named
// export of the main module as an entry point and refuses to start on anything else.
import { cleanup, handleApi } from './api.mjs';

/**
 * Headers for every page and asset response.
 *
 * The CSP only allows files from this origin: no inline scripts, no third-party code.
 * A tool that handles API keys must not run anything it did not ship itself, because
 * any injected script could read the secret straight from the text field.
 */
const PAGE_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'Strict-Transport-Security': 'max-age=31536000',
};

export default {
  /**
   * Entry point for every HTTP request.
   *
   * Order of checks:
   * 1. Requests to the bare domain (sheepl.world) are redirected to the canonical host
   *    (www.sheepl.world). Browsers keep the `#…` part of a link across the redirect, so
   *    one-time links survive it.
   * 2. Paths under `/api/` go to the one-time-link API.
   * 3. Everything else is a static file from `public/`, sent with the security headers.
   *
   * @param {Request} request - The incoming request.
   * @param {{DB: D1Database, ASSETS: Fetcher, CANONICAL_HOST?: string,
   *          CREATE_LIMITER?: RateLimit, CLAIM_LIMITER?: RateLimit}} env - Bindings and
   *        variables from `wrangler.jsonc`. Without `CANONICAL_HOST` there is no redirect.
   * @returns {Promise<Response>} The redirect, the API answer or the static file.
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    const redirect = canonicalRedirect(url, env.CANONICAL_HOST);
    if (redirect) return redirect;
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, url);
    return withPageHeaders(await env.ASSETS.fetch(request));
  },

  /**
   * Hourly clean-up, triggered by the cron schedule in `wrangler.jsonc`.
   *
   * @param {ScheduledController} controller - Carries the scheduled time of this run.
   * @param {{DB: D1Database}} env - Bindings; only the database is used.
   * @returns {Promise<void>} Resolves when the clean-up has run.
   */
  async scheduled(controller, env) {
    await cleanup(env.DB, controller.scheduledTime);
  },
};

/**
 * Builds the redirect from the bare domain to the canonical host, if one is needed.
 *
 * Only the bare form of the canonical host is redirected (`sheepl.world` to
 * `www.sheepl.world`). Other hosts, such as `localhost` or a `workers.dev` address,
 * are served as they are, so local development keeps working.
 *
 * @param {URL} url - The parsed request URL.
 * @param {string | undefined} canonicalHost - Host the site should live on, or empty.
 * @returns {Response | null} A permanent redirect, or null when the host is fine.
 */
function canonicalRedirect(url, canonicalHost) {
  if (!canonicalHost || url.hostname === canonicalHost) return null;
  if (url.hostname !== canonicalHost.replace(/^www\./, '')) return null;
  const target = new URL(url);
  target.protocol = 'https:';
  target.hostname = canonicalHost;
  target.port = '';
  return Response.redirect(target.toString(), 301);
}

/**
 * Copies a static-file response and adds the security headers to it.
 *
 * Responses from the assets binding have immutable headers, so the body and status are
 * wrapped in a new response first.
 *
 * @param {Response} response - Response from the assets binding.
 * @returns {Response} The same response with {@link PAGE_HEADERS} set.
 */
function withPageHeaders(response) {
  const copy = new Response(response.body, response);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) copy.headers.set(name, value);
  return copy;
}
