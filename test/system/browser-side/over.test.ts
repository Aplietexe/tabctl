// The mouse and frames of other sites. What a real one tells the page and the frame is what an agent's tells them, and all
// of it arrives where it is aimed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'playwright-core';
import { type Session, until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { cornerOfFront } from './observed.ts';
import { LIMIT, oneWorld } from './start.ts';

const here = oneWorld('observe.html?page=hand');

interface Heard {
  readonly what: string;
  readonly x: number;
  readonly y: number;
}

/** Writes down what is heard of the mouse, from now on. */
const HEARS = `if (!('heard' in globalThis)) for (const type of ['over', 'enter', 'out', 'leave', 'move', 'down', 'up'].flatMap((one) =>
  ['pointer' + one, 'mouse' + one]).concat('click', 'dragstart', 'drop')) addEventListener(type, (event) => {
    const name = (node) => node ? node.id || node.nodeName : String(node);
    const between = 'relatedTarget' in event && /over|out|enter|leave/.test(type) ? ' ' + name(event.relatedTarget) : '';
    heard.push({ what: type + ' ' + name(event.target) + between, x: event.clientX, y: event.clientY }) }, true); heard = []`;
/**
 * Without moves to where the mouse already is. Windows repeats its place now and then, also for a person: between
 * the press and the release of 3 clicks in 180.
 */
const withoutRepeats = (heard: readonly Heard[], last: Map<string, string>): Heard[] =>
  heard.filter(({ what, x, y }) => {
    const [, kind = '', type] = /^(pointer|mouse)(move|down)/.exec(what) ?? [];
    const isRepeat = type === 'move' && last.get(kind) === `${x} ${y}`;
    if (type) last.set(kind, `${x} ${y}`);
    return !isRepeat;
  });
const heardIn = async (session: Session): Promise<Heard[]> => (await session.run('heard.splice(0)')) as Heard[];

/** The page and its frame. Neither knows of this. */
async function sides(name: string): Promise<{ readonly page: Session; readonly frame: Session; close(): void }> {
  const { outside } = here.agent.test;
  const page = await outside.session(({ type, url }) => type === 'page' && url.includes(`page=${name}`));
  const frame = await until('its frame is there', () =>
    outside.session(({ url }) => url.includes(`page=${name}-frame`)).catch(() => undefined),
  );
  // Browsers throw away what comes before a page has drawn.
  const drawn = 'new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(() => next(true))))';
  for (const side of [page, frame]) {
    await side.run(HEARS);
    await side.run(drawn);
  }
  return {
    page,
    frame,
    close: () => {
      page.close();
      frame.close();
    },
  };
}

/**
 * The frame has all of it. That the mouse leaves it both hear by hand before the button is up, and from an agent after
 * that: no command can say it while the button is down. Windows also says once more where the mouse is when the button
 * comes up, and then it is the page that hears it.
 */
const DRAG = 'a press there that is let go beside it';
/** Between the press and what the hand does next. The Windows for tests is slow. */
const HELD_MS = 300;
const withoutLeaving = (heard: readonly string[]): string[] =>
  heard.map((step) => {
    if (!step.startsWith(DRAG)) return step;
    const rest = step.replaceAll(/(pointer|mouse)(out|over) \w+ \w+(, )?/g, '').replace(/, $/, '');
    return step.startsWith(`${DRAG}, the page`) ? rest.replaceAll(/(pointer|mouse)move \w+(, )?/g, '') : rest;
  });

test('it comes over a frame and leaves it: page and frame hear the same as by hand', LIMIT, async () => {
  interface Hand {
    move(x: number, y: number): Promise<unknown>;
    click(): Promise<unknown>;
    /** With the button down. */
    drag(x: number, y: number): Promise<unknown>;
  }
  const goesThrough = async (name: string, hand: Hand): Promise<string[]> => {
    const both = await sides(name);
    const steps: readonly (readonly [string, () => Promise<unknown>])[] = [
      ['beside the frame', () => hand.move(390, 65)],
      ['into it', () => hand.move(500, 75)],
      ['on in it', () => hand.move(700, 80)],
      ['a click there', () => hand.click()],
      ['out of it', () => hand.move(390, 90)],
      ['on a field of the page', () => hand.move(100, 55)],
      ['from there into it', () => hand.move(500, 75)],
      ['and back', () => hand.move(100, 55)],
      ['into it once more', () => hand.move(500, 220)],
      [DRAG, () => hand.drag(320, 220)],
      ['on beside it', () => hand.move(300, 200)],
    ];
    // Each step is heard by one of them at least. The mouse of a person comes later than its command, on a busy computer much.
    const isQuiet = async (step: string): Promise<void> => {
      const since = Date.now();
      const counts = (): Promise<unknown[]> =>
        Promise.all([both.page, both.frame].map((side) => side.run('heard.length')));
      for (let before = '0,0', now = ''; now === '0,0' || now !== before;) {
        before = now;
        await sleep(150);
        now = String(await counts());
        assert.ok(Date.now() - since < 10_000, `${name}, ${step}: heard ${now}`);
      }
    };
    await hand.move(390, 62);
    await isQuiet('before');
    for (const side of [both.page, both.frame]) await heardIn(side);
    const all: string[] = [];
    const places = { 'the page': new Map<string, string>(), 'the frame': new Map<string, string>() };
    for (const [step, does] of steps) {
      await does();
      await isQuiet(step);
      for (const [side, session] of [
        ['the page', both.page],
        ['the frame', both.frame],
      ] as const)
        all.push(
          `${step}, ${side}: ${withoutRepeats(await heardIn(session), places[side])
            .map(({ what }) => what)
            .join(', ')}`,
        );
    }
    both.close();
    return all;
  };

  const { x, y } = await cornerOfFront(here, 'hand');
  const { hands } = here.agent.test.display;
  const byHand = await goesThrough('hand', {
    move: (dx, dy) => hands.move(x + dx, y + dy),
    click: () => hands.click(),
    // A frame takes the mouse only when it has heard the press. Faster than anybody could, the page has the move, or all.
    drag: (dx, dy) =>
      hands.hold(async () => {
        await sleep(HELD_MS);
        await hands.move(x + dx, y + dy);
      }),
  });
  assert.match(byHand.join('\n'), /mouseover frame[^]*mouseout/);
  const page = await here.agent.open(here.site.url('observe.html?page=agent'));
  const byAgent = await goesThrough('agent', {
    move: (dx, dy) => page.mouse.move(dx, dy),
    click: async () => {
      await page.mouse.down();
      await page.mouse.up();
    },
    drag: async (dx, dy) => {
      await page.mouse.down();
      await page.mouse.move(dx, dy);
      await page.mouse.up();
    },
  });
  // On a Mac the page around hears the release by hand, in Vivaldi both do. Not known: whether a real mouse does that too,
  // or only one that a program moves.
  const isMac = process.platform === 'darwin';
  if (!isMac) assert.match(byHand.join('\n'), /let go beside it, the frame: .*mouseup.*click/);
  const compared = (all: string[]): string[] => withoutLeaving(all.slice(0, isMac ? -4 : -2));
  assert.deepEqual(compared(byAgent), compared(byHand));
  await page.close();
});

// As a notice that goes away above it.
test(
  'a frame that moves while the button is down hears the release where it is by then, as by hand',
  LIMIT,
  async () => {
    const { x, y } = await cornerOfFront(here, 'hand');
    const { hands } = here.agent.test.display;
    const goesThrough = async (
      name: string,
      hold: (work: () => Promise<void>) => Promise<unknown>,
    ): Promise<Heard[]> => {
      const both = await sides(name);
      await both.page.run(`onmessage = () => frame.style.top = '-80px'`);
      await both.frame.run(`onmousedown = () => parent.postMessage('moves', '*')`);
      await hold(async () => {
        await until('it has moved', () => both.page.run('frame.getBoundingClientRect().top === -80'));
        await sleep(HELD_MS);
      });
      const heard = await until('the button is up', async () => {
        const heard = (await both.frame.run('heard')) as Heard[];
        return heard.some(({ what }) => what.startsWith('click')) && heard;
      });
      await both.page.run(`frame.style.top = '20px'`);
      both.close();
      return heard.filter(({ what }) => /^(mousedown|mouseup|click) /.test(what));
    };
    await hands.move(x + 500, y + 195);
    const byHand = await goesThrough('hand', (work) =>
      hands.hold(async () => {
        await work();
        await hands.move(x + 510, y + 195);
        await sleep(HELD_MS);
      }),
    );
    const page = await here.agent.open(here.site.url('observe.html?page=agent-moves'));
    await page.mouse.move(500, 195);
    const byAgent = await goesThrough('agent-moves', async (work) => {
      await page.mouse.down();
      await work();
      await page.mouse.move(510, 195);
      await page.mouse.up();
    });
    assert.deepEqual(byAgent, byHand);
    assert.deepEqual(
      byHand.map(({ y }) => y),
      [175, 275, 275],
    );
    await page.close();
  },
);

// Vivaldi gives up to a third of the events to the page around the frame then, and says nothing of it.
test('other tabs open and close meanwhile: each click in a frame arrives there', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`observe.html?page=${name}`));
  const both = await sides(name);
  let isOver = false;
  let opened = 0;
  const others = (async () => {
    for (; !isOver; opened++) await (await here.agent.open(here.site.url(`form.html?page=${here.name()}`))).close();
  })();
  let clicks = 0;
  for (; clicks < 40 || opened < 8; clicks++) await page.mouse.click(600 + (clicks % 100), 350);
  isOver = true;
  await others;
  const inFrame = (await heardIn(both.frame)).map(({ what }) => what);
  for (const type of ['pointermove', 'pointerdown', 'pointerup', 'click'])
    assert.equal(inFrame.filter((what) => what.startsWith(`${type} `)).length, clicks, type);
  assert.deepEqual(
    (await heardIn(both.page)).filter(({ what }) => /down|up|click/.test(what)),
    [],
  );
  both.close();
  await page.close();
});

