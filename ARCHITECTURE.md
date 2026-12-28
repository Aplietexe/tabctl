# tabctl: how it is built

For whoever changes the code. [SPEC.md](SPEC.md) says what must hold and wins over this page. [SPEC-EXTENDED.md](SPEC-EXTENDED.md) lists what browsers were seen to do.

## Parts

```
harness ── connector ──(same machine: local port)────────────── program ──(channel)── extension ── tabs
              └──────(other machine: SSH, one line per message)─ tabctl serve ─┘
```

| Folder | What it is | May use |
|---|---|---|
| `src/core/` | What tabctl decides: tabs, jobs, updates. Events and the time go in, orders come out | Nothing outside the folder. No clock, promise or browser. The build refuses them |
| `src/shared/` | Types and small pure functions used by several parts: names, messages, the way out for text, site names | Nothing outside the folder but Node's own `crypto` and `fs` where needed |
| `src/program/` | Started by the browser. Carries out the core's orders, runs scripts with Playwright | everything in `src/` except `connector` and `command` |
| `src/page/` | Functions sent into web pages as they are written. Each stands alone: no imports used at run time | The page |
| `src/connector/` | `mcp.ts` is the small fixed piece. It loads `ask.ts` of the current version for each call | `shared`, `os`, `program/shell/closed.ts` |
| `src/command/` | `tabctl setup`, `update`, `serve`, and running a script from a shell | `shared`, `connector`, `os`, `core/rollout.ts` |
| `src/os/` | One file for each system | Node |
| `extension/` | Connects tabs to the program, makes tabs, knows Vivaldi's windows | `chrome.*`, types from `src/shared` |

The contracts between them are types: [channel.ts](src/shared/channel.ts) between extension and program, [wire.ts](src/shared/wire.ts) between machines, [names.ts](src/shared/names.ts).

## Who owns what

One owner for each thing that can change. Others ask it.

| State | Owner | Outlives |
|---|---|---|
| Life of a tab, who uses it, who waits for it, its open questions, when it closes | `core/tabs.ts` | A restart, through `tabs/<profile>.json` |
| State of a job, what its reader has seen, whether scripts wait for an update | `core/jobs.ts` | A restart, one file for each job |
| Which machines switch version | `core/rollout.ts`, run by the updating command | Nothing |
| In which tabs something came although the browser warns of it, and which pages are known to be without | `program/relay/trust.ts` | An update, through `tabs/<profile>.past.json`. A browser that starts again counts its tabs anew. Of a page that was there before, the browser is asked |
| What tabctl does to the page of a tab of the person: nothing, what reading needs, or all that keeps windows away | `program/relay/use.ts` | Nothing: a script that comes begins with reading, and one that ends leaves nothing but the connection |
| The connection to a tab, its sessions, frames and script worlds | `program/relay` | Nothing: made again when needed |
| Passwords and marked secrets, `store` of each tab | The program, memory only | An update, handed over through memory. Their names are on disk, so that a loss can be told |
| Which addresses tabs marked secret have shown | `program/secret-pages.ts` | Everything, as hashes in `tabs/<profile>.secret.json`: the browser's history outlives the tab, and does not say whose it was |
| Which window is the agents', which blank tabs wait | The extension, read from the browser each time | Everything: their addresses mark them |
| Which windows the person was in, and whether a change of focus is their doing | `extension/focus.ts` | Nothing: read again when the extension starts |
| Which version is installed | The file `current` | Everything |
| Which code of the extension the browsers load | `extension/manifest.json` | Everything |

## Rules

Each has a check that fails without it.

