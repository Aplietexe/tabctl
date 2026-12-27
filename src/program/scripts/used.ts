// Which of the names around a function it uses. The engine decides that when it reads the function, and keeps only those.
import { Session } from 'node:inspector';
import type { Runtime } from 'node:inspector';

/** Where the session finds the function: it can only be told a name. */
const HERE = 'tabctl: asked about';

/**
 * Undefined: the engine did not say. `made` is the inner one of two functions, and the names are what the outer one was
 * called with. Nothing of it runs for this.
 */
export function namesUsed(made: () => unknown): ReadonlySet<string> | undefined {
  const session = new Session();
  const held = globalThis as unknown as Record<string, unknown>;
  session.connect();
  held[HERE] = made;
  try {
    const asked = evaluate(session, `globalThis[${JSON.stringify(HERE)}]`);
    const scopes = asked && inside(session, asked)?.internal.find(({ name }) => name === '[[Scopes]]')?.value;
    const each = scopes && inside(session, scopes)?.own;
    if (!each) return undefined;
    const used = new Set<string>();
    for (const { value } of each) {
      if (!value?.description?.startsWith('Closure')) continue;
      const names = inside(session, value)?.own;
      if (!names) return undefined;
      for (const { name } of names) used.add(name);
    }
    return used;
  } finally {
    delete held[HERE];
    session.disconnect();
  }
}

// Both answer before `post` returns: the session is in this thread.
function evaluate(session: Session, expression: string): Runtime.RemoteObject | undefined {
  let found: Runtime.RemoteObject | undefined;
  session.post('Runtime.evaluate', { expression }, (_error, back) => (found = back.result));
  return found;
}

interface Inside {
  readonly own: readonly Runtime.PropertyDescriptor[];
  readonly internal: readonly Runtime.InternalPropertyDescriptor[];
}
function inside(session: Session, { objectId }: Runtime.RemoteObject): Inside | undefined {
  let found: Inside | undefined;
  if (objectId !== undefined)
    session.post('Runtime.getProperties', { objectId, ownProperties: true }, (error, back) => {
      if (!error) found = { own: back.result, internal: back.internalProperties ?? [] };
    });
  return found;
}
