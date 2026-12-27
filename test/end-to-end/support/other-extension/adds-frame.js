// What password managers do: a frame of their own in the page, when it loads (?frame) or when a password field is used.
function add() {
  if (document.getElementById('others-frame')) return;
  const host = document.createElement('div');
  host.id = 'others-frame';
  host.style = 'position:fixed;right:8px;top:8px;z-index:9999';
  const frame = document.createElement('iframe');
  frame.src = chrome.runtime.getURL('frame.html');
  frame.style = 'width:120px;height:40px;border:0';
  host.attachShadow({ mode: 'closed' }).append(frame);
  document.body.append(host);
}
if (/[?&]frame/.test(location.search)) add();
document.addEventListener('focusin', (e) => e.target.type === 'password' && add(), true);
