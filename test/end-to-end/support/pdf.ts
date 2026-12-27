import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** The words in a PDF, read by a program that has nothing to do with the browser. */
export const wordsOf = (file: string): string => {
  if (readFileSync(file).subarray(0, 5).toString() !== '%PDF-') return 'not a PDF';
  return execFileSync('pdftotext', ['-layout', file, '-']).toString();
};