1. **The core decides, the rest carries out.** A branch on the state of a tab or job outside `src/core` is a fault. *Check:* `core/tsconfig.json`, oxlint, `scripts/code-rules.ts`.
2. **One way out.** Every text for an agent is made in `shared/answer.ts`. Text from a page has its own class, `PageText`, and does not fit in a message unless quoted. Passwords are taken out there, before anything is cut. So each has to be known by then: a key tells it from our own script world before what the page answers, and after a call that can bring a field out the fields are read, before the script goes on (`program/passwords.ts`). *Check:* the compiler, and a search through every answer in every test.
3. **One way in.** What comes from a page, the extension, another machine or a file is `unknown` until a parser where it arrives has checked it.
4. **Unknown is a value.** What is reported is known, pending or unknown. A time limit gives unknown, never "no change".
5. **A script has its number before it is sent.** Sending it again finds the job.
6. **A command to the browser has a time limit only if it cannot take long.** Whatever runs a page's or a script's code has none. It ends when its tab, its script or the connection does.
7. **Scripts share one Playwright connection.** Whose call it is travels in an `AsyncLocalStorage`. What a script listens to, blocks or switches off is noted with it and undone when it is stopped. What a call does to a page stands in one table, `scripts/calls.ts`: what an answer has to tell of it, and what a script may still do when it has ended.
8. **`wire.ts` only grows.**
9. **Files are replaced whole:** written next to the old one, then renamed. A reader sees the old one or the new one.
10. **A version folder never changes once it is there.** Switching replaces the one-line file `current`. *Check:* `test/system/power.ts` cuts the power at every change to the disk.
11. **Of a tab marked secret only its site is known** to anybody but its script: in an answer, on disk, in an error, to other agents, and of every window that its page opens. That holds after it has closed, and for what the browser says without naming a tab, such as its history. What its script returns goes through memory only (`onlyInMemory` in `wire.ts`), and so does what another script has of it through `chrome()`. *Check:* the set `secrets`.
12. **A saved login goes only where the page can be trusted.** Not without a secure connection, never into a tab in which something came past a warning, and not into a page of which neither tabctl nor the browser knows how it came. *Check:* the set `past-warning`.
13. **A site notices nothing.** To a page and its server, a tab an agent uses is the person's browser used by hand. tabctl works in an isolated script world, in the extension or through the debugger; the page's own world and document stay as they are, and reading never writes. The few exceptions stand in the table below, each with its reason. *Check:* one page records everything it can observe, once with real keys and clicks from the system and once with an agent, and the two are compared.

## What a page could notice

Every exception to rule 13. An empty table is the goal.

