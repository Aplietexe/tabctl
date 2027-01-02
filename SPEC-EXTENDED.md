# tabctl: extended spec

For whoever builds tabctl. [SPEC.md](SPEC.md) says what it must do and wins over this page. Here are the details that only showed up while a prototype was built and tested, and then tabctl itself.

The person the tool is for has not read this page, so it asks for nothing new. What it does not mention is open, not forbidden.

- A line without a label follows from a promise in the spec.
- **Seen** is something a browser, Playwright or a harness did in December 2026 (mostly Chrome 158 and 159, Playwright 1.66.1). A new version can change it.
- **Worked** is how the prototype did it. It is one way, not a requirement. The few that have no test of their own say so.

## 1. Extension and program

- **Seen:** messages to the extension above 1 MB do not arrive. **Worked:** parts of 250,000 characters.
- A program that stopped answering is replaced without the person. **Worked** (no test): a ping every 5 s, and a new program after 24 missed answers. It counts missed answers, not time, because time also passes while a laptop sleeps.
- **Worked** (no test): if the browser does not answer the program's first question in 5 s, the program ends and the extension starts another. If the connection drops, the extension connects again after 1 s. A 30-second alarm does the same after the browser has put the extension to sleep.
- **Worked:** one program per profile. A new one ends a leftover of the same profile. The prototype ends whatever has the process number in the old file, and after a power cut that number can belong to another program of the person. Make sure first.
- The file that says how to reach a program can be half written, or left over from a program that ended. Only the person's own account may read it, because it holds the key.
- The program's log has no page text and no passwords, and nothing about the person's own tabs and downloads.

## 2. Names of machines, Chrome profiles and tabs

- Recognise a profile by something that does not change, such as a random number that the extension keeps. **Seen:** a new profile starts without a name and the browser gives it one later. The prototype then took it for a second profile and refused the names it had given before.
- Two profiles can have the same name. The later one gets its folder added to its name.
- **Seen:** the browser keeps the names in `Local State`, and the extension's own data shows which profile folder it is in. On Windows and macOS the prototype could not find a data folder in an unusual place.
- Agents copy names as they saw them: `[mac/chrome:812 "Inbox"]` works like `mac/chrome:812`. `chrome(…)` takes them wherever the browser wants a tab number.
- An agent can only target Chrome. If a short tab name can mean several machines or profiles, nothing runs and the answer lists the full names.
- **Seen:** tab numbers skip ahead by about 50 after a crash. But a browser that is killed in its first 10 seconds has not saved how far it had counted, and the next one gives the same numbers again. So tabctl writes down which process of the browser its names are from. If another tab has the number of an old name, the first script that uses it does not run and is told. New tabs of scripts never get such a number.

## 3. Connecting to a tab

- **Seen:** without `Emulation.setFocusEmulationEnabled`, the first click hangs and keys get lost.
- **Seen:** hidden tabs draw 2–3 times a second, except in Chrome on the Mac, and Playwright waits for them to draw. Ten clicks took 15–20 s. **Worked:** a 16×16 `Page.startScreencast`, with every frame confirmed: 0.4–0.8 s.
- **Worked:** `autoDiscardable: false` on agents' tabs, so the browser does not unload one and lose what was typed.
- Two scripts that need the first agents' window at the same moment get the same one.
- While a tab is being connected it can close, ask something, or open another. A closed one must not come back as open. A question must be answered and told, or the page that opened the tab stops too.
- **Seen** in Chrome on Windows. On 3 of 4 starts on a slow machine the first new window asked a question before the debugger was there.
  - Chrome may dismiss the question before the debugger sees it. An entry in the browser log tells which kind of dialog was suppressed. A closing event alone can tell us only that Chrome cancelled it. Neither gives us the text. A dialog that was left open can block both the new tab and its opener.
  - **Worked** in Chrome: setting off for another address closes the box, as with Cancel. If that request gets an empty reply (204, through `Fetch`), the page stays and goes on, and its server hears nothing.
  - When several windows ask at once, closing one can cancel a question in another. The browser tells of the Cancel even if it never said what the page asked.
  - `Performance.getMetrics` tells the two apart: a page that is busy with a script answers it, one with a box does not.
