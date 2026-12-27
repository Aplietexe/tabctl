// Tells the server what happened here, under the name that the address gives this page.
const page = new URLSearchParams(location.search).get('page');
// oxlint-disable-next-line no-unused-vars -- for the pages
const say = (what, more = null) =>
  fetch('/said', { method: 'POST', body: JSON.stringify({ page, what, more }), keepalive: true });