| Change | When | Why there is no other way |
|---|---|---|
| Every page of the browser is 56 pixels lower and hears `resize`, as with any bar of the browser | While Chrome shows its "being debugged" bar. Not in Vivaldi | Chrome shows it by itself. Only the option `--silent-debugger-extension-api` at its start hides it, and the person starts their browser |
| The page hears `focus` and `visibilitychange`, and `blur` when it is let go | A tab behind is connected or let go. | It looks like a person who brings the tab to the front and leaves again. Without it a page behind takes no mouse and no keys. |
| `document.hasFocus()` is true in all frames of a page at once | While a tab is connected | By hand it is true only in the frame that has the focus and those around it. The browser's focus emulation knows only all or nothing |
| The page in front hears `blur` and `focus` | Vivaldi, each time an agent clicks or presses a key in another tab of the person's window | There all tabs of a window share one keyboard, and only a mouse press moves it. In the agents' own window it does not happen |
| The page in front hears `blur` and `focus`, 5 to 10 ms apart | Chrome, each time an agent clicks in the tab in front of another window of the person's, or a page of an agent opens a tab | Chrome brings the window of a pressed tab to the front, whatever kind of press it is, and shows new tabs of pages. The extension gives the front back |
| Text comes as `input` without keys, in Vivaldi in the person's tabs also without `beforeinput` | `fill`, pasted text, characters that a US keyboard does not have, typing in the person's tabs in Vivaldi | It is what pasting or an input method looks like, nearly. Real keys for them do not exist, or would take the keyboard from the person while they type |
| `defaultPrevented` on the Enter of `login()`, only when its form has just been turned to another site | `login()` | The browser can cut the connection between the last check and the key, and the page goes on meanwhile. The key is the last moment to stop the password |
| Text comes as `input` without keys and without `beforeinput`, into a field that got the focus without a click | `login()` | It goes into the field in the same step that checks whose page it is. Keys go to whatever has the focus when they arrive, and that can be another site by then. Password managers fill in the same way, only with events that are not trusted |
| `input` and `change` with `isTrusted` false | `selectOption`, and `setInputFiles` with a folder or with contents instead of a path | Playwright does it in its own script world, and we do for a folder. The real list or file window would open over the person's window. Keys would choose in a list too, but on macOS they open it |
| A file from a folder has `name` and `webkitRelativePath` as properties of its own | `setInputFiles` with a folder | The browser hands over a folder only after asking the person in a window. So the files go in one by one, and nothing else can give them the paths a folder gives |
| The wheel scrolls in one step | `mouse.wheel` | By hand the browser glides, in an order of events that depends on the mouse |
| The mouse comes over a frame of another site at its edge, and there `clientX` or `clientY` of `pointermove` can have a fraction. Where nothing of the edge is free, the page does not hear that it comes. In Vivaldi a place in a frame that is turned or seen from the side can be a pixel off | An agent's mouse comes into such a frame | With a real mouse the page around the frame hears that. Of ours the browser tells only the frame. What is half a pixel before the edge the browser gives to the page, and the page counts it to the frame (`relay/over.ts`) |
| A drag that leaves its frame: the frame and the page hear after its end that the mouse went from one to the other, not before. A drag that begins in the page and comes over a frame of another site goes on in that frame | `mouse.down()`, then moves over the edge of such a frame | A real mouse stays with the page or frame of the press until its button is up. A frame can be given that, a page cannot: the browser gives what is over a frame to the frame |
| `screenX` and `screenY` of the page are those of a window without bars | Chrome, a tab behind | Chrome gives a tab its place under the bars only when it is in front |
| A page hears `resize` twice, if the person's window has another size than the agents' | Vivaldi, when an agent's page has not begun to draw after 1, 3 and 7 s | Vivaldi never shows some tabs of a window of which nothing has been on the screen, and clicks there are lost. Only a tab that comes in from another window it shows every time, so the tab goes into the person's window and back |
| A page hears `beforeunload` once and stays | Chrome, a window that asked something the moment it opened, before the debugger was there | Only leaving closes the browser's own box, which nobody could answer. It leaves for an address that never loads |
| Lists, menus and pickers do not open, and `defaultPrevented` is true for a listener that the page adds during the same click | Vivaldi, a click or key that would open one in a tab behind | They would open over the person's window. Done in our own script world, after the page has heard the event |
| `print()` returns after half a second, in a page that nobody looks at up to 2 s. After it `navigation.currentEntry.id` is another one | Whenever an agent's page prints | The print window closes only when the tab moves. By hand it stays open as long as the person wants |
| `navigateerror` is fired, and `defaultPrevented` is true for the page's own `navigate` listener | A page that an agent uses follows a link to an app, such as `mailto:` or `zoommtg:`, by itself | The browser would ask the person, and its window keeps clicks from the page. It looks like Stop being pressed. The browser fires the event for no other script world, so it cannot be swallowed there |
| Two navigations more, and `navigation.currentEntry` of the page that came back may be a new document | A server sends the tab on to an app | The browser shows an error page of its own there, and the tab goes back from it |
| A `ReportingObserver` hears of a violation of `frame-src` | A frame in a page that an agent uses goes to an app. Not for `ws:`, `file:` and the like, which open none | A rule in the headers of the page forbids it. Its event is swallowed in our own script world, reports are not told there |
| A page stands still for up to 0.1 s in its first moment, the first click waits 0.1 to 0.5 s, and WebAssembly runs a fifth slower | In agents' tabs, and in one of the person's from when a script acts in it | The debugger has to stop at the functions with which a page asks for a passkey, a device, a file or a permission (`extension/stops.ts`). A slow computer looks the same |
| One more reading of what the page put in the place of `navigator.credentials` or another of the browser's own objects | A tab of the person whose page was there before a script used it | The functions to stop at are found through these objects. In tabs of the agents that happens before the first script of the page |
| The browser asks the person after all, or its window opens in a tab behind | The page asks for the screen without options. Or for the screen, or a sign-in of another site (`identity`), with a getter, a Proxy, an object of a class of its own or one that is frozen and inherits nothing among them. Or a tab of the person had changed functions that the stop needs, such as `Object.defineProperty`, before a script acted there | The browser wants no click for these, and nothing that it reads could carry a refusal. To know what is asked for, code of the page would run and hear of it. So the call goes on as if we were not there, and the agent hears that the page waits |
| A window that would have ended with Cancel ends with `SecurityError: Must be handling a user gesture` | A page that an agent uses asks after a click: for a HID device, for any other device or a file without options, or for one of these or to share with one of the options named in the row above | After Cancel the page gets an empty list of HID devices, and no error can stand for that. In the others nothing can carry the browser's words for Cancel. So the click is used up before the call, as if it had been too long ago |
| `PublicKeyCredential` can answer for some milliseconds that no key is there which knows the person. After that the browser opens no window for a passkey in this document until it is loaded again: on a Mac it says no at once, on Linux nothing | A page that an agent uses asks for a passkey in a way of which we do not know what the browser says: with the name of another site that shares its passkeys, with a getter or an unusual extension, or while another one still waits beside a field | A key of ours that knows nobody ends the call, in the browser's own words and also for its mistakes (`denyPasskeys` in `extension/answers.ts`). All other calls end before the browser looks for a key (`extension/passkeys.ts`) |
| `eval` and `evaluate` in the `stack` of an error | A script runs code in the page itself with `page.evaluate`, and that calls a function of the page | It is the script's own call. No name in it says whose |
| `showOpenFilePicker` and `showDirectoryPicker`, or `showSaveFilePicker`, is another function. Its name, length and properties are the same, its text says only `function ()`, and the `stack` of an error has one step more | In the page itself, not in its frames, and only while a script waits for `filechooser`, or for `download` | The browser can answer these windows only with a no. An old file field is given to scripts by the browser, so nothing is replaced there |
| The site's own storage (`navigator.storage.getDirectory()`) has a folder with a random name, and a chosen file was last changed just now | While a page has files that a script chose or saved in the newer way. The folder goes with the page, unless the browser is killed | The browser gives files that a page can write to only to a person. So the page writes to copies, and what it writes comes out as downloads |
| A file window ends with `AbortError` in words that name `Page.setInterceptFileChooserDialog` | Nobody waits for the newer window of a page that an agent uses, and the page got no stops within 2 s of the click, as with very many frames | It is what the browser says when it is kept from opening the window. Otherwise the page hears the words of the Cancel button |
| Full screen is refused after a click, in Vivaldi in the words for a page without one. There a frame of another site, a page without `https` and the button of a video get it and lose it at once, as with Escape, and now and then such a frame never hears what became of its request | A page that an agent uses asks for full screen | It would cover what the person looks at. Chrome refuses it by itself in a tab without the person's keyboard, or lets the page fill only its own tab |
| Simultaneous HTTPS requests can take longer, also when the browser has a copy | Pages an agent uses, including frames and other tabs loading from the same origin | Closing a certificate prompt can let other requests through without a certificate and keep the browser from asking the person again. The extension holds them until the first request's headers go out or the choice is refused |
| The server sees one connection more that ends before a request, or one request more, for `/favicon.ico` and without cookies | A request of a page that an agent uses has not left after a second, once for each server | The browser asks the person for a certificate in a window and tells nobody. A request of the extension's own ends with the reason (`extension/certificates.ts`) |
| A new error in the console asks for `Error.prepareStackTrace` | Only while a script listens to the console of the page | The browser hands on the console only with `Runtime.enable`. Nobody who does not listen turns it on |
| The server of a PDF hears a second request for it, with `Sec-Fetch-Dest: empty` | `look` at a PDF | The browser hands the file it shows to nobody, and its cache keeps what a tab shows apart from what is fetched |
| The window is smaller than the real one by the frame of a window, and a click says that the page begins at the window's corner. What a page opens hears `resize` in its first moment | Chrome on Linux, tabs of the agents' window that are not in front of it | Once something is connected to a tab behind, Chrome tells its page that the window is as large as the page. So the page is made smaller by that frame, and the two differ as by hand (`extension/sizes.ts`). In front of that window all would be right, but there each click brings the window over the person's |
| `screen.availHeight` is `screen.height`, as on a Mac whose menu bar and Dock hide themselves. The window begins at the left and at the bottom of the first screen, wherever it is. In what a page opened, the place of a click can be off by the window's own place, until the next page there | Chrome on the Mac, tabs of the agents' window that are not in front of it | There such a tab has no window at all. Chrome said that the window is as large as the page, and that each click is below the screen. Now the page is told a size of its own, and Chrome takes a screen and a place only together with it. Before its first page the tab is in front of the agents' window for some 20 ms, so that Chrome knows how high it is (`extension/sizes.ts`) |
| `outerWidth` and `outerHeight` change to the size of the page, without `resize` | Chrome on Linux and the Mac, a tab of the person behind others, while a script uses it | The same. A page that the person has open is given no other size |
| The window has the functions that the script gave, under the names it chose, and two to five more under random names. A page that was there before can also see one event of a random name, if it has put something of its own in the place of the function that sends events | A script uses `exposeFunction`, `exposeBinding`, `routeWebSocket` or `exposeFunctions`. In its own tab only, from that call until the script ends | The page has to find the functions, so they are in its own script world. The browser's way for that works in new pages only with `Runtime.enable`, which any page can notice (`src/page/calls.ts`) |
| The constructor of web sockets is another function, and its text says so | While a script uses `routeWebSocket`, in its own tab only | Nothing of the browser lets a script answer a web socket |

