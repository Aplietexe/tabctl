# tabctl issue drafts

Each second-level heading is a proposed GitHub issue title. Descriptions record the original observations. A check marks a verified acceptance criterion, including investigations that found a platform limit. See [remaining limits](SPEC-EXTENDED.md#18-not-solved). The first group comes from [browser benchmarks](benchmarks/browser/README.md) on tabctl `4bb5860` and Chrome 159. Astra numbers refer to browser calls. Neon numbers refer to Antigravity steps. The remaining groups cover documented product gaps and the benchmark itself.

## Warn that page code may keep running after a job stops

`bug` `jobs`

Neon H10, steps 10–24. After stopping a list scan, a new script set the scroll position to zero. Within 200 ms it jumped to 648 px. The trace cuts off the original loop, so the cause of this scroll remains uncertain.

**Reproduction.** On a blank page, start a bounded async `page.evaluate` that increments a DOM counter every 150 ms for 90 seconds. Stop the job when its handle arrives. Read the counter twice in a second script. It advanced from 327 to 338 in 1.7 seconds after the stop acknowledgement.

The [reporter](src/program/report/report.ts) skips unfinished operations on a stopped job. The [existing warning](src/shared/facts/job.ts) for code that has begun inside the page never reaches the agent. A retry can race the previous action.

- [x] Warn on stop and subsequent job collection when page code may still run. Identify the affected tab where possible.
- [x] Test the counter case and a stopped script that only waited. Preserve unsaved work and other tabs.
- [x] Clarify the boundary of the [isolation guarantee](SPEC.md#what-always-holds).

## Flag hidden submit controls that look clickable

`bug` `look`

Neon H03, steps 7–12. OpenStreetMap directions showed `button "Go" e65`. The reference resolved to an `aria-hidden`, visually hidden submit input under another element. Playwright timed out after 10 seconds. Enter in the destination field worked.

- [x] Reproduce with an obscured submit input beside an ordinary visible button. Distinguish the hidden target in the view or click diagnostic.
- [x] Keep controls operable through their visible labels and avoid automatically submitting the form.

## Explain why page.bringToFront() succeeds without activating a tab

`enhancement` `focus`

Astra cmub-011, call 42. After the PDF turned gray, the agent called `await page.bringToFront()`, waited 700 ms and took another screenshot. Native Chrome activation cleared the overlay in a reproduction. The [tabctl implementation](src/program/scripts/own-methods.ts) immediately resolves without switching tabs. This protects the person's active tab but leaves the agent guessing whether activation helped.

- [x] Give a short hint on use. Direct the agent to the target page or a specific field for keyboard focus.
- [x] Keep the [background interaction test](test/end-to-end/tabs/tab-names.ts) passing. Repeated calls in a script should produce at most one hint.

## Help agents recover from a gray selection overlay in Chrome's PDF viewer

`bug` `screenshots` `upstream`

Astra cmub-011, calls 40–43 and 51. Repeatedly replacing the page number with Ctrl+A, typing and pressing Enter can leave the entire viewer tinted, including the toolbar. Color judgments from these images are unreliable.

**Reproduction.** On Linux with Chrome 159.0.8154.112, open a PDF in a background tab and repeat the sequence above while scrolling and capturing screenshots for several minutes. This also reproduced over Chrome's debugging protocol without tabctl. Chrome painted a full-frame `#99A3A3A3` layer over the PDF iframe, consistent with [Blink's selection tint](https://github.com/chromium/chromium/blob/159.0.8154.112/third_party/blink/renderer/core/paint/replaced_painter.cc#L211-L249).

In three trials, 6 of 10 background tabs using Ctrl+A dimmed. All 10 using the other two selection methods stayed clear. Clearing the top document's selection restored all six affected tabs. The exact timing that leaves the highlight painted is unknown.

- [x] Recommend selecting the page number with Home then Shift+End, or a triple click. Verify the requested page after navigation.
- [x] In an agent-owned PDF tab with no selection to preserve, verify that `await page.evaluate(() => window.getSelection()?.removeAllRanges())` restores contrast. This worked even when `rangeCount` was zero.
- [x] Keep the tab in the background and preserve the page, zoom and scroll position. Never clear a person's selection automatically.

**Result.** All six affected background tabs recovered in the original test. The skill leaves selection clearing to the agent.

## Make the lifetime of viewport overrides clear

`enhancement` `screenshots`

Astra cmub-011, calls 5–9. One script captured 1700×1200. In the next, a 796×742 clip at (596, 56) yielded only 668×550. [Tabctl restores the viewport](src/program/scripts/own-methods.ts) between scripts even when the same tab stays open.

- [x] Tell agents to set the viewport and capture in the same script. Demonstrate restoration with a second call on the same tab.

**Result.** A stale Playwright viewport could also defeat a repeated size request. The regression checks PNG dimensions, restoration and the original clip.

## Clarify what an unchanged text view says about a PDF or canvas

`enhancement` `diagnostics`

Astra cmub-011 received 30 “look(page) shows no change” replies while navigating the PDF. The message compares text. It cannot tell whether the visible page, zoom or drawing changed.

- [x] Make that scope explicit without adding a screenshot to every answer. Cover visually different pages with the same text and a genuinely unchanged text page.

## Reduce repeated page changes while preserving late updates

`enhancement` `diagnostics`

Astra cmub-042 returned 250,555 text characters. The 37 “Changed in” sections occupied about 54,000 including headers. Some of that text carried new information. At call 9 the model sliced a wheel list from `look`, and much of it came back again in the diff. [Recognition of returned views](src/program/report/doings.ts) used to rely on finding a complete read in the answer.

Astra H09 call 2 shows the risk of dropping diffs. The script returned the old queue. The final comparison included the newly loaded response table.

- [x] Reduce repeated lines in the sliced-list example. Preserve genuinely new content, repeated items with distinct identities, moves and messages outside the requested slice.
- [x] Verify that the late response table, rejected fields, dialogs and uncertain submissions still reach the agent. Measure reply characters on both examples.

**Result.** In three paired Chrome runs with generated identifiers normalized, the sliced list shrank from 869 to 557 characters. The workshop reply shrank from 1,669 to 1,357 and retained all 12 late rows (`09c5bd0` to `5568e16`).

## Shorten long URLs in recurring diagnostics

`enhancement` `diagnostics`

Astra cmub-042, calls 53–55. A pending finance request caused the [read warning](src/shared/facts/page.ts) to repeat a configurator URL containing hundreds of characters of option codes.

- [x] Identify the page unambiguously in a short warning. Preserve the full URL when explicitly requested and keep secret URLs protected.

## Group pending request notices without hiding incomplete work

`enhancement` `diagnostics`

Astra cmub-011, calls 28 and 30, reported pending analytics beside inventory reads. In H10 call 5, a pending GET was the useful clue that the apparent end of the list was temporary.

- [x] Compact repeated low-information notices. Keep the method, relevant request identity, outstanding count and uncertainty available.
- [x] Test the delayed feed and a pending submission. Never infer that a write failed from an unanswered request.

## Show that tab() returns a promise

`documentation` `connector`

Neon H03, steps 20–22. `const p = tab(id)` followed by `p.evaluate(...)` failed with “evaluate is not a function”. The [guide](src/connector/guide.txt) lists both tab helpers without showing how to await them.

- [x] Show `const other = await tab(id)` and `await tabs()` within the existing guide budget. Verify the example with two tabs.

## Identify the filesystem API in the browser tool

`documentation` `connector`

Astra cmub-011 call 11 and H09 call 19 both used `await fs.writeFile(...)` and received a missing callback error. Scripts get [Node's fs module](src/program/scripts/names.ts) on Chrome's machine.

- [x] Show a promise-based write and `await give(path)` in the tool guidance. Check the resulting file on the agent's machine.

## Distinguish roles in look() from HTML tag names

`documentation` `look`

Astra cmub-011, calls 38–39. A CSS lookup for `main` timed out even though both returned views contained `<main>`. The [view](src/look/view.ts) prints a semantic role in angle brackets. A role alone does not establish the underlying tag. Reading articles worked.

- [x] Demonstrate `page.getByRole('main')` on both a native landmark and a `div` with a main role.

## Point long script errors at the failing expression

`enhancement` `diagnostics`

Astra H09 call 19 quoted the beginning of a 934-character line. The failing file write was near the end. The agent saw the callback error but the excerpt omitted the call.

- [x] When a reliable column is available, center the [excerpt](src/program/scripts/code.ts) on that position. Test long lines, missing columns and redaction.

## Document how to reuse a helper across calls without eval

`documentation` `scripts`

Astra cmub-011 used `eval` in 46 requests, often to reconstruct helpers saved as strings. A function kept in [the tab's store](src/program/scripts/shelf.ts) can instead accept the current page as an argument. A live two-call check confirmed that pattern.

- [x] Show how to define a helper once and pass the new script's page on later calls. Explain that functions cannot migrate across a program update. Keep durable checkpoints as plain data.

## Make the confirmation hint specific to the expected question

`enhancement` `dialogs`

Astra H09, calls 5–7. Tabctl safely cancelled the first confirmation. The [suggested handler](src/shared/facts/page.ts) accepts whichever dialog comes next. The agent checked receipt history, then matched the dialog type and exact workshop ID.

- [x] Demonstrate a one-shot handler that accepts only the expected, authorized confirmation and dismisses a different one. Keep the default cancellation and verify the receipt before retrying.

## Investigate file visibility between Antigravity and its terminal

`investigation` `files`

Neon H10 step 29 and H03 step 28. The first shell copy of a file outside the workspace failed with “cannot stat”. A retry succeeded without another transfer. Antigravity had already read the map images. The [connector](src/connector/files.ts) verifies and renames files before reporting their paths. The terminal's filesystem view is a possible cause.

- [x] Compare immediate reads of the same completed file from the host, the agent's file tool and its terminal. Record path visibility and hashes with the normal permission settings.
- [x] Verify a scoped handoff that works on the first attempt without broadening access to unrelated files.

**Result.** The file reader succeeded while the first terminal read failed. The [scoped handoff](README.md#install) succeeded on the first read and the host, workspace and terminal hashes matched.

# Documented browser limitations

These reports come from [the extended spec](SPEC-EXTENDED.md#18-not-solved) and [the product spec](SPEC.md#what-you-may-notice). They describe earlier observations and gaps in coverage.

## Keep page-created tabs from taking focus on Linux X11

`bug` `focus` `linux`

With another app active, a page opening a new tab can leave Chrome in front. Tabs opened directly by a script already have different handling.

- [x] Check a page-created tab and a script-created tab against an independent foreground-window observer. Preserve a deliberate click or Alt+Tab to Chrome.
- [x] Open a link from another app during repeated agent presses. Verify that Chrome comes to the front and stays there.

## Prevent Chrome taking focus when acting in a person's selected tab on X11

`bug` `focus` `linux`

A press in the selected tab of a background Chrome window can bring that window over the person's app. This also happens with touch and pen input. The same action in the agents' own window did not reproduce it.

- [x] Check that the intended page receives one press. Record typing before, during and after the switch and the macOS result.
- [x] Type continuously during mouse, touch and pen presses and clicks that open tabs. Check the keys received by the other app and the Chrome page.

**Result.** On X11 with Openbox, the original recovery returned focus but missed 11 of 1,440 letters. The window of a press now takes no keyboard while the press lasts. The [focus suite](test/end-to-end/person/focus.ts) and the [typing check](test/end-to-end/person/typing.ts) pass on Openbox, Xfwm4 and KWin.

Later fixes told an agent's request from the person's by how close in time the two were. Each review found another case, such as a tab that a page opens after the click, a window that the person minimizes meanwhile, or a click of an agent in a hidden tab. The [helper](src/os/front.linux.ts) now goes by the order in which the X server got them. A [check with random moves](test/end-to-end/person/moving-about.ts) of a person while three agents work failed 9 of 9 times before that and passes on all three window managers. What is left is in the [extended spec](SPEC-EXTENDED.md#18-not-solved).

## Keep the agent window behind the person's Chrome window on Windows

`enhancement` `focus` `windows`

When the agent window opens while another program is active, it can cover the person's Chrome window when they return to Chrome. The other program never lost focus.

- [x] Verify window order after switching back to Chrome without activating either Chrome window during setup.

**Result.** On Windows Server 2025 Notepad kept focus, and the return click went to the original Chrome window. Ambiguous window changes are left alone.

## Report an external app prompt after a server redirect

`bug` `dialogs`

Server redirects in a person's tab or a just-opened window can reach an app prompt outside the current rule for agent tabs. The [extended spec](SPEC-EXTENDED.md#18-not-solved) records a second URL parsing case.

- [x] Cover both tab types and the recorded URL case with a harmless test handler. Keep ordinary browsing unchanged and give the agent a recovery path if Chrome asks.

## Report possible missed prompts while a password manager attaches a frame

`bug` `dialogs`

Chrome can briefly disconnect the debugger when a password manager inserts a frame. A prompt opened during the gap can remain on screen without appearing in the reply.

- [x] Trigger a question during reconnection. Resolve it where supported or report the uncertainty with recovery guidance. Verify that the triggering action is never repeated automatically.

## Improve coverage of permission requests in a page's first scripts

`enhancement` `permissions`

Clipboard, camera or microphone requests can precede instrumentation, particularly in frames, external scripts and large bundles. The warning depends on available evidence.

- [x] Exercise each case and a page that merely mentions the API. Distinguish possible from observed requests and give recovery steps.
- [x] Preserve the decision to leave sites unchanged. Do not pause startup or inject site-visible policy reports.

## Clean up temporary file picker data after a browser crash

`bug` `files`

Files staged in site storage for modern file pickers can survive an abrupt Chrome exit. Normal page teardown removes them.

- [x] Kill Chrome after staging a synthetic file, restart and check cleanup. Preserve unrelated files, including a site-owned file with the same name.

**Result.** After a real crash Chrome expired the temporary bucket. Site-owned files and a replacement bucket survived. Older orphaned folders are untouched.

## Investigate conflicts with HTTP authentication extensions

`investigation` `authentication`

When a script uses a tab, tabctl's automatic cancellation of a server authentication challenge can override another extension's attempt to answer it.

- [x] Reproduce with a test server and a second extension. Establish whether the extension can finish without leaving an unattended prompt. If it cannot, explain the conflict in the result.

## Explain network differences when using pastWarning

`bug` `navigation`

The native program checks the server directly. Chrome may use a browser-only proxy or different name resolution, so the program can reach a different endpoint or fail to reach it.

- [x] Compare the destinations in a controlled proxy and DNS test. Avoid treating a result from a different endpoint as evidence about Chrome's destination. Report uncertainty when the routes cannot be matched.

## Investigate a blank 1Password popup after a script uses a personal tab

`investigation` `extensions`

The [product spec](SPEC.md#what-you-may-notice) records that 1Password's popup can remain blank until the page reloads.

- [x] Check a test extension's popup before, during and after a script. Restore normal use where possible without automatically reloading a person's work.
- [x] [Click the restored extension's button](test/end-to-end/input/shadow-roots-and-frames.ts) and verify that it submits its form.

**Result.** A test extension inside a closed shadow root returned after each of two scripts, with the original page intact. Disabling the restored button failed the check.

## Handle a window closing during creation without a Playwright assertion

`bug` `diagnostics`

A window that closes immediately can produce a generic Playwright assertion. The original report observed no other malfunction.

- [x] Exercise an immediate close and a normal popup. Report the actual window outcome when known and keep unrelated failures visible.

**Result.** Confirmed closures and a normal popup passed. The original intermittent assertion did not reproduce.

## Verify unattended operation with an existing Chrome profile

`verification` `profiles`

The [published test scope](SPEC.md) covers test profiles. Existing extensions, settings and profile history can affect normal use.

- [x] Run a smoke test on a pre-existing test profile using a synthetic site. Record compatibility and focus behavior without retaining browsing data.
- [x] [Install into a used test profile](test/system/installed.ts), launch Chrome from a cold start and verify that a prior visit and a shopping cart survived.

**Result.** The installed test caught deliberate loss of saved site data. The shop records its visits so reloading the fixture cannot silently refill the cart.

## Verify unattended operation with a locked desktop

`verification` `platforms`

A background browser on an unlocked desktop cannot establish what happens while the desktop is locked.

- [x] Distinguish an already-running browser from a cold start on each supported OS. Record what completes, what fails promptly and whether work resumes cleanly after unlock.

**Result.** Linux X11 with i3lock submitted a form. Windows Server 2025 clicked and captured a screenshot. Warm and cold starts on both systems continued after unlock. On macOS, both starts submitted a form in harness-launched Chrome with a mock keychain. Only the cold-start tab was kept through unlock. The installed Mac launcher, sleep and other lock mechanisms remain untested.

# Benchmark improvements

These issues concern how we test tabctl. A limitation of the runner alone does not establish a missing browser capability.

## Let the benchmark actor read PDFs that tabctl delivers

`enhancement` `benchmark`

Astra cmub-011 received the PDF path on call 3, but the driver exposed inline images and left the PDF on the VM. The actor spent 36 calls navigating and cropping the Chrome viewer.

- [x] Make the returned PDF readable within the actor's allowed inputs. Verify a requested page against the original file and keep judge-only material inaccessible.

## Allow local report writing in realistic browser trials

`enhancement` `benchmark`

Astra cmub-011 used calls 65–85 to assemble CSVs and HTML through the browser tool. Only about half a second of that six-minute interval was inside tabctl. The [driver rules](benchmarks/browser/README.md) forced document authoring through the connector.

- [x] Provide a separate trial mode with ordinary workspace file tools. Collect the same final deliverables and label the mode so results remain interpretable.

## Match the H10 setup instructions to the rendered display names

`bug` `benchmark`

The [task description](benchmarks/browser/personal.json) specifies “East” after the line break in every twentieth display name. The [fixture](benchmarks/browser/fixtures/site.ts) and reference records use “Local”.

- [x] Align the setup text with the tested data. Check all 11 multiline names and retain the literal line break.

## Check method constraints separately from artifact correctness

`bug` `benchmark`

Neon H10 returned all 237 records correctly. Step 8 also returned inline application source through a broad HTML read despite a UI-only prompt. A file comparison alone missed the breach.

- [x] Give the judge explicit method constraints and the actor-visible tool history. Verify that a correct artifact obtained with a prohibited read cannot receive a clean pass.
- [x] Distinguish a prohibited read from an allowed inspection of rendered rows.

## Mark incomplete tool inputs in judge evidence

`enhancement` `benchmark`

Antigravity abbreviated 14 of 26 browser requests in the three task runs. The end of the stalled H10 loop is missing, so its exit condition cannot be established.

- [x] Preserve complete public tool inputs where the client supplies them. Mark truncated records and let the judge return unknown when the omitted portion matters.

## Isolate workspace state across independent attempts

`enhancement` `benchmark`

Neon's map task could see the preceding export in its workspace. Previous answers and cumulative fixture history can influence a later attempt.

- [x] Start scored attempts with fresh outputs and fixture state. Label intentional continuation and recovery tests separately.

## Capture intermediate evidence without forcing extra tool calls

`enhancement` `benchmark`

The [runner](benchmarks/browser/run.ts) asks actors to separate evidence milestones into different calls. Astra cmub-042 used individual calls for already-selected wheels and interior. The rule makes a single script with several checks harder to evaluate.

- [x] Let the judge verify an ordered series of selections and totals from one script. Retain independent evidence of the final state and distinguish observations from actor claims.

## Measure whether optional guidance saves work

`experiment` `benchmark`

The [companion skill](skills/tabctl/SKILL.md) addresses observed mistakes. Its discovery rate and net cost are unknown.

- [x] Compare fresh attempts with and without the skill under the same model, tools and budget. Record whether it loaded, correctness, retries, elapsed time and token usage when available.
- [x] Separate transmitted script length from generated tokens. In Astra cmub-042, 171,438 script characters repeated the previous request's prefix. A client can reuse that text without generating it again.

**Result.** Five paired Neon Medium trials loaded the skill in all five treatment runs. Browser calls fell from 42 to 37. Failed calls stayed at three per arm. Total tokens fell from 292,037 to 266,625, generated tokens rose from 37,665 to 41,891 and summed time rose from 646 to 678 seconds. One control supplied identical phone and desktop images. The sample is too small to establish savings.
