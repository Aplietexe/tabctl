// Does nothing. The tests ask this extension, from outside, what the browser says about its tabs.
// The listeners are there so that the browser starts it again after a restart.
chrome.runtime.onStartup.addListener(() => {});
chrome.runtime.onInstalled.addListener(() => {});
chrome.tabs.onUpdated.addListener(() => {});
// As the extension of a VPN does, it signs in at its own proxy.
chrome.webRequest.onAuthRequired.addListener(
  ({ isProxy, realm, url, tabId }, answer) => {
    if (!isProxy && realm === 'Test extension' && new URL(url).hostname === 'auth.localhost') {
      globalThis.answered = tabId;
      return answer({ authCredentials: { username: '', password: '' } });
    }
    answer(isProxy && realm === 'The VPN' ? { authCredentials: { username: 'vpn', password: 'of the person' } } : {});
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking'],
);
