// Two machines that know each other over SSH: `near`, where the agents and the updating command run, and `far`.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { NODE, OP } from '../../../src/command/pins.ts';
import { Agent } from '../../end-to-end/support/agent.ts';
import { newDisk } from '../disks.ts';
import { forget, newPerson, run, sudo } from '../person.ts';
import type { Ran } from '../person.ts';
import { Machine } from './machine.ts';
import type { World } from './machine.ts';

const PORT = 2023;

export function startSsh(): { stop(): Promise<void> } {
  const options = ['-o', 'MaxStartups=100', '-o', 'StrictModes=no'];
  const sshd = spawn('sudo', ['-n', '/usr/sbin/sshd', '-D', '-p', String(PORT), ...options], { stdio: 'ignore' });
  return {
    async stop() {
      sshd.kill();
      await run('sudo', ['-n', 'pkill', '-f', `sshd .*-p ${PORT}`]);
    },
  };
}

export class Pair {
  readonly near: Machine;
  readonly far: Machine;
  readonly #agents: Agent[] = [];
  readonly #world: World;

  constructor(number: number, world: World) {
    this.#world = world;
    this.near = new Machine('near', `near${number}`, world);
    this.far = new Machine('far', `far${number}`, world);
  }
  get machines(): readonly Machine[] {
    return [this.near, this.far];
  }

  /** Once. Each case starts with what is on the disks then. */
  async setUp(archive: string, address: string): Promise<void> {
    await Promise.all(this.machines.map((one) => this.#makeMachine(one)));
    const { near, far } = this;
    const key = await this.#good(near, 'ssh-keygen -q -t ed25519 -N "" -f .ssh/id_ed25519; cat .ssh/id_ed25519.pub');
    await this.#good(far, `echo '${key.trim()}' > .ssh/authorized_keys; chmod 600 .ssh/authorized_keys`);
    const host = `Host far\n  HostName 127.0.0.1\n  User ${far.user}\n  Port ${PORT}\n  StrictHostKeyChecking accept-new`;
    await this.#good(near, `echo '${host}' > .ssh/config`);
    const folder = path.basename(archive, '.tar.gz');
    await Promise.all(
      this.machines.map((one) =>
        this.#good(one, `tar -xf ${archive} && ./${folder}/tabctl setup --name ${one.name} && rm -r ${folder}`),
      ),
    );
    await this.#good(near, '.tabctl/bin/tabctl setup --machine far="ssh far"');
    await Promise.all(
      this.machines.map(async (one) => {
        await one.startBrowser(address);
        await one.endBrowser();
        await sudo('sync', '-f', one.home);
        await one.copyOfDisk('first');
      }),
    );
  }

  async #makeMachine(one: Machine): Promise<void> {
    await one.killEverything();
    await run('sudo', ['-n', 'umount', '-l', one.home]);
    await newPerson(one.user);
    await newDisk(one.disk, one.home, 'ext4', 2000, one.user);
    const { version } = process.versions.node === NODE.version ? NODE : { version: '' };
    await this.#good(
      one,
      `chmod 700 .; mkdir -m 700 .ssh; mkdir -p .tabctl/op/${OP.version}; chmod 700 .tabctl
       printf '#!/bin/sh\\necho "[]"\\n' > .tabctl/op/${OP.version}/op; chmod +x .tabctl/op/${OP.version}/op
       ${version && `mkdir -p .tabctl/node/${version}; cat > .tabctl/node/${version}/node < ${this.#world.repository}/node; chmod +x .tabctl/node/${version}/node`}`,
    );
  }
  async #good(one: Machine, script: string): Promise<string> {
    const { text, code } = await one.does(script);
    if (code) throw Error(`${one.user}: ${script}\n${text}`);
    return text;
  }

  /** Both machines as they were after `setUp`, with their browsers on. */
  async startAgain(address: string): Promise<void> {
    await this.#closeAgents();
    await Promise.all(
      this.machines.map(async (one) => {
        const first = path.join(this.#world.store, `${one.user}.first.img`);
        const copy = path.join(this.#world.store, `${one.user}.next.img`);
        await sudo('cp', '--reflink=always', first, copy);
        await one.startWith(copy);
        one.forgetHalts();
        await one.startBrowser(address);
      }),
    );
  }

  /** A harness with tabctl's tool. */
  async agent(on: Machine = this.near): Promise<Agent> {
    const connector = [`${on.home}/.tabctl/node/node`, `${on.home}/.tabctl/connector/mcp.ts`];
    const env = { PATH: process.env['PATH'] ?? '' };
    const agent = await Agent.start({ command: 'sudo', args: [...on.as(...connector)], env }, () => {});
    this.#agents.push(agent);
    return agent;
  }
  /** Any connection to the other machine, whoever opened it. New ones are possible at once. */
  async cutConnections(): Promise<void> {
    await run('sudo', ['-n', 'pkill', '-KILL', '-u', this.far.user, '-f', '^sshd']);
  }
  update(archive: string): Promise<Ran> {
    return this.near.does(`exec .tabctl/bin/tabctl update --from ${archive}`);
  }
  async killUpdater(): Promise<void> {
    await run('sudo', ['-n', 'pkill', '-KILL', '-u', this.near.user, '-f', 'command/main.ts update']);
  }

  async #closeAgents(): Promise<void> {
    await Promise.all(this.#agents.splice(0).map((agent) => agent.close()));
  }
  async remove(): Promise<void> {
    await this.#closeAgents();
    for (const one of this.machines) {
      await one.killEverything();
      await run('sudo', ['-n', 'umount', '-l', one.home]);
      await forget({ name: one.user, home: one.home, does: (script) => one.does(script) });
    }
  }
}
