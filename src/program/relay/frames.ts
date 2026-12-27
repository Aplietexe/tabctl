// The frames of a tab that Playwright knows of, to tell it what became of them while nobody was connected. It would wait
// for ever for a frame that went away unnoticed.
import type { JsonObject } from '../../shared/channel.ts';
import { objectIn, textIn } from '../messages.ts';
import type { Heard } from './line.ts';
import type { Child, Line, Worlds } from './worlds.ts';

export interface Tree {
  readonly frame: JsonObject;
  readonly childFrames?: readonly Tree[];
}

interface Near {
  readonly document: string;
  readonly url: string;
  /** The browser shows a page of its own there, because this one did not come. */
  readonly failed: boolean;
}
interface Apart {
  readonly frame: string;
  readonly parent: Child;
}

/** How long to wait before checking for a session after a frame moves to another process. */
const MOVES_MS = 1_000;

const NOTHING: Near = { document: '', url: '', failed: false };
const near = (frame: JsonObject): Near => {
  const wanted = textIn(frame, 'unreachableUrl');
  const url = wanted || textIn(frame, 'url') + textIn(frame, 'urlFragment');
  return { document: textIn(frame, 'loaderId'), url, failed: wanted !== '' };
};

export class Frames {
  readonly #page: string;
  readonly #line: Line;
  readonly #emit: (method: string, params: JsonObject, child: Child) => void;
  readonly #worlds: Worlds;
  readonly #near = new Map<string, Near>();
  readonly #apart = new Map<string, Apart>();
  /** Frames that moved to another process and have no session yet. */
  readonly #moving = new Map<string, { readonly timer: NodeJS.Timeout; readonly parent: Child }>();
  #goesBack = false;
  /** Frames that the browser named before the page they are in. By session. */
  readonly #early = new Map<string, () => void>();

  constructor(page: string, line: Line, worlds: Worlds) {
    this.#page = page;
    this.#line = line;
    this.#emit = (method, params, child) => line.emit(method, params, child);
    this.#worlds = worlds;
  }

