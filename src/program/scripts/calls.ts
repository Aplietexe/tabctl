// What each method of Playwright's means for the page. One table, so that an answer never misses an action because nobody
// thought of its name. playwright.test.ts compares it with the methods that Playwright has.

export type Means =
  /** The page can answer to it: a click, a key, a field that is left. */
  | 'acts'
  /** Brings something out of the page. */
  | 'reads'
  /** Runs code of the script in the page. What that does, only the code says. */
  | 'runs code'
  /** Another page comes into the tab, or the same one again. */
  | 'leaves'
  /** Says where to look, or what is known without asking the page. Also a script that has ended may do that (ended.ts). */
  | 'names'
  /** Waits, sets something up, or is about the tab and not about what is in it. */
  | 'none';

type Table = Readonly<Record<Means, string>>;
const NOTHING: Table = { acts: '', reads: '', 'runs code': '', leaves: '', names: '', none: '' };

/** These share most of their names, and a name means the same in all of them. */
const PAGES: Table = {
  acts: `click dblclick tap press pressSequentially type fill clear check uncheck setChecked selectOption setInputFiles
    dispatchEvent dragAndDrop dragTo drop hover focus blur selectText scrollIntoViewIfNeeded addScriptTag addStyleTag`,
  reads: `content title innerText innerHTML textContent allInnerTexts allTextContents ariaSnapshot ariaSnapshotJSON
    inputValue getAttribute isChecked isDisabled isEditable isEnabled isHidden isVisible count all $ $$ elementHandles
    boundingBox screenshot pdf jsonValue consoleMessages pageErrors`,
  'runs code': 'evaluate evaluateAll evaluateHandle $eval $$eval waitForFunction',
  leaves: 'goto reload goBack goForward setContent',
  names: `locator getByTestId getByAltText getByLabel getByPlaceholder getByRef getByText getByTitle getByRole frameLocator
    first last nth and or filter within visible describe description contentFrame owner toString
    context page mainFrame frame frames parentFrame childFrames workers url name isClosed isDetached viewportSize`,
  none: `normalize selectorForQuery elementHandle asElement ownerFrame frameElement getProperty getProperties
    dispose
    waitFor waitForSelector waitForElementState waitForLoadState waitForNavigation waitForURL waitForRequest
    waitForResponse waitForEvent waitForTimeout
    opener video requests setViewportSize emulateMedia setDefaultTimeout setDefaultNavigationTimeout setExtraHTTPHeaders
    addInitScript exposeFunction exposeBinding addLocatorHandler removeLocatorHandler
    route routeFromHAR routeWebSocket unroute unrouteAll
    clearConsoleMessages clearPageErrors requestGC bringToFront close pause
    highlight hideHighlight pickLocator cancelPickLocator`,
};

/** By class. The same name can mean something else in others: `type()` of a dialog says at once what it is. */
const OF: Readonly<Record<string, Table>> = {
  Page: PAGES,
  Frame: PAGES,
  Locator: PAGES,
  ElementHandle: PAGES,
  JSHandle: PAGES,
  Keyboard: { ...NOTHING, acts: 'down up press type insertText' },
  Mouse: { ...NOTHING, acts: 'move down up click dblclick wheel' },
  Touchscreen: { ...NOTHING, acts: 'tap' },
  FileChooser: { ...NOTHING, acts: 'setFiles', names: 'isMultiple page', none: 'element' },
  FrameLocator: PAGES,
};

const ORDER = Object.keys(NOTHING) as Means[];
const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);
const TABLE = new Map(
  Object.entries(OF).map(([kind, table]) => [
    kind,
    new Map(ORDER.flatMap((means) => words(table[means]).map((name) => [name, means] as const))),
  ]),
);

export const meaningOf = (kind: string | undefined, name: string): Means | undefined =>
  TABLE.get(kind ?? '')?.get(name);
export const isInput = (name: string): boolean =>
  /^(click|dblclick|tap|hover|press(Sequentially)?|type|insertText|(un)?check|setChecked|drag(AndDrop|To)|down|up|move|wheel)$/.test(
    name,
  );
export const sorted = (): string[] => [...new Set(TABLE.values().flatMap((names) => names.keys()))];
