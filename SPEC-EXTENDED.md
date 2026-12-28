# tabctl: extended spec

For whoever builds tabctl. [SPEC.md](SPEC.md) says what it must do and wins over this page. Here are the details that only showed up while a prototype was built and tested, and then tabctl itself.

The person the tool is for has not read this page, so it asks for nothing new. What it does not mention is open, not forbidden.

- A line without a label follows from a promise in the spec.
- **Seen** is something a browser, Playwright or a harness did in December 2026 (mostly Chrome 158 and 159, Vivaldi 8.2 and 8.3, Playwright 1.66.1). A new version can change it.
- **Worked** is how the prototype did it. It is one way, not a requirement. The few that have no test of their own say so.

## 1. Extension and program

- **Seen:** messages to the extension above 1 MB do not arrive. **Worked:** parts of 250,000 characters.
- A program that stopped answering is replaced without the person. **Worked** (no test): a ping every 5 s, and a new program after 24 missed answers. It counts missed answers, not time, because time also passes while a laptop sleeps.
- **Worked** (no test): if the browser does not answer the program's first question in 5 s, the program ends and the extension starts another. If the connection drops, the extension connects again after 1 s. A 30-second alarm does the same after the browser has put the extension to sleep.
- **Worked:** one program per profile. A new one ends a leftover of the same profile. The prototype ends whatever has the process number in the old file, and after a power cut that number can belong to another program of the person. Make sure first.
- The file that says how to reach a program can be half written, or left over from a program that ended. Only the person's own account may read it, because it holds the key.
- The program's log has no page text and no passwords, and nothing about the person's own tabs and downloads.

## 2. Names of browsers, profiles and tabs

- Recognise a profile by something that does not change, such as a random number that the extension keeps. **Seen:** a new profile starts without a name and the browser gives it one later. The prototype then took it for a second profile and refused the names it had given before.
- Two profiles can have the same name. **Worked** (no test): adding the folder's name.
- **Seen:** the browser keeps the names in `Local State`, and the extension's own data shows which profile folder it is in. On Windows and macOS the prototype could not find a data folder in an unusual place.
- **Worked:** Vivaldi's windows have a field `vivExtData`, and Chrome's do not.
- Agents copy names as they saw them: `[mac/chrome:812 "Inbox"]` works like `mac/chrome:812`. `chrome(…)` takes them wherever the browser wants a tab number.
- A tab name from another browser is refused. If a short tab name can mean several browsers, nothing runs, and the answer lists the full names.
- **Seen:** tab numbers skip ahead by about 50 after a crash. But a browser that is killed in its first 10 seconds has not saved how far it had counted, and the next one gives the same numbers again (Chrome and Vivaldi). So tabctl writes down which process of the browser its names are from. If another tab has the number of an old name, the first script that uses it does not run and is told. New tabs of scripts never get such a number.

## 3. Connecting to a tab

- **Seen:** in Vivaldi, connecting to a tab that is loading can hang. So can later commands, if the tab had no page yet. **Worked:** open a blank tab, wait until it is complete, connect, then go to the address.
- **Seen:** without `Emulation.setFocusEmulationEnabled`, the first click hangs and keys get lost, in Chrome too.
- **Seen:** hidden tabs draw 2–3 times a second, except in Chrome on the Mac, and Playwright waits for them to draw. Ten clicks took 15–20 s. **Worked:** a 16×16 `Page.startScreencast`, with every frame confirmed: 0.4–0.8 s.
- **Worked:** `autoDiscardable: false` on agents' tabs, so the browser does not unload one and lose what was typed.
- Two scripts that need the first agents' window at the same moment get the same one.
- While a tab is being connected it can close, ask something, or open another. A closed one must not come back as open. A question must be answered and told, or the page that opened the tab stops too.
- **Seen** in Chrome on Windows. On 3 of 4 starts on a slow machine the first new window asked a question before the debugger was there. This happened in Vivaldi on Linux too when the extension was paused for half a second.
  - Either the browser closes the question by itself, as with Cancel, and notes that in the console (not for `alert`). Or it shows a box of its own in the agents' window. The debugger cannot answer that one, and the page and the one that opened it stand still.
  - **Worked** in Chrome: setting off for another address closes the box, as with Cancel. If that request gets an empty reply (204, through `Fetch`), the page stays and goes on, and its server hears nothing.
  - In Vivaldi, closing the tab closes the box. Loading a blank page first can leave the opener stuck even after the tab has closed. Close a window that has not answered yet directly and tell the agent what became of its replacement.
  - When several windows ask at once, closing one can cancel a question in another. The browser tells of the Cancel even if it never said what the page asked.
  - `Performance.getMetrics` tells the two apart: a page that is busy with a script answers it, one with a box does not.
