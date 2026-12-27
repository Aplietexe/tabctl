import { readFileSync } from 'node:fs';
import { object, text } from './wire-in.ts';

export const VERSION: string = object({ version: text })(
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')),
).version;
