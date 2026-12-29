import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import { changes } from '../../../src/look/changes.ts';
import { withShown } from '../../../src/look/known.ts';
import { view } from '../../../src/look/view.ts';
import type { View } from '../../../src/look/view.ts';
import { made, real, written } from './snapshots.ts';

const see = (...lines: readonly string[]) => view(lines.join('\n'), { clean: (text) => text, hidden: [], values: [] });
const text = (words: string) => `- paragraph: ${JSON.stringify(words)}`;
const rows = (count: number, start = 0) => Array.from({ length: count }, (_, i) => text(`row ${start + i}`));

test('nothing changed', () => {
  assert.equal(changes(see(), see()), null);
  assert.equal(changes(see(...rows(5)), see(...rows(5))), null);
});

test('a new reference alone is no change', () => {
  for (const { page, snapshot } of real) {
    // Its text has references that are none.
    if (page === 'odd') continue;
    const renumbered = snapshot.replace(
      /\[ref=(f?\d*)e(\d+)\]/g,
      (_, frame: string, n: string) => `[ref=${frame}e${Number(n) + 700}]`,
    );
    assert.equal(changes(see(snapshot), see(renumbered)), null, page);
  }
});

test('text of a page that looks like a reference is no reference', () => {
  assert.equal(changes(see(text('seat "A" e12')), see(text('seat "A" e13'))), '+ seat "A" e13\n- seat "A" e12');
});

test('a line that only moved is neither new nor gone, and is told where it is now', () => {
  const [first = '', second = '', third = '', ...others] = rows(6);
  const all = [first, second, third, ...others];
  assert.equal(changes(see(...all), see(second, third, ...others, first)), '~ row 0 (now below: row 5)');
  assert.equal(changes(see(...all), see(third, first, second, ...others)), '~ row 2 (now first)');
  assert.equal(
    changes(see(...all), see(first, ...others, second, third)),
    '~ row 1 … row 2 (2 lines, now below: row 5)',
  );
  assert.equal(changes(see(first), see(first, first)), '+ row 0');
});

test('what moved is told together with what else changed, and only if it is sure', () => {
  const button = '- button "Edit" [ref=e1]';
  const [a = '', b = '', c = '', d = ''] = rows(4);
  assert.equal(changes(see(a, b, c), see(c, a, b, d)), '+ row 3\n~ row 2 (now first)');
  // One row went and another came: nothing moved, though the same button stands elsewhere among the rows.
  assert.equal(changes(see(a, button, b, button), see(b, button, c, button)), '+ row 2\n- row 0');
  assert.equal(changes(see(a, button, b), see(button, a, b)), '~ button "Edit" e1 (now first)');
});

test('a line that is there more than once moved too, whatever else changed', () => {
  const [before, after, a, b, c] = [text('Before'), text('Order updated'), text('i1'), text('i2'), text('i3')];
  const point = (words: string) => `- listitem: ${words}`;
  const [desk, chair] = [point('Desk'), point('Chair')];
  assert.equal(
    changes(see(before, desk, chair, chair), see(after, chair, desk, chair)),
    '+ Order updated\n- Before\n~ - Chair (now below: Order updated)',
  );
  assert.equal(
    changes(see(before, chair, desk, chair), see(after, desk, chair, chair)),
    '+ Order updated\n- Before\n~ - Chair (now below: - Chair)',
  );
  // Two rows changed places in their state, also when their prices are others now.
  const [sold, open, new1, new2] = [text('Sold'), text('Open'), text('$6'), text('$7')];
  const was = [a, sold, text('$1'), b, open, text('$2'), c, sold, c, open];
  assert.equal(
    changes(see(...was), see(a, open, new1, b, sold, new2, c, sold, c, open)),
    '+ $6\n+ $7\n- $1\n- $2\n~ Open (now below: i1)\n~ Sold (now below: i2)',
  );
});

test('rows that went and rows that came did not move, whatever stands in them', async () => {
  const kinds = [
    (id: number) => [`row ${id}`, 'Edit', 'Delete'],
    (id: number) => ['Edit', `row ${id}`, 'Delete'],
    (id: number) => ['Edit', 'Delete', `row ${id}`],
  ];
  const ids = fc.uniqueArray(fc.nat(30), { maxLength: 10 });
  await fc.assert(
    fc.property(fc.constantFrom(...kinds), ids, fc.subarray([...Array(31).keys()]), (row, all, gone) => {
      const page = (some: readonly number[]) => see(...some.flatMap(row).map(text));
      const isGone = new Set(gone);
      const some = all.filter((id) => !isGone.has(id));
      // Each new one is at a place of its own.
      const others = some.flatMap((id) => (id % 3 ? [id] : [id + 100, id]));
      assert.doesNotMatch(changes(page(all), page(others)) ?? '', /^~/m);
    }),
  );
});

