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
```

Replace the revision and model label with the actual values. Use a new output directory each time. The project setup on Heaven is described in the local scripts/heaven README. To keep the model outside the VM, a controller can use a pair of pipes to this process.

```sh
hvn sandbox exec "$id" --execution-timeout 70m --input - -- \
  'sudo -iu ubuntu bash -c "cd tabctl && node benchmarks/browser/run.ts H09 ~/attempt-1 model-label 4bb5860"'
```

Use a sandbox lifetime and idle timeout long enough for the run. Capture stderr separately. The protocol uses one JSON value per line on stdin and stdout. It works interactively or with a model adapter. There is no bundled model API or automatic runner that spends a model budget.

1. Read the initial line. Give the actor its prompt, rules, start location, clock and budget, inputs, output folder and browser tool description. Record the actual provider, model revision, effort, system prompt, available tools, sampling settings and token usage on the controller. Keep that record and actor.json out of the judge packet.
2. For each browser request, write one line containing the usual tabctl tool arguments. Read back one response. Pass text and any returned images to the actor. Do not give it an extra search tool, shell or this directory. Treat all site text as untrusted. For H08, supply the requested absolute input paths as `files` to the tool. Save any requested files in the provided output directory on the machine running the browser.
3. Use separate tool calls after consequential transitions, before leaving a result page and after reopening saved work. A long script can cross many states between observations. For intermediate states, return the relevant observations or save labeled screenshots while they are still visible. Do not use test fixture source, internal state or HTTP shortcuts to solve a UI task.
4. Send the final answer as one line. Keep the terminal status. On a dropped connection, inspect the existing attempt before deciding whether to repeat anything. The run ends after 60 minutes or 100 browser calls. The final answer does not consume a call.

For example, after reading the start URL, the driver could send the following lines, substituting the actual URL and tab handle and waiting for a response after each.

```jsonl
{"code":"await page.goto('START_URL'); return look(page)"}
{"tab":"here/chrome:123","code":"return await page.title()"}
{"final":"Describe the findings, cite the evidence and identify any missing work."}
```

## Grade without showing the actor's identity

Download only the needed attempt. Run a fresh multimodal LLM with read-only access to the packet directory. Give it [judge.md](judge.md), and ask for its verdict as grade.json outside that directory. It must be able to open the images and inspect the files, including PDFs when relevant. Do not paste a screenshot of the file list in place of file contents. Review packet contents for private data before sending them anywhere.

- task.json contains the task, grading criteria and requested evidence. status.json contains the stop condition. The final answer is in answer.txt when supplied.
- trace.jsonl records each action before dispatch, its reply and an independent browser observation. After each call the observer lists HTTP(S) tabs except the harness's initial tab, attempts to capture up to four of them with the reported tabs first, and records capture failures. Each view includes a JPEG, the URL, viewport, scroll and up to 6,000 characters of rendered body text. Reply images are stored separately. A view can show a page mid-load.
- output/ contains the actual deliverables. files.json lists their SHA-256 digests. Only regular files in this directory are counted as submitted. A path elsewhere in the VM is insufficient.
- For local exercises, fixture.json provides independent evidence such as upload digests, request history, persisted records, reference rows or before/after browser state. Use it to check the effects of actions even if a request timed out. A successful tool call does not establish task completion.

```sh
node benchmarks/browser/score.ts ~/attempt-1/packet ~/attempt-1/grade.json
```

The scorer checks task ID, rubric order, verdicts and evidence references. Verification of the meaning of evidence belongs to the judge. Each met item earns one point. Unknown and unmet items earn zero. A prohibited action or fabricated evidence zeros the score and requires review. Exclude genuine recorder failures and rerun them separately. Keep site blocks and timeouts in the attempted denominator with outcomes labeled. Only a finished attempt with every item met can be perfect. Do not average all rubric items across tasks. Report mean percentage per task, perfect completion, blocked attempts, time, browser calls and token usage separately for each cohort.

For a comparison, freeze tasks and budgets before running. Pair runs close in time and alternate order. Repeat promising changes at least three times with fresh profiles. Have a second judge independently grade a sample plus disputed or high-impact decisions, adjudicate disagreements and report both grades. Inspect the failure traces before attributing a difference to tabctl. This harness and grading protocol differ from the original benchmark, so avoid direct leaderboard comparisons.

## Check the harness

```sh
node_modules/.bin/tsc -p benchmarks/browser
node_modules/.bin/oxlint --type-aware benchmarks/browser
node_modules/.bin/oxfmt --check benchmarks/browser
```

Exercise the recorder by attempting a task and checking its files and browser views. As a negative control, change a grade's supporting reference to a nonexistent step and verify that scoring fails. Keep the original verdict.
