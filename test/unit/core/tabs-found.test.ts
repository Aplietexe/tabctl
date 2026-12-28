import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as saving from '../../../src/core/tabs-saved.ts';
import * as core from '../../../src/core/tabs.ts';
import type { Order } from './play.ts';
import { played, type Start } from './tabs-play.ts';
import { MOVES } from './tabs-world.ts';

/** What happens, one after the other. Numbers say which tab, script or address, and 0 0 is left out. */
const FOUND: Readonly<Record<string, readonly [Start, string]>> = {
  'a window that a script had by its number asks, is let go of, and is announced only then': [
    [2, true, false],
    `a page opens a window 1 1; event; it wants a tab; it ends; work; it wants a tab 0 12; reply; it wants a tab;
     a page asks 7 0; the browser cuts a connection 7 0; event; it ends`,
  ],
  'a window that a script had by its number asks, is closed, and is announced only then': [
    [1, false, false],
    `a page opens a window 0 8; it wants a tab; work; a page asks 7 0; reply; the person closes a tab 7 0; its
     page goes somewhere; it ends; a script begins; it wants a tab 0 4`,
  ],
  'a tab that is made for a page of before is closed at once, and hours later the browser brings that page back': [
    [1, false, false],
    `the browser quits and starts again; a script begins; two hours pass; it wants a tab; work; the person closes
     a tab; event; event; reply; the program is replaced; it brings back a tab 0 1; event`,
  ],
  'a window is connected already when it is announced. It asks, and its connection is cut': [
    [1, true, false],
    `a page opens a window 15 5; it opens a tab; event; it wants a tab; a script begins; work; reply; work; a
     window is announced; it wants a tab 0 14; it ends; it wants a tab 0 12; a page asks 10 0; the browser cuts a
     connection 10 0`,
  ],
  'a window is being connected once more when it is announced': [
    [1, false, false],
    `a page opens a window 0 5; a page opens a window; the browser cuts a connection 10 0; a page opens a window;
     the person opens a tab; event; event; it wants a tab 0 12; work; event; a window is announced; work; reply;
     event; event; event; two hours pass`,
  ],
  'only an empty tab is left of those on disk when the program is replaced': [
    [1, false, false],
    `it opens a tab; work; event; it closes a tab; it ends; work; two hours pass; the program is replaced; the
     browser quits and starts again; a script begins; it wants a tab 0 7`,
  ],
  'the browser starts again twice while a page of before is being opened': [
    [2, true, false],
    `the browser restarts; it brings back a tab 1 1; a script begins; it wants a tab 0 14; event; the browser
     restarts; a script begins; it brings back a tab 0 1; event; it wants a tab 0 2`,
  ],
  'a window that was closed a minute before it is announced is closed by its script too': [
    [2, true, false],
    `a page opens a window; a window is announced; event; event; a page opens a window 9 0; the person closes a
     tab 15 0; event; event; a window is announced; event; a minute passes; event; it closes a tab 5 0`,
  ],
  'a script closes a late window and asks for it after a restart': [
    [1, false, false],
    `a page opens a window; event; the person closes a tab 3 0; a window is announced; a page opens a window;
     a page opens a window; event; a minute passes; event; it closes a tab 9 0; the browser quits and starts again;
     a script begins; it wants a tab 0 2`,
  ],
  'a person answers a question after the script cancelled its close': [
    [1, true, false],
    `the person types something; it wants a tab 0 2; everything arrives; it closes a tab 1 0; everything arrives;
     it ends; a page asks; the person answers; everything arrives; a script begins; it wants a tab 0 2`,
  ],
  'a question about leaving is answered before a separate close, but the answer arrives later': [
    [1, false, true],
    `a page asks 0 3; it listens for questions; a script begins; event; its listener answers; it closes a tab;
     work; its page goes somewhere; it wants a tab 7 0`,
  ],
  'a personal window goes elsewhere and closes before a script can get it': [
    [0, true, true],
    `a script begins; a page opens a window 0 2; it wants a tab 0 14; it wants a tab; work 5 0;
     the person goes somewhere 3 0; the person closes a tab 7 0; everything arrives; it opens a tab; work;
     it wants a tab 0 1`,
  ],
  'a window asks while it is let go of, and is announced much later': [
    [1, false, false],
    `it wants a tab 0 15; a page opens a window 0 1; the person closes a tab; a script begins; work; reply;
     event; it wants a tab 0 13; it wants a tab; a script begins; eleven seconds pass; event; event; a page asks;
     eleven seconds pass; event; a script begins; six seconds pass`,
  ],
  'the person was elsewhere for a moment when a script got their tab': [
    [1, true, false],
    `it closes a tab; it wants a tab 0 6; work; work; the person goes somewhere; a page opens a window; a script
     begins; reply; the person goes somewhere; work; reply; event; it opens a tab; a script begins; event; work;
     a script begins; it ends`,
  ],
  'the person goes somewhere in a window before it is announced': [
    [0, true, false],
    `a page opens a window 0 1; the person opens a tab; a page opens a window; it ends; the person opens a tab; a
     page opens a window 0 1; a script begins; the person closes a tab; it ends; event; a script begins; a script
     begins; a page opens a window; it wants a tab 1 4; the person goes somewhere 2 0; it wants a tab 0 9; it
     ends`,
  ],
  'a window that is opened again asks and is closed before its script has it': [
    [1, false, false],
    `a page opens a window 0 1; it opens a tab; a page opens a window; everything arrives; eleven seconds pass;
     the browser cuts a connection; work 7 0; a page asks 3 0; the person opens a tab; reply; work 9 0; work 9 0;
     eleven seconds pass; the person closes a tab 14 0; event`,
  ],
  'two tabs with its address come back while a page is being opened again': [
    [2, true, false],
    `a page opens a window; event; the browser restarts; a minute passes; a minute passes; a script begins; it
     wants a tab 0 13; it brings back a tab 14 1; everything arrives; the browser restarts; a script begins;
     it wants a tab; it brings back a tab 0 1; it brings back a tab 0 1`,
  ],
  'a window that a script had by its number is cut before it is announced': [
    [2, true, false],
    `a page asks 2 0; it opens a tab; a page opens a window 1 1; it ends; it wants a tab; work 1 0; it ends; a
     page asks 3 0; event; event; reply; a script begins; two hours pass; event; work; it ends; reply; work
     6 0; eleven seconds pass; a script begins; it wants a tab 0 2`,
  ],
  'a tab that a script asked for is closed a minute before it is announced': [
    [1, false, false],
    `a page opens a window 0 1; it wants a tab; event; it ends; work; the person closes a tab 3 0; a page asks; a
     window is announced; reply; event; a minute passes; event; event; a minute passes`,
  ],
  'a window asks after its script has waited in vain for it to close, and is announced once it is gone': [
    [2, false, false],
    `a page opens a window 9 1; it wants a tab; it opens a tab; a page opens a window; work; reply; work; it
     closes a tab 11 0; a page asks 5 0; work; it ends; eleven seconds pass`,
  ],
  'the same, and the page that opened it is gone too': [
    [2, false, false],
    `a page opens a window 0 1; it wants a tab 3 0; a page opens a window; event; its page goes somewhere; it
     wants a tab; work; the person closes a tab; reply; a page asks 1 0; it closes a tab 11 0; it ends 9 0;
     eleven seconds pass; work`,
  ],
  'the person closes a marked tab after an update, before the next script connects': [
    [0, true, false],
    `a script begins; a page opens a window 0 5; the person closes a tab; it wants a tab; everything arrives;
     it marks a tab secret; the program is replaced; a script begins; the person closes a tab; it wants a tab; event`,
  ],
  'a marked popup in the agents’ window was never announced before the update': [
    [1, false, false],
    `a page opens a window 0 1; event; it wants a tab; work; reply; it marks a tab secret 1 0;
     the program is replaced; a script begins; the person closes a tab 1 0; it wants a tab; event`,
  ],
  'a blank tab left by an update is still known when the browser quits': [
    [1, false, false],
    `it opens a tab; work; event; the program is replaced; the browser quits and starts again;
     a script begins; it wants a tab`,
  ],
  'an update between closing an unused blank and restoring the page with its own timeout': [
    [1, false, false],
    `it keeps a tab 0 1; the browser restarts; a script begins; it wants a tab; work; event;
     eleven seconds pass; two hours pass; eleven seconds pass; work; reply; the program is replaced;
     it brings back a tab 0 1`,
  ],
  'another page on a private site comes back after the browser quits twice': [
    [1, false, false],
    `a page opens a window; a page opens a window 4 0; it marks a tab secret; the browser quits and starts again;
     it brings back a tab 7 1; a page opens a window; the program is replaced; the person closes a tab;
     the browser quits and starts again; it brings back a tab 0 1; the browser quits and starts again;
     a script begins; it wants a tab`,
  ],
  'a private window goes elsewhere just before restart without telling the program': [
    [1, false, false],
    `a page opens a window 0 5; event; it marks a tab secret; it opens a tab; a window is announced; work;
     event; its page goes somewhere 3 0; the browser restarts; a script begins; it brings back a tab 10 1;
     event; it wants a tab 0 14`,
  ],
  'a script asks again while the first blank tab is closing': [
    [1, false, false],
    `the browser restarts; a script begins; it wants a tab; work; event; eleven seconds pass; reply;
     it wants a tab 0 2`,
  ],
  'a blank tab closing under its own name does not inherit a promise to keep another tab': [
    [1, false, false],
    `it keeps a tab 1 0; the browser restarts; a script begins; it wants a tab; work; it opens a tab;
     event; eleven seconds pass; it wants a tab`,
  ],
};

const orderOf = (text: string): Order =>
  text.split(/;\s+/).map((one) => {
    const [, name = '', a = 0, b = 0] = /^(\D+?)(?: (\d+) (\d+))?$/.exec(one.replace(/\s+/g, ' ')) ?? [];
    assert.ok(name in MOVES, `there is no "${name}"`);
    return [name, Number(a), Number(b)];
  });

for (const [name, [before, order]] of Object.entries(FOUND))
  void test(name, () => void played({ ...core, ...saving }, before, orderOf(order)));
