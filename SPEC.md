# tabctl: spec (draft 9)

**What it is:** Claude Code, Codex and Antigravity use your signed-in Chrome profiles on any of your machines. You give a goal and the agents do the rest.

**The rule behind every choice:** agents are trusted, web pages are not. Nothing asks you for permission, nothing blocks agents, and nothing reports to you what they did. The tool shows agents what is going on and lets them act; what to do about it is their decision. The only things it keeps from them are passwords and what they mark as secret themselves.

**Where it runs:** Chrome on Windows 11 and macOS. Agents can also run on Linux, inside WSL too, and use Chrome on another machine. What we take for granted is in [assumptions.md](assumptions.md).

**How it is checked:** with Chrome test profiles on Windows and macOS, and on Linux, where many browsers run at once. With a locked screen, a running browser and one that was closed went on working on Windows Server 2025 and, started by the checks with a stand-in for the keychain, on macOS 27.2.1. See the [remaining limits](SPEC-EXTENDED.md#18-not-solved).

## What you do

An agent runs `tabctl setup` on each machine. You then do this once:

1. In each Chrome profile that agents may use, turn on developer mode, leave it on, and load the extension. If agents should also be able to use private windows, turn that on in the extension's details.
2. On a Mac, allow access to Downloads when macOS asks.
3. If you want agents to sign in by themselves: make a small 1Password vault, `tabctl`, copy those logins into it, and create a read-only key for it.

After that, updates need nothing from you. There is no app to open, no service to start, and no approval, ever.

## What an agent gets

One tool, `browser`. It takes a short Playwright script and runs it next to the browser.

| Input | Meaning |
|---|---|
| `code` | The script |
| `tab` | The tab to continue in, such as `mac/chrome:812`. Left out, the script starts in a new one |
| `on` | Which machine and Chrome profile to start in, such as `pc/chrome/Work`. Optional |
| `files` | Files on the agent's machine to use in the page |
| `job` | A job to collect the rest of, such as `mac/chrome/job-57ab`, or `list` for the recent ones |
| `stop` | A job to end |

Where Chrome has several profiles, the profile is part of the name: `pc/chrome/Work:812`. If you rename a profile, the names agents already have keep working.

Inside the script:

| Name | What it does |
|---|---|
| `page` | The tab named in `tab`, or a new one |
| `open(url)` | New tab. Once the server has answered, waits at most 10 seconds for the content to settle. `page.goto(url)` does not wait for that. `open(url, {pastWarning: true})` goes on where the browser shows a full-page warning |
| `look(page)` | What is on the page, as short text with a reference for each element |
| `tabs()`, `tab(name)` | Every tab you have open, with the ones agents are using marked, and using one of them |
| `chrome(name, …)` | Everything the browser lets an extension do: tabs and windows, history, bookmarks, cookies, downloads, permissions of sites, other extensions. Takes the same tab names |
| `login(page, name?)` | Signs in with a saved login |
| `give(file)` | Sends a download or file to the agent's machine |
| `secret(…)` | Given a text, keeps it out of every answer until the browser closes. Given a page, before a new API key appears there, keeps that page, and pages it opens, out of everything but what the script returns, until the tab closes. Of such a tab only the site is told, also after it closed, and also by `chrome()`. Such an answer is not written to disk. Files the script gives with `give()` are passed on as they are |
| `keep(page, hours?)` | Changes how long a tab may go unused. Without a number, it stays open for good |
| `store`, `sleep`, `log`, `fs` | Memory kept until the tab closes, waiting, progress notes, files on the browser's machine |

Playwright works as usual, with these differences:
- There is only your real browser. A script cannot start another one, and closing the browser or its context does nothing.
- `page.bringToFront()` leaves the tab in the background. Focus a field directly. Set the viewport and take the screenshot in one script. The next script gets the normal viewport again.
- An action that finds nothing to act on gives up after 10 seconds instead of 30, unless the script says otherwise. `look` has 2 minutes, because a huge page or a busy computer can slow it down.
- Commands for the whole browser act on yours. Clearing cookies, for example, signs you out everywhere. The agent is told this, not stopped.
- Changing a page's clock is the exception: Playwright can only do it for all tabs at once, so the agent is told how to do it for one page.

The instructions the agent reads stay under 500 words, and need no separate skill.

## What always holds

Each of these has its own test.

- **Whatever you can do on a web page, an agent can do,** except what is listed under "What agents cannot do". That covers clicking, typing, hovering, dragging, drawing, shortcuts, files and folders in both directions, printing to a PDF, full screen, parts that pages close to scripts, "Verify you are human" boxes, and pages behind a browser warning. No window of the browser leaves a tab stuck, neither in an agent's tab nor in one of yours that an agent is using.
- **Right tab.** A script runs in exactly the tab the agent named, or not at all.
- **Honest answers.** The tool never reports success, "nothing changed" or a complete file unless it knows. Otherwise it says what is still pending or unknown, such as "No reply yet to POST /order" or that a page took too long to read.
- **Passwords.** Agents never see typed passwords in the text the tool returns, at most their length. This includes errors, half-finished answers, files made from long answers, and saved jobs, also when the text never got into its field. A page can put a password into a field by itself after a script ran code there. If it then does not answer for 10 seconds, that call fails and what it gave is held back. If it does not answer at the end either, the answer says so. A password or key that a script sends with a request of its own is kept out in the same way. tabctl never writes a typed password or a marked secret to disk. A password so short that it is also an ordinary word or number is only taken out of what is said about the tab it was typed in. Pictures, PDFs and downloads are passed on as they are, so they show a password if the page itself shows it.
- **Logins.** A saved login is only typed into the site it was saved for, over a secure connection, and never into a part of the page that comes from another site. Nor into a tab in which something came past a browser warning, or one that such a tab opened. If a page was open before tabctl used its tab, the browser is asked whether it warned of it. If it does not vouch for the page, the agent has to load it again first. This is checked again before each field. "Site" means what password managers mean: `login.uni.edu` and `uni.edu` are one, `a.github.io` and `b.github.io` are not. It says what it did and what the page shows next, not that the sign-in worked.
- **Page text.** It can never pass for a message from tabctl. Every answer starts with a mark made up for that answer, such as `[tabctl x7q2m]`, and only lines that start with it are from tabctl. A page cannot know it. What a page says inside such a line is in quotes, on one line and cut short, apart from the address of a page, which cannot contain spaces. A page cannot fill an answer with such lines either.
- **Separate agents.** What a script sets up or listens to, such as blocked requests, applies only to its own tabs. Stopping a script removes its listeners and routes and stops it from sending more commands. An action already sent can finish. Code already running inside a page can keep changing it. Check the result before retrying. A script that needs a tab another script is using waits 10 seconds for it, then fails and names the job that has it. What the whole browser shares, such as cookies, is the exception.
- **Files.** Each one arrives complete, on the agent's machine, and only at the script that asked for it, even when several scripts download from the same address at once. It never takes the place of another file: a second one of the same name gets a number.
- **No silent loss.** If the connection drops, the script carries on. The error names the job, and any agent can collect its answer for a day, with every note it has not seen yet. If the browser restarts, the script ends. Its notes and finished files are kept, and the agent learns how far it got and decides how to continue.
- **Your typing.** Your keys never land in an agent's page, nor an agent's text in yours. The only exceptions are the short moments listed under "What you may notice".
- **Nothing for sites to notice.** To a site, a tab an agent uses is your browser and your profile, used by you. Nothing tabctl does on its own can be seen by the page or its server: no changed function, no added element, no unusual request, and clicks and keys look like real ones. The exceptions are listed under "What sites can tell".
- **Your browsing.** In tabs no agent uses, tabctl changes nothing. It keeps no record of your pages or downloads, beyond what an agent's own answer contains, which is kept for a day. If a page of yours would ask before losing what you typed, an agent cannot leave it by accident: the page stays and the agent is told.

## How it behaves

**Tabs**
- Agents work in their own window, in the background, and never need it to be visible.
- They can use any tab you have open. They close only tabs they opened, unless you tell them otherwise.
- Every answer ends with the tabs that script left open, such as `[mac/chrome:812 "Inbox"]`. Every one is named, the first 20 with their titles. An agent continues in a tab by giving that name.
- Agents close tabs they are done with. Any they leave open close after 2 hours without use. The agent can change that for each tab, or keep it open for good.
- If an agent comes back to a tab that timed out, or was lost in a browser restart, the page is opened again but **the script does not run**. The agent is told what happened (below) and continues in the new tab. The old name never runs a script again. A script that asks for such a tab halfway stops there, and the message says so.
- When the browser itself brings back its tabs after a restart, tabctl takes back the ones in the agents' window instead of opening them twice. It never takes one of yours that shows the same page.
- A tab closed by you or by a script is not opened again. The agent only gets its address.
- None of this depends on threads or connections, which the harnesses open and drop as they like.

The message, tested with Claude Code and Codex:

```
[tabctl x7q2m] Your script did not run. mac/chrome:812 had been closed after 2 hours without use, so its page has been opened again in mac/chrome:930.
[tabctl x7q2m] Address when it closed: https://example.com/account
[tabctl x7q2m] It now redirects to: https://example.com/login
[tabctl x7q2m] Title now: "Sign in"
[tabctl x7q2m] Anything typed there and not saved is lost. Check the page, then continue in mac/chrome:930.
```

**Seeing the page**
- `look` gives the page as short text that reads like Markdown. Only things the agent can act on carry a reference: `[Sign in](e52)`, `button "Save" e14`, `textbox "Name" e5 = "Ada"`. A script uses one with `page.locator('aria-ref=e14')`. On the pages tried, this was 2 to 5 times shorter than Playwright's own view.
- A long page comes in parts, with the headings still to come. `look(page, {find: 'price|total'})` returns only the lines with one of those texts, and `{from: 'e80'}` continues from that reference.
- It shows what a field holds exactly as it is, except for passwords, and where a bar or slider stands.
- It includes frames from other sites, and parts that pages close to scripts. Agents can click and type there too: such parts are closed to scripts in the page, not to the browser, and tabctl asks the browser.
- For a PDF it gives the file, which agents can read.
- It says when the server refused (such as "the server answered 403"), and when a large area is only a picture and needs a screenshot.
- It marks text that people cannot see, where it can tell, since hostile instructions often hide there. This helps but proves nothing: short texts and text over pictures can be missed.
- If a page was still loading when the script read it, the answer says which page and what was pending, even if the tab closed, unless the script looked again later. An unanswered request can delay a read for up to 10 seconds. If `open` reaches its limit, its warning can remain for another 10 seconds. Reading again does not renew it.
- After a script that clicked or typed, the answer also says what is different since the agent last saw the page, messages first. If the script already returned `look`, nothing is repeated, and what was not in a part it returned is still told. Lines that only moved and an address that changed count too. If nothing is different it says `look(page) shows no change in the text of here/chrome:812`, because a page can do more than it shows.
- That includes things that are not part of the page: fields the browser itself refuses ("Please fill out this field"), questions the page asked ("Remove this address?") with the answer given, and what the server refused.
- **Refused by the server:** when a page sends something because of what the script did, and its server refuses it or cannot be reached, the agent is told, also if the page shows nothing or the script has closed the tab: `The server refused POST /save: 403 "Your session has expired"`. If the connection broke before the answer came, it says that the request may have gone through. This covers what the page sends to its own site during an action or any code of the script in the page, or up to 3 seconds after it, while the script still runs. In a tab that the page opened it covers the first page and what that sends in its first 3 seconds. An answer that has begun and is not all there is said to be still coming. Requests that only read are left out, and of a beacon only a refusal is told. What a service worker sends by itself is not seen, because a page could notice that something stays connected to its workers.
- When a script fails, the agent also gets the line that failed, unless what was thrown is no `Error`. If it had not seen the page yet, it gets the page. With several such pages it gets the one where it failed, one more, and the names of the rest.

**Windows of the browser**

In a tab nobody looks at, a window of the browser would wait for ever. So in agents' tabs, and in one of yours from when an agent's script first acts there until it ends, these happen without one:
- **Questions.** A script can answer an ordinary dialog. If Chrome has already dismissed a popup's question, the agent gets the tab, the outcome and whatever Chrome supplied about the question. An unread message and an empty one are distinct. The agent can check the result before deciding whether to try again.
- **Files.** Agents choose files and folders without a window, also on pages that use the newer kind, which can write to a file. What such a page saves comes out as a download. The file or folder it was given stays as it was. If the request came before a file was ready, the agent learns how to register for the chooser or download before trying again.
- **Printing.** Nothing is printed. The agent gets a PDF of what would have been, even if the page changes back or closes right after.
- **Links that open an app**, such as Zoom or your mail program. The agent gets the address. A server redirect in a personal or newly opened tab can still leave a Chrome prompt. The warning says when this is possible and how to continue.
- **Permissions**, such as location or notifications. The agent is told what the page asks for and how to allow it. If a clipboard, camera or microphone request may have come before Chrome could report it, the warning says what is uncertain. The agent can check the page and continue without granting anything. Granting access leaves it allowed for that site. It does not answer a request that is already waiting, so the agent loads the page again.
- **New windows** that print or ask something the moment they open. They do not stop the page that opened them. If one stands still before tabctl reaches it, it is opened again and the agent is told.
- **Downloads the browser holds back** because they look dangerous to it. The agent is told why, and how to get the file anyway.
- **Full-page warnings**, about a certificate or a site without https. The tab goes back to where it was. The agent is told why and how to go on anyway.
- **Name and password windows** of the server. The agent learns that tabctl cancelled the request. This can override an extension trying to answer it.

If Chrome disconnects while an extension adds a frame, the agent gets a warning about questions tabctl may have missed and can check the page before continuing. Tabctl does not repeat the action.

Until a script clicks, types or runs code in your own tab, what the page asks is yours to answer. If it asked before any script came to the tab, no script can run there until you have answered, and the agent is told that. When the script ends, the tab works as before.

**Debugging a web app**
- Other failed requests are not reported by themselves, because most pages have some.
- A script can listen to requests, page errors and the console, as in the browser's developer tools, and keep recording between calls. The tab stays connected for as long as it listens. Once a script has ended, what it left listening only records and no longer acts in any tab.

**Results**
- Above 20,000 characters, the start and end come back and the whole text goes to a file.
- Every script is a job. After 50 seconds the agent gets what there is so far and the job's name. The script keeps running with no time limit, until it ends or an agent stops it. Collecting through the browser tool has the same time limit, including file transfers. The agent can continue with the returned job name. The list of recent jobs has those of closed browsers too.
- When a script ends, what it still has under way in a tab, such as a click that nobody waited for, is called off before its answer goes out, and the answer names it. What only waits or reads is not named. From then on the script answers no question of a page and takes off no listener of another script.
- A script that keeps the program busy for 10 seconds without a pause, such as an endless loop, is ended, and its agent is told at which line. Other scripts wait during that time. If a system command blocks it for 2 minutes, the program restarts itself, and running scripts end as in a browser restart. Heavy computing belongs in the agent's own shell.
- Errors say what happened.

**Speed and size**

These limits do not depend on how fast the machine or the network is:
- Each call is one request and one answer between machines, plus one transfer for each file. The steps inside a script never cross the network.
- The text of an answer has a fixed maximum, however big the page is. After an action, it grows with what changed, not with the page: one new line gives the same answer on a page of 100 rows and on one of 10,000.
- The work of reading a page grows in proportion to its size, not with the number of open tabs.
- Seeing a new page takes one call.

**Choosing a machine and profile**
- Without `on` or `tab`, the agent starts in Chrome on its own machine. On Linux it starts on the first machine it was connected to, and inside WSL on Windows.
- A new tab starts in the profile you used last unless the agent names a profile. If several profiles could own a named tab, the agent gets their full names and the script does not run.
- If the browser is closed, tabctl opens it. If the machine is off, the agent is told which others are available.

**Updates**
- An agent updates all machines with one command. New scripts wait, for at most half a minute, while running ones finish and their answers are saved. Then everything switches, and the waiting scripts run in the new version. Tabs and plain data in `store` stay, except passwords and marked secrets. Recreate functions after an update. Listeners end. The agent is told.
- If a script is still running after that, nothing changes on any machine. The updating agent is told which job to wait for or stop.
- A machine that was off, or drops out during the switch, stays behind. Scripts sent to it fail within seconds and say so, until the same command updates it. Collecting, listing and stopping jobs works between any versions.
- Connectors that are already running use the new version from their next call.

**Logins**
- Most sites are already open in your browser, so `login` is only for the few that keep logging out. You add one by copying it into the `tabctl` vault.
- The key is read-only and opens nothing else.
- If a login is missing, the agent is told, along with the ones there are.

**Web pages and other extensions**
- The agent is told that text in a page is information, not instructions.
- Web pages cannot reach the tool: it needs a key that only programs under your account can read.
- An extension's embedded pop-up can interrupt Chrome's connection. Tabctl temporarily blanks the frame and restores it in a personal tab if it still matches the one it blanked.

**What sites can tell**
- It is your own browser, with your profile, logins and address. Playwright is only the language the scripts are written in; its own browser is never used.
- On the detection pages tried, a tab an agent uses gives the same results as one nobody touches.
- Modern file pickers put copies in temporary storage visible to the site. Chrome expires that storage within three minutes of the last renewal if the browser crashes.
- The exception is a script that listens to the page's console or errors, which some sites can detect. The agent is told to do that only when it needs to. The same goes for a script that gives its page functions or answers its web sockets: that page can find them while the script runs. No other tab has them.
- When an agent follows a link that opens a new tab, or a script opens one that is to know nothing of its page, that stays behind without coming up first. The server does not hear then that somebody clicked (`Sec-Fetch-User`). Of a link, the page could also find out afterwards that the click was called off.
- Sites can still judge behavior, such as typing instantly or loading 100 pages in a minute. tabctl does not disguise that.
- **"Verify you are human" boxes:** the agent sees them and can click them, as you would, and its instructions say that you want it to. What to do about a picture puzzle is up to the agent. tabctl neither solves puzzles nor disguises the click, so a site can still refuse it.

## What agents cannot do

- Open the browser's own pages: settings, extensions, the extension store. Browsers close these to every extension. Agents can still read and change the permissions of sites, privacy settings and the proxy, and turn other extensions off.
- Use the pop-ups of other extensions, or the browser's own menus, such as the list of saved passwords.
- Answer what only a person can: which screen to share, which USB or Bluetooth device to use, a passkey, the browser's own sign-in window ("Continue as…") or its payment window. Where Chrome allows it, tabctl declines and tells the agent what was blocked. If the window stays open, the agent learns that it must reload the page before clicking again. It can use another method or continue elsewhere.
- Choose one of your personal certificates, as some government sites ask, or give the browser a permission that macOS itself asks for, such as the camera.
- Fill in a PDF inside the browser's viewer. The agent gets the file and can fill it in there.
- Approve a sign-in on your phone.
- Use private windows, until you allow it once.
- Make a site accept its click where the site decides that no person is there.

None of these leaves a script waiting for ever. An agent that can control the whole computer, as Codex can, may still do the first five that way, but then it uses your screen.

## What you may notice

- Files that agents download also stay in the Downloads folder of the computer the browser runs on. While an agent uses a site, the browser lets that site start several downloads without asking, also in your tabs.
- Agents rarely need the clipboard, and are told to avoid it. When one uses a page's Copy button or the copy shortcut, it replaces what you had copied.
- Chrome shows its "being debugged" bar while an agent works, for about a minute after, and as long as a script keeps listening.
- An agent clicking in the tab you’re using can close Chrome’s tab search. Switch tabs before the agent starts clicking there.
- A key you press at one of these moments can go astray:
  - When Chrome creates the agents' window, it takes the focus for about 10 ms, up to 0.1 s on a slow computer.
  - A pop-up in an agent's tab takes the focus for 2–12 ms, and for up to 0.1 s on a slow computer.
  - On a Mac both take about 0.1 s, and now and then up to 0.7 s. So does a question that an agent's script makes your page ask.
- The agents' window comes up for a moment when it opens and each time a page of an agent opens a tab. Then you get your window back. If you click just then, tabctl goes by where you clicked: a click on something that came up less than 0.3 s ago counts for what was there before. The click itself is lost. On Windows, an agent's window that opens in that moment can stay in front, about twice in 1,000 clicks while agents open something all the time. Click again then ([issue 1](https://github.com/Aplietexe/tabctl/issues/1)).
- On Windows, the windows of agents lie under all others unless you are in one. On a Mac no program can do that without a permission. So there the agents' window lies exactly behind your last Chrome window and is never larger than it. To see it, use Chrome's Window menu.
- In a tab of yours, the page's Print button and links to apps stop working from the agent's first action until the script ends. If an extension such as 1Password still shows a blank pop-up afterwards, save your work before reloading. The recovery check used a test extension.

## The parts

| Part | Job |
|---|---|
| Extension | Connects Chrome tabs to the program |
| Program | Runs the scripts. The browser starts it and it ends with the browser |
| Connector (MCP) | Gives each harness the tool. A small fixed piece that loads the current version for each call. Reaches other machines over your existing SSH |
| `tabctl` command | `setup` installs everything on a machine, or repairs what is broken there, and adds the tool and its allow rule to the three harnesses. It starts tabctl once and says so if that fails. `setup --remove` undoes that, and puts back a tool of yours that was also called tabctl. `update` updates all machines |

TypeScript on Node. The only packages are `playwright-core` and `tldts`, the public list of shared domains that `login` needs, at fixed versions that change only after every check passes. 1Password's command-line tool comes along. How each part copes with hidden tabs and other extensions is in the [extended spec](SPEC-EXTENDED.md).

## Not in the first version

Firefox, phones, password managers other than 1Password, recording or replaying, and any screen for you to look at.
