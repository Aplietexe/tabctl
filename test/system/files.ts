// Files in real browsers, in both directions, without the rest of tabctl.
//
// node test/system/files.ts [chrome] [vivaldi] [part of a file's name …] [--name <pattern>] [--times 5] [--slow 1]
import path from 'node:path';
import { runFiles } from './in-browsers.ts';

await runFiles(path.join(import.meta.dirname, 'files'));
