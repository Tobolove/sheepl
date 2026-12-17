# 🐑 Sheepl

Sheepl translates secrets (for example API keys) into **Sheeplish** – text made of
sheep sounds – and back. Only Sheepl with the right one-time link or password can
turn Sheeplish back into the original text.

Live: https://www.sheepl.world/

```
sk-abc-123   →   bäh määääk mbööööht blähk mbäääht böööht bäähk …
```

## How to use it

Type or paste on the left, the translation appears on the right (stacked on a
phone). Sheepl detects whether the input is text or Sheeplish.

**One-time link (password field empty)**

1. Paste the secret. Sheepl shows the Sheeplish and a one-time link. Choose how
   long the link stays valid: 1 hour, 1 day (default) or 7 days.
2. Send the Sheeplish and the link to your friend, ideally in different chats.
3. Your friend opens the link and pastes the Sheeplish. The secret appears, and
   the link stops working.

If your friend gets "This link has already been used" and did not open it
before, someone else read the secret: replace it.

**Password**

1. Type a password, then paste the secret. No link is created.
2. Send the Sheeplish. Tell your friend the password some other way.
3. Your friend types the password and pastes the Sheeplish. This works any number
   of times.

**Chat (one link for many messages)**

1. Switch to **Chat**. Sheepl creates a chat link with a random 256-bit key.
2. Send the link to your friend once. Both of you open Sheepl through it. Bookmark it:
   Sheepl does not remember the chat on your device.
3. Type to get Sheeplish, paste Sheeplish to read it – back and forth, without limit.

Chat is less secure than Secret: the link never expires, and whoever has it can read every
message of the chat, old ones included. Nobody notices someone reading along. Use Chat for
everyday messages, not for API keys. If the link leaks, start a new chat; messages from the
old chat stay readable with the old link.

Sheeplish comes in three dialects (English, German, French). The dialect only
changes how it looks; any dialect can be translated back without choosing one.

## How it works

- The secret is encrypted in the browser with AES-256-GCM. The key is derived with
  PBKDF2-SHA256 (600,000 iterations). Every encrypted byte becomes one sheep sound.
- For a one-time link, the browser creates a random key in two halves of 128 bits
  each. Half A goes into the link after the `#`, which browsers never send to a
  server. Half B is stored on the server under a random ID.
- When the recipient pastes the Sheeplish, the page first checks a short
  fingerprint in the link, so the wrong or an incomplete message does not use the
  link up. Then it asks the server for half B. The server hands it out once and
  deletes it in the same step.
- Link previews in messengers only load the page; they never use the link up.
- A chat link carries its whole 256-bit key after the `#`. Chat needs no server: messages
  are never sent to or stored on the Sheepl server. Old private links (`#k=…`) open as chats.
- The server never sees the secret or the Sheeplish. Half B alone decrypts
  nothing, so a leaked database leaks no secrets. Expired halves are wiped every
  hour.
- The page only runs its own scripts (strict Content Security Policy).
- **Post-quantum ready.** The encryption itself is symmetric (AES-256), which stays secure
  against quantum computers. Connections to the server use a hybrid post-quantum key exchange
  (X25519 + ML-KEM-768, NIST FIPS 203) in current browsers, so recorded traffic is protected
  against being decrypted later by a quantum computer.
- HTTPS only: TLS 1.2 or newer with HSTS, certificate from Google Trust Services via
  Cloudflare. SSL Labs rating A+ (checked 2026-12-10).

## Safety notes

- Whoever has the Sheeplish **and** an unused link (or the password) can read the
  secret. Send them in different chats if you can.
- In password mode, use a long password. Someone who has the Sheeplish can keep
  guessing passwords for as long as they like.
- Treat a shared key as temporary and replace it if anything looks off.
- A chat link is like a shared password that never expires: keep it out of public places,
  and do not use Chat for API keys.

## Development

| Path | What |
|---|---|
| `public/` | the page: `index.html`, `app.js` (page logic), `link.js` (one-time links), `sheepl.js` (encryption and Sheeplish), `how.js` ("How it works" dialog) |
| `src/worker.mjs` | Cloudflare Worker: serves `public/`, redirects `sheepl.world` to `www`, adds security headers |
| `src/api.mjs` | the one-time-link API: `POST /api/links`, `POST /api/links/<id>/claim`, hourly clean-up |
| `migrations/` | the D1 database table |
| `test/` | tests, run with `npm test` |

```bash
npm install
npm test        # all tests (Node 22.13 or newer)
npm run dev     # local Worker with a local database on http://localhost:8787
npm run deploy  # apply database migrations and deploy to Cloudflare
```

Hosting: Cloudflare Workers with a D1 database, both on the free plan. The domain
`sheepl.world` uses Cloudflare's nameservers; the Worker is attached to
`www.sheepl.world` and `sheepl.world` as custom domains.
