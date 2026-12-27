import { Address } from '../shared/answer.ts';
import type { Clean } from '../shared/answer.ts';
import { read } from './read.ts';
import type { Read, Wanted } from './read.ts';
import type { View } from './view.ts';
import { plain } from './words.ts';

export interface About {
  readonly title: string;
  readonly address: string;
  readonly status: number | undefined;
  readonly isPdf: boolean;
  readonly isSecret: boolean;
  readonly pictures: readonly { readonly kind: string; readonly width: number; readonly height: number }[];
}

const SECRET_PDF =
  'This is a PDF. The tab is marked secret, so it was not saved as a file. If you need the file: have the page download it, wait for that with page.waitForEvent("download"), and give() it.';

export function describe(
  { title, address, status, isPdf, isSecret, pictures }: About,
  view: View,
  wanted: Wanted,
  clean: Clean,
): Read {
  const answered = status !== undefined && status >= 400 ? ` (the server answered ${status})` : '';
  const shown = pictures.slice(0, 5).map(({ kind, width, height }) => `${kind} ${width}×${height}`);
  const more = pictures.length > shown.length ? ` and ${pictures.length - shown.length} more` : '';
  const { text, lines } = isPdf
    ? { text: isSecret ? SECRET_PDF : 'This is a PDF. Its file comes with this answer.', lines: view }
    : read(view, wanted);
  const all = [
    `${plain(clean(title)).slice(0, 300) || '(no title)'} ${new Address(address).written(clean)}${answered}`,
    text,
    ...(shown.length ? [`Only a picture, take a screenshot to see it: ${shown.join(', ')}${more}`] : []),
  ];
  return { text: all.join('\n'), lines };
}