- **Seen:** a window that is only there for a download can be refused its page, and be gone, before the debugger is there: on a slow Windows one of ten. Then the debugger never says that the page started a download, and nobody can tell whose the file is.
  - **Worked:** the extension tells of the window before anything else about it, also when it is gone already. From the refusal and the new entry in the browser's list of downloads the program makes the missing word.
- **Seen:** when Chrome brings back a page that it had kept, it names the page's frames of other sites before it says that the page has changed. Playwright throws away all frames when the page changes. With some ms between the two, as on a slow Windows, it lost these frames for good. **Worked:** it hears of them after the page.
- Chrome sends input to the frame under the pointer. When the pointer crosses a frame boundary, the page around that frame also needs the movement at the edge.
- **Seen:** browsers throw away the mouse and the keys until a page has begun to draw, without an error. The third `requestAnimationFrame` of the page comes late enough. Its first paint does not do as a sign: a window out of sight has none.
- **Seen:** after a key or a click, browsers draw before the page's timers and messages run, whatever their priority. So a question to the page after each key costs a frame, 16.7 ms. **Worked:** ask at most ten times a second.
- **Seen:** a window that a page opens starts with an empty document. When the real one is of the same site, the browser keeps the window's script worlds and does not run `addScriptToEvaluateOnNewDocument` again. What they listened to on `navigation` stays, what belonged to the document is gone. **Worked:** our own world looks for a new document whenever the program speaks to it, which it does after each `Page.frameNavigated`.
- **Seen** in Chrome: a mouse press in the tab in front of a window brings that window over all others, and a tab that a page opens is in front of its window. **Worked:** put our own page back in front of the agents' window as soon as the new tab is connected. Its page hears nothing of it, because focus emulation is on by then. For the person's own tabs, give the front back at once: 5–10 ms.
- **Letting go of unused tabs. Worked:** after 60 s without use, if no script runs in that browser and nothing listens to the tab. Connecting again took 19 ms. Playwright then needs its setup commands sent again, and it must be told which frames, frame sessions and script worlds are gone. **Seen:** it waits for ever for a frame that went away unnoticed.
- **Other extensions. Seen:** Chrome cuts the connection as soon as a page holds another extension's frame. **Worked:** in tabs agents use, such frames stay blank or are taken out before they load. If one gets through, connect again.
- **Seen:** when the extension reloads, the browser closes the extension's own pages. In the prototype one of them marks the agents' window, so it has to be put back.
- After a restart, the browser brings tabs back some seconds late and under new numbers. **Worked:** for 2 minutes, a tab in the agents' window with the same address is taken back. It is connected only when an agent uses it.

## 4. Keeping the person's app in front

