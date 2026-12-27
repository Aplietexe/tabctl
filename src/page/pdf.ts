// Runs in a page that is a PDF, in a script world of its own. It is sent as text, so it uses nothing from outside.

/**
 * A part of the file, as base64, and the size of the whole. It comes from the browser's cache if it is there, so that the
 * server hears of no second request. The first part fetches it, and the last lets go of it.
 */
export async function pdfPart(from: number): Promise<{ readonly size: number; readonly base64: string }> {
  const kept = globalThis as typeof globalThis & { tabctlPdf?: Blob | undefined };
  if (window !== top || document.contentType !== 'application/pdf') return { size: 0, base64: '' };
  const pdf = kept.tabctlPdf ?? (await (await fetch(location.href, { cache: 'force-cache' })).blob());
  // What the browser hands over at once is limited.
  const part = pdf.slice(from, from + 8_000_000);
  kept.tabctlPdf = from + part.size < pdf.size ? pdf : undefined;
  const data = await new Promise<string>((done) => {
    const reader = new FileReader();
    reader.onload = () => done(typeof reader.result === 'string' ? reader.result : '');
    reader.readAsDataURL(part);
  });
  return { size: pdf.size, base64: data.slice(data.indexOf(',') + 1) };
}
