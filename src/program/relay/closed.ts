// Pages can close parts of themselves to scripts, but not to the browser. With this Playwright sees them too.
// https://developer.mozilla.org/docs/Web/API/Element/attachShadow#mode
import { openParts } from '../../page/closed-parts.ts';
import type { Json, JsonObject } from '../../shared/channel.ts';
import { objectIn, textIn } from '../messages.ts';
import type { Child } from './worlds.ts';

export interface Around {
  readonly frameOf: (child: Child) => string;
  readonly world: (child: Child, frame: string) => number | undefined;
  readonly cdp: (method: string, params: JsonObject, child: Child) => Promise<JsonObject>;
}

interface Part {
  readonly node: number;
  readonly frame: string;
}

export async function openClosed({ frameOf, world, cdp }: Around, child: Child): Promise<void> {
  const frame = frameOf(child);
  const contextId = world(child, frame);
  if (contextId === undefined) return;
  const { result = null } = await cdp('Runtime.evaluate', { contextId, expression: 'document' }, child);
  const objectId = textIn(objectIn({ result }, 'result'), 'objectId');
  const { node = null } = await cdp('DOM.describeNode', { objectId, depth: -1, pierce: true }, child);
  // Frames in the same process are inside its document.
  const inFrames = Map.groupBy(closedIn(node, frame), (part) => part.frame);
  await Promise.all(
    [...inFrames].map(async ([at, parts]) => {
      const executionContextId = world(child, at);
      if (executionContextId === undefined) return;
      const given = await Promise.all(
        parts.map(async ({ node: backendNodeId }) => {
          const { object = null } = await cdp('DOM.resolveNode', { backendNodeId, executionContextId }, child);
          return { objectId: textIn(objectIn({ object }, 'object'), 'objectId') };
        }),
      );
      const functionDeclaration = String(openParts);
      await cdp('Runtime.callFunctionOn', { executionContextId, functionDeclaration, arguments: given }, child);
    }),
  );
}

function closedIn(node: Json, frame: string): readonly Part[] {
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return [];
  const { shadowRootType, backendNodeId, children, shadowRoots, contentDocument = null } = node as JsonObject;
  const own = shadowRootType === 'closed' && typeof backendNodeId === 'number' ? [{ node: backendNodeId, frame }] : [];
  const inside = [children, shadowRoots].flatMap((list) => (Array.isArray(list) ? (list as Json[]) : []));
  return [
    ...own,
    ...inside.flatMap((one) => closedIn(one, frame)),
    ...closedIn(contentDocument, textIn(node as JsonObject, 'frameId')),
  ];
}
