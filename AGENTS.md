# Working on tabctl

[ARCHITECTURE.md](ARCHITECTURE.md) says how it is built and which rules hold. [assumptions.md](assumptions.md) says what we take for
granted. Read it before you look for faults or fix one. If there is an `AGENTS.local.md`, read it before you run anything.

## Checks

Use the Node of `src/command/pins.ts`. What starts browsers is best run on a machine of its own.

```sh
npm ci
npm run check                                                   # format, types, lint, unit tests. No browser, about a minute
node test/end-to-end/run.ts chrome 'passwords|outcomes'         # the whole product in a real browser, some sets of it
node test/system/browser-side.ts chrome 'person acting'         # one part in a real browser, some files of it
npm run system chrome                                           # everything that needs a browser
```

- `test/unit` needs no browser. `test/system` starts one for a single part: the extension, files, logins, windows, updates.
  `test/end-to-end` uses the whole product as an agent does ([README](test/end-to-end/README.md)).
- tabctl supports Chrome on Windows and macOS only. On Linux the checks are fast, because each browser gets a screen of its
  own. That needs the packages `xvfb xdotool wmctrl x11-utils openbox faketime poppler-utils libnss3-tools`.
- Some programs in `test/system`, such as `installed.ts` and `updates.ts`, make users or take the usual folders of whoever
  runs them. They start only with `TABCTL_THROWAWAY=1`, on a machine that is thrown away.
- One check, and how to make a rare failure happen. All that need a browser take these, and `check.yml` has them as inputs:

  ```sh
  node test/system/browser-side.ts chrome unnoticed --name 'glance'          # only checks with this in their names
  node test/system/windows.ts chrome certificate --times 40 --slow 1         # 40 times, each slow in another way
  node test/end-to-end/run.ts chrome logins --only 'frame' --slow 3          # `--only` is the same as `--name` there
  ```

  `--slow` makes messages late and stops processes of the browser, by a number that is different for each time. Failures
  that took many runs to see came within minutes that way. The number gives the same delays, and not the same order each time.
- When a check fails, `test-results/` has what happened, with times: messages, sites, windows, waits of the test, a busy
  computer. On GitHub it is an artifact of the job. Read it before you run anything again.
- A limit in a test only ends what is hopeless (`test/harness/patience.ts`). Use `SOON_MS` where being fast is the promise.
- If each round adds more work or turns up the same kind of problem, stop patching and reconsider the assumptions or the design.
  That holds for problems from tests as well as from reviews.
- Run the checks your change needs. Have one owner run the complete set on the combined revision. Keep required independent
  evidence and rerun failed checks after fixing the cause.

## All three systems, on GitHub

`gh workflow run check.yml --ref <branch> -f os=macos-26 -f part=browser-side -f only='person acting'` runs only these checks.
Without `-f` it runs everything, and so does a release. The whole product (`part=end-to-end`) and what makes users, updates
machines or cuts their power (`part=people`) run on Linux only. `test/system/mixed.ts` is not in it: it needs an older release.
The machines with macOS are few, so their jobs can wait for hours or be cancelled. Start those again.

## Where things are

| Folder | What it is |
|---|---|
| `src`, `extension` | The product |
| `scripts/*.ts` | The parts of `npm run check` |
| `scripts/release` | Makes the archive that people install. `first-start` goes into it as it is |
| `scripts/ci` | Installs browsers on the machines of GitHub |