/** Where the frame lies in its page, and the points that are aimed at, as parts of it. */
const PLACES = {
  'on fractions of a pixel': 'left: 300.37px; top: 40.61px; width: 401.4px; height: 233.7px',
  'with a border': 'left: 300.7px; top: 40px; border: 5.5px solid; padding: 3.25px 7.75px',
  'far down': 'left: 300px; top: 1500.3px',
  'over the whole window': 'left: 0; top: 0; width: 100vw; height: 100vh',
  'half as large': 'left: 300px; top: 40px; transform: scale(0.5)',
  'twice as large': 'left: 300px; top: 40px; transform: scale(2); transform-origin: 0 0; width: 200px; height: 150px',
  'upside down': 'left: 300px; top: 40px; transform: rotate(180deg)',
  turned: 'left: 300px; top: 100px; transform: rotate(20deg)',
  'seen from the side': 'left: 300px; top: 40px; transform: perspective(550px) rotateY(45deg)',
  'of another zoom': 'left: 300px; top: 40px; zoom: 1.3',
};

test('wherever a frame lies, the mouse is where the browser itself would have it', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`observe.html?page=${name}`));
  const both = await sides(name);
  const move = async (to: { x: number; y: number }): Promise<Heard[]> => {
    await page.mouse.move(to.x, to.y);
    return heardIn(both.frame);
  };
  const clicked = (heard: readonly Heard[]): Heard | undefined =>
    heard.find(({ what }) => what.startsWith('mousemove'));
  for (const [place, style] of Object.entries(PLACES)) {
    const box = (await both.page.run(`(async () => {
      frame.style.cssText = 'position: absolute; width: 500px; height: 400px; border: 0; ' + ${JSON.stringify(style)};
      frame.scrollIntoView({ block: 'center' });
      await new Promise((next) => setTimeout(next, 300));
      const { left, top, width, height } = frame.getBoundingClientRect();
      return [left, top, width, height];
    })()`)) as [number, number, number, number];
    const compares = async (part: number): Promise<string | undefined> => {
      const at = { x: Math.round(box[0] + box[2] * part), y: Math.round(box[1] + box[3] * part) };
      await move({ x: 5, y: 5 });
      let sent = 0;
      const itself = clicked(
        await until('the browser has moved it', async () => {
          // One can get lost while what draws stands still. A mouse goes on telling where it is.
          if (Date.now() - sent > 1_000) {
            sent = Date.now();
            await both.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'none', ...at });
          }
          const heard = await heardIn(both.frame);
          return heard.length > 0 && heard;
        }),
      );
      await move({ x: 5, y: 5 });
      await heardIn(both.page);
      const agents = clicked(await move(at));
      const comes = async (): Promise<boolean> =>
        (await heardIn(both.page)).some(({ what }) => what.startsWith('mouseover frame'));
      // Its process hears of it at another time than that of the frame.
      if (place === 'over the whole window') assert.equal(await comes(), false, place);
      // The page is not told when it takes long to say where the frame is.
      else if (!IS_SLOW) await until(`${place}: the page hears that it comes`, comes);
      assert.ok(itself && agents, `${place}: ${JSON.stringify({ at, itself, agents })}`);
      const isTurned = /scale|rotate|zoom/.test(style);
      const isSame = (['x', 'y'] as const).every((axis) => Math.abs(agents[axis] - itself[axis]) <= (isTurned ? 2 : 0));
      return isSame ? undefined : `${place}: ${JSON.stringify({ at, itself, agents })}`;
    };
    for (const part of [0.3, 0.55]) {
      let wrong = await compares(part);
      // The browser itself goes by where the frame was drawn last, and what draws can stand still for a second.
      if (wrong && IS_SLOW) {
        await sleep(1_500);
        wrong = await compares(part);
      }
      assert.equal(wrong, undefined);
    }
  }
  both.close();
  await page.close();
});