- **Seen:** a window that is only there for a download can be refused its page, and be gone, before the debugger is there: on a slow Windows one of ten. Then the debugger never says that the page started a download, and nobody can tell whose the file is.
  - **Worked:** the extension tells of the window before anything else about it, also when it is gone already. From the refusal and the new entry in the browser's list of downloads the program makes the missing word.
- **Seen:** when Chrome brings back a page that it had kept, it names the page's frames of other sites before it says that the page has changed. Playwright throws away all frames when the page changes. With some ms between the two, as on a slow Windows, it lost these frames for good. **Worked:** it hears of them after the page.
- **Seen:** in Vivaldi, what the mouse does over a frame of another site has to be given to that frame, not to the page. Given to the page, up to a third of it ends in the page itself while a tab of the same window opens or closes. In Chrome none did. The wheel is an exception: given to a frame that cannot scroll, it does not scroll the page around. And with a real mouse the page around hears it come into the frame, and the frame hears it leave. A real mouse also stays with the frame of its press until the button is up. Input of the debugger does none of this.
- **Seen:** browsers throw away the mouse and the keys until a page has begun to draw, without an error. The third `requestAnimationFrame` of the page comes late enough. Its first paint does not do as a sign: a window out of sight has none.
- **Seen:** after a key or a click, browsers draw before the page's timers and messages run, whatever their priority. So a question to the page after each key costs a frame, 16.7 ms. **Worked:** ask at most ten times a second.
- **Seen:** a window that a page opens starts with an empty document. When the real one is of the same site, the browser keeps the window's script worlds and does not run `addScriptToEvaluateOnNewDocument` again. What they listened to on `navigation` stays, what belonged to the document is gone. **Worked:** our own world looks for a new document whenever the program speaks to it, which it does after each `Page.frameNavigated`.
- **Seen:** in Vivaldi such a window behind another one is painted once, and never asked for a frame. It takes clicks from that one time on.
- **Seen:** in Vivaldi a page that does not draw takes a single move of the mouse after a second or never. A `mouseReleased` outside the page right after it hands it over at once.
- **Seen:** in Vivaldi, `tabs.onCreated` names the tab in front as the opener. `webNavigation.onCreatedNavigationTarget` names the right one.
- **Seen** in Chrome: a mouse press in the tab in front of a window brings that window over all others, and a tab that a page opens is in front of its window. **Worked:** put our own page back in front of the agents' window as soon as the new tab is connected. Its page hears nothing of it, because focus emulation is on by then. For the person's own tabs, give the front back at once: 5–10 ms.
- **Letting go of unused tabs. Worked:** after 60 s without use, if no script runs in that browser and nothing listens to the tab. Connecting again took 19 ms. Playwright then needs its setup commands sent again, and it must be told which frames, frame sessions and script worlds are gone. **Seen:** it waits for ever for a frame that went away unnoticed.
- **Other extensions. Seen:** Chrome cuts the connection as soon as a page holds another extension's frame. **Worked:** in tabs agents use, such frames stay blank or are taken out before they load. If one gets through, connect again.
  - **Seen**, once in Vivaldi on a slow Mac: a page got the release of a click before its press. The press was refused, and by the time its release went out the tab was connected again. The replies to what was on its way also say that the connection was cut before the browser's event does. **Worked:** what is refused holds back all input that comes after it, and nothing goes out before the tab is ready again. The extension does not repeat input by itself.
  - **Seen**, there too: the window for a passkey came up in the agents' window. What holds a page's questions goes with the connection, and the click after such a cut went out before it was there again. **Worked:** a click or key waits for it in each new connection, also when the next cut comes while it waits.
