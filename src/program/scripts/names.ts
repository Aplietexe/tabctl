import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'playwright-core';
import type { Became } from '../../shared/facts/job.ts';
import { kindOf } from '../relay/inside.ts';
import { textOf, withLine } from './code.ts';
import type { Membrane } from './membrane.ts';
import type { Script } from './script.ts';

export interface Look {
  readonly find?: string | RegExp;
  readonly from?: string | number;
}
export interface Tools {
  open(script: Script, url: string, options: { readonly pastWarning?: boolean }): Promise<Page>;
  look(script: Script, page: Page, wanted: Look): Promise<string>;
  tab(script: Script, name: unknown): Promise<Page>;
  tabs(script: Script): Promise<unknown>;
  chrome(script: Script, name: string, args: readonly unknown[]): Promise<unknown>;
  login(script: Script, page: Page, name?: string): Promise<void>;
  give(script: Script, file: unknown): Promise<string>;
  secret(script: Script, what: Page | string): void;
  keep(script: Script, page: Page, hours: number | undefined): void;
  store(script: Script): object;
  log(script: Script, values: readonly unknown[]): void;
}

export type Names = Readonly<Record<string, unknown>>;

export function namesFor(
  script: Script,
  tools: Tools,
  membrane: Membrane,
  page: Page | undefined,
  context: object,
): Names {
  const as =
    <G extends readonly unknown[], T>(run: (...given: G) => T, call?: string, became: Became = 'unknown') =>
    (...given: G): T => {
      script.stopped.throwIfAborted();
      const asked = new Error();
      const made = run(...given);
      if (!(made instanceof Promise)) return made;
      const started = call === undefined ? undefined : { call, asked, became: () => became };
      return script.goesOn(withLine(made, asked), started) as T;
    };
  const acts = <G extends readonly unknown[], T>(
    run: (...given: G) => Promise<T>,
    ...called: [call?: string, became?: Became]
  ) =>
    as(
      async (...given: G): Promise<T> => {
        script.mustRun();
        return run(...given);
      },
      ...called,
    );
  const pageIn = (value: unknown, what: string): Page => {
    const real = membrane.take(value);
    if (typeof real === 'object' && real !== null && kindOf(real) === 'Page') {
      const page = real as Page;
      if (page === script.blank) script.blank = undefined;
      script.uses(page);
      return page;
    }
    throw new TypeError(`${what} wants a page, such as ${what}(page).`);
  };
  const out = async (made: Promise<unknown>): Promise<unknown> => membrane.give(await made);

  const names: Record<string, unknown> = {
    open: acts(
      (url: unknown, options: unknown) =>
        out(tools.open(script, textOf(url), (options ?? {}) as { pastWarning?: boolean })),
      'open',
    ),
    look: acts((of: unknown, wanted: unknown) => tools.look(script, pageIn(of, 'look'), (wanted ?? {}) as Look)),
    tab: acts((name: unknown) => out(tools.tab(script, name))),
    tabs: acts(() => tools.tabs(script)),
    chrome: acts((name: unknown, ...args: unknown[]) => tools.chrome(script, textOf(name), args), 'chrome', 'goes on'),
    login: acts(
      (of: unknown, name: unknown) =>
        tools.login(script, pageIn(of, 'login'), name === undefined ? undefined : textOf(name)),
      'login',
    ),
    give: acts((file: unknown) => tools.give(script, membrane.take(file))),
    secret: as((what: unknown) =>
      tools.secret(script, typeof what === 'object' && what !== null ? pageIn(what, 'secret') : textOf(what)),
    ),
    keep: as((of: unknown, hours: unknown) => {
      script.mustRun();
      tools.keep(script, pageIn(of, 'keep'), hours === undefined ? undefined : Number(hours));
    }),
    log: as((...values: unknown[]) => tools.log(script, values)),
    sleep: as((ms: unknown) => sleep(Number(ms), script.stopped)),
    context: membrane.give(context),
    files: [...script.order.files],
    fs,
    require: createRequire(import.meta.url),
    store: tools.store(script),
    ...script.timers.names,
    ...(page && { page: membrane.give(page) }),
  };
  return names;
}

const sleep = (ms: number, stopped: AbortSignal): Promise<void> =>
  new Promise((done, failed) => {
    const timer = setTimeout(done, ms);
    stopped.addEventListener('abort', () => {
      clearTimeout(timer);
      failed(stopped.reason);
    });
  });