test('what is said to have moved stands there now', async () => {
  const words = fc.array(fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f'), { maxLength: 12 });
  await fc.assert(
    fc.property(words, words, (was, is) => {
      const said = changes(see(...was.map(text)), see(...is.map(text))) ?? '';
      for (const [, line, last, to] of said.matchAll(
        /^~ (\w)(?: … (\w) \(\d+ lines, |\s\()now (first|below: \w)\)/gm,
      )) {
        const places = is
          .keys()
          .filter((i) => is[i] === line && (to === 'first' ? i === 0 : to === `below: ${is[i - 1]}`));
        assert.ok(places.toArray().length, `${line} … ${last} ${to}: ${was.join('')} ${is.join('')}`);
      }
      // The same letters in another order: that is always told.
      if (was.toSorted().join() === is.toSorted().join()) assert.equal(/^~/m.test(said), was.join() !== is.join());
    }),
    { numRuns: 500 },
  );
});

test('of many that moved, the first places and the number of the others', () => {
  const said = changes(see(...rows(100)), see(...rows(100).toReversed())) ?? '';
  const [, more] = /… (\d+) more changed lines\. look\(page\) shows everything\.$/.exec(said) ?? [];
  assert.equal(Number(more) + (said.match(/^~ /gm)?.length ?? 0), 99);
  assert.ok(said.length < 500, `${said.length}`);
});

test('the same lines, but one is part of something else now', () => {
  const points = (last: string) =>
    see('- list:', '  - listitem: one', '  - listitem:', '    - text: two', '    - list:', '      - listitem: x', last);
  assert.equal(
    changes(points('      - listitem: three'), points('  - listitem: three')),
    '~ - three (now less far in)',
  );
});

test('a field with a new value is one line', () => {
  const field = (value: string) => `- textbox "Name" [ref=e5]: ${value}`;
  assert.equal(changes(see(field('Ada')), see(field('Bob'))), '+ textbox "Name" e5 = "Bob"');
});

test('messages come first, then what a dialog says, then the rest, then what is gone', () => {
  const after = see(
    text('new row'),
    '- dialog "Sure?" [ref=e8]:',
    '  - paragraph: It cannot be undone',
    '  - button "Yes" [ref=e9]',
    '- textbox "Code" [invalid] [ref=e4]: x',
    '- alert: Card refused',
  );
  assert.deepEqual(changes(see(text('old row')), after)?.split('\n'), [
    '+ textbox "Code" e4 invalid = "x"',
    '+ alert: Card refused',
    '+ <dialog "Sure?">',
    '+ It cannot be undone',
    '+ button "Yes" e9',
    '+ </dialog>',
    '+ new row',
    '- old row',
  ]);
});

test('a busy page puts edited controls before new content, and content before images', () => {
  const before = see('- textbox "Name" [ref=e5]: Ada', '- button "Save" [disabled] [ref=e6]');
  const after = see('- img "Logo"', ...rows(1000), '- textbox "Name" [ref=e5]: Bob', '- button "Save" [ref=e6]');
  const said = changes(before, after) ?? '';
  assert.ok(said.startsWith('+ textbox "Name" e5 = "Bob" button "Save" e6\n+ row 0\n'));
  assert.ok(said.length <= 750);
  const [, more] = /… (\d+) more changed lines/.exec(said) ?? [];
  assert.equal(Number(more) + said.split('\n').length - 1, 1002);
});

test('a message is told, however much else changed', () => {
  const said = changes(see(...rows(3000)), see(...rows(3000, 5000), '- alert: Not saved')) ?? '';
  assert.ok(said.startsWith('+ alert: Not saved\n'));
  assert.ok(said.length <= 1500);
  const [, more] = /… (\d+) more changed lines\. look\(page\) shows everything\.$/.exec(said) ?? [];
  assert.equal(Number(more) + said.split('\n').length - 1, 6001);
});

test('messages can still use the full allowance', () => {
  const alerts = Array.from({ length: 4 }, (_, i) => `- alert: notice ${i} ${'a'.repeat(210)}`);
  const said = changes(see(), see(...rows(1000), ...alerts)) ?? '';
  assert.match(said, /notice 3/);
  assert.ok(said.length <= 1500);
});

test('one new line gives the same answer on 100 rows and on 10,000', () => {
  const answer = (count: number) => {
    const start = performance.now();
    const said = changes(
      see(...rows(count)),
      see(...rows(count / 2), text('the new one'), ...rows(count / 2, count / 2)),
    );
    assert.ok(performance.now() - start < 3000);
    return said;
  };
  assert.equal(answer(100), '+ the new one');
  assert.equal(answer(10_000), answer(100));
});

test('of 10,000 rows with the same button, all in another order, as little is said as of 10', () => {
  const page = (all: readonly string[], ...more: readonly string[]) =>
    see(...more, ...all.flatMap((row) => [row, '- button "Edit"', text('in stock')]));
  const all = rows(10_000);
  const start = performance.now();
  const said = changes(page(all), page(all.toReversed(), text('Sorted'))) ?? '';
  assert.ok(performance.now() - start < 5000);
  assert.match(said, /^\+ Sorted\n~ row 9999/);
  assert.ok(said.length < 700, said);
});

test('a long line is shown where it changed', () => {
  const long = (word: string) => text(`${'before '.repeat(300)}${word} ${'after '.repeat(300)}`);
  const said = changes(see(long('one')), see(long('two'))) ?? '';
  assert.match(said, /^\+ ….*before two after.*…\n- /);
  assert.ok(said.length < 800);
});

const snapshot = made.map((pages) => written(pages));
test('every difference is told or counted, in at most 1,500 characters', async () => {
  const pages = snapshot.chain((one) =>
    fc.tuple(
      fc.constant(one),
      fc.oneof(
        snapshot,
        fc.shuffledSubarray(one.split(/\n(?=- )/)).map((all) => all.join('\n')),
      ),
    ),
  );
  await fc.assert(
    fc.property(pages, ([one, other]) => {
      const [before, after] = [see(one), see(other)];
      assert.equal(changes(before, before), null);
      const said = changes(before, after);
      const words = (view: View) =>
        view.map(({ text, same }) => `${' '.repeat(text.length - text.trimStart().length)}${same}`).join('\n');
      assert.equal(said === null, words(before) === words(after));
      assert.ok((said ?? '').length <= 1500);
    }),
    { numRuns: 300 },
  );
});

test('after a part of a page was shown, the changes left to tell are those outside of it', async () => {
  const ids = fc.uniqueArray(fc.nat(9), { maxLength: 10 });
  const run = (was: readonly number[], is: readonly number[], part: ReadonlySet<number>) => {
    const [before, now] = [see(...was.map((id) => text(`row ${id}`))), see(...is.map((id) => text(`row ${id}`)))];
    const shown = new Set(now.filter((_, i) => part.has(is[i] ?? -1)));
    const told = (changes(withShown(before, now, shown), now) ?? '').split('\n');
    const rows = (sign: string) => told.filter((line) => line.startsWith(sign)).map((line) => Number(line.slice(-1)));
    assert.deepEqual(
      rows('+ ').toSorted((a, b) => a - b),
      is.filter((id) => !was.includes(id) && !part.has(id)).toSorted((a, b) => a - b),
    );
    assert.deepEqual(
      rows('- ').toSorted((a, b) => a - b),
      was.filter((id) => !is.includes(id)).toSorted((a, b) => a - b),
    );
    if (is.every((id) => part.has(id))) assert.deepEqual(rows('~ '), []);
  };
  await fc.assert(fc.property(ids, ids, ids, (was, is, part) => run(was, is, new Set(part))));
  await fc.assert(fc.property(ids, ids, (was, is) => run(was, is, new Set(is))));
});

test('a field that was shown with its new value is not told again, and one beside it is', () => {
  const fields = (a: string, b: string) =>
    see(`- textbox "A" [ref=e1]: ${a}`, text('or'), `- textbox "B" [ref=e2]: ${b}`);
  const [before, now] = [fields('1', '1'), fields('2', '2')];
  assert.equal(changes(withShown(before, now, new Set(now.slice(0, 1))), now), '+ textbox "B" e2 = "2"');
});
