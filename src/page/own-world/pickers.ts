// The newer file windows, `showOpenFilePicker` and its kin. They give a page a file that it can also write to, and the
// browser gives such files to nobody but a person. So the page gets a copy, in the site's own storage in the browser.

/** What a page asked for. `suggested`: the name for a file to be saved. */
export interface Wanted {
  readonly id: number;
  readonly kind: 'files' | 'folder' | 'save';
  readonly multiple: boolean;
  readonly suggested: string;
}
interface Bucket {
  getDirectory(): Promise<FileSystemDirectoryHandle>;
  setExpires(when: number): Promise<void>;
}
interface Buckets {
  open(name: string, options?: { expires: number }): Promise<Bucket>;
  keys(): Promise<string[]>;
}

/** The storage bucket, the folders on the way, then the files, each in a folder of its own, by number. */
export interface Copied {
  readonly path: readonly [string, ...string[]];
  readonly names: readonly string[];
}
export type Change =
  | { readonly is: 'written'; readonly id: number; readonly name: string; readonly size: number }
  | { readonly is: 'deleted'; readonly name: string };

type Pick = (options?: object | null) => Promise<unknown>;

/**
 * The only code of tabctl's that takes the place of a function of the page. It does so only between `on` and `off`: while a
 * script waits for a file window or a download, and only in the page itself, not in its frames.
 *
 * `mark`: for what it gives the browser. By it the extension knows that this call is ours, and lets it pass (stops.ts).
 */
export function standIn(mark: string) {
  const { DOMException, Error, Proxy } = globalThis;
  const { captureStackTrace } = Error as unknown as { readonly captureStackTrace: (of: object) => void };
  const { defineProperty, getOwnPropertyDescriptor } = Object;
  const { get: read } = Reflect;
  const KINDS = { showOpenFilePicker: 'files', showDirectoryPicker: 'folder', showSaveFilePicker: 'save' } as const;
  type Name = keyof typeof KINDS;
  const here = window as unknown as Record<Name, Pick | undefined>;
  const inPlace = new Map<Name, { readonly native: Pick; readonly ours: Pick }>();
  type Ask = { -readonly [K in keyof Wanted]: Wanted[K] } & {
    /** With null: nobody chose anything. */
    readonly settle: PromiseWithResolvers<unknown>;
    taken: boolean;
  };
  const open = new Map<number, Ask>();
  let count = 0;

  /** As the browser says it after Cancel: its own words around it, and a stack without a line. */
  function cancelled({ name, message }: DOMException): DOMException {
    const no = new DOMException(message.replace(/Intercepted by .*/, 'The user aborted a request.'), name);
    const limit = getOwnPropertyDescriptor(Error, 'stackTraceLimit');
    if (!limit?.configurable || !('value' in limit)) return no;
    defineProperty(Error, 'stackTraceLimit', { ...limit, value: 0 });
    captureStackTrace(no);
    defineProperty(Error, 'stackTraceLimit', limit);
    return no;
  }

  async function pick(name: Name, native: Pick, options: Parameters<Pick>[0]): Promise<unknown> {
    const id = ++count;
    const settle = Promise.withResolvers<unknown>();
    const ask: Ask = { id, kind: KINDS[name], multiple: false, suggested: 'Untitled', settle, taken: false };
    open.set(id, ask);
    // Only the browser reads what the page gave, each field once and in its own order, from the page's own object. We hear
    // what it was. A name is made into a text here, because that can run code of the page and may happen only once.
    const reads = {
      get(of: object, field: PropertyKey): unknown {
        const value: unknown = read(of, field, of);
        if (field === 'multiple') ask.multiple = Boolean(value);
        if (field !== 'suggestedName' || value === undefined || typeof value === 'symbol') return value;
        return (ask.suggested = `${value as string}`);
      },
      [mark]: true,
    };
    // To the browser, nothing is the same as an empty object. What is no object it refuses.
    const given: object = options ?? { __proto__: null };
    const isObject = typeof given === 'object' || typeof given === 'function';
    try {
      // The browser looks at what the page gave and whether something was clicked. Then it opens nothing and tells the
      // program.
      return await native(isObject ? new Proxy(given, reads) : given);
    } catch (error) {
      if (error instanceof DOMException && error.message.includes('Page.setInterceptFileChooserDialog')) {
        const chosen = await settle.promise;
        if (chosen === null) throw cancelled(error);
        return chosen;
      }
      open.delete(id);
      throw error;
    }
  }

  return {
    on(names: readonly Name[]): void {
      if (window !== top) return;
      for (const name of names) {
        const native = here[name];
        if (!native || inPlace.has(name)) continue;
        // The page can keep it for later, when nobody waits any more.
        const ours = new Proxy(native, {
          apply: (_, self, [options]) =>
            inPlace.has(name) ? pick(name, native.bind(window), options) : Reflect.apply(native, self, [options]),
        });
        inPlace.set(name, { native, ours });
        here[name] = ours;
      }
    },
    off(names: readonly Name[]): void {
      for (const name of names) {
        const { native, ours } = inPlace.get(name) ?? {};
        if (native && here[name] === ours) here[name] = native;
        inPlace.delete(name);
      }
    },
    /** What was asked for and not said yet. Null: the page asked the browser itself. */
    next(): Wanted | null {
      const ask = [...open.values()].find(({ taken }) => !taken);
      if (!ask) return null;
      ask.taken = true;
      const { id, kind, multiple, suggested } = ask;
      return { id, kind, multiple, suggested };
    },
    /** Null: nobody chose anything, as with Cancel. */
    async give(id: number, copied: Copied | null): Promise<void> {
      const ask = open.get(id);
      if (!ask) return;
      if (!copied) {
        open.delete(id);
        return ask.settle.resolve(null);
      }
      const [box, ...path] = copied.path;
      const buckets = Reflect.get(navigator, 'storageBuckets') as Buckets;
      let folder = await (await buckets.open(box)).getDirectory();
      for (const name of path) folder = await folder.getDirectoryHandle(name);
      const files = await Promise.all(
        copied.names.map(async (name, at) => (await folder.getDirectoryHandle(String(at))).getFileHandle(name)),
      );
      open.delete(id);
      ask.settle.resolve({ files, folder, save: files[0] }[ask.kind]);
    },
  };
}