The server, not the page, could notice this: with `pastWarning` it hears the program and not the browser. The greeting of its secure connection is Node's, `Sec-Fetch-*` and the like are missing, and there are no WebSockets. Only what the script opens that way is asked like this, in that tab and until the script ends. The browser itself never goes on past a warning for an extension, and a person's "Proceed" counts for all their tabs. With missing https, the page finds `https` in its own address.

What a script can notice, not the page: while it gives functions to its page, the names that Playwright itself uses for that (`__playwright__binding__`, `__pwWebSocketBinding` and the like) are replaced by random ones in all that goes to the page. So a script that writes one of them itself gets the random one back.

One way remains for a password to be shown. A script puts it into a field with its own code, not with `fill` or keys. In the same moment the page empties the field, and stands still or asks a question. Nobody has seen the field with it then. What `fill`, keys and `login()` type is known before it is there.

## What stays after a script

A script's tabs stay open. What else it left there:

| | It ended | It was stopped, or never paused |
|---|---|---|
| Listeners (`page.on`, `context.on`), and what they recorded | stay while the tab lives, until a script takes them off. They only record: they read what an event brought and put it into `store`, and whatever would act is refused (`scripts/ended.ts`) | go |
| `store` | stays with the tab | stays |
| `secret` | stays | stays |
| Its own timers | end | end |
| Other code of it that nobody waited for | goes on until it wants something of the browser, which is refused | the same |
| `route`, `routeWebSocket`, `addInitScript`, `exposeFunction`, headers, being offline, a place, a media type, a screen size, time limits, `pastWarning` | taken back | taken back |
| In the page that is there, of the functions that a script gave it | nothing on its window. If the page kept one of them, calling it fails with an error that names it, and a call that nobody has answered stays open. A page that the browser keeps for going back would not be reached. In tests it kept none that a script had used | the same |
| A web socket that `routeWebSocket` took | goes on with its server, if the script had connected it to that. Otherwise it ends with 1006, as when a connection breaks, and the page can open a real one | the same |
| A name and a password in an address, as in `https://name:password@host/` | the browser sends them to that server until it is closed, as when a person types them into its window. A tab that stays at that address keeps them, also when the browser starts again | the same |
| A request that `route` held | goes on as if there had been no script | the same |
| A question of the page that is still open | answered as if nobody had listened, and told | the same |
| A question that comes later | a listener that stayed hears it and answers nothing. It is answered as if nobody had listened, or by the script that runs there then. In one of the person's tabs nobody answers, also not while a script is there that only reads | asked as if there had been no script |
| What was under way, such as a click, a page that is only on its way, or `login()` | called off before the answer is made, and told. What the page has had already stays done, and code that runs in it goes on there. A page that came in that very moment can stay half loaded, as after the browser's Stop button. `chrome()`, opening a tab and closing one cannot be called off, and are waited for up to 2 s | the same, and not told |
| The blank tab it was started in and never used | closed | closed |