- **Seen:** when the extension reloads, the browser closes the extension's own pages. In the prototype one of them marks the agents' window, so it has to be put back.
- After a restart, the browser brings tabs back some seconds late and under new numbers. **Worked:** for 2 minutes, a tab in the agents' window with the same address is taken back. It is connected only when an agent uses it.

## 4. Vivaldi

- **Seen:** all tabs of a window share one keyboard. **Worked:** all input goes through one line. Before typing in another tab, a mouse press with button `none` outside the page (−50, −50) moves the keyboard there. The left button can hit the edge of the page.
  - **Seen:** with twelve scripts at once on a busy computer, Vivaldi gave the keyboard back to an older tab after the press was answered: 7 of 7,200 texts did not arrive, and 4 of them were found in the page of another agent. What moves it is not known: on an idle computer, closing or opening another tab at that moment did not, 200 times each. **Worked:** each document counts the events it hears, in tabctl's own script world. If the focus is in a frame only that frame knows, so the way of the focus is followed into it. What did not come is typed again, but only if the focus did not move meanwhile: a page can take it from one frame to the next with each key. Pages that had the keyboard before hear nothing for 2 s. They are told before each text, and a frame five levels down has it after 20 to 40 ms. With 100 ms for all of it the text was also in the other page 47 of 48 times on an overloaded computer. Now only a page that says nothing for 100 ms is given up, and it was 1 of 48. A page that nobody is connected to cannot be told, but it is hidden and can drop all keys. `document.hasFocus()` does not tell: with the keyboard Vivaldi gives a page the focus too. With somebody else taking the keyboard away all the time, 150 of 150 texts arrived once and none in the other page. **Seen:** a key costs one more round trip that way, and when several agents type at once, each change of tab costs three: 80 to 100 ms a key with six agents, as without it.
  - **Seen:** when a connection is cut, the script world from before stays in the document with all its listeners, and nobody can reach it. One that had been told to hear nothing went on swallowing keys. **Worked:** ask and tell the first one that a document had, by its number: the browser keeps that. Its listeners also come before the page's own, and those of a later one do not.
  - **Seen:** browsers begin the script worlds of a document only with its first script. In a page whose script stands at its end, or that has none, `addScriptToEvaluateOnNewDocument` runs when the document is long there. It still comes before any script of the page. **Worked:** a script of its own, without `runImmediately`, that only leaves a mark. The others look for the mark, not at what the document has.
  - **Seen:** a key sent right behind that press is lost in a page that has only just begun to draw, about one time in three. **Worked:** wait for the reply to the press. At most 0.3 s: a page that is busy does not reply, and there the key arrives all the same.
- **In the person's tabs. Worked:** text goes in with `document.execCommand('insertText')`. For a click or a key, connect to the tab in front first, act, then give the keyboard back. In the other order the person lost about one key per click, instead of one in eleven clicks.
- **Seen:** a tab made in the agents' window takes the focus, and that window flashes over the person's. New windows do so even when told not to. A tab made next to the person's tabs and then moved does neither.
  - **Seen:** the window in which it is made comes to the front, each time (40 of 40 on Linux and on Windows), 10 to 110 ms after it began to be made, 0.47 s on a busy computer. Mostly the person is in it already. If they had just gone to another window of theirs, they were sent back. **Worked:** give the front back to where they are. Moving a tab through a window does not bring it to the front.
