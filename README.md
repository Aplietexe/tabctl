# tabctl

Claude Code, Codex and Antigravity use your signed-in Chrome profiles on any of your machines. They get one tool, `browser`, that takes a short [Playwright](https://playwright.dev) script. They work in a window of their own, in the background, while you use the browser.

[SPEC.md](SPEC.md) says what it does, what always holds, what you may notice and what it cannot do.

The [optional skill](skills/tabctl/SKILL.md) shows how to handle confirmations, long lists, PDFs and files. To try it in an Antigravity project, copy that file to `.agents/skills/tabctl/SKILL.md` there. Setup leaves skills alone.

If Chrome already dismissed a question, the agent gets the outcome and whatever Chrome reported. When a page asks for a file or permission as it opens, the answer explains how to try again. If tabctl can only tell that a permission request was possible, it says so. A step that requires a person, such as using a passkey, can fail while the rest of the job continues.

## Install

It uses Chrome on Windows 11 and macOS. Agents can also run on Linux, inside WSL too, and use Chrome on one of those machines. Do this on each machine, or let an agent do it:

1. Get the newest release and unpack it. On Windows write `curl.exe` instead of `curl`.

   ```sh
   curl -fLO https://github.com/aplietexe/tabctl/releases/latest/download/tabctl.tar.gz
   tar -xf tabctl.tar.gz
   ```

2. Run `setup` from the folder that comes out. On Windows it is `.\tabctl setup`.

   ```sh
   cd tabctl-*/ && ./tabctl setup
   ```

3. On Windows and macOS it ends with what only you can do: load the extension once in each Chrome profile you want agents to use. The folder that you unpacked can go after that.

`setup` puts everything into `~/.tabctl`, brings its own Node, and adds the tool to the harnesses it finds. From then on the command is `~/.tabctl/bin/tabctl`. `setup` is safe to repeat, also to repair something.

**Several machines.** They reach each other over the SSH that you have. On each one, name the others: `~/.tabctl/bin/tabctl setup --machine pc="ssh pc" --machine mac="ssh mac"`.

**Inside WSL** it connects itself to tabctl on Windows, so set that up first.

**On Windows** you need no administrator rights.

- PowerShell runs `~/.tabctl/bin/tabctl` as it is written here. In `cmd`, write `"%USERPROFILE%\.tabctl\bin\tabctl"`.
- An agent on another machine can install and use it over SSH. The SSH server may start `cmd` or either PowerShell.
- Sign in over SSH with the account that you use at the desktop. If your browser is closed, it opens there, so you have to be signed in at the desktop too.

**Logins.** Agents can sign in by themselves with logins that you copy into a 1Password vault of their own. `setup` says how.

**Files in Antigravity.** If the terminal cannot see a returned file, try the agent's file reader and save a copy in the workspace. For an isolated trial with its own disposable tabctl client, you can also start `agy` with `--add-dir "$client/files" --add-dir "$client/answers"`, where `client` is that trial's private client directory. Keep shared profiles and other projects' answers out of the grant.

## Update and remove

```sh
~/.tabctl/bin/tabctl update            # all machines, from one of them
~/.tabctl/bin/tabctl setup --remove    # this machine. Then remove the extension in the browser
```

## Change it

[ARCHITECTURE.md](ARCHITECTURE.md) says how it is built, [assumptions.md](assumptions.md) what it takes for granted, [AGENTS.md](AGENTS.md) how to run the checks, and [test/end-to-end](test/end-to-end/README.md) how the whole product is tested. A tag such as `v1.2.3` makes a release if every check passes on all three systems.

## License

[MIT](LICENSE)