const button = (page: Page, id: string): Promise<void> =>
  page.evaluate((id) => {
    const made = Object.assign(document.createElement('button'), { id, textContent: id });
    made.style.cssText = 'position: absolute; left: 520px; top: 100px; width: 90px; height: 40px; z-index: 5';
    made.onclick = () => made.append('!');
    document.body.append(made);
  }, id);

test('what lies over a frame gets the click, and so does a frame in the frame', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`observe.html?page=${name}`));
  const both = await sides(name);
  await page.mouse.click(560, 120);
  assert.ok((await heardIn(both.frame)).some(({ what }) => what.startsWith('click ')));
  await button(page, 'lies over it');
  await page.getByText('lies over it').click({ position: { x: 40, y: 20 } });
  assert.equal(await page.getByText('lies over it').innerText(), 'lies over it!');
  // It can come while the mouse is there already, such as a question whether to go on.
  await both.page.run(`document.getElementById('lies over it').style.display = 'none'`);
  await page.mouse.move(560, 121);
  await both.page.run(`document.getElementById('lies over it').style.display = 'block'`);
  await page.getByText('lies over it').click({ position: { x: 40, y: 21 } });
  assert.equal(await page.getByText('lies over it').innerText(), 'lies over it!!');
  await both.page.run(`frame.style.border = '30px solid'`);
  await page.mouse.click(415, 300);
  assert.deepEqual(
    (await heardIn(both.page)).filter(({ what }) => what.startsWith('click ')).map(({ what }) => what),
    ['click lies over it', 'click lies over it', 'click frame'],
  );
  await both.page.run(`frame.style.border = ''`);
  assert.deepEqual(
    (await heardIn(both.frame)).filter(({ what }) => /down|click/.test(what)),
    [],
  );

  const outer = await page
    .locator('#frame')
    .elementHandle()
    .then((element) => element?.contentFrame());
  assert.ok(outer);
  // from the site of the page again
  await outer.evaluate(
    (src) => {
      const inner = Object.assign(document.createElement('iframe'), { id: 'inner', src });
      inner.style.cssText = 'position: absolute; left: 250px; top: 150px; width: 220px; height: 200px';
      document.body.append(inner);
    },
    here.site.url(`observe.html?inner&page=${name}-inmost`),
  );
  const inmost = await until('the inmost is there', () =>
    here.agent.test.outside.session(({ url }) => url.includes(`page=${name}-inmost`)).catch(() => undefined),
  );
  await inmost.run(HEARS);
  await page.frameLocator('#frame').frameLocator('#inner').locator('#button').click();
  const heard = await heardIn(inmost);
  assert.deepEqual(
    heard.map(({ what }) => what).filter((what) => /^(pointerdown|pointerup|click) /.test(what)),
    ['pointerdown button', 'pointerup button', 'click button'],
  );
  await until('the outer frame hears the mouse enter the inner one', async () =>
    (await heardIn(both.frame)).some(({ what }) => what === 'mousemove inner'),
  );
  inmost.close();
  both.close();
  await page.close();
});

