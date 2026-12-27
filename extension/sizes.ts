// The size of a page that is not in front of its window. Only Chrome: in Vivaldi every page has the right one.
//
// Once something is connected to a tab behind, Chrome tells its page that the window is as large as the page itself. No
// window is, and bot checks compare the two. The tab cannot be in front instead: Chrome brings the window of a tab that is
// clicked there over the person's. So the page is made smaller by the frame that the window has. This changes nothing else,
// such as the screen, and it stays for every page of the tab until the tab is in front. On Windows Chrome gives the size of
// the window itself.
//
// On a Mac what the page takes for the window shrinks with it. There only a size for the page alone, apart from that of its
// view, leaves the two different, and it comes with a place and a screen.

/** What the browser has to be told, in this order. */
type Orders = readonly (readonly [method: string, params: object])[];

interface Size {
  readonly width: number;
  readonly height: number;
}
const visible = (size: Size): Orders[number] => ['Emulation.setVisibleSize', size];

const inFront = async (windowId: number): Promise<chrome.tabs.Tab | undefined> =>
  (await chrome.tabs.query({ active: true, windowId }))[0];

export const isMac = async (): Promise<boolean> => (await chrome.runtime.getPlatformInfo()).os === 'mac';

/**
 * A tab behind has no window there. Chrome puts each new page of it at the left and at the bottom of the first screen, and
 * counts the place of a click from there (windows.ts, `showOnce`). A window whose page is there begins this much higher.
 * Chrome then takes the whole screen for free, as where the menu bar and the Dock hide themselves.
 */
async function onMac(page: Size, window: Size): Promise<Orders> {
  const displays = await chrome.system.display.getInfo();
  const screen = displays.find(({ isPrimary }) => isPrimary)?.bounds;
  if (!screen) return [];
  const metrics = {
    ...page,
    deviceScaleFactor: 0,
    mobile: false,
    dontSetVisibleSize: true,
    screenWidth: screen.width,
    screenHeight: screen.height,
    positionX: 0,
    positionY: Math.max(0, screen.height - window.height),
  };
  return [visible(window), ['Emulation.setDeviceMetricsOverride', metrics]];
}

/** For a tab's page to have the size that it would have by hand. The browser goes on calling the tab as large as before. */
export async function sizeOf(tab: number, agents: boolean): Promise<Orders> {
  const { active, width = 0, height = 0, windowId } = await chrome.tabs.get(tab);
  if (active) return agents && (await isMac()) ? [['Emulation.clearDeviceMetricsOverride', {}]] : [];
  const [front, window] = await Promise.all([inFront(windowId), chrome.windows.get(windowId)]);
  if (!front?.width || !front.height || !window.width || !window.height) return [];
  const page = { width: front.width, height: front.height };
  // One that woke up behind others has no size at all until the person goes to it.
  if (!width) return [visible(page)];
  if (!agents) return [];
  const { os } = await chrome.runtime.getPlatformInfo();
  if (os === 'win') return [];
  if (os === 'mac') return onMac(page, { width: window.width, height: window.height });
  return [visible({ width: width - (window.width - page.width), height: height - (window.height - page.height) })];
}
