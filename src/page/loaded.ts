/** Only its text is used. Resolves when the page has all that belongs to it. */
export function loaded(): Promise<void> {
  return new Promise((done) => {
    if (document.readyState === 'complete') done();
    else addEventListener('load', () => setTimeout(done));
  });
}

/** Nothing more comes into a PDF, a picture or plain text, however little text it has. */
export const canGrow = (): boolean => /html|xml/.test(document.contentType);
