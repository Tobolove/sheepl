# 🐑 Sheepl

Sheepl translates secrets (for example API keys) into **Sheeplish** – text made of
sheep sounds – and back. Only Sheepl with the right private link or password can
turn Sheeplish back into the original text.

Live: https://tobolove.github.io/sheepl/

```
sk-abc-123   →   bäh määääk mbööööht blähk mbäääht böööht bäähk …
```

## How to use it

Type or paste on the left, the translation appears on the right (stacked on a
phone). Sheepl detects whether the input is text or Sheeplish.

**Private link (password field empty)**

1. Paste the secret. Sheepl shows the Sheeplish and a private link.
2. Send the Sheeplish and the private link to your friend.
3. Your friend opens the link and pastes the Sheeplish. The secret appears.

**Password**

1. Type a password, then paste the secret. No link is created.
2. Send the Sheeplish. Tell your friend the password some other way.
3. Your friend types the password and pastes the Sheeplish.

Sheeplish comes in three dialects (English, German, French). The dialect only
changes how it looks; any dialect can be translated back without choosing one.

## How it works

- Everything runs in the browser. There is no server and nothing is stored.
- The text is encrypted with AES-256-GCM. The key is derived from the password
  or the private link's random key with PBKDF2-SHA256 (600,000 iterations).
- Every encrypted byte becomes one sheep sound.
- The private link carries its key after the `#`. Browsers never send that part
  to a server.

## Safety notes

- Whoever has the Sheeplish **and** the private link (or password) can read the
  secret. Send them in different chats if you can.
- A private link does not expire and can be used more than once. **Delete the
  link from the chat after your friend has used it.**
- In password mode, use a long password. Someone who has the Sheeplish can keep
  guessing passwords for as long as they like.

## Planned: links that work only once

Not built yet. A link that stops working after one use needs a small server,
because a static page cannot remember that a link was already used.

The idea:

1. When encrypting, Sheepl splits the random key into two halves. Half A goes
   into the private link. Half B is uploaded to the server under a random ID.
2. When the friend opens the link and pastes the Sheeplish, the page asks the
   server for half B. The server hands it over and deletes it immediately.
3. Anyone who tries again gets "This link has already been used". Without half
   B, the Sheeplish and the link are worthless.

Design points:

- The server never sees the secret or the Sheeplish. Half B alone decrypts
  nothing, so a hacked server leaks no keys.
- Half B is fetched only when Sheeplish is pasted, so link previews in
  messengers do not use the link up.
- The link carries a small fingerprint of its Sheeplish. The page checks it
  before calling the server, so pasting the wrong Sheeplish does not use the
  link up either.
- The server deletes unused halves after a few days.
- Password mode stays as it is, without one-time protection.

What it needs: a tiny server (about 50 lines, for example a free Cloudflare
Worker). The page itself stays on GitHub Pages.

## Development

- `index.html` – the page
- `sheepl.js` – encryption and the Sheeplish encoding (works in the browser and in Node)
- `test.js` – tests, run with `node test.js`
