// Sheepl page: translates as you type, creates one-time links, opens received links.
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const Link = window.SheeplLink;
  const pageBase = location.origin + location.pathname;
  const send = (path, init) => fetch(path, init);

  /** The link this page was opened with (receiving side), or null. */
  let incoming = null;
  /** Promise for key half B of the incoming one-time link. Set once, so it is claimed only once. */
  let incomingHalfB = null;
  /**
   * The one-time link being prepared for sending:
   * {halfA, halfB, ttl, created: Promise<{id, expiresAt}>, handedOut: boolean}.
   */
  let outgoing = null;
  /** Counter that lets slow translations notice they were overtaken by newer ones. */
  let job = 0;
  let timer;

  /**
   * Shows text in the output pane.
   *
   * @param {string} text - Translation or error message.
   * @param {boolean} [isError] - Shows the text as an error and hides the copy button.
   */
  function show(text, isError) {
    $('out').value = text;
    $('out').classList.toggle('err', !!isError);
    $('copyOut').hidden = !!isError || !text;
  }

  /**
   * Shows a short status line below the output pane.
   *
   * @param {string} text - Status text, or an empty string to clear it.
   */
  function setStatus(text) {
    $('status').textContent = text;
  }

  /**
   * Switches labels and fonts between "text to Sheeplish" and "Sheeplish to text".
   *
   * @param {boolean} decrypting - True if the input was detected as Sheeplish.
   * @param {boolean} hasInput - False while the input is empty.
   */
  function setMode(decrypting, hasInput) {
    $('inLang').textContent = !hasInput ? 'Detect language' : decrypting ? 'Sheeplish (detected)' : 'Text (detected)';
    $('in').classList.toggle('sheep', decrypting);
    $('out').classList.toggle('sheep', !decrypting);
    $('outText').hidden = !decrypting;
    $('dialect').hidden = decrypting;
  }

  /**
   * Returns the one-time link session to encrypt with, starting a new one when needed.
   *
   * A session is one pair of key halves plus one stored half B on the server. It is reused
   * while the sender is still typing, so the server gets one entry per link and not one per
   * keystroke. A new session starts when the previous link was handed out (copied), when
   * the expiry was changed, or when storing half B failed. That way two different
   * messages never share a link, and each link can really be used once.
   *
   * @returns {{halfA: string, halfB: string, ttl: number,
   *           created: Promise<{id: string, expiresAt: number}>, handedOut: boolean}}
   *          The session; `created` resolves when the server has stored half B.
   */
  function currentOutgoing() {
    const ttl = Number($('ttl').value);
    if (outgoing && !outgoing.handedOut && outgoing.ttl === ttl) return outgoing;
    const session = { halfA: Link.randomHalf(), halfB: Link.randomHalf(), ttl, handedOut: false };
    session.created = Link.createLink(send, session.halfB, ttl);
    // A failed session must not be reused; the next translation starts a fresh one.
    session.created.catch(() => { if (outgoing === session) outgoing = null; });
    outgoing = session;
    return session;
  }

  /**
   * Marks the current one-time link as handed out, so further edits get a new link.
   * Called on every copy action on the page.
   */
  function markHandedOut() {
    if (outgoing) outgoing.handedOut = true;
  }

  /**
   * Finds the key for Sheeplish pasted on the receiving side.
   *
   * For a one-time link, the pasted Sheeplish is checked against the fingerprint in the
   * link first. Only if it matches is half B fetched from the server, which uses the link
   * up. The check and the claim happen without an `await` in between, so two overlapping
   * translations can never claim twice.
   *
   * @param {string} input - The pasted Sheeplish.
   * @returns {Promise<string>} The secret to decrypt with.
   * @throws {Error} With a readable message if there is no link, the Sheeplish does not
   *         belong to it, or the server refuses (used, expired, unknown, unreachable).
   */
  async function incomingSecret(input) {
    if (!incoming) {
      throw new Error('This is Sheeplish. Open the one-time link you received, or enter the password below.');
    }
    if (incoming.kind === 'legacy') return incoming.key;

    const fp = await Link.fingerprint(Sheepl.sheeplishToBytes(input));
    if (!incomingHalfB) {
      if (fp !== incoming.fingerprint) {
        throw new Error('This Sheeplish does not belong to the link you opened. The link was not used up: ' +
          'check that you pasted the complete message.');
      }
      const claim = Link.claimLink(send, incoming.id);
      // Only a failed connection or the rate limit may be retried; "used" and "expired" are final.
      claim.catch(e => {
        if (incomingHalfB === claim && (e.code === 'offline' || e.code === 'rate_limited')) incomingHalfB = null;
      });
      incomingHalfB = claim;
    }
    const halfB = await incomingHalfB;
    return Link.combineKey(incoming.halfA, halfB);
  }

  /**
   * Translates the input into the output pane. Runs half a second after the last change.
   *
   * Three cases:
   * - Sheeplish in the input: decrypt with the password, or with the link this page was
   *   opened with.
   * - Text and a password: encrypt with the password; no link.
   * - Text without a password: encrypt with a one-time link session and show the link as
   *   soon as the server has stored half B.
   *
   * @returns {Promise<void>} Resolves when the output is up to date or the run was overtaken.
   */
  async function translate() {
    const mine = ++job;
    const input = $('in').value;
    const password = $('pw').value;
    $('clear').hidden = !input;
    $('count').textContent = input.length + (input.length === 1 ? ' character' : ' characters');
    const decrypting = Sheepl.looksLikeSheeplish(input);
    setMode(decrypting, !!input.trim());
    $('linkBox').hidden = true;
    setStatus('');
    if (!input.trim()) return show('');

    setStatus('Baaa … translating …');
    try {
      if (decrypting) {
        const secret = password || await incomingSecret(input);
        let text;
        try {
          text = await Sheepl.decrypt(input, secret);
        } catch (e) {
          throw new Error('Wrong password or link, or the Sheeplish was changed.');
        }
        if (mine !== job) return;
        show(text);
        const usedUp = !password && incoming && incoming.kind === 'onetime';
        setStatus(usedUp ? 'The link is now used up. Copy the secret before you leave this page.' : '');
      } else if (password) {
        const sheep = await Sheepl.encrypt(input, password, $('dialect').value);
        if (mine !== job) return;
        show(sheep);
        setStatus('');
      } else {
        const session = currentOutgoing();
        const sheep = await Sheepl.encrypt(input, Link.combineKey(session.halfA, session.halfB), $('dialect').value);
        if (mine !== job) return;
        show(sheep);
        showLinkPending();
        const [created, fp] = await Promise.all([session.created, Link.fingerprint(Sheepl.sheeplishToBytes(sheep))]);
        if (mine !== job) return;
        showLink(Link.buildLink(pageBase, { id: created.id, halfA: session.halfA, fingerprint: fp }), created.expiresAt);
        setStatus('');
      }
    } catch (e) {
      if (mine !== job) return;
      show(e.message, true);
      $('linkBox').hidden = true;
      setStatus('');
    }
  }

  /**
   * Shows the link box in its waiting state while the server stores half B.
   */
  function showLinkPending() {
    $('linkBox').hidden = false;
    $('link').value = '';
    $('link').placeholder = 'Creating one-time link …';
    $('copyLink').disabled = true;
  }

  /**
   * Shows a finished one-time link with its expiry time.
   *
   * @param {string} url - The complete link.
   * @param {number} expiresAt - Expiry time in milliseconds since the Unix epoch.
   */
  function showLink(url, expiresAt) {
    $('linkBox').hidden = false;
    $('link').value = url;
    $('link').title = 'Valid until ' + new Date(expiresAt).toLocaleString();
    $('copyLink').disabled = false;
  }

  /**
   * Reads the link from the address (after the #) and adapts the page to it.
   * Runs on load and whenever the part after the # changes.
   *
   * In-page anchors such as `#how` also change the part after the #. They are not links,
   * so they must not throw away a link the page was opened with: a recipient who reads
   * "How it works" before pasting the Sheeplish still needs their key half A.
   *
   * @param {HashChangeEvent} [event] - Present when called for a hash change, absent on load.
   */
  function applyIncomingLink(event) {
    const parsed = Link.parseLinkHash(location.hash);
    if (event && !parsed && location.hash) return;
    incoming = parsed;
    incomingHalfB = null;
    $('in').placeholder = incoming
      ? (incoming.kind === 'onetime'
        ? 'One-time link opened. Paste the Sheeplish here. The link stops working once it is translated.'
        : 'Private link opened. Paste the Sheeplish here to translate it back.')
      : 'Type or paste a secret to translate it into Sheeplish. Paste Sheeplish to translate it back.';
    translate();
  }

  /**
   * Builds a click handler that copies a field's value and gives feedback on the button.
   * Falls back to selecting the text when the browser blocks clipboard access.
   *
   * @param {string} fieldId - ID of the field to copy from.
   * @param {string} buttonId - ID of the button that shows the feedback.
   * @returns {() => Promise<void>} The click handler.
   */
  function copyHandler(fieldId, buttonId) {
    return async () => {
      const button = $(buttonId);
      const label = button.textContent;
      markHandedOut();
      try {
        await navigator.clipboard.writeText($(fieldId).value);
        button.textContent = 'Copied';
      } catch (e) {
        $(fieldId).select();
        button.textContent = 'Select and copy';
      }
      setTimeout(() => { button.textContent = label; }, 1500);
    };
  }

  const later = () => { clearTimeout(timer); timer = setTimeout(translate, 500); };
  $('in').addEventListener('input', later);
  $('pw').addEventListener('input', later);
  $('dialect').addEventListener('change', translate);
  $('ttl').addEventListener('change', translate);
  $('clear').addEventListener('click', () => { $('in').value = ''; translate(); $('in').focus(); });
  $('copyOut').addEventListener('click', copyHandler('out', 'copyOut'));
  $('copyLink').addEventListener('click', copyHandler('link', 'copyLink'));
  // Copying by keyboard or context menu also hands the link out.
  document.addEventListener('copy', markHandedOut);
  $('togglePw').addEventListener('click', () => {
    const reveal = $('pw').type === 'password';
    $('pw').type = reveal ? 'text' : 'password';
    $('togglePw').textContent = reveal ? 'Hide' : 'Show';
  });
  window.addEventListener('hashchange', applyIncomingLink);

  show('');
  applyIncomingLink();
})();
