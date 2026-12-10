// "How Sheepl works" dialog: opens from the header link, closes with ×, Esc or a click beside it.
(function () {
  'use strict';

  const dialog = document.getElementById('how');

  /**
   * Opens the dialog as a modal.
   *
   * The link's default jump to `#how` is cancelled, so the address keeps whatever it
   * carries, in particular a one-time link the recipient has opened but not used yet.
   *
   * @param {Event} [event] - Click event of a link to `#how`; absent for deep links.
   */
  function openHow(event) {
    if (event) event.preventDefault();
    if (!dialog.open) dialog.showModal();
  }

  /**
   * Cleans up after the dialog closed (by ×, Esc or a click beside it): a `#how` from a
   * deep link is removed from the address, so a reload shows the plain page again.
   */
  function onClose() {
    if (location.hash === '#how') history.replaceState(null, '', location.pathname + location.search);
  }

  document.querySelectorAll('a[href="#how"]').forEach(link => link.addEventListener('click', openHow));
  document.getElementById('howClose').addEventListener('click', () => dialog.close());
  // A click on the backdrop lands on the dialog element itself; clicks on the content do not.
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', onClose);
  window.addEventListener('hashchange', () => { if (location.hash === '#how') openHow(); });
  if (location.hash === '#how') openHow();
})();