  has = (session: string): boolean => this.#apart.has(session);
  of = (session: string): string | undefined => this.#apart.get(session)?.frame;
  parent = (session: string): Child | undefined => this.#apart.get(session)?.parent;
  /** Without the ones inside frames that run apart. */
  get count(): number {
    return this.#near.size + this.#apart.size;
  }
  document = (frame: string): string | undefined => this.#near.get(frame)?.document;
  url = (frame: string): string | undefined => this.#near.get(frame)?.url;
  failed = (frame: string): boolean => this.#near.get(frame)?.failed === true;
  sessions = (): string[] => [...this.#apart.keys()];

  know({ frame, childFrames = [] }: Tree): void {
    this.#near.set(textIn(frame, 'id'), near(frame));
    for (const child of childFrames) this.know(child);
  }

  /**
   * Of a page that it had kept, the browser names these frames first and only then the page. Playwright throws away the
   * frames of the page before when it hears of the new one, so it hears of these after that. Told in the browser's order,
   * it lost them for good whenever some ms were between the two, as now and then on a slow Windows.
   */
  runsApart(params: JsonObject, parent: Child): void {
    const session = textIn(params, 'sessionId');
    const frame = textIn(objectIn(params, 'targetInfo'), 'targetId');
    const isEarly = this.#goesBack && parent === null && !this.#near.has(frame);
    this.#arrived(frame);
    this.#apart.set(session, { frame, parent });
    this.#near.delete(frame);
    const tell = (): void => this.#emit('Target.attachedToTarget', params, parent);
    if (isEarly) this.#early.set(session, tell);
    else tell();
  }
  #isApart = (frame: string): boolean => [...this.#apart.values()].some((apart) => apart.frame === frame);

  /**
   * It stays the same frame, so Playwright keeps it. But nobody gets a session for the page of another extension, such as
   * the one that Chrome has in a PDF, and Playwright would wait for its answer for ever. Mostly the browser cuts the
   * connection then, and `compare` tells it. When tabctl connects just while the frame moves, nothing is cut.
   */
  #moves(frame: string, child: Child): void {
    const goes = (): void => {
      if (this.#moving.get(frame)?.timer !== timer) return;
      this.#moving.delete(frame);
      this.#near.delete(frame);
      this.#emit('Page.frameDetached', { frameId: frame, reason: 'remove' }, child);
    };
    // If Target.setAutoAttach was late, the parent names its frames before it answers this.
    const timer = setTimeout(() => {
      void this.#line.cdp('Target.getTargetInfo', {}, child).then(goes, goes);
    }, MOVES_MS).unref();
    this.#moving.set(frame, { timer, parent: child });
  }
  #arrived(frame: string): void {
    clearTimeout(this.#moving.get(frame)?.timer);
    this.#moving.delete(frame);
  }

  hear({ method, params, child }: Heard): void {
    if (method === 'Page.frameNavigated') {
      const frame = objectIn(params, 'frame');
      const id = textIn(frame, 'id');
      const isPage = child === null && !textIn(frame, 'parentId');
      // Playwright forgets the frames in it too. The browser does not say of all of them that they went away.
      if (isPage) {
        this.#near.clear();
        for (const moving of this.#moving.keys()) this.#arrived(moving);
      } else this.#arrived(id);
      this.#worlds.forget(child, isPage ? undefined : id);
      if (child === null) this.#near.set(id, near(frame));
      this.#emit(method, params, child);
      if (isPage) this.#pageIsThere();
      this.#worlds.look(child, id);
      if (isPage && params['type'] === 'BackForwardCacheRestore') void this.#wokeUp();
      return;
    }
    const id = textIn(params, 'frameId');
    if (method === 'Page.frameAttached') {
      // Playwright breaks when it hears of a frame twice, unless the frame comes back from a process of its own.
      const isNew = !this.#moving.has(id) && (!this.#near.has(id) || this.#isApart(id));
      this.#arrived(id);
      if (child === null) this.#near.set(id, NOTHING);
      if (isNew) this.#emit(method, params, child);
      this.#worlds.look(child, id);
      return;
    }
    if (method === 'Page.frameStartedNavigating' && id === this.#page)
      this.#goesBack = params['navigationType'] === 'historyDifferentDocument';
    else if (method === 'Page.frameDetached') {
      this.#worlds.forget(child, id);
      this.#arrived(id);
      const moves = params['reason'] === 'swap' && !this.#isApart(id);
      if (moves) this.#moves(id, child);
      if (child === null && moves) this.#near.set(id, NOTHING);
      else if (child === null) this.#near.delete(id);
    } else if (method === 'Page.navigatedWithinDocument' && child === null) {
      const { document } = this.#near.get(id) ?? NOTHING;
      this.#near.set(id, { document, url: textIn(params, 'url'), failed: false });
    } else if (method === 'Target.detachedFromTarget') {
      const session = textIn(params, 'sessionId');
      // a worker, which Playwright never heard of
      if (!this.#apart.delete(session)) return;
      for (const [frame, move] of this.#moving) if (move.parent === session) this.#arrived(frame);
      this.#worlds.forget(session);
      if (this.#early.delete(session)) return;
    }
    this.#emit(method, params, child);
  }

  #pageIsThere(): void {
    this.#goesBack = false;
    for (const tell of this.#early.values()) tell();
    this.#early.clear();
  }

  /**
   * The tab went back to a page that the browser had kept as it was. It has long loaded, and the browser says nothing more
   * of it. Playwright waits for the end of its loading, and does not know what frames are in it.
   */
  async #wokeUp(): Promise<void> {
    try {
      const { frameTree } = await this.#line.cdp('Page.getFrameTree', {}, null);
      this.#meet(frameTree as unknown as Tree, null);
      // With this it says once more of each document how far it has come.
      await this.#line.cdp('Page.setLifecycleEventsEnabled', { enabled: true }, null);
    } catch {
      // the tab closed or was let go
    }
  }

  compare(tree: Tree, apart: ReadonlySet<string>): void {
    const here = new Set<string>();
    const count = ({ frame, childFrames = [] }: Tree): void => {
      here.add(textIn(frame, 'id'));
      childFrames.forEach(count);
    };
    count(tree);

    for (const [session, old] of this.#apart) {
      // A frame that is still there gets a new session. Said like this, Playwright keeps it, as when a frame moves to
      // another process.
      if (here.has(old.frame) || apart.has(old.frame))
        this.#emit('Page.frameAttached', { frameId: old.frame, parentFrameId: textIn(tree.frame, 'id') }, null);
      this.#worlds.forget(session);
      this.#emit('Target.detachedFromTarget', { sessionId: session, targetId: old.frame }, old.parent);
    }
    this.#apart.clear();
    this.#early.clear();
    this.#goesBack = false;

    for (const moving of this.#moving.keys()) this.#arrived(moving);
    this.#worlds.forget(null);
    for (const frame of this.#near.keys())
      if (!here.has(frame)) {
        this.#near.delete(frame);
        if (!apart.has(frame)) this.#emit('Page.frameDetached', { frameId: frame, reason: 'remove' }, null);
      }
    this.#meet(tree, null);
  }

  #meet({ frame, childFrames = [] }: Tree, parent: string | null): void {
    const id = textIn(frame, 'id');
    const before = this.#near.get(id);
    const now = near(frame);
    this.#near.set(id, now);
    if (!before && parent !== null) this.#emit('Page.frameAttached', { frameId: id, parentFrameId: parent }, null);
    if (before?.document !== now.document) this.#emit('Page.frameNavigated', { frame, type: 'Navigation' }, null);
    else if (before.url !== now.url) this.#emit('Page.navigatedWithinDocument', { frameId: id, url: now.url }, null);
    this.#worlds.look(null, id);
    for (const child of childFrames) this.#meet(child, id);
  }
}