- **Seen:** when another app is in front, every way of making a tab or window brings Vivaldi over it. On the Mac always. On Windows only after 200 s without a key or click (`ForegroundLockTimeout`). Clicking, typing, loading pages and closing tabs do not. A window that a page opens does it too, on the Mac also in Chrome.
- **Seen:** a window that is covered completely, or on a screen that is off or locked, is not drawn: on Windows, on macOS, and on Linux without a compositor. In Chrome everything works there all the same. In Vivaldi:
  - A page that **loads** there never gives a picture until the window shows. It draws a few frames and then one a second. Clicks and keys arrive, the wheel within 2 s.
  - A page that was there **before** stops drawing, and gives pictures in 40–150 ms. It draws again from the first one on. A blank tab that waited there never did, not even with an address in it, so waiting tabs sleep until they are taken.
  - Nothing an extension can do changes it: screencast, focus, lifecycle, moving the tab. On Windows the policy `WindowOcclusionEnabled` = 0 did not either.
  - **Worked** on macOS: 3 points of the window that stick out beside the Dock. On Windows a maximized window and the taskbar cover everything.
  - `performance.getEntriesByType('paint')` is empty in such a page, until a picture was asked for.
- **Seen:** when nothing of the agents' window has been on the screen since the browser started, a new tab there may never begin to draw. Every click in it is lost, for as long as nobody touches the window. Usual when Vivaldi starts again behind a maximized window of the person's: the first two tabs on Linux every time, on Windows one start in three.
  - The reason seems to be that Vivaldi's own page, which holds the tabs, decides what shows only when it is drawn.
  - **Worked**, 11 times out of 11: moving that tab into the person's window and back at once. It takes some ms, and nothing comes to the front, also with another app there. The page hears `resize` if the two windows have different sizes.
  - **Seen:** right after it is back, the keyboard can stay with another tab of the window, although this one has answered the press that takes it. 42 of 403 texts went into that other tab. After a pause of 0.3 s none of 403 did, but when Vivaldi had just started on a busy computer one still did after 0.4 s. **Worked:** wait until the page draws again, and 1 s more.
  - Not each time: one point less height for the window and back (only the first tab started), a waiting tab moved out and back, another tab in front for a moment. A new tab made in that window helped each time, but making one brings Vivaldi over another app.
  - In vain: another screencast, a picture, focus emulation, loading again, zoom, pinning, moving the tab within its window.
- **Worked:** four blank tabs wait in the agents' window, 12 MB each. A new tab takes one of them, and nothing shows.
  - They come with the window. Later ones are made next to the person's tabs and moved, only while Vivaldi is in front. When none is left, the next four are made in the same moment as the one that is needed.
  - Their address marks them: `about:blank#waiting`. So they are found again after an update or a restart, with nothing stored.
  - **Seen:** a tab looks free until its mark is off, and two scripts got the same one. Give each number away only once.
  - Take the mark off with `history.replaceState` in the page. **Seen:** a blank address set with `tabs.update` makes the page the extension's own, and the browser closes it when the extension reloads.
  - They sleep, and are loaded when they are taken. Connecting to one that sleeps never ends.
  - Ask who is in front before making a tab, not after.
  - Ask the system too whether another app is in front, where a program can. **Seen:** in Vivaldi on Windows `windows.getAll` named a window as focused for as long as another app was in front. It happens after a window wanted to come to the front and Windows did not let it. Then tabs were made as if nothing would show, and Vivaldi stayed over the other app: 3 runs in 4. It can be so from the start. The first tab has to wait until the system has said who is in front.
  - Ask all windows which one is in front (`windows.getAll`). `windows.getLastFocused` was wrong in Vivaldi on macOS after a restart: it kept naming the agents' window, as not in front.
