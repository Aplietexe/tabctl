// An agent as the person's harness has it: the command comes from the file that `tabctl setup` wrote for Claude Code, and it
// is started as that starts it.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { Agent } from '../../end-to-end/support/agent.ts';
import type { Ask, Said } from '../../end-to-end/support/agent.ts';
import { reason } from '../../end-to-end/support/wait.ts';
import { checked } from '../../../src/shared/reach.ts';
import { list, object, text } from '../../../src/shared/wire-in.ts';
import type { Site } from './site.ts';

const settings = object({ mcpServers: object({ tabctl: object({ command: text, args: list(text) }) }) });

export function startAgent(env: Readonly<Record<string, string>>, heard: (said: Said) => void): Promise<Agent> {
  const file = path.join(homedir(), '.claude.json');
  const found = checked(settings, JSON.parse(readFileSync(file, 'utf8')))?.mcpServers.tabctl;
  if (!found) throw new Error(`${file} has no tabctl`);
  return Agent.start({ command: found.command, args: [...found.args], env: { ...env } }, heard);
}

export const js = (value: string): string => JSON.stringify(value);

/** A script that the site sees run, and that says in which version it did. */
export const counted = (site: Site, name: string): string =>
  `await fetch(${js(`${site.url}/ran?name=${name}`)});
   return 'ran in ' + /versions.([\\d.]+)/.exec(process.argv[1])[1]`;

interface Sent {
  readonly name: string;
  readonly text: string;
  readonly ok: boolean;
}

/**
 * Agents work while `work` goes on: one that is there already asks all the time, and new ones come and ask their first
 * thing. Gives back every answer.
 */
export async function askingAllTheTime(
  { site, on, agent, start }: { site: Site; on: string; agent: Agent; start: () => Promise<Agent> },
  round: string,
  work: () => Promise<void>,
): Promise<readonly Sent[]> {
  let over = false;
  const sent: Promise<Sent>[] = [];
  const send = (from: Agent, name: string): Promise<Sent> => {
    const ask: Ask = { code: counted(site, name), on };
    const answer = from.ask(ask).then(
      ({ text: words, ok }) => ({ name, text: words, ok }),
      (error: unknown) => ({ name, text: reason(error), ok: false }),
    );
    sent.push(answer);
    return answer;
  };
  const open = (async () => {
    for (let i = 0; !over; i += 1) {
      void send(agent, `${round}-open-${i}`);
      await new Promise((later) => setTimeout(later, 500));
    }
  })();
  const coming = (async () => {
    for (let i = 0; !over; i += 1) {
      const one = await start();
      await send(one, `${round}-new-${i}`);
      await one.close();
    }
  })();
  await work().finally(() => {
    over = true;
  });
  await Promise.all([open, coming]);
  return Promise.all(sent);
}
