# Explore (AI bug bash)

`ruvi explore` takes a short brief, plans test cases, drives the app, and turns
failures into bug reports. You do not write a test first.

## Run it

For a live run, install the [adapter for your platform](install.md#optional-ai-engines)
and [configure a vision model](install.md#2-choose-a-model). For the web example,
run `npm install --no-save @midscene/web@1.21.2` in the source checkout.
You can skip both steps with `--dry-run`.

Web demo (needs the local demo server, see [web.md](web.md)):

```bash
python3 -m http.server 8799 --bind 127.0.0.1 --directory examples/demo-app   # other terminal
node dist/cli.js explore http://127.0.0.1:8799/index.html \
  --brief "Search for headphones, add one to the cart, and check out" \
  --max-cases 1 --max-steps 2
```

Android:

```bash
node dist/cli.js explore "com.android.settings" --platform android \
  --brief "Open Battery and check the battery level" --max-cases 1 --max-steps 3
```

iOS (needs WebDriverAgent, see [ios.md](ios.md)):

```bash
node dist/cli.js explore "com.apple.Preferences" --platform ios \
  --brief "Open General and look at About" --max-cases 1 --max-steps 3
```

Desktop:

```bash
node dist/cli.js explore --platform desktop --brief "Open the app's main menu"
```

Options:

| Option | Default | What it does |
| --- | --- | --- |
| `--platform` | `web` | `web`, `electron`, `android`, `ios`, `desktop` |
| `--brief "..."` | (required) | What a user should be able to do |
| `--max-cases N` | 5 | How many test cases to plan |
| `--max-steps N` | 8 | How many steps per case |
| `--save-tests` | off | Save each case as a YAML test in `tests/` |
| `--open-pr` | off | Save cases and open a draft pull request (needs `GITHUB_TOKEN`) |
| `--dry-run` | off | Simulate the flow without a model or app |
| `--headed` | off | Show the browser (web/Electron) |
| `--json` | off | Print the result as JSON |

The target argument is a URL for web, a built app path for Electron, an app id
or URL for Android (`appId` optional), a bundle id or URL for iOS (optional),
and an app path for desktop (optional).

## How it works

1. **Open** the target and read it: visible text and links on web, a
   screenshot on devices.
2. **Plan** test cases from the brief, the page, and team notes
   (`ruvi knowledge`). On web the model prefers real selectors; on devices it
   writes plain-English steps.
3. **Run** each case on a fresh session. Failed steps get a screenshot.
4. **Triage** each failure: is it a real product bug or a test problem?
5. **Reproduce**: if triage says "bug", RUVI runs the case again on a new
   session. The bug is `confirmed` only when the same step fails again;
   otherwise it is `suspected`.
6. **Report** with severity, expected, actual, repro steps, and evidence.

Exit code is 1 when bugs are found, a case fails, no case runs, or the
session errors.

## Results

Each session writes `explores/<id>/`:

- `report.html` — open this in a browser
- `report.md` — Markdown report
- `result.json` — cases, steps, bugs, timings
- `artifacts/` — case screenshots and bug evidence
- `exports/` — files from `ruvi export`

Save cases as tests with `--save-tests` (they go to `tests/explore-*.yaml`).

## From a bug to a verified fix

```bash
node dist/cli.js reproduce BUG-1                    # run the bug case again
node dist/cli.js regression create BUG-1             # save and verify a regression test
# fix the app, then:
node dist/cli.js verify --last-failure               # rerun the exact failing test
node dist/cli.js verify --before main --after HEAD   # or verify a diff between refs
```

`regression create` writes `tests/regression-bug-1-*.yaml` (or a free `-2`
name if that file already exists; it never overwrites a manual test) and
metadata in `.ruvi/regressions/`. `verify --last-failure` reads
`.ruvi/last-failure.json`, reruns the same test with the same settings and marks
the regression test verified only when a real pass happens with an unchanged
test. A changed test, dry run or unavailable app is not reported as a verified
fix. The same steps are available to AI coding agents as MCP tools:
`ruvi_reproduce`, `ruvi_regression_create`, `ruvi_verify` and `ruvi_diagnose`.
See [features.md](features.md) for the full workflow.

## Export bugs

```bash
node dist/cli.js export latest                 # Markdown + JSON files
node dist/cli.js export <explore-id> --format json --out bugs/
node dist/cli.js export latest --github        # create GitHub issues
node dist/cli.js export latest --linear        # create Linear issues
```

Files written to `explores/<id>/exports/`:

- `bugs.md` — all bugs in one file
- `BUG-1.md`, `BUG-2.md` — one file per bug
- `bugs.json` — structured data (title, severity, labels, description,
  expected, actual, steps, evidence)

Common options: `--format md|json|md,json`, `--out dir`, `--label a,b`,
`--dry-run`, `--json`, `--no-upload-evidence`. GitHub labels added by RUVI:
`ruvi`, `bug`, `severity:<level>`. Linear priority follows severity (critical =
urgent, high = high, medium = medium, low = low). Missing Linear labels are
created. Evidence images are uploaded to a GitHub branch
`ruvi/evidence/<explore-id>` or with Linear's `fileUpload` API and shown inline
in the issue. GitHub needs `issues: write` and `contents: write`
(classic token: `repo`); Linear needs `LINEAR_API_KEY` and `LINEAR_TEAM_ID`.

External GitHub and Linear calls were tested against local mock APIs in this
build, not on real accounts.

## Make results better

- **Use a bigger model.** Local 4b models can write a weak plan. In a Mac run
  with `qwen3-vl:4b-instruct`, explore planned "click Checkout" before "add to
  cart", then reported a false bug (empty cart). With `qwen3-vl:8b-instruct`
  the plan was correct (see the tested results below).
- **Give `--max-steps` enough room.** Each planned step counts: search, fill,
  add to cart, checkout, check the total is already 5 steps. With
  `--max-steps 4` the model stops before the checkout check.
- **Write a clear brief:** say what the user should do and what success looks
  like ("Search for headphones, add the cheapest one, check out, and see a
  total").
- **Keep `--max-cases` small** while testing. Each case takes several model
  calls.
- **Add notes:** `ruvi knowledge add "Test account: buyer@example.com"` includes
  the note in explore plans.

## Tested results (December 2026)

- Mac, `qwen3-vl:8b-instruct`, web demo shop, 1 case, `--max-steps 4`:
  planned "Add headphones to cart and checkout to confirm total" and PASSED
  with 0 bugs in 4.4 s (click `#search`, fill `headphones`, expect Headphones,
  click "Add to cart"). Selector steps are fast; no false bug this time.
- Mac, `qwen3-vl:4b-instruct`, 1 case, 2 steps: planned, ran, triaged,
  reproduced, and wrote a report, but the plan skipped "add to cart" and
  reported a false bug. `export latest` wrote `bugs.md`, `BUG-1.md`, and
  `bugs.json` from that run.
- Earlier CPU-only run with `qwen3-vl:2b-instruct`: planned a case, ran an
  `act` step, saved it as a test.