- Whether this is Vivaldi is read from a window. Remember only a "yes": when the browser starts, there may be no window yet.
- **Worked:** while agents work, a small script looks every 15–20 ms which app is in front, and gives the front back when Vivaldi came by itself. It takes under 1% of a processor. On the Mac Vivaldi is in front for 120–260 ms with the first tab and for up to 150 ms with later ones, on a slow Windows machine for up to 6 times 10–190 ms. The script only takes it from Vivaldi, so a person who changes apps meanwhile stays where they went.
- **Seen** in Vivaldi on a Mac: the person's app had the keyboard again, and a window of the browser stayed over it. The extension had put the person's window back over the agents' just as the app came. **Worked:** for 3 s the script also looks which window is on top, and brings the app again.
  - **Seen:** the system's own message about a new front never arrives in `osascript`. On Windows one was missing now and then: `SetForegroundWindow` reported success, and Vivaldi took the front back without a word.
  - **Seen:** a person who clicked into Vivaldi within 3 seconds after an agent's tab was taken out of it at once, and their click was lost, 4 times in 4. **Worked:** a click anywhere but in the window that the person was in, Alt with Tab, or the Windows key says that the person goes somewhere, and what comes within a second of it stays. Windows only says that a button is down, not that it was: a press and release in the same moment is missed. macOS says how long ago the last click was (`CGEventSourceSecondsSinceLastEventType`), but not on what: that is the first ordinary window, open menu or menu bar at that place in `CGWindowListCopyWindowInfo`. The Dock has a window over the whole screen that does not count.
  - **Seen on Windows:** the browser's own window can be in front by itself for a moment, and a click on it is no click beside the window in front: the person was taken out again, in about 1 of 12 runs. Whoever held the button to select something in their app while the browser came up counted as going there, and the browser stayed over their app each time. So only the moment counts in which the button goes down. Alt alone does not count, because AltGr is Alt and Ctrl, and writes `@` on many keyboards. Command alone does not either.
  - **Seen on macOS:** `activateWithOptions` can take effect up to 0.5 s after it was called. A person who had clicked into Chrome meanwhile was thrown out, in 3 of 8 tries. **Worked:** when the app before comes back after a click on the browser, the browser is brought to the front again. That takes about 0.1 s.
  - **Seen on Windows too:** `SetForegroundWindow` took effect 23 ms after it was called, and 7 ms after a click on Vivaldi. That was so with 1 of 360 clicks. The same **worked**, in 23 ms.
  - **Seen on macOS:** a click on an app that is not in front only brings it there. The page never hears of it.
  - **Seen on Windows:** while the person was in another app, a small window that an agent's page opened once stayed over their window of Vivaldi. Putting theirs on top again would bring Vivaldi to the front once more.
  - **Left as it is, Chrome on Windows:** made while the person is in another app, the agents' window lies over their window of Chrome, behind that app, until they go there. **Seen:** also 3 seconds later. Not when the person is in Chrome, and not in Vivaldi. It takes no focus, so nothing tells the extension. An extension can only change the order of windows by giving one the focus. The helper could do it without (`SetWindowPos` with `SWP_NOACTIVATE`), but would have to look before the window is made.
- **Seen:** Vivaldi crashes when it closes a tab whose page asks "Leave?" for the second time. **Worked:** that question is switched off in agents' tabs, and the tab goes to `about:blank` before it is closed. Closed as soon as the blank page was there, Vivaldi hung or crashed in 5 of 18 runs of up to 60 tabs. Closed after that page had loaded, in none of 18.
- **Seen:** it can also crash when a page is driven right after it opens, without tabctl too. In the tests once in about 210 starts, 4 seconds after the start.
- **Seen:** on Windows, 8.3 breaks groups of one tab within a second. Groups of two held.

## 5. Not being recognised

- **Seen:** `Runtime.enable` changes how the page's console behaves, and bot checks look for it. A script that listens to the console needs it, and so does one that listens to page errors. Playwright also asks for it, to learn a page's script worlds. **Worked:** find those another way: look up a node without naming a world, and its handle carries the number of the page's own.
- **Seen:** Playwright's `setContent` learns from a console message that it is done, so without `Runtime.enable` it never does. **Worked:** a version of our own.
- **Seen:** without `Runtime.enable`, the browser puts the function of `Runtime.addBinding` only into script worlds that are there. So each new document needs it again, and by the name of a world that takes a `Runtime.removeBinding` first. What any document of the tab says between the two commands is lost without an error: 3 of 186 times. **Worked:** by the number of the world (`executionContextId`). The other worlds then keep theirs.
- **Worked:** let a page's workers go at once, because staying connected to them can show. Leaving them out with a filter stopped them from starting.
- **Seen:** Playwright marks everything it runs as if a person had just clicked, and then pages may open windows. Opening and reading a page are not clicks. **Worked:** `userGesture: false`.
- **Seen:** the debugger's virtual key for passkeys (`WebAuthn.addVirtualAuthenticator` with `enableUI: false`) says no in the browser's own words, and leaves something behind. Once a page's request has met such a key, the browser opens no window for a passkey in that document any more, also not for the person after the agent has gone. A Mac then says no at once, Linux nothing at all, until the page is loaded again. With `enableUI: true` the browser's window opens. **Worked:** end the call while the browser is still reading what the page gave, and use the key only where nobody can know whether the browser would like that.
- Change a page's functions as little and as late as possible. **Worked:** before the first click or key only printing, passkeys, sign-in and location, the rest after it. They are changed where they are defined, so nothing new shows on the object.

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

