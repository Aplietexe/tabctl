// Links that open an app, such as zoommtg: or mailto:. The browser would ask, and its window then keeps clicks from the
// page. It also throws the debugger off the tab.
//
// A link that a page follows by itself is stopped in the page, by our own script world. Here: what a server sends on to an
// app, frames, and windows that lead nowhere else.
import type { Answer } from '../src/shared/channel.ts';
import type { TabId } from '../src/shared/names.ts';
import { isUsed, onUsed, tellOpening } from './debug.ts';
import { tell } from './port.ts';

/** The same list as in src/page/own-world/apps.ts. Browsers load nothing of the extension from there. */
const NO_APPS =
  'http https ws wss data blob about file filesystem javascript view-source devtools chrome chrome-extension chrome-untrusted chrome-search chrome-error chrome-native chrome-distiller chrome-devtools chrome-guest'.split(
    ' ',
  );
function opensApp(url: string): boolean {
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  return scheme !== undefined && !NO_APPS.includes(scheme);
}

// What stands before the first colon is a name of an app, unless a slash, a "?" or a "#" comes earlier: then the address
// is within the site. Rules cannot say "the first", so two of them say it in two ways. They leave out an app's address
// that has "?" and later another colon, such as mailto:a@b.c?body=12:30, so the usual names are listed as well.
const WITHIN = ['http:*', 'https:*', '/*', '.*', '?*', '#*'].map((value) => value.replace(/^\?/, '\\?'));
const NAMES =
  'mailto tel sms facetime callto skype zoommtg zoomus zoomphonecall msteams ms-teams webcal webcals slack discord spotify steam tg whatsapp signal sgnl viber line fb-messenger intent market itms itms-apps itms-services maps magnet bitcoin ethereum lightning vscode vscode-insiders cursor jetbrains github-windows x-github-client git ssh sftp ftp ftps irc ircs news nntp sip sips xmpp rtsp mms ms-word ms-excel ms-powerpoint ms-settings ms-windows-store search-ms onenote obsidian notion linear figma postman docker-desktop onepassword bankid swish upi roblox epicgames com.epicgames.launcher ubisoft battlenet origin geo wais ldap webexteams gotomeeting ringcentral lync conf';
const LEADS_TO_APP = [
  { header: 'location', values: ['*:*'], excludedValues: [...WITHIN, '*/*:*', '*\\?*:*', '*#*:*'] },
  { header: 'location', values: ['*://*'], excludedValues: [...WITHIN, '*/*://*', '*\\?*://*', '*#*://*'] },
  { header: 'location', values: NAMES.split(' ').map((name) => `${name}:*`) },
];

/**
 * Forbids frames only what opens an app. Our own script world keeps that event from the page, but a `ReportingObserver`
 * hears of it, so nothing else may be forbidden: by hand it hears nothing of a frame for `ws:` or `file:`.
 */
const FRAMES = `frame-src ${NO_APPS.map((scheme) => `${scheme}:`).join(' ')}`;

function guardIn(tabIds: number[]): void {
  const pages = { tabIds, resourceTypes: ['main_frame' as const, 'sub_frame' as const] };
  const addRules: chrome.declarativeNetRequest.Rule[] = [
    { id: 1, action: { type: 'block' }, condition: { ...pages, responseHeaders: LEADS_TO_APP } },
    {
      id: 2,
      action: {
        type: 'modifyHeaders',
        responseHeaders: [{ header: 'content-security-policy', operation: 'append', value: FRAMES }],
      },
      condition: pages,
    },
  ];
  void chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1, 2],
    addRules: tabIds.length ? addRules : [],
  });
}

const empty = new Map<number, number>();
const close = (tab: number): void => void chrome.tabs.remove(tab).catch(() => {});

/** False when the window leads somewhere else, or was opened by a page that no agent uses. */
export function onlyLeadsToApp(tab: number, opener: number, url: string): boolean {
  if (opensApp(url)) {
    close(tab);
    tell({ on: 'toApp', tab: opener as TabId, url, back: false });
    return true;
  }
  empty.set(tab, opener);
  return false;
}