`scripts/setups.ts` notes each thing when it is made, with what takes it back. `scripts/listeners.ts` holds the listeners.

## An update

One line decides, `current`, and nobody has to live through the switch. *Check:* `test/system/updates.ts` stops it at every place and lets each thing die there. `test/system/mixed.ts` does it with a real older release on one of the machines.

1. The updating command brings the new version to each machine, beside the ones that are there. It speaks to all of them through `tabctl serve`, also on its own machine. When that connection ends, `serve` lets the scripts go on. A folder of a version that is younger than an hour is never removed, because another update may be about to use it.
2. Every program holds its new scripts, and once every machine has said that they still wait, each is told to switch.
3. A program that is told so **promises to end** and goes on waiting, for 30 s from the first moment. It looks at `current` by itself.
4. The new version puts its own files in place, in this order: tools, the code of the extension, `manifest.json`, `current`. If the 30 s would not be enough it stops before `manifest.json`.
5. A program that sees the new version in `current` saves, gives passwords and `store` to a small process that keeps them in memory for a minute at most (`update/keeper.ts`), and ends. The browser starts the next one, and the keeper hands it all over. If `current` stays as it was, the program goes on.
6. The next program lets no script run before it has the memory. If that never comes, it says what was lost, by the names in `tabs/<profile>.update`. The same note tells of a program that died without a word.
7. A program compares its extension with the files that are there when it starts, and those with what the browser runs. It puts its own files back, and has the browser load them again. So this also happens when the program that was to order it died first.
8. A program that nobody told to switch, because it was only just starting, sees that `current` names another version. It follows as soon as no script runs.