- On macOS, Windows and X11 a helper watches which app is in front while agents work. If a popup brings Chrome over that app, the helper gives the focus back. A click or keyboard switch by the person takes priority.
  - **Seen:** the system's own message about a change of focus never arrived in `osascript`. The helper checks the front window itself.
  - **Seen on Windows:** the browser's own window can be in front by itself for a moment, and a click on it is no click beside the window in front: the person was taken out again, in about 1 of 12 runs. Whoever held the button to select something in their app while the browser came up counted as going there, and the browser stayed over their app each time. So only the moment counts in which the button goes down. Alt alone does not count, because AltGr is Alt and Ctrl, and writes `@` on many keyboards. Command alone does not either.
  - **Seen on macOS:** `activateWithOptions` can take effect up to 0.5 s after it was called. A person who had clicked into Chrome meanwhile was thrown out, in 3 of 8 tries. **Worked:** when the app before comes back after a click on the browser, the browser is brought to the front again. That takes about 0.1 s.
  - **Seen on macOS:** a click on an app that is not in front only brings it there. The page never hears of it.
  - **Windows.** The helper snapshots the existing windows before creation. If the same other app still has focus and exactly one new Chrome window has the agents' title, it puts that window behind the older windows of the same process without activating it.
  - **X11.** One pure function decides what is in front, [core/front.ts](src/core/front.ts). The helper tells it what the X server says, in the server's order, and does what it orders.
    - **An act of an agent** is a press or its release. Its window is found by the title of its tab, and closed for the keyboard first (the input flag of `WM_HINTS`). If no title fits, or several do, all of those windows are. The agent waits until the X server has that. The window opens again when Chrome and the window manager have done all that came before the end of the act, or after 0.3 s if an act takes that long.
    - **What a page opens later** nobody can foresee. The extension reports it with the time that Chrome gives it. The first request for a window that is not older than that belongs to it, also when the report comes after the request. The person gets their window back.
    - **A window that a page opened** is never what a link in another app or the tab search leads to. So whatever Chrome wants of it by itself is its page's doing, such as `popup.focus()`.
    - **Everything else is the person's**: a click, a window from a list, a switch by the keyboard, a notification, a link. While a menu or a switch by the keyboard holds the keys, nothing is closed. If the window in front is gone, or the desktop is another one, what the window manager chooses next is no choice of the person's.
    - **How it knows what is done.** The window manager gets a request to move a window of ours, and Chrome a `_NET_WM_PING`. Both answer in their turn. **Seen:** 0.03–0.5 ms for the window managers, up to 5 ms for KWin, and in 96 runs no request of Chrome came after its answer.
    - Windows that an agent raised go back to where they were. No keys are read. If the helper dies it is started again, up to five times, and opens the windows that the one before had closed.
  - **Seen on X11**, with Chrome 159:
    - A press in the tab in front makes one request, 0.3–1.1 ms after the command. A tab that a page opens makes two, a window three, and that window can get the keyboard before its first request.
    - The file window of a page keeps the keyboard while an agent acts in the same Chrome window.
  - **Seen of window managers.** The imitated screen in `test/unit/core/front-world.ts` behaves like this.

    | | Openbox | Xfwm4 | KWin (X11) |
    |---|---|---|---|
    | Chrome wants a window that is closed for the keyboard | It comes up, without the keyboard | The same | Nothing happens |
    | A taskbar, or the helper, wants a window | It comes up with the keyboard | The same | The same, also on another desktop, and the person is taken there |
    | Chrome wants a window on another desktop | Nothing happens | It comes to this desktop | The person is taken to that desktop, unless the window is closed |
    | The window in front goes | The one used last is next | The highest is next | The one used last is next |
    | A window is to go under another | It goes under all of them | It goes right there. If it had the keyboard, the highest window gets that | It goes right there, and keeps the keyboard |
    | A switch by the keyboard | Leaves out what is closed | The same | The same |

## 5. Not being recognised

- **Seen:** `Runtime.enable` changes how the page's console behaves, and bot checks look for it. A script that listens to the console needs it, and so does one that listens to page errors. Playwright also asks for it, to learn a page's script worlds. **Worked:** find those another way: look up a node without naming a world, and its handle carries the number of the page's own.
- **Seen:** Playwright's `setContent` learns from a console message that it is done, so without `Runtime.enable` it never does. **Worked:** a version of our own.
- **Seen:** without `Runtime.enable`, the browser puts the function of `Runtime.addBinding` only into script worlds that are there. So each new document needs it again, and by the name of a world that takes a `Runtime.removeBinding` first. What any document of the tab says between the two commands is lost without an error: 3 of 186 times. **Worked:** by the number of the world (`executionContextId`). The other worlds then keep theirs.
- **Worked:** let a page's workers go at once, because staying connected to them can show. Leaving them out with a filter stopped them from starting.
- **Seen:** Playwright marks everything it runs as if a person had just clicked, and then pages may open windows. Opening and reading a page are not clicks. **Worked:** `userGesture: false`.
- **Seen:** the debugger's virtual key for passkeys (`WebAuthn.addVirtualAuthenticator` with `enableUI: false`) says no in the browser's own words, and leaves something behind. Once a page's request has met such a key, the browser opens no window for a passkey in that document any more, also not for the person after the agent has gone. A Mac then says no at once, Linux nothing at all, until the page is loaded again. With `enableUI: true` the browser's window opens. **Worked:** end the call while the browser is still reading what the page gave, and use the key only where nobody can know whether the browser would like that.
- Chrome can report a call to an unchanged browser function through a debugger breakpoint. In a secure top-level document tabctl starts watching clipboard, media and sign-in calls while the page loads. Other checks can wait for a click. Pausing the first script during setup left frames in other tabs half loaded on all three systems, even after the page resumed.

