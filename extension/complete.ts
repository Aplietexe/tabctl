/** Connecting before a tab has its first page makes later commands hang in Vivaldi. */
export async function complete(tab: number): Promise<void> {
  if ((await chrome.tabs.get(tab)).status === 'complete') return;
  await new Promise<void>((done, fail) => {
    const stop = () => {
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
    };
    const updated = (id: number, change: { status?: string }) => {
      if (id !== tab || change.status !== 'complete') return;
      stop();
      done();
    };
    const removed = (id: number) => {
      if (id !== tab) return;
      stop();
      fail(Error(`No tab with id: ${tab}.`));
    };
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    // it may have become complete between the question and the listener
    void chrome.tabs.get(tab).then(({ status }) => updated(tab, status ? { status } : {}), fail);
  });
}