What versions agree on for good, because one starts the other: `prepare` and `take-over [until]` of `command/main.ts`, with the line of JSON that `take-over` prints; `current`; `run/<profile>.json`; `tabs/<profile>.update`; and `shared/wire.ts`. All of these only grow.

## On disk

```
~/.tabctl/
  current                 the version in use, one line
  versions/<version>/     a whole release. It installs itself with its own code
  node/ op/               Node and 1Password's command-line tool, private copies: one folder for each version,
                          and next to them the one in use, at a path that never changes.
                          op/config: the settings of that copy, so that it never reads the person's own
  bin/                    tabctl, and what the browser starts. They read `current`
  connector/mcp.ts        the fixed piece
  extension/              what the browsers load. The path cannot change. manifest.json names the folder with the
                          code, code-<hash>/, so the old and the new one can be there at once
  config.json             machines, default browser
  login.json              the key for the vault. Only the person's account may read it
  run/<profile>.json      how to reach a running program, with its key. The same. A program of the person's account that
                          reads it can do what agents can, and get the passwords that were typed
  jobs/<profile>/<job>.json    tabs/<profile>.json    files/<job>/    log/<profile>.log
  tabs/<profile>.past.json     the numbers of tabs in which something came past a warning of the browser
  tabs/<profile>.update   for the next program: the names of what this one knows by heart about each tab, and the number
                          from which it counts references
  answers/<job>/          the whole of answers that were too long, for a day
  coming/                 copies of what pages download for scripts, for a day
  profiles/               which profiles the extension has run in, to open them again
  backup/                 for `setup --remove`: which files of harnesses and browsers setup changed or made, wherever they
                          were then, and the harnesses' as they were
```

`TABCTL_HOME` moves all of it, for tests.

## On Windows

`src/os/windows.ts` has nearly all of it. *Check:* `test/system/installed.ts`.