- **Worked:** the page is compared with what the agent last saw, or with a view taken before the first action if it has not seen it yet. Lines where only a reference changed do not count. At most 1,500 characters.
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
- **Seen:** while a page stands in the print window, all pages in its process stand still. The browser throws away what is clicked or typed there, and says that all went well. Pages share a process when one opened the other. In Vivaldi the print window of a page that was opened a moment ago sometimes (1 of 16) lies over all tabs of the window, and the first attempt to close it does nothing. **Worked:** each click asks its page first whether time passes there, and in Vivaldi waits until no tab prints any more.
- **Apps.** There are several ways in, and each needs its own answer. **Worked:** the `navigate` event for a link or script, a `frame-src` rule of the page for a frame, a session rule of the extension for a server that sends the browser on, and closing a new window that only leads to an app.
  - **Seen** on Linux: the browser's question appears a moment later and then stops clicks in that tab, in Vivaldi in all tabs. The server's answer has to be refused before that.
  - **Seen:** if the tab goes back before the browser is done with the refused page, the error page arrives last. **Worked:** wait for `onErrorOccurred`.
  - The click that led to the app did happen, so it does not fail.
- **Permissions. Seen:** allowing one does not answer a request that already waits. The prototype made the page go on by itself, but for that it replaced functions of the page, which a site can detect. Now the page has to be loaded again. **Seen**, in Chrome and Vivaldi, with the first request still waiting: clicking again is enough for notifications, but location gets no answer and the clipboard is refused.
  - **Seen:** the browser notes when a page asks for the location or for notifications without a click. A [negative threshold](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/frame/performance_monitor.cc#L322-L336) includes requests of zero duration. Chromium [drops the default](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/inspector/inspector_session_state.h#L181-L190) of [−1](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/inspector/inspector_log_agent.cc#L80-L108) when saving the setting. With −2, a request for notifications in the first script was reported in all four trials in each browser, up from none.
- **Newer file windows. Worked:** the older kind of file field does the choosing. What the page writes leaves as a download.
  - The page works on copies in the site's own storage, and the site must not find them there later. **Seen** in Vivaldi on a slow Mac: a tab was closed before its page had removed them, and 7 stayed. **Worked:** remove them first, then close the tab.
- **Only sound of the screen. Seen:** Chrome says `NotSupportedError` to a page that asks for it. On a Mac it said `InvalidStateError` to every page behind instead, which nobody sees by hand. **Worked:** the page gets the first.
- **Folders. Seen:** the browser asks before it hands a whole folder to a page. **Worked:** file by file, with their relative paths, also in forms the page sends.
- **Warnings about a certificate or a site without https. Seen:** they refuse every command, also those already waiting. **Worked:** go back, and let the waiting commands fail with the reason. The connection is still there afterwards.
  - **Seen:** the browser's own way back passes over pages that nobody had touched. **Worked:** compare the address, and if it is another one, open the page of before.
  - **Seen** in Chrome: the question about missing https is a window over an empty page, which takes commands. In Vivaldi it is a page of its own, which does not.
  - **Going on anyway. Worked:** the program asks the server itself and hands the browser the answers, for one host, in one tab. The browser stores the cookies. Another tab, and the person afterwards, are still warned.
- **Servers that ask for a name and a password. Seen:** without an answer, the page stays empty, and a picture, frame or worker waits for ever behind a window. **Worked:** the extension answers for tabs that scripts use, as with Cancel, and the page gets what the server sends then.
  - **Seen:** a page that was opened with a name and a password in its address cannot make relative requests: "Request cannot be constructed from a URL that includes credentials". The browser remembers the login, so the plain address works afterwards. Its history keeps the address without them.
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

All of these go against the spec or leave something untold. What the prototype left open and tabctl does by now is no longer here.

| What happens | What is known |
|---|---|
| A page opens a new tab while the person is in another app, on Linux under X11: the browser stays in front | Only Windows and the Mac have a helper that gives the front back ([front.ts](src/program/front.ts)). For tabs that a script opens, tabctl does it on Linux too |
| An agent clicks in one of the person's tabs that is in front of its window, while the person is in another app: Chrome comes over that app and stays. Seen on Linux under X11. On Windows it does not happen (0 ms in front). Not tried on the Mac | Chrome does it with every press, also of a pen, a finger or no button at all. An extension can only give the front to another window of the browser. In the agents' own window it does not happen: no tab of an agent is in front there |
| In Vivaldi, an agent answered a question of one of the person's pages. In about one of three cases the next question of that page does not have the keyboard: Enter does nothing, the mouse works | The answer comes 8 ms after the question, before Vivaldi has drawn its window for it. Still so 5 s later. To answer later would show the person that window, and their keys could answer it |
| In Vivaldi on a busy computer, a tab or window that an agent's page opens can cost the person more than one key at 40 keys a second | The front goes back as soon as the browser says that it changed. The person's page is without the keyboard for 13 to 21 ms on average then, and 0.9 to 1.3 keys are lost for each window. To put our own page in front of the new tab at once did not keep Vivaldi from taking the front |
| In Vivaldi, a text of one agent can also be in the page of another | Vivaldi has to give that one the keyboard by itself at this moment, as with one text in a thousand on a busy computer, and one of these has to be true. The page around the frame that has the focus there is busy, so nobody can tell that frame to hear nothing. Or its tab was let go and has loaded a new page since, or is a window that a page opened, which counts as visible. Or its connection is cut or made again in just that moment. Or it is a whole text, and that page was stuck for longer than 2 s. Or another field got the focus there less than a second ago, while the first agent types key by key |
| In Vivaldi, a key that did not arrive is not typed again, and the agent is not told | Where a document cannot say what it heard: a PDF, a page or frame that was there before its tab was connected, a frame that was there when the connection was cut, a part that is closed to scripts. Or the page is stuck and says nothing for half a second when its turn comes again, or for 3 s after the key. To type it again then could put it there twice. Or the page heard a key of another agent just then (the row above), and that one is taken for its own. Then too Vivaldi has to give the keyboard away by itself at that moment |
| A server sends one of the person's tabs, or a window just opened, on to an app: the browser asks | The rule only covers agents' own tabs. Addresses with `?` before a second `:` also get through |
| A password manager puts its frame into a page, and right then the page asks for something: the browser's window for it opens, and the agent is not told | The browser cuts the connection for such a frame, and until the tab is connected again, about 0.1 s, nothing holds the page. A click that comes later waits for that. One that the page already has does not |
| A page asks for camera, microphone or clipboard before the first click: the agent is not told | Changing those functions earlier makes the page easier to recognise |
| In Vivaldi on a Mac, a page fills the screen from one of the person's tabs behind: their maximized window is smaller afterwards | Vivaldi does the same when a person leaves the full screen. tabctl refuses it before that where it can: not on a site without https, nor in a frame of another site |
| Files given to a page through the newer file windows stay in that site's storage if the browser is killed meanwhile | Otherwise they go with the page: seen in Chrome and Vivaldi on Linux and Windows |
| Another extension that fills in the server's name and password does not get to do so in a tab that a script uses | tabctl's "Cancel" wins over it. The agent can send them in the address |
| `pastWarning` does not go through a proxy that is set only in the browser, nor through the browser's own way to look up names | The program asks the server itself |
| Playwright reports "Assertion error" when a window closes as it opens | Nothing else goes wrong |
