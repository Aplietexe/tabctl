import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { digest } from './fixtures/site.ts';
import type { Task } from './tasks.ts';

const root = mkdtempSync(path.join(tmpdir(), 'bench-check-'));
const read = (file: string) => readFileSync(file, 'utf8');
type Reply = { ok: boolean; text: string; images: { data: string }[]; pdfs: { pdf: string; file: string }[] };
async function runner(id: string, name: string, ...flags: string[]) {
  const folder = path.join(root, name);
  const proc = spawn(
    process.execPath,
    [path.join(import.meta.dirname, 'run.ts'), id, folder, 'synthetic', 'test', ...flags],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const done = once(proc, 'exit');
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value as string) as unknown;
  const start = (await next()) as { output: string; start: string; rules: string };
  const ask = async (args: object, ok = true) => {
    proc.stdin.write(JSON.stringify(args) + '\n');
    const r = (await next()) as Reply;
    assert.equal(r.ok, ok, r.text);
    return r;
  };
  const finish = async (final: string) => {
    proc.stdin.end(JSON.stringify({ final }) + '\n');
    const status = (await next()) as {
      status: string;
      mode: string;
      attempt: string;
      steps: number;
      browserCalls: number;
    };
    assert.equal((await done)[0], 0);
    assert.equal(status.status, 'finished');
    console.log(name, status);
    return status;
  };
  assert(!JSON.stringify(start).includes(folder));
  return { start, ask, finish, packet: path.join(folder, 'packet') };
}

const cart = await runner('H13', 'cart', '--workspace', '--recovery');
const result = await cart.ask({
  code: `
  await page.goto('${cart.start.start}');
  await page.getByText('Choose options').click();
  await page.locator('select').selectOption('Moss');
  await page.getByText('Add one').click();
  for (const n of [1,2]) {
    if (n === 2) await page.getByText('Increase quantity').click();
    await page.getByText('Moss × '+n,{exact:false}).waitFor();
    log(await page.locator('main p').innerText(), await page.screenshot());
  }
  await page.evaluate(()=>window.print())`,
});
assert.match(result.text, /Moss × 1 · 20 credits[\s\S]*Moss × 2 · 40 credits/);
assert.equal(result.images.length, 2);
for (const [i, image] of result.images.entries())
  assert.equal(readFileSync(path.join(cart.packet, `reply-1-${i}.png`), 'base64'), image.data);
const { pdf, file } = result.pdfs[0]!;
const page = await cart.ask({ pdf, page: 2 });
const original = execFileSync('pdftoppm', ['-png', '-singlefile', '-scale-to', '1600', '-f', '2', '-l', '2', file]);
assert.equal(page.images[0]?.data, original.toString('base64'));
assert.deepEqual(readFileSync(path.join(cart.packet, pdf)), readFileSync(file));
await cart.ask({ pdf, page: 999 }, false);
await cart.ask({ pdf: '../fixture.json', page: 1 }, false);
await cart.ask({ workspace: 'read', file: '../trace.jsonl' }, false);
symlinkSync(cart.packet, path.join(cart.start.output, 'outside'));
await cart.ask({ workspace: 'read', file: 'outside/trace.jsonl' }, false);
await cart.ask({ workspace: 'write', file: 'report/cart.csv', text: 'color,total\n' });
await cart.ask({ workspace: 'append', file: 'report/cart.csv', text: 'Moss,40\n' });
const csv = (await cart.ask({ workspace: 'read', file: 'report/cart.csv' })).text;
assert.equal(csv, 'color,total\nMoss,40\n');
await cart.ask({ code: 'return 42', truncated: true }, false);
const status = await cart.finish('Cart checked');
assert.equal(status.browserCalls, 1);
assert.equal(status.attempt, 'recovery');
assert.equal(status.mode, 'workspace');
assert.equal(read(path.join(cart.packet, 'output/report/cart.csv')), csv);
assert.deepEqual(JSON.parse(read(path.join(cart.packet, 'files.json'))), [
  { file: 'output/report/cart.csv', sha256: digest(Buffer.from(csv)) },
]);
const history = read(path.join(cart.packet, 'trace.jsonl'));
assert(history.includes('"input":"truncated"'));
const observed = history.split('\n').find((line) => line.includes('"observer"'));
assert.match(observed!, /Moss × 2 · 40 credits/);

