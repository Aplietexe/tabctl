// login() in Chrome, with made-up sites and a made-up vault.
//
// node test/system/login.ts [chrome] [part of a file's name …] [--name <pattern>] [--times 5] [--slow 1]
import path from 'node:path';
import { runFiles } from './in-browsers.ts';

await runFiles(path.join(import.meta.dirname, 'login'));