interface Seen {
  readonly type: string;
  readonly changedHandle: FileSystemHandle | null;
  readonly relativePathComponents: readonly string[];
}
interface Observer {
  observe(folder: FileSystemDirectoryHandle, options: { recursive: boolean }): Promise<void>;
  disconnect(): void;
}

/** Runs in our own script world of the page, from the first file that is wanted there. The page cannot see it. */
export async function copies(key: string) {
  const FileSystemObserver = Reflect.get(globalThis, 'FileSystemObserver') as new (
    see: (seen: readonly Seen[]) => void,
  ) => Observer;
  const box = crypto.randomUUID();
  const buckets = Reflect.get(navigator, 'storageBuckets') as Buckets;
  // Chrome can be killed without pagehide. Keep the bucket alive while the document runs, allowing for a background
  // tab whose timers run only once a minute. Expiration belongs to this bucket, even if the site reuses its name.
  const expires = () => Date.now() + 3 * 60_000;
  const bucket = await buckets.open(box, { expires: expires() });
  const inBox = await bucket.getDirectory();
  let count = 0;

  /** By path, so that a file that is saved again and again comes out once for each time that somebody looks. */
  const changed = new Map<string, { readonly name: string; readonly file: FileSystemFileHandle | null }>();
  let news = Promise.withResolvers<void>();
  const observer = new FileSystemObserver((seen) => {
    for (const { type, changedHandle: file, relativePathComponents: path } of seen) {
      const name = path.at(-1) ?? '';
      if (type === 'disappeared') changed.set(path.join('/'), { name, file: null });
      // A new file first is only `appeared`. When the page has written to it, it is `modified`.
      if ((type === 'modified' || type === 'moved') && file instanceof FileSystemFileHandle)
        changed.set(path.join('/'), { name, file });
    }
    news.resolve();
  });
  const written = new Map<number, Blob>();
  let listener = 0;

  const keep = setInterval(() => void bucket.setExpires(expires()).catch(() => {}), 60_000);
  const leaving = (): void => void close();
  const close = async (): Promise<void> => {
    Reflect.deleteProperty(globalThis, key);
    removeEventListener('pagehide', leaving);
    clearInterval(keep);
    observer.disconnect();
    // Listing buckets makes Chrome drop expired ones now.
    await bucket
      .setExpires(Date.now())
      .then(() => buckets.keys())
      .catch(() => {});
  };
  addEventListener('pagehide', leaving);

  async function put(path: readonly string[], name: string, file?: File): Promise<void> {
    let folder = inBox;
    for (const step of path) folder = await folder.getDirectoryHandle(step, { create: true });
    const handle = await folder.getFileHandle(name, { create: true });
    if (file) await file.stream().pipeTo(await handle.createWritable());
  }
  const observe = async (number: string): Promise<void> =>
    observer.observe(await inBox.getDirectoryHandle(number), { recursive: true });
  /** The system has names that the browser does not allow here. */
  const allowed = (name: string): string => name.replace(/[<>:"|?*\\/]|[. ]$/g, '_');

  const waiting = new Map<HTMLInputElement, PromiseWithResolvers<readonly File[]>>();
  return {
    /** An ordinary file field that is in no document. Scripts know how to put files into one. */
    field(webkitdirectory: boolean, multiple: boolean): HTMLInputElement {
      const field = Object.assign(document.createElement('input'), { type: 'file', webkitdirectory, multiple });
      const files = Promise.withResolvers<readonly File[]>();
      field.addEventListener('change', () => files.resolve([...(field.files ?? [])]));
      waiting.set(field, files);
      return field;
    },
    /** Resolves when a script has put files into the field. Null: it never will. */
    async taken(field: HTMLInputElement): Promise<Copied | null> {
      const files = (await waiting.get(field)?.promise) ?? [];
      waiting.delete(field);
      if (files.length === 0) return null;
      const number = String(++count);
      // From a folder, their names are whole paths here (src/page/folder.ts).
      const paths = files.map(({ name }) => (field.webkitdirectory ? name.split('/') : [name]).map(allowed));
      const names = paths.map((path) => path.at(-1) ?? '');
      const folders = paths.map((path, at) => (field.webkitdirectory ? path.slice(0, -1) : [String(at)]));
      for (const [at, file] of files.entries()) await put([number, ...folders[at]!], names[at]!, file);
      await observe(number);
      return field.webkitdirectory
        ? { path: [box, number, folders[0]![0]!], names: [] }
        : { path: [box, number], names };
    },
    async save(suggested: string): Promise<Copied> {
      const number = String(++count);
      const name = allowed(suggested);
      await put([number, '0'], name);
      await observe(number);
      return { path: [box, number], names: [name] };
    },
    /** The script that could have chosen something is over. */
    giveUp(): void {
      for (const files of waiting.values()) files.resolve([]);
    },
    /** Null: another asked after this one, or `rest` was called. */
    async next(): Promise<Change | null> {
      const mine = ++listener;
      news.resolve();
      while (listener === mine) {
        const [path, change] = [...changed][0] ?? [];
        if (path === undefined || !change) {
          news = Promise.withResolvers();
          await news.promise;
          continue;
        }
        changed.delete(path);
        const { name, file } = change;
        if (!file) return { is: 'deleted', name };
        // As it is now: the page can write to it again. If it does so meanwhile, that is the next change.
        const now = await file
          .getFile()
          .then((it) => new Response(it.stream()).blob())
          .catch(() => null);
        if (!now) continue;
        written.set(++count, now);
        return { is: 'written', id: count, name, size: now.size };
      }
      return null;
    },
    rest(): void {
      listener++;
      news.resolve();
    },
    /** A part of what was written, in base64. */
    read: (id: number, from: number, to: number): Promise<string> =>
      new Promise((done, fail) => {
        const reader = new FileReader();
        reader.onload = () => done(typeof reader.result === 'string' ? (reader.result.split(',')[1] ?? '') : '');
        reader.onerror = () => fail(reader.error ?? Error('It cannot be read.'));
        reader.readAsDataURL(written.get(id)!.slice(from, to));
      }),
    done: (id: number): void => void written.delete(id),
    close,
  };
}
