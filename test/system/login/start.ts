// What the checks of login() share: a browser, a made-up vault, and the little of the program that login() needs.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before } from 'node:test';
import type { Page } from 'playwright-core';
import { NotSignedIn, openLogin } from '../../../src/program/login/login.ts';
import { openVault, type Vault } from '../../../src/program/login/vault.ts';
import type { Around } from '../../../src/program/seams.ts';
import { Name, newMark, render, write } from '../../../src/shared/answer.ts';
import { type Fact, sayAll } from '../../../src/shared/facts.ts';
import type { LoginFact } from '../../../src/shared/facts/login.ts';
import type { BrowserKind, JobId, TabId } from '../../../src/shared/names.ts';
import { type Agent, firstPage, startAgent } from '../../harness/agent.ts';
import { LIMIT } from '../../harness/patience.ts';
import { recordFailures } from '../../harness/record.ts';
import { type Host, LoginSite } from './site.ts';

const KIND: BrowserKind = process.env['TABCTL_TEST_BROWSER'] === 'vivaldi' ? 'vivaldi' : 'chrome';
export const VIVALDI = KIND === 'vivaldi';
export { LIMIT, SLOWER } from '../../harness/patience.ts';
export const ADA = { user: 'ada@uni', password: 'correct "horse" & battéry', code: '246813' };

/** What came of one login(). */
export interface Done {
  readonly facts: readonly LoginFact[];
  /** Undefined: it did not fail. */
  readonly error: string | undefined;
  /** What the agent reads. */
  readonly text: string;
}

interface Settings {
  readonly name?: string;
  readonly stopped?: AbortSignal;
  readonly vault?: (vault: Vault) => Vault;
  readonly secret?: (text: string, tab: TabId) => void;
}

export interface World {
  readonly agent: Agent;
  readonly site: LoginSite;
  login(page: Page, settings?: Settings): Promise<Done>;
}

const OP = path.join(import.meta.dirname, '../../end-to-end/support/site/op.ts');

/** As the stand-in for 1Password's tool reads them. */
const saved = (site: LoginSite) => {
  const at = (host: Host) => [site.url(host, '/')];
  return [
    { id: 'uni', title: 'University', ...ADA, urls: at('uni.localhost') },
    { id: 'plain', title: 'Plain', ...ADA, urls: at('uni.test') },
    { id: 'one', title: 'Shop one', user: 'one', password: 'one one one', urls: at('shop.localhost') },
    { id: 'two', title: 'Shop two', user: 'two', password: 'two two two', urls: at('shop.localhost') },
    { id: 'bare', title: 'Without a code', user: 'bob', password: 'bob bob bob', urls: at('bare.localhost') },
  ];
};

/** Answers at once, without a program of its own for every question. */
export const inMemory = (here: World) => (): Vault => ({
  list: async () => [
    { id: 'uni', vault: 'v', name: 'University', user: ADA.user, addresses: [here.site.url('uni.localhost', '/')] },
  ],
  password: async () => ADA.password,
  code: async () => ADA.code,
});

/** One browser for a whole file. */
export function oneWorld(pages: Parameters<typeof LoginSite.start>[0]): World {
  const here = {} as { agent: Agent; site: LoginSite; login: World['login'] };
  before(async () => {
    here.site = await LoginSite.start(pages);
    // login() gives up when a browser takes long to answer, and says so.
    const url = here.site.url('evil.localhost', '/');
    here.agent = await startAgent(KIND, { url, lateAtMost: 700 });
    await firstPage(here.agent, url);
    const { browser, test } = here.agent;
    process.env['TABCTL_HOME'] = test.home;
    writeFileSync(path.join(test.home, 'login.json'), JSON.stringify({ key: 'made up' }));
    const file = path.join(test.home, 'logins.json');
    writeFileSync(file, JSON.stringify(saved(here.site)));
    const real = openVault(() => [process.execPath, OP, file]);
    here.login = async (page, { name, stopped, vault = (same: Vault) => same, secret = () => {} } = {}) => {
      const facts: Fact[] = [];
      const script = {
        job: 'job-aaaa' as JobId,
        stopped: stopped ?? new AbortController().signal,
        tell: (fact: Fact) => void facts.push(fact),
      };
      const around: Around = {
        browser,
        userOf: () => script,
        nameOf: (tab) => Name.tab(`here/${KIND}`, tab),
        isSecret: () => false,
        gives: () => {},
        secret,
      };
      const error = await openLogin(around, vault(real))
        .login(script, page, name)
        .then(
          () => undefined,
          (why: unknown) => (why instanceof NotSignedIn ? 'nobody is signed in' : String(why)),
        );
      const own = facts.filter((fact) => fact.about === 'login');
      return { facts: own, error, text: render({ parts: write(sayAll(own), (text) => text) }, newMark()) };
    };
  }, LIMIT);
  recordFailures(() => here.agent?.test);
  after(async () => {
    here.site?.stop();
    await here.agent?.test.stop();
  });
  return here;
}
