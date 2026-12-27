/** Text into the field that has the focus, also in a frame of the same site. Says whether the page took it. */
export function insert(text: string): boolean {
  let page = document;
  while (page.activeElement instanceof HTMLIFrameElement && page.activeElement.contentDocument)
    page = page.activeElement.contentDocument;
  return page.execCommand('insertText', false, text);
}
