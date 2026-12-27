import { check, js, set } from '../support/checks.ts';

const PDF = Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F 18 Tf 20 100 Td (Invoice 4711) Tj ET
endstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`);

const work = (url: string, how: string): string => `
  const log = []; let n = 0; const end = Date.now() + 36000;
  const limit = (what, p) => { const t = Date.now(); return Promise.race([p.then((v) => { const d = Date.now() - t; if (d > 3000) log.push(what + ' took ' + d); return v; }),
    sleep(9000).then(() => { throw Error('STUCK ' + what + ' at ' + n); })]); };
  let p;
  try {
    while (Date.now() < end) {
      n++; const url = ${js(url)} + '&n=' + n + '&how=${how}';
      if ('${how}' === 'open') p = await limit('open', open(url));
      else { p = page; await limit('goto', page.goto(url)); }
      await limit('look', look(p));
      if ('${how}' === 'open') await limit('close', p.close());
    }
  } catch (e) {
    log.push(e.message);
    const after = async (what, make) => { const t = Date.now(); log.push(what + ': ' + await Promise.race([Promise.resolve().then(make).then((v) => JSON.stringify(v)?.slice(0, 300), (x) => 'error ' + x.message.slice(0, 300)), sleep(4000).then(() => 'no answer')]) + ' ' + (Date.now() - t)); };
    await after('url', () => p.url() + ' frames ' + p.frames().map((f) => f.url()).join(' '));
    await after('evaluate', () => p.evaluate(() => [document.readyState, document.contentType, document.hidden]));
    await after('aria', () => p.locator('body').ariaSnapshot());
    await after('fetch default', () => p.evaluate(async () => (await (await fetch(location.href)).blob()).size));
    await after('fetch force-cache', () => p.evaluate(async () => (await (await fetch(location.href, { cache: 'force-cache' })).blob()).size));
    await after('look again', () => look(p));
  }
  return 'RESULT n=' + n + ' ' + log.join(' | ');`;

export const pdfStress = set('pdf-stress', {
  options: { asked: true } as never,
  pages: {},
  routes: {
    '/paper.pdf': (_req: never, res: never) => {
      const r = res as import('node:http').ServerResponse;
      r.writeHead(200, { 'content-type': 'application/pdf', 'content-length': PDF.length });
      r.end(PDF);
    },
  } as never,
  checks: Array.from({ length: 16 }, (_, i) =>
    check(
      `round ${i}`,
      async (t) => {
        const r = await t.run(work(t.page('/paper.pdf'), i % 2 ? 'open' : 'goto'), { waitMs: 58_000 } as never);
        console.log('STRESS', i, r.text.replaceAll(/\n/g, ' ').slice(0, 2500));
        t.is(/RESULT/.test(r.text) && !/STUCK/.test(r.text), 'none was stuck', r.text.slice(0, 2500));
      },
      { within: 90_000 },
    ),
  ),
});
