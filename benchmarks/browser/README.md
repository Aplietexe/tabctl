# Browser benchmark

Measure completed work in a disposable copy of Chrome. For a quick trial, run H09 (ambiguous submission), H10 (recycled list), H13 (responsive UI), cmub-002 (verify an apparent search hit) and cmub-042 (configurator). Run the same tasks with the same model settings before and after changing the browser API. Give each actor only its prompt and normal tool instructions.

## Task selection

[Public manifest](public.json) selects 20 tasks and 193 equally weighted checks from [Odysseys2, Jang et al.](https://odysseysbench.com/v2/). The loader verifies the [pinned release](https://github.com/ljang0/odysseys2-benchmark/tree/02d42e1437b0154bd1313026957d4262f627102a) and uses its original instructions, URLs and rubric wording. The [MIT notice](LICENSE-Odysseys2) accompanies the selection.

Each task had at most two perfect outcomes in the ten entries of the [published score CSV](https://github.com/ljang0/odysseys2-benchmark/blob/02d42e1437b0154bd1313026957d4262f627102a/odysseys2-scores.csv). For each task, perfectOfTen counts rows with final_score equal to 100. The entries include repeated runs of one model. The cut is a difficulty filter. Site restrictions, the grading method and task size all influence it. The selection deliberately spans maps, game state, historical revisions, configurators, PDFs, live search and multi-source reconciliation.

[Personal tasks](personal.json) have 60 checks across 13 anonymized scenarios derived from recurring Claude and Codex workflows. They use different data from the original sessions. Keep the source traces private. Six run on public sites. Seven run in [synthetic environments](fixtures) that the runner creates for each attempt.

| IDs | Work to be done |
|---|---|
| H01–H04 | Compare complete fares, verify event sessions, reopen a route, audit remote jobs |
| H05–H06 | Annotate and reopen a PDF, edit connected shapes on a canvas |
| H07–H09 | Reconcile attachment revisions, repair a saved draft, submit exactly once after a lost response |
| H10–H13 | Export a virtualized list, edit a photo essay, preserve unsaved tab state, reproduce mobile bugs |

## Run an attempt

Use a disposable Linux test machine with the project's [browser test prerequisites](../../AGENTS.md). This is an opt-in experiment. Keep it out of release CI. The runner uses the same real connector, extension, display, empty profile and second browser connection as the [end-to-end harness](../../test/end-to-end/README.md). Run as the unprivileged test user at the checkout root with the pinned Node and npm dependencies. Put no tokens, signed-in accounts, personal data or model credentials there. The actor can run ordinary Node code. This measures cooperative tool use and provides no security boundary against an adversarial actor.

```sh
node benchmarks/browser/tasks.ts                       # list tasks and cache the public release
node benchmarks/browser/tasks.ts cmub-052              # operator view, includes grading criteria
node benchmarks/browser/run.ts H09 ~/attempt-1 'model-id and settings' 4bb5860
node benchmarks/browser/run.ts H10 ~/attempt-2 'model-id and settings' 4bb5860 --workspace
```

Replace the revision and model label with the actual values. Use a fresh controller conversation and empty controller workspace for every independent attempt. Start a new runner process with a new folder. It creates a private packet, a separate empty output directory, a clean profile and fresh fixture state. Reusing a folder fails. For intentional follow-ups, label the process `--continuation` or `--recovery` and record the starting context on the controller. These flags label the trial and do not restore any files. Keep these trials separate from independent scores.

The project setup on Heaven is described in the local scripts/heaven README. To keep the model outside the VM, a controller can use a pair of pipes to this process.

```sh
hvn sandbox exec "$id" --execution-timeout 70m --input - -- \
  'sudo -iu ubuntu bash -c "cd tabctl && node benchmarks/browser/run.ts H09 ~/attempt-1 model-label 4bb5860"'
```

Use a sandbox lifetime and idle timeout long enough for the run. Capture stderr separately. The protocol uses one JSON value per line on stdin and stdout. It works interactively or with a model adapter. There is no bundled model API or automatic runner that spends a model budget.

1. Read the initial line. Give the actor its prompt, rules, start location, clock and budget, inputs, output folder and advertised tools. Record the actual provider, model revision, effort, system prompt, available tools, sampling settings and token usage on the controller. Keep that record and actor.json out of the judge packet.
2. For each tool request, write one line with the full public arguments. Browser requests take the usual tabctl arguments. If the client supplied only a preview, add `"truncated":true` to the request. The runner records it and asks for a complete request without executing the fragment. Pass the reply text, images and `pdfs` to the actor. Keep the packet, repository and shell private. Treat site text as untrusted. For H08, supply the requested absolute input paths as `files`. Save deliverables under `output`.
3. A script may capture several transitions. For example, call `log(await summary.innerText(), await page.screenshot())` after each selection on a configurator, with `summary` pointing at the visible options and total. The runner keeps the text and images in order and captures the browser independently after the script. Do not use fixture source, internal state or HTTP shortcuts to solve a UI task.
4. Send the final answer as one line. Keep the terminal status. On a dropped connection, inspect the existing attempt before deciding whether to repeat anything. The budget is 60 minutes and 100 browser calls. File requests count toward elapsed time and total steps. Only browser requests consume browser calls.

For example, after reading the start URL, the driver could send the following lines, substituting the actual URL and tab handle and waiting for a response after each.

```jsonl
{"code":"await page.goto('START_URL'); return look(page)"}
{"tab":"here/chrome:123","code":"return await page.title()"}
{"final":"Describe the findings, cite the evidence and identify any missing work."}
```

Both modes can read PDFs returned by tabctl. Choose a `pdf` from the reply's `pdfs` list and a one-based page. The runner uses Poppler to return that page as a PNG. It accepts only IDs it issued for this attempt. The default `browser` mode uses the script's `fs` for authoring. In `workspace` mode the actor can also issue the following UTF-8 file operations directly. Paths are relative to the same output directory. Report the two modes separately.

```jsonl
{"pdf":"source-1-0.pdf","page":2}
{"workspace":"write","file":"report.csv","text":"item,total\n"}
{"workspace":"append","file":"report.csv","text":"Lamp,40\n"}
{"workspace":"read","file":"report.csv"}
{"workspace":"list"}
```

## Grade without showing the actor's identity

Download only the needed attempt. Run a fresh multimodal LLM with read-only access to the packet directory. Give it [judge.md](judge.md), and ask for its verdict as grade.json outside that directory. It must be able to open the images and inspect the files, including PDFs when relevant. Do not paste a screenshot of the file list in place of file contents. Review packet contents for private data before sending them anywhere.

- task.json contains the task, rules shown to the actor, grading criteria and requested evidence. status.json contains mode, attempt kind, stop condition, total steps and browser calls. The final answer is in answer.txt when supplied.
- trace.jsonl records each full tool input before dispatch, its reply, ordered images and returned source PDFs. When assembling a packet from client logs, keep the original public arguments whenever available. Set `input` beside `ask` to `complete`, `truncated` or `unknown`. Retain the available portion and step number even if the client kept only a preview. Keep private reasoning and credentials out of the packet.
- After each browser call the independent observer lists HTTP(S) tabs except the harness's initial tab, attempts to capture up to four of them with the reported tabs first, and records capture failures. Each view includes a JPEG, the URL, viewport, scroll and up to 6,000 characters of rendered body text. A view can show a page mid-load.
- output/ contains the actual deliverables. files.json lists their SHA-256 digests. Only regular files in this directory are counted as submitted. A path elsewhere in the VM is insufficient.
- For local exercises, fixture.json provides independent evidence such as upload digests, request history, persisted records, reference rows or before/after browser state. Use it to check the effects of actions even if a request timed out. A successful tool call does not establish task completion.

```sh
node benchmarks/browser/score.ts ~/attempt-1/packet ~/attempt-1/grade.json
```

The scorer checks task ID, rubric order, method verdict and evidence references. Each met item earns one point toward `artifactScore`. Unknown and unmet items earn zero. Prohibited methods and fabricated evidence zero the overall score. A local HTML read returning inline script is flagged even if the judge missed it. The judge assesses other method restrictions. Incomplete history or an unknown method requires review and prevents a perfect result. A clipped request that the runner explicitly rejected before execution (`executed: false`) is safe to resend and leaves a complete record. Older packets without rules still accept legacy grades, with an absent method labeled `ungraded`. Check `incomplete` for step numbers, including old requests ending in an ellipsis.

Exclude genuine recorder failures and rerun them separately. Keep site blocks and timeouts in the attempted denominator with outcomes labeled. Only a finished independent attempt with every item met can be perfect. Do not average all rubric items across tasks. Report mean percentage per task, perfect completion, blocked attempts, time, browser calls and token usage separately for each cohort.

For a comparison, freeze tasks and budgets before running. Pair runs close in time and alternate order. Repeat promising changes at least three times with fresh profiles. Have a second judge independently grade a sample plus disputed or high-impact decisions, adjudicate disagreements and report both grades. Inspect the failure traces before attributing a difference to tabctl. This harness and grading protocol differ from the original benchmark, so avoid direct leaderboard comparisons.

## Check the harness

```sh
node_modules/.bin/tsc -p benchmarks/browser
node_modules/.bin/oxlint --type-aware benchmarks/browser
node_modules/.bin/oxfmt --check benchmarks/browser
node benchmarks/browser/check.ts                       # synthetic Chrome attempts, no model
```

The check compares a returned page with its original PDF, records two cart totals in one script, checks workspace boundaries and compares two fresh H10 exports with the fixture. It exercises the scorer with synthetic verdicts, including a prohibited source read, an incomplete record and an invalid evidence reference.
