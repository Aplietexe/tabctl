export type Until = 'load' | 'domcontentloaded' | 'networkidle' | 'commit';

/** Replaces the document and waits until the new one is as far as asked. */
export function write({ html, until }: { html: string; until: Until }): Promise<void> {
  document.open();
  document.write(html);
  document.close();
  return new Promise((done) => {
    const look = () => {
      const enough =
        until === 'commit' ||
        document.readyState === 'complete' ||
        (until === 'domcontentloaded' && document.readyState === 'interactive');
      if (!enough) return;
      document.removeEventListener('readystatechange', look);
      done();
    };
    document.addEventListener('readystatechange', look);
    look();
  });
}
