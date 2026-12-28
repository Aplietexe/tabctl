// An update of two machines over real SSH, with real browsers, that is stopped at every place where something can die: the
// updating command, the process that stands there, the connection, a browser, a program, the power of a machine. Afterwards
// the same command runs again. Nothing may be lost or done twice without being said, and everything ends in one version.
// On a machine of your own, about 10 minutes for all, or only the cases that have one of these texts in their names:
//   TABCTL_THROWAWAY=1 node test/system/updates.ts chrome [--at-once 3] [--part 1/2] ["far: its scripts wait" …]
import { parseArgs } from 'node:util';
import { otherRelease } from '../harness/releases.ts';
import { onlyOnThrowawayMachines } from './person.ts';
import { CASES, editsFor, nameOf } from './updates/cuts.ts';
import { played } from './updates/play.ts';
import { Stage } from './updates/stage.ts';

onlyOnThrowawayMachines();
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'at-once': { type: 'string', default: '3' }, part: { type: 'string', default: '1/1' } },
});
const [browser = 'chrome', ...texts] = positionals;
if (browser !== 'chrome') throw Error('Usage: node test/system/updates.ts chrome [cases] [options]');
const [part = 1, parts = 1] = values.part.split('/').map(Number);
const cases = CASES.filter((one) => !texts.length || texts.some((text) => nameOf(one).includes(text))).filter(
  (_, i) => i % parts === part - 1,
);

const stage = await Stage.make(Math.min(Number(values['at-once']), cases.length));
const edits = editsFor(stage.halt);
const old = otherRelease('1.0.0', stage.releases, { edits });
const next = otherRelease('1.1.0', stage.releases, { edits, otherExtension: true });

const start = Date.now();
const seconds = () => `${((Date.now() - start) / 1000).toFixed(0)} s`.padStart(6);
let failed = cases.length === 0 ? 1 : 0;
try {
  await stage.setUp(old);
  console.log(`${seconds()}  ${stage.pairs.length} pairs of machines are set up. ${cases.length} cases`);
  const left = cases.toReversed();
  await Promise.all(
    stage.pairs.map(async (pair) => {
      for (let one = left.pop(); one; one = left.pop()) {
        const began = Date.now();
        const { wrong, saw } = await played(pair, one, next, stage.site);
        if (wrong.length) failed += 1;
        console.log(
          `${wrong.length ? 'FAIL' : 'ok  '} ${seconds()}  ${nameOf(one)} (${Math.round((Date.now() - began) / 1000)} s)`,
        );
        for (const line of saw) console.log(`          ${line.replaceAll('\n', '\n          ')}`);
        for (const line of wrong) console.log(`      !!  ${line.slice(0, 1500).replaceAll('\n', '\n          ')}`);
      }
    }),
  );
} finally {
  await stage.close();
}
console.log(`chrome: ${cases.length - failed} of ${cases.length} hold (${seconds().trim()})`);
process.exit(failed ? 1 : 0);
