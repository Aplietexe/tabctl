import { spawnSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { digest } from './fixtures/site.ts';

export type FileRequest =
  | { pdf: string; page: number }
  | { workspace: 'list' }
  | { workspace: 'read'; file: string }
  | { workspace: 'write' | 'append'; file: string; text: string };

export function attemptFiles(output: string, packet: string, transfers: string, workspace: boolean) {
  const pdfs = new Set<string>();
  function delivered(step: number, files: string[]) {
    const found: { pdf: string; file: string }[] = [];
    for (const file of files) {
      if (!/\.pdf$/i.test(file) || path.dirname(path.dirname(file)) !== transfers) continue;
      if (!lstatSync(file, { throwIfNoEntry: false })?.isFile() || realpathSync(file) !== file) continue;
      const pdf = `source-${step}-${found.length}.pdf`;
      copyFileSync(file, path.join(packet, pdf));
      pdfs.add(pdf);
      found.push({ pdf, file });
    }
    return found;
  }

  function list() {
    if (!lstatSync(output).isDirectory()) return [];
    return readdirSync(output, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => path.join(f.parentPath, f.name))
      .filter((f) => lstatSync(f).nlink === 1 && realpathSync(f) === f)
      .map((f) => path.relative(output, f));
  }

  function request(ask: FileRequest) {
    if ('pdf' in ask) {
      const { pdf, page } = ask;
      if (!pdfs.has(pdf) || !Number.isSafeInteger(page) || page < 1) throw Error('Use a returned PDF and page number');
      const args = ['-png', '-singlefile', '-scale-to', '1600', '-f', String(page), '-l', String(page)];
      const { stdout, status } = spawnSync('pdftoppm', [...args, path.join(packet, pdf)], {
        maxBuffer: 12 << 20,
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (status !== 0 || !stdout.length) throw Error('Could not render this PDF page');
      return { text: `${pdf} page ${page}`, images: [{ mime: 'image/png', data: stdout.toString('base64') }] };
    }
    if (!workspace) throw Error('Workspace tools are disabled');
    if (ask.workspace === 'list') return { text: JSON.stringify(list()), images: [] };
    if (!lstatSync(output).isDirectory()) throw Error('Missing output directory');
    if (ask.workspace !== 'read' && (!['write', 'append'].includes(ask.workspace) || typeof ask.text !== 'string'))
      throw Error('Expected text');
    const parts = ask.file.split('/');
    if (parts.some((p) => !p || p === '.' || p === '..')) throw Error('Expected a relative file name');
    let dir = output;
    for (const part of parts.slice(0, -1)) {
      dir = path.join(dir, part);
      if (!lstatSync(dir, { throwIfNoEntry: false }) && ask.workspace !== 'read') mkdirSync(dir);
      if (!lstatSync(dir).isDirectory()) throw Error('Expected a directory');
    }
    const file = path.join(output, ask.file);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('Expected a regular file');
    if (ask.workspace === 'read') return { text: readFileSync(file, 'utf8'), images: [] };
    writeFileSync(file, ask.text, { flag: ask.workspace === 'write' ? 'w' : 'a' });
    return { text: ask.file, images: [] };
  }

  function collect() {
    return list().map((name) => {
      const file = path.join('output', name);
      const dest = path.join(packet, file);
      mkdirSync(path.dirname(dest), { recursive: true });
      copyFileSync(path.join(output, name), dest);
      return { file, sha256: digest(readFileSync(dest)) };
    });
  }
  return { delivered, request, collect };
}