## 6. Running scripts

- **Worked:** `code` can be an expression or a list of statements.
- Errors show the line of the script that failed. **Worked:** lines from inside the program and Playwright are left out.
- `context` is one object for all scripts. What one sets or hears there applies only to its own tabs, also those it opens later. Cookies and whatever else the whole browser shares are the exception.
- A listener that fails is told to its agent.
- **Two clicks at once. Seen:** Playwright checks in the page what a click will hit, and has one place for that in each frame. With two clicks at once the second takes the place of the first, one of them never arrives, and both are reported as done. **Worked:** one after the other in each tab.
- **Functions of a script in its page. Seen:** when Playwright hears that a script world is gone, it drops the answer that is on its way there, and the page waits for ever. So say it only when it is true. When it takes back a start script, it does not wait until the functions handed to it are out of the page.
- **Stopping. Seen:** refusing a stopped script's commands also cut off Playwright's own preparations, and 8 of 15 tabs were unusable afterwards. **Worked:** all of a script's Playwright operations share one abort signal: 15 of 15. Its listeners go, and requests it was blocking go on.
- **Endless loops. Worked:** a second thread notices after 10 s, finds the script and the line with Node's debugger, and ends that script. In Node's own timers this crashes the whole program.

## 7. Jobs and answers

- The connector gives a job its number before sending it. If the answer gets lost, the agent already has the number.
- A job is on disk before its script starts.
- Notes are counted, so an agent that collects a job again gets only what it has not seen. **Worked:** `job-57ab@3`.
- If a listed job was running when the browser closed, say that it ended, not that it runs. Say how far it got and name the files that were finished.
- A finished script's answer goes out only when its last look at the page, new windows, PDFs and files are done.
- The copy on disk leaves out the script, and the line of it that an error quotes: either can hold a password.
- **Worked:** pictures come back as pictures. Long texts inside an object are written out as they are, not with `\n` in them.
- Lists of text that are cut say how much was left out. The prototype silently drops server refusals after the third, and waiting requests after the third or fourth.
- Copies that tabctl makes on the way, and that no agent was given, go when the job does. The prototype never removes them.

## 8. Reading a page

- **When is it ready? Worked:** `open` waits until the length of the text has hardly changed for 0.5 s and no document, script or data request is open. Pages with under 40 characters get 3 s, but not a PDF, a picture or plain text, into which nothing more comes. Pages that never stop loading count as ready after 2 s with the same text, if they have more than 200 characters: "Loading…" is not a finished page. It ends at 10 s.
- **Parts closed to scripts. Worked:** the browser hands them over, and they are opened only in Playwright's own script world.
- **Hidden text. Worked:** texts of 25 characters or more that are transparent, tiny, clipped, off the page or in the colour of the background. A text that is also visible somewhere else does not count.
- **Seen:** Playwright's view turns line breaks in a text box into spaces. The prototype puts them back.
- **Worked:** parts of 12,000 characters; at most 5,000 for `find`, with a note of how many lines matched; long lines cut around the match.
- A reference to something that is not on the page any more gives an error that says so.

## 9. What is different after an action

- **Worked:** the page is compared with what the agent last saw, or with a view taken before the first action if it has not seen it yet. Lines where only a reference changed do not count. At most 750 characters, or 1,500 if messages and dialogs need the space. A slice of a single `look` counts as seen when it contains consecutive whole lines including an element reference. Automatic page notices shorten query values longer than 80 characters. `page.url()` still gives the full address.
- Clicks made from inside the page count as actions, such as `evaluate(() => button.click())`. Playwright does not know about those.
- **Seen:** a field the browser refuses shows a bubble that is in no text or picture. **Worked:** `:user-invalid` and the field's `validationMessage`.
- Refused fields and open requests can only be asked for while the page exists, so before a script closes a tab.
- "Did not reach the server" is only for errors before there was a connection, such as an unknown name or a refused connection. All others may have gone through.
- "Its own site" means the same as for logins: `api.uni.edu` belongs to `www.uni.edu`.
- If the pages take too long to read, say that what changed is not known. **Worked:** 12 s for all of them.

## 10. Passwords and secrets

