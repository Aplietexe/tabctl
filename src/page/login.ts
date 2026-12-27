// What login() does in a page. Each function is sent as text and runs in a script world of its own, so the page sees
// neither the function nor what it is given, only what a field shows of itself when something is typed into it.

/** One field that a person could use now. */
export interface Field {
  /** `text`, `email`, `password`, … as the browser takes it. */
  readonly type: string;
  /** What the page says it is for: https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#autofill */
  readonly autocomplete: string;
  /** Its name, id, label and the like, in lower case. */
  readonly words: string;
  /** How many characters it takes. -1: any. */
  readonly longest: number;
  readonly isEmpty: boolean;
  /** Some pages do that until the field is used, against password managers. */
  readonly isReadOnly: boolean;
  /** Not to be seen, but there. Pages draw the boxes for a code themselves and lay such a field over them. */
  readonly isFaint: boolean;
  /** Fields with the same number belong to one form. -1: to none. */
  readonly form: number;
}

export interface Form {
  /** Its name, address and buttons, in lower case. */
  readonly words: string;
  /** Where Enter in it sends what was typed. Undefined: to a script of the page itself. */
  readonly sendsTo: string | undefined;
}

export interface Look {
  /** Made up once for each document. */
  readonly document: string;
  /** Who made the document and the pages around it, as the browser has it. "null": nobody can say. */
  readonly origins: readonly string[];
  readonly title: string;
  readonly isLoading: boolean;
  /** How many elements it has. While that changes, the page is still being built. */
  readonly size: number;
  readonly fields: readonly Field[];
  readonly forms: readonly Form[];
  /** What stands where pages say that something is wrong. */
  readonly says: readonly string[];
  /** How often Enter was pressed in the document. */
  readonly enters: number;
  /** How often it sent a form or began to go somewhere else. */
  readonly leaves: number;
}

export interface Given {
  /** Which of the fields. */
  readonly at: number;
  readonly text: string;
  /** The document and all around it have to be from here. */
  readonly origins: readonly string[];
  readonly sendsTo: string | undefined;
}

export interface Filled {
  /** Which of the fields. */
  readonly at: readonly number[];
  /** Where their form was to send them. */
  readonly sendsTo: string | undefined;
  /** How often Enter had been pressed in the document before. */
  readonly enters: number;
}

export interface Now {
  /** One of the fields lost its text. */
  readonly isEmpty: boolean;
  /** The button of its form waits for something. Then Enter does nothing. */
  readonly isHeldBack: boolean;
  /** Where Enter sends its form now. */
  readonly sendsTo: string | undefined;
  readonly enters: number;
  readonly leaves: number;
}

/** What our own world heard in a document. It outlives a connection that the browser cut. */
interface Heard {
  readonly document: string;
  enters: number;
  leaves: number;
  /** How many of our own Enters are still on their way. */
  due: number;
  /** How often Enter had been pressed before them. */
  before: number;
  /** Whether what was typed last still goes where it may. */
  isRight: () => boolean;
  /** Since when login() has not been here. Only from when it typed something. */
  last: number | undefined;
}

export interface Found {
  readonly look: Look;
  /**
   * Types a text into the field itself, however the page has changed since. Nothing of another site can come in between:
   * a document never changes its site, and nothing else runs in it from the last check until the text is in the field.
   * `typed`: it is in the field now, or was there already. `kept`: the page does not let anyone change what is in it.
   * `changed`: nothing was typed, or the page took it out again.
   */
  fill(given: Given): 'typed' | 'kept' | 'changed';
  now(filled: Filled['at']): Now;
  /**
   * Gives the last field the keyboard. True: now press Enter. Until that arrives, the page may still turn its form to
   * another site: a busy browser takes seconds, and can cut the connection on the way. So Enter is looked at when it is
   * there, also after login() has ended, and does nothing in such a form. Nor does a second one, pressed because nobody
   * knew of the first.
   */
  press(filled: Filled): boolean;
}

