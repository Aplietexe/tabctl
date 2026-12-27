# Working on tabctl

[ARCHITECTURE.md](ARCHITECTURE.md) says how it is built and which rules hold. If there is an `AGENTS.local.md`, read it before you run anything.

## Checks

Use the Node of `src/command/pins.ts`. What starts browsers is best run on a machine of its own.

```sh
npm ci
npm run check                                                   # format, types, lint, unit tests. No browser, about a minute
node test/end-to-end/run.ts chrome 'passwords|outcomes'         # the whole product in a real browser, some sets of it
node test/system/browser-side.ts vivaldi 'person acting'        # one part in a real browser, some files of it
npm run system chrome                                           # everything that needs a browser
```

- `test/unit` needs no browser. `test/system` starts one for a single part: the extension, files, logins, windows, updates.
  `test/end-to-end` uses the whole product as an agent does ([README](test/end-to-end/README.md)).
- On Linux each browser gets a screen of its own. That needs the packages `xvfb xdotool wmctrl x11-utils openbox faketime
  poppler-utils libnss3-tools`, and `scripts/ci/install-vivaldi.sh` for Vivaldi.
- Some programs in `test/system`, such as `installed.ts` and `updates.ts`, make users or take the usual folders of whoever
  runs them. They start only with `TABCTL_THROWAWAY=1`, on a machine that is thrown away.
- Run the checks your change needs. Have one owner run the complete set on the combined revision. Keep required independent
  evidence and rerun failed checks after fixing the cause.

## All three systems, on GitHub

`gh workflow run check.yml --ref <branch> -f os=macos-26 -f browser=vivaldi -f part=browser-side -f only='person acting'` runs only these checks.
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
