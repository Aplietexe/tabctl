// What a test with pairs of machines needs: disks made of files, a server for SSH, a web site, and the repository where
// every user of this computer can read it. All of it is gone at the end.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import type { BrowserKind } from '../../../src/shared/names.ts';
import { detach, newStore } from '../disks.ts';
import { sudo } from '../person.ts';
import type { World } from './machine.ts';
import { Pair, startSsh } from './pair.ts';
import { startSite } from './site.ts';
import type { Site } from './site.ts';

const REPOSITORY = path.resolve(import.meta.dirname, '../../..');

export class Stage {
  readonly site: Site;
  readonly pairs: readonly Pair[];
  readonly #work: string;
  readonly #world: World;
  readonly #ssh: ReturnType<typeof startSsh>;

  private constructor(work: string, world: World, site: Site, pairs: number) {
    this.#work = work;
    this.#world = world;
    this.#ssh = startSsh();
    this.site = site;
    this.pairs = Array.from({ length: pairs }, (_, i) => new Pair(i, world));
  }

  static async make(kind: BrowserKind, pairs: number): Promise<Stage> {
    const work = mkdtempSync('/var/tmp/tabctl-updates-');
    chmodSync(work, 0o755);
    const repository = path.join(work, 'repository');
    for (const one of ['src', 'scripts', 'test', 'package.json'])
      cpSync(path.join(REPOSITORY, one), path.join(repository, one), { recursive: true });
    copyFileSync(process.execPath, path.join(repository, 'node'));
    const halts = path.join(work, 'halts');
    mkdirSync(halts);
    copyFileSync(path.join(import.meta.dirname, 'halt.ts'), path.join(halts, 'halt.ts'));
    chmodSync(halts, 0o777);
    mkdirSync(path.join(work, 'releases'));
    const me = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim();
    const store = await newStore(path.join(work, 'disks'), me);
    // Without it no server for SSH starts.
    await sudo('mkdir', '-p', '/run/sshd');
    return new Stage(work, { kind, store, halts, repository }, await startSite(), pairs);
  }

  /** For archives that every machine can read. */
  get releases(): string {
    return path.join(this.#work, 'releases');
  }
  get halt(): string {
    return path.join(this.#world.halts, 'halt.ts');
  }

  /** `old`: what every machine has at first. */
  async setUp(old: string): Promise<void> {
    await sudo('chmod', '-R', 'a+rX', this.#world.repository, this.releases);
    await Promise.all(this.pairs.map((pair) => pair.setUp(old, `${this.site.url}/page`)));
  }

  async close(): Promise<void> {
    this.site.close();
    const removed = await Promise.allSettled(this.pairs.map((pair) => pair.remove()));
    await this.#ssh.stop();
    for (const result of removed) if (result.status === 'rejected') throw result.reason;
    await detach(this.#world.store);
    await sudo('rm', '-rf', this.#work);
  }
}
