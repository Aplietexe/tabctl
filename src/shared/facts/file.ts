// What became of the files that pages offered to a script. A file counts only when it is there whole.
import { Address, Exact, line, listed, PageText } from '../answer.ts';
import type { Draft, Name, Said } from '../answer.ts';

/** Why a file is not there whole. */
export type Unfinished =
  /** `error` is the browser's own word for it, such as NETWORK_FAILED. */
  | { readonly is: 'broke off'; readonly error: string }
  | { readonly is: 'asks where' }
  /** The page has https and the file has not. */
  | { readonly is: 'not secure' }
  /** `danger`: why the browser does not hand it out. */
  | { readonly is: 'held back'; readonly danger: string }
  /** The browser has it whole, and copying it for the script failed. */
  | { readonly is: 'not copied'; readonly error: string }
  /** The script ended first. */
  | { readonly is: 'still coming' };

export type FileFact = { readonly about: 'file'; readonly tab: Name } & (
  | {
      readonly is: 'not whole';
      readonly name: string;
      readonly url: string;
      readonly why: Exclude<Unfinished, { is: 'held back' }>;
    }
  /** The page started it, and which download of the browser it is cannot be told. */
  | { readonly is: 'unknown'; readonly url: string }
  /** The page asked for them and the browser did nothing. */
  | { readonly is: 'not started'; readonly urls: readonly string[]; readonly vivaldi: boolean }
  /** Nobody gave it to the agent. `path` is on the computer of the browser. */
  | { readonly is: 'not given'; readonly name: string; readonly path: string }
);

export function sayFile(fact: FileFact): readonly Draft[] {
  return [sentence(fact)];
}

function sentence(fact: FileFact): Said {
  const { tab } = fact;
  switch (fact.is) {
    case 'not whole':
      return line`The download ${new PageText(fact.name)} from ${tab} did not arrive whole, so you do not have it: ${reason(fact.why)}${around(fact)}`;
    case 'unknown':
      return line`The page in ${tab} started a download that could not be told apart from others in the browser, so you do not have it: ${new Address(fact.url)}. Start it again.`;
    case 'not started': {
      const urls = listed(
        fact.urls.map((url) => line`${new Address(short(url))}`),
        5,
      );
      const count = line`The page in ${tab} asked for ${fact.urls.length} ${fact.urls.length === 1 ? 'download' : 'downloads'} that the browser had not started when your script ended: ${urls}.`;
      return fact.vivaldi
        ? line`${count} Vivaldi asks the person before each download, unless "Save Files to Default Location Without Asking" is on in its settings, and for addresses without https also then. ${instead(fact.urls)}`
        : line`${count} It takes ten from one page in a second and drops the others. Start those again, one at a time.`;
    }
    case 'not given':
      return line`The page in ${tab} downloaded ${new PageText(fact.name)}. To get it: give(${new Exact(inCode(fact.path))})`;
  }
}

/** Inside a script, \ would mean something else. */
const inCode = (path: string): string => (/^[a-z]:\\|^\\\\/i.test(path) ? path.replaceAll('\\', '/') : path);

/** Of a data: address the first letters say enough. */
const short = (url: string): string => (/^data:/i.test(url) ? url.slice(0, 40) : url);

const instead = (urls: readonly string[]): Said => {
  const url = urls.find((one) => /^https?:/.test(one));
  return url === undefined
    ? line`Only the person can change that.`
    : line`To get one without it: await (await context.request.get("${new Address(url)}")).body()`;
};

function around({ why, url }: Extract<FileFact, { is: 'not whole' }>): Said {
  switch (why.is) {
    case 'asks where':
      return line` ${instead([url])}`;
    case 'not secure':
      return line` To get it anyway: await (await context.request.get("${new Address(url)}")).body()`;
    case 'still coming':
      return line` To wait for it: await give(download)`;
    case 'broke off':
    case 'not copied':
      return line``;
  }
}

function reason(why: Extract<FileFact, { is: 'not whole' }>['why']): Said {
  switch (why.is) {
    case 'broke off':
      return line`${brokeOff(why.error)} (${new PageText(why.error, 60)}).`;
    case 'asks where':
      return line`the browser asks the person where to save it, because "Ask where to save each file before downloading" is on in its settings.`;
    case 'not secure':
      return line`the browser refused it, because the page has https and the address of the file has not.`;
    case 'not copied':
      return line`the browser has it, but it could not be copied for you: ${new PageText(why.error)}.`;
    case 'still coming':
      return line`it was still coming when your script ended. The browser goes on with it, into its Downloads folder.`;
  }
}

/** https://developer.chrome.com/docs/extensions/reference/api/downloads#type-InterruptReason */
function brokeOff(error: string): Said {
  if (error === 'SERVER_CONTENT_LENGTH_MISMATCH') return line`the server sent less than it had announced`;
  if (/^NETWORK_|^SERVER_UNREACHABLE$/.test(error)) return line`the connection broke`;
  if (error.startsWith('SERVER_')) return line`the server refused it`;
  if (error === 'FILE_NO_SPACE') return line`the disk of the browser's computer is full`;
  if (error.startsWith('FILE_')) return line`the browser could not save it`;
  if (error === 'USER_CANCELED') return line`it was cancelled in the browser`;
  return line`the browser gave up`;
}