| We do | Otherwise |
|---|---|
| A task that runs once opens the browser, with the priority of an ordinary program | What SSH starts has no desktop and an administrator's rights, and ends with the connection. Some harnesses end all that they started, too |
| Scripts that wait for the same browser ask once in five seconds whether it still runs, and open it once | Each question starts a PowerShell. Forty scripts at once kept the next program from starting for 50 seconds |
| The last line of `bin/*.cmd` makes `cmd` forget the file before it ends | `cmd` opens the file again for each line. An update or a removal during a command ended it with an error |
| PowerShell gets no `PSModulePath`, and answers in UTF-8 | Started below PowerShell 7 it does not find its own commands. In the letters of the console, names such as `漢字` are lost |
| `tar` gets the archive as its input, and names without a folder | It cannot open a path with letters that the language of the system does not have |
| `setup --remove` moves the programs that run into the folder for temporary files, and another process deletes them there | A program that runs cannot be deleted, and `setup --remove` is one of them |
| A folder or file that cannot be renamed is tried again for a moment | A virus scanner still reads what was just written |

## Why it is built like this

| | Why |
|---|---|
| The extension connects a window that a page opened by itself, at once, and asks what the browser suppressed before that | A question asked before the round trip to the program was over got lost |
| Playwright's own script world gets a `requestAnimationFrame` that also fires without a drawing | Clicks waited for a page to draw. In Vivaldi on macOS that took up to 20 s after a start |
| The mouse and the keys wait until a page has drawn three frames, and in Vivaldi each lone move is handed over by a release outside the page. A tab of an agent whose page does not begin to draw goes into the person's window and back, and gets no input before that is over | Browsers throw input away before a page draws. In Vivaldi moves in a page that does not draw came late or never, and some pages never began |
| A helper looks who is in front for as long as agents work, and gives it back. The first tab waits until it looks, about a second on a slow Windows | Only for tabs that a script made was it known who had been in front. The system tells of most changes but not of all, and Vivaldi on Windows is wrong about it |
| The box of a window that asked something too early is closed, and that is told | The page and the one that opened it stood still for ever |
| No time limit on commands that run code | Pages working for more than 15 s failed |
| Files cross in the connection that is already open, with their hash | No second login for each file, works for any way to reach a machine, and "complete" is checked |
| `login()` types inside the document, in the step that checks whose it is, and Enter does nothing if the form sends to another site when the key arrives | A prototype looked at the address and then found the field. The page could move in between, and another site got the password |
| References such as `e14` never repeat in a tab, also after an update, and those an agent was shown stay with their elements when the tab is let go and connected again | Playwright counts from one in each new connection. An old `e14` meant another element, and an agent would have clicked that |
| Vivaldi: what the mouse does in a frame of another site goes to that frame directly, except its wheel. Each press looks again where that is. Both browsers: the page around is told that the mouse comes, the frame that it leaves, and what began in a frame stays there until the button is up, wherever the frame is by then | While a tab opens or closes in the same window, Vivaldi gives up to a third of it to the page around the frame and says that all went well. A question that appeared over the frame right before a click lost it to what was under it. And no page around a "Verify you are human" box heard a mouse before the click in it |
| Vivaldi: no key and no press goes out when it is not the turn of its tab, also if whether it may go out took long. The page says how many it heard, or the frame that has the focus does. One that did not come goes out again only if the focus stayed where it was | A page was busy for 2 seconds after a click in its password field. Another agent had its turn meanwhile, and the password went into that one's page. An Enter for a page that checked its form for 1.4 s also sent the form of another agent. And a key that moved the focus from a card number into the next field was typed in both |
| Vivaldi: the other tabs of the agents hear no keys while one types, also those that nobody has clicked yet. They are told so before each text, and all documents that were told hear again before their own agent types. One that is let go drops them by itself, because its page is hidden then and nobody can type there | Vivaldi now and then gives the keyboard to another tab by itself. For a second after a click tabctl took a page for deaf that was not, and one that was let go could not be told at all: with somebody else moving the keyboard all the time, 19 of 60 and 60 of 60 texts were also in the page of another agent |
| What goes out again because the connection was cut waits until all before it is done. A key waits for the connection before anything is told or asked for it, and a page refuses a key by when it was pressed | With a cut between them the release of a click came before its press, and the click counted as done. A key was lost without a word because the press that brings the keyboard had been refused. [orders.test.ts](test/unit/program/orders.test.ts) makes up such orders by the thousand |
| In Vivaldi nothing of another tab comes between the press and the release of a click | All input goes through one line there. With twelve scripts at once the page had moved by the time of the release, and the click went to what was there then |
| A click whose release missed is made again if the window changed its size after the press. If the page moved the button itself, it is not | Playwright looks only where the press lands and calls the click done, though the page got none. In Vivaldi the first download of a window opens a panel beside its pages, and with twenty agents at once a click was lost there in one of eight runs. What a page does on the press may not happen twice (`relay/inside.ts`) |
| In Vivaldi a click, a key and a script that acts like a click wait for a second after their tab came from another window, and such a move waits for a second after them | When a page opened a window in the 0.1 s after a move, the whole interface of Vivaldi died and started again. Every new tab comes that way |
| A page that was given the full screen and lost it gets no input before it has drawn in its old size | Vivaldi gives the size back in steps, up to 0.25 s later. It threw away what was clicked until then and reported that all went well |
| Commands that change every tab of a process (time zone, language, speed, the old way to be offline) are refused with what to do instead. Offline is switched on by rule, for one tab | The browser puts tabs of the same site into one process, also the person's |
| Tabs that close up to 30 seconds before the browser ends count as lost by a restart | A browser that quits closes its tabs first. They looked as if the person had closed them, and were not opened again |
| The extension gives a download a shorter name when its own has more than 200 bytes, only on sites that an agent uses now | Chrome cannot save under more than 255 and opens a window for the person |
| Versions side by side, one file names the current one | No moment with half the files replaced |
| Fixed listeners: the class is changed once, not each object | One place to look |

