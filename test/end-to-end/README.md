# End-to-end tests

They use the whole of tabctl as an agent does: through its connector, with the one tool `browser`, in a real Chrome or Vivaldi, on pages of a test site. They know nothing of how tabctl is built. The tests in `test/unit` need no browser, and those in `test/system` start one for a single part, such as the extension or updates.

```sh
node test/end-to-end/run.ts chrome                         # everything
node test/end-to-end/run.ts vivaldi 'tab-names|look'       # some sets
node test/end-to-end/run.ts chrome logins --only 'frame'   # some checks of a set
node test/end-to-end/run.ts chrome look --times 5 --slow 1 # five times, as on a busy computer, each in another way
```

Each set has a browser, a profile and a home folder of its own, so several run at once. What each agent was answered is left in `~/.tabctl-test/end-to-end`. What happened around a check that failed is in `test-results`.

| Folder | What is tried |
|---|---|
| `jobs` | Long scripts, notes, stopping, endless loops, calls that are cut off, listeners that stay |
| `agents` | Several agents at once, and what a script sets up for its own tabs only |
| `answers` | What agents are told: outcomes, changes, `look()`, requests, sizes, text of the page |
| `input` | Clicks, keys, drags and scrolling, also in frames and under load |
| `dialogs` | Windows of the browser: questions, printing, permissions, warnings, passwords for servers |
| `files` | Downloads, uploads, file pickers |
| `tabs` | Names of tabs, unused tabs, profiles, a browser that ends and starts again |
| `person` | What the person at the computer notices: focus, typing, their own tabs |
| `secrets` | Passwords, saved logins and what is marked as secret |
| `detection` | What a page can notice, compared with a person who does the same by hand |
| `machines` | A browser on another machine, updates while scripts run |
| `support` | The test site, the agent, the browser and the checks after every set |

`sets.ts` lists the sets. A set is one entry there, with its checks in one of these folders.

## Who says what happened

That tabctl says it did something proves nothing. So a check asks somebody else:

- **the test site**, which writes down what arrived and from which load of a page
- **the browser**, through a second connection that is not tabctl's, and through another extension
- **the system**, for files, the window in front and real key presses
- **the answer**, only for what the agent has to be told

After every set, `support/always.ts` checks the same things: the browser runs and every tab still answers, the person's tabs were not touched, no password is in an answer or a file, text of a page stands in tabctl's lines only in quotes, and the program logged no error.

Whoever adds a check that guards something breaks that protection once and sees the check fail. `--from <folder>` runs the tests against such a copy of tabctl. The copy is not kept.

## What is not tested here

- What needs a person at the computer: macOS' own permissions, the camera, a locked screen.
- `tabctl setup`, removal and a second real computer. `test/system/installed.ts` does those.
- The real 1Password. A stand-in takes its place.
- Whether agents follow the instructions they get. Only a run with a real agent shows that.
- Pages of others. `detection-sites` opens public pages that look for automation, and runs only when it is named.