test('what lies beside a frame or over its edge hears nothing when the mouse comes into it', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`observe.html?page=${name}`));
  const both = await sides(name);
  await both.page.run(`(() => {
    const { left, top, height } = frame.getBoundingClientRect();
    const beside = Object.assign(document.createElement('iframe'), { src: frame.src + '-beside' });
    beside.style.cssText = 'position: absolute; border: 0; width: 100px; left: ' + (left - 100) + 'px; top: ' + top +
      'px; height: ' + height + 'px';
    frame.style.border = '0';
    // Beneath it, so that the page takes what touches both for the frame.
    frame.before(beside);
  })()`);
  const beside = await until('it is there', () =>
    here.agent.test.outside.session(({ url }) => url.endsWith('-beside')).catch(() => undefined),
  );
  await beside.run(HEARS);
  // It takes no input before it has drawn.
  await until('it hears the mouse', async () => {
    for (const x of [340, 345]) await page.mouse.move(x, 220);
    return (await heardIn(beside)).length > 0;
  });
  await page.mouse.move(100, 55);
  await heardIn(beside);
  await heardIn(both.page);
  await page.mouse.move(600, 220);
  assert.ok((await heardIn(both.frame)).some(({ what }) => what.startsWith('mousemove ')));
  assert.ok((await heardIn(both.page)).some(({ what }) => what.startsWith('mouseover frame')));
  assert.deepEqual(await heardIn(beside), []);
  await page.mouse.move(100, 55);
  // The browser itself does not say of a frame of the same site that another document hears what comes there.
  await both.page.run(`new Promise((next) => {
    const beside = frame.previousElementSibling;
    beside.removeAttribute('src');
    Object.assign(beside, { id: 'own', srcdoc: '<!doctype html>', onload: () => next(true) });
  })`);
  await both.page.run(`own.contentWindow.eval(${JSON.stringify(HEARS)})`);
  const heardInOwn = (): Promise<unknown> => both.page.run('own.contentWindow.heard.splice(0)');
  await page.mouse.move(340, 220);
  assert.notDeepEqual(await heardInOwn(), []);
  await page.mouse.move(100, 55);
  await heardInOwn();
  await page.mouse.move(600, 220);
  assert.deepEqual(await heardInOwn(), []);
  await page.mouse.move(100, 55);
  await both.page.run(`(() => {
    const { left, top } = frame.getBoundingClientRect();
    const cover = Object.assign(document.createElement('div'), { id: 'cover' });
    cover.style.cssText = 'position: absolute; width: 60px; height: 700px; top: 0; left: ' + (left - 30) + 'px';
    document.body.append(cover);
    heard = [];
  })()`);
  await page.mouse.move(600, 220);
  const over = (await heardIn(both.page)).flatMap(({ what }) => (what.startsWith('mouseover') ? what : []));
  assert.deepEqual(over, ['mouseover frame text']);
  beside.close();
  both.close();
  await page.close();
});

