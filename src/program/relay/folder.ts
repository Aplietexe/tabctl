// `setInputFiles` with a folder. The browser would ask the person whether the site may have all of it, in a window that
// nobody sees, and the script would wait for ever. So the files go in one by one, with the paths a folder gives them.
import { readdir } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import { field, fill, name, tell } from '../../page/folder.ts';
import type { JsonObject } from '../../shared/channel.ts';
import { objectIn, textIn } from '../messages.ts';

export function folderIn(method: string, { files }: JsonObject): string | undefined {
  if (method !== 'DOM.setFileInputFiles' || !Array.isArray(files) || files.length !== 1) return undefined;
  const one: unknown = files[0];
  return typeof one === 'string' && statSync(one, { throwIfNoEntry: false })?.isDirectory() ? one : undefined;
}

export async function handOver(
  cdp: (method: string, params: JsonObject) => Promise<JsonObject>,
  folder: string,
  input: string,
): Promise<JsonObject> {
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = found
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .toSorted();
  const paths = files.map((file) => path.relative(path.dirname(folder), file).split(path.sep).join('/'));
  const call = async (objectId: string, run: (...args: never[]) => unknown, ...args: JsonObject[]): Promise<string> => {
    const { result, exceptionDetails } = await cdp('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: String(run),
      arguments: args,
    });
    if (exceptionDetails) throw Error('The page did not take the folder.');
    return textIn(objectIn({ result: result ?? null }, 'result'), 'objectId');
  };
  const own = await call(input, field);
  if (files.length) await cdp('DOM.setFileInputFiles', { objectId: own, files });
  await call(input, fill, { objectId: own }, { value: paths });
  const node = objectIn(await cdp('DOM.describeNode', { objectId: input }), 'node');
  const inPage = await cdp('DOM.resolveNode', { backendNodeId: node['backendNodeId'] ?? null });
  await call(textIn(objectIn(inPage, 'object'), 'objectId'), name, { value: paths });
  await call(input, tell);
  return {};
}