- In tabs agents use, a password is known from the moment it is typed or filled in, also if the page leaves at once, or later shows it as plain text. **Worked:** the extension listens to `input` and `change` there, and password fields are read again before an answer goes out.
- **Worked:** look for it as it is, as it looks inside JSON, and in saved addresses as it looks there.
- Short ones are taken out of what is said about the tab they were typed in, the others everywhere. The prototype does less: 3 characters or fewer are only covered in their field.
- No password reaches the disk in any other way either: the log, the saved list of tabs, or `store`. What an updating agent is shown is an answer too.
- In an update, passwords and secrets reach the new program without passing through a file and without leaving the machine.
- A tab marked secret stays so after an update. Its errors, questions and prints are left out too.

## 11. What comes from pages

- A page can send any message that tabctl's own part in the page can send. So only known messages pass, with only known values, and only a few per script. **Worked:** eight, then one line that says more were left out.
- Text from a page inside a line of tabctl: in quotes, without line breaks or control characters, cut short. **Worked:** 300 characters.
- The address of an app arrives whole, still in quotes. The prototype cuts it at 300 characters too, and then the agent cannot open it.
- Every line of a longer message gets the mark.

## 12. Windows of the browser

- **Printing. Worked:** copy the page at that moment, because many change back or close right after. The copy needs what the page's code alone does not hold: typed values (never passwords), drawings, styles made by scripts. `beforeprint` and `afterprint` still happen. Frames, new windows and PDFs can print too. After five prints in one script the prototype silently drops the rest.
- **Seen:** while a page stands in the print window, all pages in its process stand still. The browser throws away what is clicked or typed there, and says that all went well. Pages share a process when one opened the other.
- **Apps.** There are several ways in, and each needs its own answer. **Worked:** the `navigate` event for a link or script, a `frame-src` rule of the page for a frame, a session rule of the extension for a server that sends the browser on, and closing a new window that only leads to an app.
  - **Seen** on Linux: the browser's question appears a moment later and then stops clicks in that tab. The server's answer has to be refused before that.
  - **Seen:** if the tab goes back before the browser is done with the refused page, the error page arrives last. **Worked:** wait for `onErrorOccurred`.
  - After a redirect in a personal or newly opened tab the click can time out. The warning includes the address from Chrome and explains that a prompt may still be open.
