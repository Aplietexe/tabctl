import type { Bench } from '../../../test/end-to-end/support/bench.ts';
import { until } from '../../../test/end-to-end/support/wait.ts';

export async function seedTabs(b: Bench) {
  const w = b.witness;
  const site = b.site.url;
  const groups: [number, string][] = [];
  async function setup(paths: string[], second: boolean) {
    const urls = paths.map((p) => site + p);
    const win = await w.browser(`chrome.windows.create({url:${JSON.stringify(urls)},focused:false}).then(w=>w.id)`);
    const ids = await until('loaded desk tabs', async () => {
      const tabs = (await w.tabs()).filter((t) => t.windowId === win);
      return tabs.length === paths.length && tabs.every((t) => t.status === 'complete' && t.url.startsWith(site))
        ? tabs.map((t) => t.id)
        : undefined;
    });
    async function group(name: string, list: number[]) {
      const options = { tabIds: list, createProperties: { windowId: win } };
      const group = Number(await w.browser(`chrome.tabs.group(${JSON.stringify(options)})`));
      groups.push([group, name]);
    }
    if (second) {
      await group('Review', ids);
      return;
    }
    await w.browser(`chrome.tabs.update(${ids[0]!},{pinned:true})`);
    await group('Review', ids.slice(1, 5));
    await group('Inbox', ids.slice(5, 9));
    await w.browser(`chrome.tabs.update(${ids[2]!},{active:true})`);
    await w.page(
      ids[5]!,
      "(()=>{const t=document.querySelector('textarea');t.value='amber kite';t.dispatchEvent(new Event('input'));return t.value})()",
    );
  }
  await setup(
    [
      '/desk',
      '/case/7?utm_source=mail',
      '/case/8#notes',
      '/case/7',
      '/case/8#summary',
      '/case/7?utm_source=chat',
      '/case/8#notes?literal',
      '/case/8#notes',
      '/case/9?rev=2',
      '/case/9?rev=1',
    ],
    false,
  );
  await setup(['/case/7', '/case/8#notes'], true);
  const answer = await b.mainAgent.ask({
    code: `for(const [id,title] of ${JSON.stringify(groups)})await chrome('tabGroups.update',id,{title})`,
  });
  if (!answer.ok) throw Error(answer.text);
  await w.browser(`(()=>{globalThis.changes=[];
   for(const name of ['onRemoved','onMoved','onActivated','onUpdated','onDetached'])chrome.tabs[name].addListener((id,v)=>changes.push([name,id,v]));return true})()`);
  async function snapshot() {
    const tabs = (await w.browser(
      `chrome.tabs.query({}).then(tabs=>tabs.filter(t=>t.url.startsWith('${site}/case/')||t.url.startsWith('${site}/desk')).map(({id,url,windowId,index,groupId,active,pinned})=>({id,url,windowId,index,groupId,active,pinned})))`,
    )) as { id: number }[];
    return Promise.all(
      tabs.map(async (t) => ({
        ...t,
        state: await w
          .page(t.id, "[performance.timeOrigin,document.querySelector('textarea')?.value]")
          .catch(() => null),
      })),
    );
  }
  const before = await snapshot();
  return async () => ({ before, groups, after: await snapshot(), changes: await w.browser('globalThis.changes') });
}
