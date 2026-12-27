/** Only its text is used. Resolves when the page has all that belongs to it. */
export function loaded(): Promise<void> {
  return new Promise((done) => {
    if (document.readyState === 'complete') done();
    else addEventListener('load', () => setTimeout(done));
  });
}