export function lookForLogin(): Found {
  const world = globalThis as { tabctlLogin?: Heard };
  const listen = (): Heard => {
    const heard: Heard = {
      document: crypto.randomUUID(),
      enters: 0,
      leaves: 0,
      due: 0,
      before: 0,
      isRight: () => true,
      last: undefined,
    };
    const entered = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || !event.isTrusted) return;
      const isOurs = heard.due > 0;
      if (isOurs) heard.due--;
      // One that was meant for another tab can come here: in Vivaldi all tabs of a window share a keyboard. Later it is the
      // person's.
      const isOver = !isOurs && Date.now() - (heard.last ?? 0) > 10_000;
      if (isOver || (heard.isRight() && !(isOurs && heard.enters !== heard.before))) heard.enters++;
      else {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    addEventListener('keydown', entered, true);
    addEventListener('submit', () => heard.leaves++, true);
    navigation.addEventListener('navigate', ({ hashChange }) => !hashChange && heard.leaves++);
    return heard;
  };
  world.tabctlLogin ??= listen();
  const heard = world.tabctlLogin;
  if (heard.last !== undefined) heard.last = Date.now();

  const around = (element: Element): Element | null => {
    if (element.assignedSlot) return element.assignedSlot;
    const parent = element.parentNode;
    return parent instanceof ShadowRoot ? parent.host : parent instanceof Element ? parent : null;
  };

  /** Pages put fields where no person finds them, to catch programs that fill in everything. */
  const visibility = (field: Element): 'seen' | 'faint' | 'hidden' => {
    if (!field.checkVisibility({ visibilityProperty: true })) return 'hidden';
    const { left, top, right, bottom, width, height } = field.getBoundingClientRect();
    if (width < 4 || height < 4 || right + scrollX <= 0 || bottom + scrollY <= 0) return 'hidden';
    const { scrollWidth, scrollHeight } = document.documentElement;
    if (left + scrollX >= Math.max(scrollWidth, innerWidth) || top + scrollY >= Math.max(scrollHeight, innerHeight))
      return 'hidden';
    let opacity = 1;
    for (let at: Element | null = field; at; at = around(at)) {
      const style = getComputedStyle(at);
      opacity *= Number(style.opacity);
      if (/inset\((?:50|100)%|circle\(0/.test(style.clipPath) || /^rect\((?:[01]px,? ?){4}\)$/.test(style.clip))
        return 'hidden';
      const box = at.getBoundingClientRect();
      if (style.overflowX !== 'visible' && style.display !== 'inline' && (box.width < 4 || box.height < 4))
        return 'hidden';
    }
    return opacity < 0.1 ? 'faint' : 'seen';
  };

  const focused = (): Element | null => {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    return at;
  };

  /** The one that Enter presses. */
  const buttonOf = (form: HTMLFormElement): HTMLButtonElement | HTMLInputElement | undefined =>
    parts
      .flatMap((part) => [...part.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')])
      .find((one) => one.form === form && /^(submit|image)$/.test(one.type));
  const sendsTo = (form: HTMLFormElement | null): string | undefined => {
    if (!form) return undefined;
    const button = buttonOf(form);
    // A form gives its fields by their names, also when one is called "action". This asks the form itself.
    const address: unknown = button?.hasAttribute('formaction')
      ? button.formAction
      : Reflect.get(HTMLFormElement.prototype, 'action', form);
    return typeof address !== 'string' || /^(javascript|about):/i.test(address) ? undefined : address;
  };
  const origins = (): string[] => [self.origin, ...location.ancestorOrigins];

  const parts: (Document | ShadowRoot)[] = [document];
  const fields: HTMLInputElement[] = [];
  const says: string[] = [];
  let size = 0;
  const MESSAGES =
    '[role="alert"], [aria-live="assertive"], [class*="error" i], [class*="invalid" i], [class*="alert" i], [id*="error" i]';
  const TYPED = /^(text|email|tel|number|password|url|search)$/;
  for (const part of parts)
    for (const element of part.querySelectorAll<HTMLElement>('*')) {
      size++;
      if (element.shadowRoot) parts.push(element.shadowRoot);
      if (element instanceof HTMLInputElement) {
        const unreachable = element.tabIndex < 0 && element.closest('[aria-hidden="true"]');
        if (TYPED.test(element.type) && !element.matches(':disabled') && !element.closest('[inert]') && !unreachable)
          if (visibility(element) !== 'hidden') fields.push(element);
        continue;
      }
      if (!element.matches(MESSAGES) || element.querySelector('input, button') || visibility(element) !== 'seen')
        continue;
      const text = element.innerText.replace(/\s+/g, ' ').trim();
      if (text && text.length <= 300 && !says.some((said) => said.includes(text))) says.push(text);
    }

  const forms: HTMLFormElement[] = [];
  for (const { form } of fields) if (form && !forms.includes(form)) forms.push(form);

  const words = (...all: (string | null | undefined)[]): string =>
    all.filter(Boolean).join(' ').replace(/\s+/g, ' ').toLowerCase().slice(0, 400);
  const labels = (field: HTMLInputElement): string[] => [
    ...[...(field.labels ?? [])].map(({ textContent }) => textContent ?? ''),
    ...(field.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => (id && (field.getRootNode() as Document | ShadowRoot).getElementById(id)?.textContent) || ''),
  ];
  const look: Look = {
    document: heard.document,
    origins: origins(),
    title: document.title,
    isLoading: document.readyState !== 'complete',
    size,
    says,
    enters: heard.enters,
    leaves: heard.leaves,
    fields:
      innerWidth < 20 || innerHeight < 20
        ? []
        : fields.map((field) => ({
            type: field.type,
            autocomplete: (field.getAttribute('autocomplete') ?? '').toLowerCase(),
            words: words(field.name, field.id, field.ariaLabel, field.placeholder, field.title, ...labels(field)),
            longest: field.maxLength,
            isEmpty: field.value === '',
            isReadOnly: field.readOnly,
            isFaint: visibility(field) === 'faint',
            form: field.form ? forms.indexOf(field.form) : -1,
          })),
    forms: forms.map((form) => ({
      words: words(
        form.getAttribute('name'),
        form.getAttribute('id'),
        form.getAttribute('class'),
        form.getAttribute('action'),
        form.getAttribute('role'),
        ...[...form.querySelectorAll('button, input[type="submit"]')].map(
          (button) => button.textContent || button.getAttribute('value'),
        ),
      ),
      sendsTo: sendsTo(form),
    })),
  };

  const fill: Found['fill'] = ({ at, text, origins: allowed, sendsTo: approved }) => {
    const field = fields[at];
    const isStillIt = (): boolean =>
      field !== undefined &&
      field.isConnected &&
      field.ownerDocument === document &&
      origins().every((origin) => allowed.includes(origin)) &&
      sendsTo(field.form) === approved;
    if (!field || !isStillIt()) return 'changed';
    // Such as from the time before, when the browser cut the connection on the way.
    if (field.value === text) return 'typed';
    heard.isRight = () => sendsTo(field.form) === approved;
    heard.last = Date.now();
    field.focus();
    // The page hears of that at once, and can do anything.
    if (focused() !== field || !isStillIt()) return 'changed';
    const before = field.value;
    if (before !== '') field.select();
    document.execCommand('insertText', false, text);
    return field.value === '' ? 'changed' : field.value === before ? 'kept' : 'typed';
  };

  const now: Found['now'] = (all) => {
    const filled = all.map((at) => fields[at]);
    const last = filled.at(-1);
    const button = last?.form ? buttonOf(last.form) : undefined;
    return {
      isEmpty: filled.some((field) => !field?.isConnected || field.value === ''),
      isHeldBack: button?.matches(':disabled') ?? false,
      sendsTo: sendsTo(last?.form ?? null),
      enters: heard.enters,
      leaves: heard.leaves,
    };
  };
  const press: Found['press'] = ({ at, sendsTo: approved, enters }) => {
    const last = fields[at.at(-1) ?? -1];
    if (!last || heard.enters !== enters) return false;
    // Enter in the button sends the form too.
    const isReady = (): boolean => {
      const active = focused();
      return active === last || (active !== null && last.form !== null && active === buttonOf(last.form));
    };
    if (!isReady()) last.focus();
    if (!isReady()) return false;
    heard.due++;
    heard.before = enters;
    heard.isRight = () => sendsTo(last.form) === approved;
    return true;
  };
  return { look, fill, now, press };
}