## Checks

The question is not whether the tests pass but **which broken product would still pass them**.

| Promise | How it could look fine and be broken | Who judges |
|---|---|---|
| Honest answers | "No change" while the server still thinks, or refused. What code of the script made the page send counts only if the code looks like a click. A look at one thing keeps quiet about the rest. A new method of Playwright acts and nobody notes it | The test server's own record. A unit test compares the table in `scripts/calls.ts` with the methods that Playwright really has |
| Right tab, own tab | The click lands, but in a neighbour | Each page tells the server its own token. A second connection to the browser that is not tabctl's |
| Runs once | The answer is lost and the script runs twice | The server counts tokens |
| A click counts once | It holds until the page answers it with a frame of another extension, such as a password manager's. The browser cuts the connection, and Playwright clicks again | The page lists every event it gets, while a stand-in for the other extension adds its frame at each part of the click |
| No password shown | Hidden in the text, but in a file, a log or half an answer | Every test uses new passwords and gives them to the harness, which searches every answer and every file after every set |
| A login only to its site | It holds on every page that stands still | Pages of another site that keep whatever arrives. `test/system/login/moves.test.ts` changes the page before every single command that `login()` sends, also before the key for Enter itself |
| Page text is not ours | A line break that JavaScript does not split at | The gate has the program's own list of lines. Nothing else may carry the mark |
| Survives | Works after a clean end, not after a power cut | Ended with `kill -9`, files cut short, connections cut by the gate at every message in turn. Disks made of files, copied at the moment of the cut: what was not made safe is missing |
| Leaves the person alone | The test types more slowly than people do | Real key presses from the system, counted by the page they belong to |
| Works installed | Tests run from the source folder | `setup` on a machine that has never seen it, then a new session of each harness |

- **The gate** sits between browser and program in tests, as the program the browser starts. It can hold, drop or cut a message and keeps the log. The product has no code for it.
- **After every set** the harness checks what must always hold: no password anywhere, every agent's tab answers, no error in the program's log, and the log of the channel fits the imitation of the browser in the core's tests. If it does not, the imitation is wrong.
- **Each protection is broken once on purpose**, to see its test fail. That is done while it is written, and not kept.
- A check that fails now and then is a fault until the log explains it.