- **Permissions. Seen:** allowing one does not answer a request that already waits. The prototype made the page go on by itself, but for that it replaced functions of the page, which a site can detect. Now the page has to be loaded again. **Seen**, in Chrome, with the first request still waiting: clicking again is enough for notifications, but location gets no answer and the clipboard is refused.
  - During setup the extension checks up to four scripts across the tab, each at most 1,048,576 characters. These can include external scripts and frames. Source stays in the extension. After leading comments, a direct first call can suggest an early request. Only for inline scripts up to 4,096 characters do we also consider a later call with a live browser object. Only an observed call is reported as such. The check neither holds the first script nor adds policy reports.
  - **Seen:** the browser notes when a page asks for the location or for notifications without a click. A [negative threshold](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/frame/performance_monitor.cc#L322-L336) includes requests of zero duration. Chromium [drops the default](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/inspector/inspector_session_state.h#L181-L190) of [−1](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/inspector/inspector_log_agent.cc#L80-L108) when saving the setting. With −2, a request for notifications in the first script was reported in all four trials in Chrome, up from none.
- Chrome can reject a file chooser before it would have opened, for lack of a user gesture. It logs a warning, sometimes twice for the same popup. Report one refusal per tab and timestamp. The agent can set the file input directly or listen for the chooser before clicking.
- **Newer file windows. Worked:** the older kind of file field does the choosing. What the page writes leaves as a download.
  - The page works on copies in a temporary storage bucket. The bucket expires at teardown or, after a crash, three minutes after its last renewal. Chrome controls physical deletion. Older folders with uncertain ownership are left alone.
- **Only sound of the screen. Seen:** Chrome says `NotSupportedError` to a page that asks for it. On a Mac it said `InvalidStateError` to every page behind instead, which nobody sees by hand. **Worked:** the page gets the first.
- **Folders. Seen:** the browser asks before it hands a whole folder to a page. **Worked:** file by file, with their relative paths, also in forms the page sends.
- **Warnings about a certificate or a site without https. Seen:** they refuse every command, also those already waiting. **Worked:** go back, and let the waiting commands fail with the reason. The connection is still there afterwards.
  - **Seen:** the browser's own way back passes over pages that nobody had touched. **Worked:** compare the address, and if it is another one, open the page of before.
  - **Seen** in Chrome: the question about missing https is a window over an empty page, which takes commands.
  - **Going on anyway. Worked:** the program asks the server itself and hands the browser the answers, for one host, in one tab. The browser stores the cookies. Another tab, and the person afterwards, are still warned.
- **Servers that ask for a name and a password. Seen:** without an answer, the page stays empty, and a picture, frame or worker waits for ever behind a window. **Worked:** the extension answers for tabs that scripts use, as with Cancel, and the page gets what the server sends then.
  - **Seen:** a page that was opened with a name and a password in its address cannot make relative requests: "Request cannot be constructed from a URL that includes credentials". The browser remembers the login, so the plain address works afterwards. Its history keeps the address without them.
  - **Seen:** after a restart Chrome can load an agent's tab before the program is there. The server's question then has no answer, and the page stays empty. **Worked:** the extension notes it and loads the page again at its first use.
  - Of a proxy the extension answers nothing: "Cancel" of one extension wins over the login of another, such as that of a VPN.
- When a script ends, every function it changed in a tab of the person is put back.

## 13. Files

- **Seen:** Chrome silently drops most downloads that a page starts after the first: 14 clicks gave 1 file.
- **Worked:** the page's download and the browser's are matched by the final address, in order. A download from a tab that closed at once belongs to the page that opened it.
- A file is complete when the browser says so **and** the copy worked.
- **Worked:** a folder for each job. A second file with the same name becomes `name (2)`.
- Paths in the answer are the ones on the agent's machine, also when the browser's machine writes them with `\`.
- **Seen:** the reason for holding a file back is in `danger`, such as `uncommon` or `unwanted`. **Worked:** look again after 1.5 s before telling the agent.

## 14. Logins

- **Worked:** hold on to the field itself, not to a way of finding it. If the page moves to another site, filling it in then fails.
- **Worked:** pages ask in one step or in several: user name, password, code. The code is fetched after the password was sent, because it is only valid for a short time.
- **Worked:** with several logins for a site, list their names and fill in nothing.
- Tell apart: nothing was filled in, only the user name was, the page still asks (with its message), the page does not ask any more, the page moved on before that could be seen.
- Before saying that a login is missing, look again. The prototype uses a list up to 10 minutes old and misses one that was just added.
- **Seen:** Playwright's `fill` gives the field the focus and then sends the text to whatever has it. Between the two, another site got the password. **Worked:** `document.execCommand('insertText')` in tabctl's own script world, in the same function that checks the address of the document and of all pages around it, the field, and where its form sends.
- **Seen:** a form gives its fields by their names, so `form.action` can be a field called "action". The browser's own getter gives the address.
- **Seen:** when a password field gets the focus, password managers put a frame into the page, and Chrome cuts the connection. The text may be there or not. Look again, and type only what is missing.
- **Seen:** while a form is being sent, Chrome answers nothing about its page until the next one is there.
- **Seen:** a page without any warning can take a script from a server that the browser warned of, after somebody went on there. That script reads the password too. So every answer that comes past a warning counts, not only that of the page. The browser remembers it for the whole site and in all tabs: `PaymentRequest.canMakePayment` says no there from then on.
- **1Password's tool 2.44, seen:** for a read-only key, `item get` needs `--vault`. `OP_CONNECT_HOST` and `OP_CONNECT_TOKEN` in its surroundings take the place of the key. With nobody at the other end it gives up after 30 s. **Read in its help and on its site:** without `--reveal` it leaves passwords out, and a family account has 1,000 requests a day.
- **Not tried yet, because it takes a real key:** the user name in `additional_information`, also for a login without one; the password and `totp` in the answer to `item get`; the list of a key for several vaults; the words for a key that was withdrawn and for too many requests; how long it takes.

## 15. Unused and closed tabs

- Two scripts that come back to the same closed tab get the same new one, not two.
- If the new tab timed out too, the message for the old name gives the newest one. No script runs.
- If opening it again fails, the message gives the reason.

## 16. Versions and updates

- **Worked:** every machine that is on gets the new files next to the old ones, every browser holds new scripts, every one confirms that it is still waiting, the files are replaced with the version number last, every browser switches.
- If the updater goes away before the switch, the waiting scripts run in the old version, at once. A machine that was already told to switch finishes it by itself.
- **Seen:** a file that got its name before its contents were safe was empty after a power cut, on ext4. The next update took it for the new Node. So everything is synced before it is named.
- If the program dies, in an update or not, the next one says which names in `store` are lost, that listeners ended, and that nobody knows any more what was marked with `secret`.
- If the connection breaks after the order to switch, whether that machine switched is unknown. Say so.
- A script that waited runs once, in the new version.
- **Worked:** the extension reloads only if its own files changed. **Seen:** without developer mode, the browser switches it off when it reloads.
- **Worked:** plain data in `store` was kept. Functions and page objects cannot move to a new program, and the agent is told.
- A machine that is off can keep its old version for months. That version still has to understand listing, collecting, stopping and being updated.

## 17. Harnesses and machines

- **Read, not tried:** some harnesses give up on a call after 60 s, and Claude Code refuses answers above 25,000 tokens. Hence the 50 s and the 20,000 characters.
- **Seen:** T3 Code drops the connector 2 minutes after a Codex reply and 30 minutes after a Claude reply, while the thread goes on.
- **Seen:** Antigravity blocks the tool until it has an allow rule. Codex's sandbox blocks a plain command, so the tool has to be a connector.
- **Seen:** with nothing said about "Verify you are human" boxes, Claude Code and Codex left them to the person. With one sentence they clicked them.
- **Worked:** one SSH connection per machine, kept open: 0.6 s for the first call, 5–6 ms after that.

## 18. Not solved

| What can still happen | What tabctl does |
|---|---|
| On X11 a click or key goes astray in the few ms in which something of an agent is in front | A tab or window that a page opens or focuses is in front for 2–25 ms, measured on three window managers. Then the person gets their window back. A click that lands in it in that moment counts as going there, because it looks like any other click. |
| On X11 the person leaves a window or a desktop in the very ms in which they get it back | It can bring them back once. They have to leave again. Nobody can take back a request that is on its way to the window manager. |
| On X11 the helper does not get to run for a second, or dies more than five times | The agent goes on without it. A press can then bring its window over the person's app, and it stays there. If the helper runs again, its next start puts right what is closed. |
| On X11 two things of a page and of the person fall in the same few ms | The person's own new window can be taken for the page's, or the other way round. In about 6 million random orders on an imitated screen, a promise was broken 3 times. |
| On X11 an agent clicks in a minimized window | Openbox and Xfwm4 show it again, without the keyboard. |
| On X11 a page of an agent brings a tab to the front that it opened earlier, and no click of the agent made it do so | The agents' window comes to the front and stays there. A person who picks that tab in Chrome's tab search makes the same request. |
| On X11 the person was in the agents' window, goes to another desktop and comes back | They are in the window of their own that they used last. |
| A redirect opens an app prompt, or a password manager interrupts the connection while a page asks a question | Reports the possible prompt and how to check the result. Chrome can leave the question open. The agent decides whether to retry. |
| A permission request runs before the connection or outside the startup check | Warns about possible clipboard, camera or microphone requests when there is evidence. Some requests can still be missed. |
| Another extension wants to answer a server authentication challenge | Cancels to avoid waiting for a person. The answer explains the conflict. |
| A different extension changes its own embedded pop-up during a script | Restores only the frame it blanked if the source and document are unchanged. The [test extension](test/end-to-end/input/shadow-roots-and-frames.ts) must accept a click and submit after two scripts. |
| `pastWarning` reaches a different endpoint through the program's own proxy or DNS settings | Warns about the difference. If a write loses its reply, check the result before retrying. |
| Chrome omits a worker's last network event | If a worker stops before attaching, tabctl checks whether its previously observed target disappeared after headers. Without that evidence the request remains uncertain. Repeated reads cannot extend the warning indefinitely. |
