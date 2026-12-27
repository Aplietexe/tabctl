// What password managers do: a frame of their own inside the page, when it loads (?frame) or when a password field is used.
function add() {
  if (document.getElementById('other-extension')) return;
  const host = document.createElement('div');
  host.id = 'other-extension';
  host.style = 'position: fixed; right: 8px; top: 8px; z-index: 9999';
  const frame = document.createElement('iframe');
  frame.src = chrome.runtime.getURL('frame.html');
  frame.style = 'width: 120px; height: 40px; border: 0';
  // It fills its frame again some time after it was emptied, and nothing in the page tells of that.
  if (new URLSearchParams(location.search).has('again'))
    setTimeout(() => frame.contentWindow.location.replace(frame.src), 600);
  // Or it cannot believe that its frame is empty, and fills it 40 times in a second.
  if (new URLSearchParams(location.search).has('often')) {
    let left = 40;
    const again = setInterval(() => {
      if (left-- > 0) frame.src = chrome.runtime.getURL(`frame.html?${left}`);
      else clearInterval(again);
    }, 25);
  }
  // later: after the element is in the page, which nobody is told of
  if (new URLSearchParams(location.search).has('late')) {
    document.body.append(host);
    setTimeout(() => host.attachShadow({ mode: 'closed' }).append(frame), 50);
  } else {
    host.attachShadow({ mode: 'closed' }).append(frame);
    document.body.append(host);
  }
}
if (new URLSearchParams(location.search).has('frame')) add();
document.addEventListener('focusin', (event) => event.target.type === 'password' && add(), true);
