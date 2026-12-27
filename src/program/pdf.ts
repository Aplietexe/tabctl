// The browser's viewer shows a PDF where no script can read it, so agents get the file.
import { appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import { pdfPart } from '../page/pdf.ts';
import type { Browser } from './browser.ts';
import { inFolder } from './folder.ts';

export async function fileOf(browser: Browser, page: Page): Promise<string> {
  const url = new URL(page.url());
  if (url.protocol === 'file:') return fileURLToPath(url);
  const tab = browser.tabOf(page);
  if (tab === undefined) throw new Error('This tab is closed.');
  return inFolder(browser.downloads, nameIn(url), async (file) => {
    for (let from = 0, size = 1; from < size;) {
      const [part] = await browser.read(tab, pdfPart, from);
      if (!part?.base64) throw new Error('The browser did not hand over the PDF.');
      const bytes = Buffer.from(part.base64, 'base64');
      await appendFile(file, bytes);
      ({ size } = part);
      from += bytes.length;
    }
  });
}

/** The site chose the address, so it can hold anything. */
function nameIn({ pathname }: URL): string {
  const last = pathname.split('/').at(-1) ?? '';
  const name = last
    .replace(/%[\da-f]{2}/gi, '_')
    .replace(/[^\w.-]/g, '_')
    .replace(/\.pdf$/i, '')
    .slice(0, 100);
  return `${name.replace(/^\.+/, '') || 'page'}.pdf`;
}