/** Two frames side by side, which their page does not see. */
const HIDDEN = {
  'a part that is closed to scripts': `const root = around.attachShadow({ mode: 'closed' })`,
  'a frame of the same site': `const inner = Object.assign(document.createElement('iframe'), { srcdoc: '<!doctype html>' });
    inner.style.cssText = 'width: 100%; height: 100%; border: 0';
    around.append(inner);
    await new Promise((next) => (inner.onload = next));
    const root = inner.contentDocument.body`,
};
for (const [where, makes] of Object.entries(HIDDEN))
  test(
    `two frames side by side in ${where}: the one beside hears nothing when the mouse comes into the other`,
    LIMIT,
    async () => {
      const name = here.name();
      const page = await here.agent.open(here.site.url(`observe.html?page=${name}`));
      await page.evaluate(`(async () => {
      const { src } = frame;
      frame.remove();
      const around = document.createElement('div');
      around.style.cssText = 'position: absolute; left: 300px; top: 40px; width: 500px; height: 300px';
      document.body.append(around);
      ${makes};
      for (const [end, left] of [['left', 0], ['right', 150]]) {
        const one = Object.assign(document.createElement('iframe'), { src: src + '-' + end });
        one.style.cssText = 'position: absolute; top: 0; width: 150px; height: 300px; border: 0; left: ' + left + 'px';
        root.append(one);
      }
    })()`);
      const [left, right] = (await Promise.all(
        ['left', 'right'].map((end) =>
          until(`the ${end} one`, () =>
            here.agent.test.outside.session(({ url }) => url.endsWith(`${name}-frame-${end}`)).catch(() => undefined),
          ),
        ),
      )) as [Session, Session];
      for (const [one, x] of [
        [left, 380],
        [right, 540],
      ] as const) {
        await until('it is there', () => one.run(`document.readyState === 'complete'`));
        await one.run(HEARS);
        // It takes no input before it has drawn.
        await until('it hears the mouse', async () => {
          for (const y of [150, 155]) await page.mouse.move(x, y);
          return (await heardIn(one)).length > 0;
        });
      }
      await page.mouse.move(10, 10);
      await heardIn(left);
      await page.mouse.move(550, 150);
      assert.ok((await heardIn(right)).some(({ what }) => what.startsWith('mousemove ')));
      assert.deepEqual(await heardIn(left), []);
      left.close();
      right.close();
      await page.close();
    },
  );

test('dragging works in a frame', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`observe.html?page=${name}`));
  const both = await sides(name);
  await both.frame.run(`document.getElementById('drop').ondragover = (event) => event.preventDefault()`);
  const inFrame = page.frameLocator('#frame');
  await inFrame.locator('#drag').dragTo(inFrame.locator('#drop'));
  await until('it was dropped', async () => (await heardIn(both.frame)).some(({ what }) => what === 'drop drop'));
  both.close();
  await page.close();
});