/**
 * The error page of a frame belongs to nobody, and the browser refuses the debugger to a tab with one. The element and
 * its address stay as they are.
 */
function emptyFrame(tabId: number, parentFrameId: number, address: string): void {
  const func = (address: string): void => {
    for (const frame of document.querySelectorAll('iframe'))
      if (frame.src === address) frame.contentWindow?.location.replace('about:blank');
  };
  void chrome.scripting
    .executeScript({ target: { tabId, frameIds: [parentFrameId] }, func, args: [address], injectImmediately: true })
    .catch(() => {});
}

export function listen(): void {
  let known = '';
  onUsed((used) => {
    if (known !== (known = used.join())) guardIn([...used]);
  });

  const pages: chrome.webRequest.RequestFilter = { urls: ['<all_urls>'], types: ['main_frame', 'sub_frame'] };
  const answers = new Map<
    string,
    { readonly answer: Answer; readonly app: string | undefined; readonly url: string; reported: boolean }
  >();
  chrome.webRequest.onHeadersReceived.addListener(
    ({ tabId, frameId, url, statusCode: status, responseHeaders }) => {
      const opener = frameId === 0 ? empty.get(tabId) : undefined;
      if (opener === undefined && !isUsed(tabId)) return undefined;
      const header = (which: string): string =>
        responseHeaders?.find(({ name }) => name.toLowerCase() === which)?.value ?? '';
      const next = [301, 302, 303, 307, 308].includes(status) ? header('location') : '';
      const to = next && URL.parse(next, url)?.href;
      const answer = { status, disposition: header('content-disposition'), type: header('content-type') };
      const app = to && opensApp(to) ? to : undefined;
      const reported = app !== undefined && opener !== undefined;
      answers.set(`${tabId} ${frameId}`, { url, answer, app, reported });
      // The rule may not count for this window yet. Closing it races the browser's question.
      if (reported) {
        close(tabId);
        tell({ on: 'toApp', tab: opener as TabId, url: app, back: false, possiblePrompt: true });
      }
      return undefined;
    },
    pages,
    ['responseHeaders'],
  );
  // A redirect the rule let through. Chrome can cut the debugger and never report a navigation error.
  chrome.webRequest.onBeforeRedirect.addListener(({ tabId, frameId, url, redirectUrl }) => {
    const last = answers.get(`${tabId} ${frameId}`);
    if (!last || last.url !== url || last.reported || !opensApp(redirectUrl)) return;
    last.reported = true;
    tell({ on: 'toApp', tab: tabId as TabId, url: redirectUrl, back: false, possiblePrompt: true });
  }, pages);
  chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
    answers.delete(`${tabId} ${frameId}`);
    if (frameId === 0) empty.delete(tabId);
  });
  chrome.tabs.onRemoved.addListener((tab) => {
    empty.delete(tab);
    answers.delete(`${tab} 0`);
  });
  // Told once the browser is done with the refused page. If the tab goes back before that, the error page comes last.
  chrome.webNavigation.onErrorOccurred.addListener(({ tabId, frameId, parentFrameId, url, error }) => {
    const key = `${tabId} ${frameId}`;
    const last = answers.get(key);
    answers.delete(key);
    if (frameId === 0 && empty.has(tabId)) tellOpening(tabId);
    else if (!isUsed(tabId)) return;
    if (last?.reported && (last.url === url || last.app === url)) return;
    const app = opensApp(url) ? url : error.includes('BLOCKED_BY_CLIENT') ? last?.app : undefined;
    const tab = tabId as TabId;
    if (app !== undefined) {
      if (frameId !== 0) emptyFrame(tabId, parentFrameId, url);
      tell({ on: 'toApp', tab, url: app, back: frameId === 0 });
    } else if (frameId === 0) tell({ on: 'refused', tab, url, error, ...(last && { answer: last.answer }) });
  });
}