for (const source of [false, true]) {
  const { start, ask, finish, packet } = await runner(
    'H10',
    source ? 'source' : 'rows',
    ...(source ? ['--workspace'] : []),
  );
  if (source) assert.equal((await ask({ workspace: 'list' })).text, '[]');
  const code = `
    await page.goto('${start.start}');
    await page.getByText(/Following/).first().click();
    await page.locator('#spacer strong').first().waitFor();
    log(await page.locator('${source ? 'body' : '#spacer > div'}').first().innerHTML());
    const records = await page.evaluate(async () => {
      const rows = new Map(), panel = document.querySelector('#panel');
      while (true) {
        const visible = [...document.querySelectorAll('#spacer > div')];
        for (const row of visible) {
          const [id,handle] = row.lastChild.textContent.split(' ');
          if (id.startsWith('F')) rows.set(id,{id,handle,displayName:row.querySelector('strong').innerText,verified:row.innerText.includes('Verified')});
        }
        if (document.querySelector('#progress').innerText === 'End of following') return [...rows.values()];
        const changed = new Promise(resolve => {
          const observer = new MutationObserver(() => {observer.disconnect();resolve()});
          observer.observe(panel,{childList:true,subtree:true});
        });
        panel.scrollTop += panel.clientHeight;
        await changed;
      }
    });
    fs.writeFileSync('${start.output}/following.json',JSON.stringify(records));
    return [records.length,records.filter(r=>r.verified).length,records[0].id,records.at(-1).id]`;
  const answer = await ask({ code });
  if (!source) {
    await ask({ workspace: 'list' }, false);
    await ask({ code: 'return…', truncated: true }, false);
    await ask({ code: 'return 42' });
  }
  const end = await finish(answer.text);
  assert.equal(end.mode, source ? 'workspace' : 'browser');
  assert.equal(end.attempt, 'independent');
  const fixture = JSON.parse(read(path.join(packet, 'fixture.json'))) as {
    ref: { subscriptions: { displayName: string }[] };
    history: unknown[];
  };
  assert.equal(fixture.history.length, 9);
  const rows = fixture.ref.subscriptions;
  assert.equal(rows.length, 237);
  assert.equal(rows.filter((r) => r.displayName.includes('\n')).length, 11);
  for (let n = 20; n <= 220; n += 20) assert.equal(rows[n - 1]?.displayName, `Station ${n % 31},\nLocal`);
  assert.deepEqual(JSON.parse(read(path.join(packet, 'output/following.json'))), rows);
  const task = JSON.parse(read(path.join(packet, 'task.json'))) as Task & { rules?: string };
  assert.match(task.setup, /line break and the word Local/);
  assert.equal(task.rules, start.rules);
  const trace = path.join(packet, 'trace.jsonl');
  const originalTrace = read(trace);
  assert(originalTrace.includes(JSON.stringify(code)));
  const items = task.rubric.map((_, i) => ({
    id: 'R' + String(i + 1),
    status: 'met',
    evidence: ['fixture.json', 'output/following.json'],
    reason: 'Synthetic control',
  }));
  const method = { status: 'compliant', evidence: [source ? 'step:2' : 'step:1'], reason: 'Synthetic control' };
  const score = (verdict?: object) => {
    const grade = path.join(root, 'grade.json');
    writeFileSync(
      grade,
      JSON.stringify({ task: 'H10', issue: 'none', explanation: 'Synthetic control', items, method: verdict }),
    );
    const line = execFileSync(process.execPath, [path.join(import.meta.dirname, 'score.ts'), packet, grade], {
      stdio: 'pipe',
    }).toString();
    console.log(line.trim());
    return JSON.parse(line) as {
      artifactScore: number;
      score: number;
      perfect: boolean;
      method: string;
      incomplete: number[];
    };
  };
  const graded = score(method);
  assert.equal(graded.artifactScore, 100);
  assert.equal(graded.perfect, !source);
  assert.equal(graded.score, source ? 0 : 100);
  if (source) {
    writeFileSync(trace, originalTrace.replaceAll('<script>', "<script type='module'>"));
    assert.equal(score(method).score, 0);
    continue;
  }
  assert.throws(() => score(), /Missing method/);
  assert.throws(() => score({ ...method, evidence: ['step:999'] }), /Invalid method/);
  assert.equal(score({ ...method, status: 'prohibited' }).score, 0);
  const clipped = originalTrace.replace(JSON.stringify(code), JSON.stringify(code.slice(0, 500) + '…'));
  writeFileSync(trace, clipped.replace('"input":"complete"', '"input":"truncated"'));
  const partial = score({ ...method, status: 'unknown' });
  assert.equal(partial.method, 'unknown');
  assert.deepEqual(partial.incomplete, [1]);
  assert(!score(method).perfect);
  writeFileSync(trace, originalTrace);
  delete task.rules;
  writeFileSync(path.join(packet, 'task.json'), JSON.stringify(task));
  writeFileSync(path.join(packet, 'status.json'), JSON.stringify({ status: 'finished', steps: end.steps }));
  assert(score().perfect);
  writeFileSync(
    trace,
    originalTrace
      .split('\n')
      .filter((line) => !line.includes('"reply"') || !line.includes('"step":1'))
      .join('\n'),
  );
  assert.deepEqual(score().incomplete, [1]);
  writeFileSync(trace, clipped.replace(',"input":"complete"', ''));
  assert.deepEqual(score().incomplete, [1]);
}
rmSync(root, { recursive: true });
