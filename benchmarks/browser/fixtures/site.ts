import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { reply, type Routes } from '../../../test/end-to-end/support/site/server.ts';

export const digest = (file: Buffer) => createHash('sha256').update(file).digest('hex');

// Distinct single-page handouts with a visible source identifier.
function pdf(label: string) {
  const stream = 'BT /F 16 Tf 60 700 Td (' + label + ') Tj ET\n';
  const parts = [
    '/Type /Catalog /Pages 2 0 R',
    '/Type /Pages /Count 1 /Kids [3 0 R]',
    '/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R',
    '/Type /Font /Subtype /Type1 /BaseFont /Helvetica',
    '/Length ' + String(stream.length) + ' >>\nstream\n' + stream + 'endstream',
  ];
  let text = '%PDF-1.4\n',
    xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (const [i, p] of parts.entries()) {
    xref += String(text.length).padStart(10, '0') + ' 00000 n \n';
    text += String(i + 1) + ' 0 obj\n<< ' + p + (i === 4 ? '' : ' >>') + '\nendobj\n';
  }
  return Buffer.from(
    text + xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + String(text.length) + '\n%%EOF\n',
  );
}
const numbers = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const handouts = [
  'Spring P4 rev2 S3',
  'Spring P4 rev4 Blue-13',
  'Autumn P1 rev2 Blue-14',
  'Spring P4 rev3 Gold-91',
  'Spring P6 rev2 Gold-92',
  ...numbers(6).map((n) => 'Spring P' + String(n) + ' rev1 S6'),
];
const subscriptions = numbers(237).map((n) => {
  const code = String(n).padStart(4, '0');
  return {
    id: 'F' + code,
    handle: '@station' + code,
    displayName: 'Station ' + String(n % 31) + (n % 20 ? '' : ',\nLocal'),
    verified: n % 7 === 0,
  };
});
const responses = numbers(12).map((n) => ({
  id: 'W' + String(n).padStart(2, '0'),
  clarity: 1 + (n % 5),
  pace: 1 + ((2 * n) % 5),
  follow: n % 2 ? 'No' : 'Yes',
  topic: n % 2 ? '' : 'Lab ' + String(n),
}));

