// A folder for a field that takes folders, file by file. The first, second and last run in a script world of ours.

/** A field that is not in the page, to get the files into the page's process. */
export function field(): HTMLInputElement {
  const made = document.createElement('input');
  made.type = 'file';
  made.multiple = true;
  return made;
}

/** The page sends the name of a file to its server, and for a folder browsers send the path there instead. */
export function fill(this: HTMLInputElement, from: HTMLInputElement, paths: readonly string[]): void {
  const all = new DataTransfer();
  for (const [i, file] of [...(from.files ?? [])].entries())
    all.items.add(new File([file], paths[i] ?? file.name, { type: file.type, lastModified: file.lastModified }));
  this.files = all.files;
}

/** In the page's own world: only there it can be seen what a file says about itself. */
export function name(this: HTMLInputElement, paths: readonly string[]): void {
  for (const [i, file] of [...(this.files ?? [])].entries()) {
    const value = paths[i] ?? '';
    Object.defineProperties(file, {
      name: { value: value.slice(value.lastIndexOf('/') + 1) },
      webkitRelativePath: { value },
    });
  }
}

export function tell(this: HTMLInputElement): void {
  this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
}
