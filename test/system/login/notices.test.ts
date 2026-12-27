// What a site can notice of login(): the events of a password manager that fills in and a person who presses Enter, and
// nothing else. The page listens to everything, and to every function of the browser that login() uses in its own world.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMIT, oneWorld } from './start.ts';
import { form, html, PASSWORD, USER } from './site.ts';

const LISTENS = `<script>
  const seen = [];
  const note = (what) => seen.push(what);
  const nameOf = (target) => target?.name || target?.id || target?.nodeName || 'window';
  for (const type of Object.keys(window).filter((key) => key.startsWith('on')).map((key) => key.slice(2)).concat('focusin', 'focusout', 'selectionchange'))
    addEventListener(type, (event) => {
      // Of the browser itself, whoever uses the page.
      if (/^(message|load|page|device|visibility|resize|blur|focus$)/.test(type)) return;
      const more = [event.key, event.inputType, event.data && 'data'].filter(Boolean);
      note([type, nameOf(event.target), event.isTrusted ? '' : 'NOT TRUSTED', ...more].filter(Boolean).join(' '));
    }, true);
  new MutationObserver((all) => {
    for (const { type, attributeName, addedNodes } of all) {
      const added = [...addedNodes].map(nameOf);
      // Every password field brings the other extension of the test.
      if (added.join() !== 'other-extension') note(['MUTATION', type, attributeName, ...added].join(' '));
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const spied = [
    [Document.prototype, 'execCommand'], [Document.prototype, 'querySelectorAll'], [Element.prototype, 'checkVisibility'],
    [Element.prototype, 'getBoundingClientRect'], [HTMLElement.prototype, 'focus'], [HTMLInputElement.prototype, 'select'],
    [window, 'getComputedStyle'], [Crypto.prototype, 'randomUUID'], [EventTarget.prototype, 'addEventListener'],
  ];
  for (const [owner, name] of spied) {
    const own = owner[name];
    owner[name] = function (...given) { note('CALLED ' + name); return own.apply(this, given); };
  }
  const names = () => Object.getOwnPropertyNames(window).join();
  const before = names();
  const { get, set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  Object.defineProperty(HTMLInputElement.prototype, 'value', {
    get() { note('READ value'); return get.call(this); },
    set(value) { note('SET value'); set.call(this, value); },
  });
  addEventListener('submit', (event) => {
    if (names() !== before) note('NEW NAME ' + names().replace(before, ''));
    void tell(JSON.stringify(seen));
  });
  seen.length = 0;
</script>`;

const here = oneWorld({
  '/watched': () => html('Sign in', form('/in', USER + PASSWORD) + LISTENS),
  '/in': () => html('Welcome', ''),
});

test('a site hears text that comes in whole, once in each field, and then Enter', LIMIT, async () => {
  const name = here.site.name();
  const page = await here.agent.open(here.site.url('uni.localhost', '/watched', name));
  const done = await here.login(page);
  const [told = '[]'] = here.site.told(name);
  // Written by the page above.
  const seen = JSON.parse(told) as readonly string[];
  // The focus goes and comes back when the browser cuts the connection. `change` comes when a field loses it.
  const isOfFocus = (what: string): boolean => /^(focus(in|out)|selectionchange|change) (user|password)$/.test(what);
  assert.deepEqual(
    seen.filter((what) => !isOfFocus(what)),
    [
      'input user insertText data',
      'input password insertText data',
      'keydown password Enter',
      'keypress password Enter',
      'beforeinput password insertLineBreak',
      'click BUTTON',
      'submit FORM',
    ],
    done.text,
  );
  await page.close();
});