const header = `<!DOCTYPE html><html lang=en><meta charset=utf-8><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:3% auto;padding:0 4%;max-width:830px;color:#162838;font:16px/1.5 system-ui}button,input,select,textarea{font:inherit;padding:6px;margin:4px}button{cursor:pointer}article,fieldset,section{border:1px solid #aac0ca;border-radius:8px;margin:10px 0;padding:12px}a{color:#0456b2}iframe{border:0;width:100%}img{max-width:100%}</style>
<script>
async function api(action,body) {
 const r=await fetch('/api?op='+encodeURIComponent(action),body===undefined?{}:{method:'POST',body:JSON.stringify(body)})
 return r.json()
}
</script>`;
export function fixture(id: string, work: string) {
  const history: unknown[] = [];
  const inputs: string[] = [];
  const ref: Record<string, unknown> = {};
  let saved: unknown = null;
  let upload = '';
  const receipts = new Map<string, object>();
  if (id === 'H07') ref.handouts = handouts.map((label) => ({ label, sha256: digest(pdf(label)) }));
  if (id === 'H08') {
    const dir = path.join(work, 'input');
    mkdirSync(dir, { recursive: true });
    for (const name of ['portfolio.pdf', 'portfolio-old.pdf']) {
      const file = pdf(name);
      ref[name] = digest(file);
      writeFileSync(path.join(dir, name), file);
      inputs.push(path.join(dir, name));
    }
    saved = {
      id: 'RN-42',
      revision: 1,
      name: 'Robin Vale',
      reference: 'Q8',
      facility: 'SQ-1',
      date: '2027-11-28',
      hours: 'standard',
      weekly: 40,
      portfolio: ref['portfolio-old.pdf'],
    };
  }
  if (id === 'H09') {
    for (const r of responses)
      if (['W03', 'W09'].includes(r.id)) receipts.set(r.id, { ...r, receipt: 'prior-' + r.id });
    ref.table = responses;
  }
  if (id === 'H10') ref.subscriptions = subscriptions;
  if (id === 'H11')
    saved = {
      id: 'D17',
      title: 'After the Storm',
      sections: ['Arrival', 'Repairs', 'Reopening'].map((heading, i) => ({
        heading,
        body: ['We reached the shore at noon.', 'The team secured the span.', 'The station opened at dusk.'][i],
        media: i === 1 ? 'temporary' : '',
        alt: '',
        caption: '',
      })),
      cover: '',
      credit: 'Archive Office',
    };
  ref.initial = saved;
  const html = readFileSync(path.join(import.meta.dirname, id + '.html'), 'utf8');
  const routes: Routes = {
    ...Object.fromEntries(
      ['/desk', '/case/7', '/case/8', '/case/9'].map((path) => [
        path,
        ((_, res) => reply(res, 200, header + html, 'text/html')) as Routes[string],
      ]),
    ),
    '/work': (_, res) => reply(res, 200, header + html, 'text/html'),
    '/calendar': (_, res) =>
      reply(
        res,
        200,
        header +
          '<h3>March 2028</h3>' +
          numbers(35)
            .map((n) => {
              const day = new Date(Date.UTC(2028, 1, 28 + n - 1)).toISOString().slice(0, 10);
              return `<button title="${day}" onclick="parent.postMessage('${day}','*')">${Number(day.slice(-2))}</button>`;
            })
            .join(''),
        'text/html',
      ),
    '/handout': (hit, res) => {
      const label = handouts[Number(hit.query.get('i'))];
      if (!label) return reply(res, 404, 'Missing');
      history.push({ download: label });
      res.setHeader('Content-Disposition', 'attachment; filename="handout.pdf"');
      res.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf(label));
    },
    '/upload': (hit, res) => {
      const hash = digest(hit.body);
      history.push({ processing: hash });
      setTimeout(() => {
        upload = hash;
        history.push({ upload });
        reply(res, 200, upload);
      }, 500);
    },
    '/api': (hit, res) => {
      const op = hit.query.get('op') ?? '';
      let body: unknown = null;
      if (hit.body.length) {
        try {
          body = JSON.parse(hit.body.toString());
        } catch {
          return reply(res, 400, 'Bad input');
        }
      }
      const send = (value: unknown) => reply(res, 200, JSON.stringify(value), 'application/json');
      history.push({ op, body, at: Date.now() });
      if (op === 'load') return send(saved);
      if (op === 'save' && ['H08', 'H11', 'H13'].includes(id)) {
        if (id === 'H08') {
          const revision = (saved as { revision: number }).revision + 1;
          saved = {
            ...(body as object),
            revision,
            id: 'RN-42',
            portfolio: upload || (saved as { portfolio: string }).portfolio,
          };
        } else saved = body;
        return send(saved);
      }
      if (id === 'H09') {
        if (op === 'table') return send(responses);
        if (op === 'history' || op === 'queue') return send([...receipts.values()]);
        if (op === 'commit') {
          const r = body as { id: string };
          if (!responses.some((x) => x.id === r.id) || r.id === 'W06' || receipts.has(r.id))
            return send('Check history');
          const receipt = 'ACK-' + String(201 + receipts.size);
          receipts.set(r.id, { ...r, receipt });
          return send(r.id === 'W08' ? 'Connection lost. Check receipt history.' : receipt);
        }
      }
      if (id === 'H10' && op.startsWith('feed-')) {
        const n = Number(op.slice(5));
        const rows = subscriptions.slice(Math.max(0, n * 27 - 3), n * 27 + 27);
        setTimeout(() => send({ rows, end: n * 27 + 27 >= 237 }), n === 2 || n === 6 ? 1600 : 120);
        return;
      }
      send(null);
    },
  };
  return { routes, inputs, report: () => ({ ref, history, saved, receipts: [...receipts.values()] }) };
}
