# Daily-driver features and the QA-agent workflow

This guide covers the features built for daily use and for AI coding agents:
demo, failure diagnosis, traces, regression tests, fix verification, API
testing, data-driven cases, accessibility, internationalization (i18n),
performance, profiles, watch mode, clustering, Playwright export, and baseline
approval.

## 1. Try the checkout demo

After [installing from source](install.md), run the demo in the repository root.

```bash
node dist/cli.js demo
```

Use `node dist/cli.js` wherever the examples below say `ruvi`.

`ruvi demo` uses the bundled shop (`examples/demo-app/shop-demo.html`). It
needs no API key, no Ollama model and no external app. It does four things:

1. Runs a successful checkout: Headphones $59.00 + Keyboard $89.00 = $148.00.
   Coupon `SAVE10` takes $14.80 off. Total: **$133.20**.
2. Runs the same flow on a deliberately buggy page (`?bug=1`) where the discount
   is applied twice. The page shows **$118.40**.
3. Detects the wrong total, writes a diagnosis, a Playwright trace, and a
   polished HTML report, and opens the report in your browser.
4. Saves a real YAML regression test in
   `.ruvi/demo/regression-checkout-total.yaml` that catches the wrong total.
   The buggy app is copied to `.ruvi/demo/shop-demo.html`; edit that copy to
   simulate a fix, then run `ruvi verify --last-failure`.

Options: `--no-open` (do not open the report), `--json` (machine-readable
output), `--headed` (show the browser). The demo uses only local files.

## 2. AI failure diagnosis

Every failed run gets a local diagnosis in `result.json`, the HTML/Markdown
reports and the CLI output. It records a summary, a cause (`product`, `test`,
`environment`, or `unknown`), evidence, and suggested next steps.

```bash
ruvi run tests/checkout.yaml                 # local diagnosis is always added
ruvi run tests/checkout.yaml --diagnose      # also ask the configured AI model
ruvi diagnose latest-failed                  # diagnose a saved failing run
ruvi diagnose <run-id> --json
ruvi diagnose latest --no-ai                 # local rules only
```

Evidence includes the failed step, the error, the screenshot, the trace path,
console errors, the page URL and page text. For a wrong total it reports both
the expected value and the values shown on the page. AI diagnosis also sends
the failure screenshot when one exists. It uses the same model settings as
other AI features; configure one with `ruvi local --write` or
`MIDSCENE_MODEL_*` in `.env`. Without a model, RUVI shows the local diagnosis
and tells you so.

## 3. Playwright trace viewer

Record a trace for each web or Electron run:

```bash
ruvi run tests/checkout.yaml --trace
ruvi run tests/checkout.yaml --trace --headed
```

The trace is saved at `runs/<run-id>/artifacts/trace.zip`. Open it with:

```bash
ruvi trace <run-id>              # opens the Playwright trace viewer
ruvi trace latest-failed
ruvi trace <run-id> --path       # prints the trace file path
ruvi trace <run-id> --json       # run id, absolute path and relative path
```

The report and dashboard show the trace path and this command. The trace
contains DOM snapshots, screenshots, console messages and network activity for
each step. A trace is best-effort and is only written for web/Electron runs.

## 4. Bug to regression test to verified fix

This is the workflow for AI coding agents and developers:

```bash
# 1. Explore the app (or run an existing test that fails).
ruvi explore http://127.0.0.1:8799/index.html --brief "Apply SAVE10 and check the total"
#    -> BUG-1 found and reproduced

# 2. Reproduce the bug from its explore case at any time.
ruvi reproduce BUG-1
ruvi reproduce BUG-1 --explore <explore-id> --json

# 3. Turn the bug into a permanent regression test. By default this also
#    runs the test to verify that it still reproduces (fails as expected).
ruvi regression create BUG-1
ruvi regression create BUG-1 --no-run
ruvi regression create BUG-1 --force     # rebuild from the explore case

# 4. Fix the app (or let your coding agent fix it), then verify the exact
#    test that failed last.
ruvi verify --last-failure
ruvi verify --last-failure --json

# Or verify everything affected by a diff between two git refs.
ruvi verify --before main --after HEAD
ruvi verify --before origin/main --after HEAD --dir tests --json
```

How the pieces connect:

- `.ruvi/last-failure.json` tracks the last failed test run. Passing runs
  and retries with `verify --last-failure` leave it in place. Each retry still
  has its own report under `runs/`. Keep the original run until you verify
  the fix. A missing report or a run without a test fingerprint cannot prove a fix.
- `regression create` writes `tests/regression-bug-1-<slug>.yaml` with tags
  `regression` and `bug-1`, then runs it. It stores metadata in
  `.ruvi/regressions/BUG-1.json` (`createdAt`, `reproduction`, `lastRun`,
  `verified`, `verifiedAt`, `verifiedRunId`). If another file already exists at
  that path, RUVI uses a new `-2`, `-3`, ... name and does not overwrite it.
  `--force` is the explicit opt-in to replace its own recorded test. Records,
  reproduction links and tests are kept separate per explore id, so two
  explore sessions that both use `BUG-1` do not overwrite each other; the
  second record is saved as `.ruvi/regressions/BUG-1--<explore-id>.json`.
  RUVI recognizes generated files with LF or CRLF line endings. If ownership
  is unclear, even `--force` preserves the file and selects another path.
  A cached reproduction applies only to the same test, profile, target,
  browser and viewport. If these change, run `reproduce` to check the
  new settings without rebuilding the saved test.
- `verify --last-failure` reruns the exact test from the last failure record,
  with the same browser, viewport, profile and data case. It reports
  `FIX VERIFIED` only when that real run passes and the effective test spec
  still matches the failed run. If the test or its target/profile was changed,
  it reports `NOT VERIFIED`. A dry run or an unavailable app is never verified.
  A failure from an environment error reports `INCONCLUSIVE`, not a fix.
  Verification runs with required baselines, so a missing visual baseline
  fails the rerun instead of being created and reported as a fix.
  When verified, it marks the linked regression record verified. If the last
  failure came from `ruvi reproduce BUG-2`, a passing verify promotes that
  reproduction into a permanent test in `tests/` (without overwriting manual
  files) and marks it verified. A bug that was reported as not reproduced
  cannot be promoted or marked verified later without a confirmed failure.
  The linked record keeps the original failing run in `reproduction.runId`
  and the passing check in `verifiedRunId`. A retry or a separate reproduction
  on another deployment cannot mark the original regression verified.
- `verify --before A --after B` finds files changed between the git refs
  `A..B`, selects affected tests with the same matching rules as
  `ruvi affected`, runs every data-driven case, and exits non-zero if any fail
  or are invalid. It also requires existing visual baselines, and a dry run
  reports `NOT VERIFIED`. RUVI runs tests in the local checkout. It checks
  tracked files against the tree for `B` before and after execution,
  excluding RUVI's own history, last-failure and memory files.
  On a mismatch, it still reports the local results and exits non-zero
  with `NOT VERIFIED`. RUVI never switches branches.
- `reproduce` saves its case as `.ruvi/repro/BUG-1.yaml` so the last-failure
  record can be verified again later. A failed run counts as reproduced only
  when the failure is a real product failure at the original bug step. If the
  app or environment is unavailable, `reproduced` is `false` and
  `reproductionReason` explains why. `--dry-run` simulates the steps, does not
  call the app, and saves no reproduction link. Two explores that share a bug
  id get separate reproduction files.
- Exit codes: `reproduce` fails if the bug does not reproduce; `regression
  create` fails if the saved test passes or the app is unavailable; `verify`
  fails when the fix is not proven.

### MCP tools for coding agents

`ruvi mcp` exposes nine tools over stdio: the original
`ruvi_list_tests`, `ruvi_run_test`, `ruvi_generate_test`, `ruvi_explore`,
`ruvi_model_status`, plus:

| Tool | What it does |
| --- | --- |
| `ruvi_verify` | Verify `last_failure` (default) or `before` + `after` git refs. Optional `dir`, `headed`, `trace`, `browser`, `viewport`, `profile`, `diagnose`. |
| `ruvi_reproduce` | Reproduce `bug_id` from an explore result (`explore_id` optional). |
| `ruvi_regression_create` | Save and verify a regression test for `bug_id` (`run`, `force`, `explore_id` optional). |
| `ruvi_diagnose` | Diagnose a saved run (`run` defaults to `latest-failed`; `ai` defaults to true). |

Example agent loop:

1. Call `ruvi_explore` with the app URL and a brief. Read the `BUG-n` ids.
2. Call `ruvi_reproduce` for the bug. Read the diagnosis and report path.
3. Call `ruvi_regression_create` to save and verify the regression test.
4. Let the coding agent change the app.
5. Call `ruvi_verify` with `last_failure: true`. A passing result means the fix
   is verified and the regression test is saved and marked verified.
6. For a diff-based check, call `ruvi_verify` with `before` and `after`.

## 5. Test features

### Tags

```yaml
tags: [smoke, checkout]
```

```bash
ruvi run tests --tags smoke
ruvi run tests --tags smoke,checkout     # any listed tag matches
```

Tag matching is case-insensitive. Data-driven cases keep the test tags. When
no test matches, the run exits 1 and `--json` prints `[]`.

### Cross-browser matrix

```yaml
browser: chromium      # chromium | firefox | webkit (web tests only)
```

```bash
ruvi run tests --browser chromium,firefox,webkit
```

Install each browser once: `npx playwright install chromium firefox webkit`.
Electron tests support only Chromium. Each matrix result records its `browser`
in `result.json`, the report and the dashboard. Chromium was verified in this
environment; Firefox and WebKit binaries were not installed during this check.

### Responsive viewports

```bash
ruvi run tests --viewport phone
ruvi run tests --viewport 1440x900
ruvi run tests --viewports desktop,tablet,phone
```

Presets: `desktop` 1280x800, `tablet` 768x1024, `phone` 375x812. Any
`WIDTHxHEIGHT` from 100 to 10000 is accepted. Each viewport is a separate run
with its own report, trace and result. `target.viewport` in a test still works
when no CLI viewport option is given.

### Data-driven cases, variables and hooks

```yaml
name: Checkout totals
platform: web
tags: [smoke]
vars:
  coupon: SAVE10            # default value for {{coupon}}
  token: { value: "s3cr3t", secret: true }   # hidden in reports and logs
cases:
  - caseName: valid-coupon
    code: SAVE10
    expected: "$53.10"
  - caseName: bad-coupon
    code: NOPE
    expected: "$59.00"
before:                     # alias: setup
  - click: "#add-headphones"
after:                      # alias: cleanup; always runs, even after a failure
  - expectVisible: "#subtotal"
steps:
  - fill: { selector: "#coupon", value: "{{code}}" }
  - click: "#apply-coupon"
  - expectText: "{{expected}}"
```

Each case runs as its own test named `<name> (<caseName>)` with its own report
and result. `caseName` is optional (defaults to `case 1`, `case 2`, ...). Case
values overlay top-level `vars`. Case titles appear in `result.json` as
`caseLabel`; tagged tests remain filterable. Without `cases`, top-level `vars`
are filled at load time. `before` steps run first; if they fail, the main steps
are skipped and `after` steps still run. A failure in `after` fails the run.

### API testing

```yaml
steps:
  - request:
      method: POST
      url: /api/cart
      headers: { "X-Tenant": qa }
      json: { item: headphones }
      expectStatus: [200, 201]   # default: any 2xx
      save: cart             # this endpoint returns the cart ID as a JSON string
  - request:
      method: GET
      url: "/api/cart/{{cart}}"
      expectBody: headphones
      timeoutMs: 5000
```

- `url` can be absolute or relative. Relative URLs resolve against the test's
  `http(s)` target URL, even if the browser has navigated to another site.
  Playwright exports use that same target after filling saved variables.
- `body` (text) or `json` (serialized JSON with `content-type: application/json`)
  can be sent.
- `expectStatus` accepts one code or a list. Without it, the step expects 2xx.
- `expectBody` checks that the response text contains a substring.
- `expectJson` checks that objects contain every expected field. Arrays
  must match in length and order. RUVI and exported Playwright tests
  apply these rules at every level, including nested objects and arrays.
- `save` stores the parsed JSON (or text) as a query value and a `{{name}}`
  variable for later steps. Objects and arrays become JSON text when inserted
  into a template. Saved values appear in `queries` in the result.
- `request` works on any platform and does not use the browser. It runs even
  in `--dry-run` as a simulated step.

### Network mocking

```yaml
steps:
  - mock: { url: /api/pay, method: POST, status: 500, json: { ok: false } }
  - mock: { url: /api/slow, delayMs: 1500, body: "late" }
  - mock: { url: /api/offline, abort: true }
  - click: "#pay"
  - expectText: "Payment failed"
  - unmock: /api/pay        # remove one mock
  - unmock: all             # remove all mocks (or: - unmock:)
```

`url` is a case-insensitive substring/regex pattern with `*` wildcards.
Mocks apply to browser requests on web and Electron (Playwright routing).
`delayMs` delays the response; `abort: true` fails the request like a network
error. `unmock` removes mocks.

### Internationalization checks (`i18n`)

Set `locale` on the test, then add an `i18n` step. The step
checks the page language, looks for untranslated keys or placeholders, and
checks that dates, numbers, and currency use the locale format.

For web tests, `locale` sets the browser language and `timezone` sets the
browser time zone. On Electron, `locale` or `--locale` sets the language and
format the check expects. Configure the app language separately. The operating
system settings stay unchanged.

```yaml
platform: web
locale: de-DE
timezone: Europe/Berlin
target:
  url: https://shop.example.com/checkout
steps:
  - i18n: {}                                  # html lang + untranslated scan
  - i18n: de-DE                               # same, with an explicit locale
  - i18n:
      date: "2026-12-31"                       # page must show 31.12.2026 (de-DE)
      number: 1234.5                         # accepts 1.234,5 or 1.234,50
      currency: { amount: 1234.5, code: EUR }   # page must show 1.234,50 €
      ignore: ["demo.app", "v1.2"]            # text that is not a missing key
```

Rules: `html-lang` (page lang matches the locale), `text-direction` (page
`dir` matches the locale), `pseudo-locale` (pseudo-localized text is shown),
`untranslated` (raw keys such as `checkout.form.title`, `{{name}}`, `%s`,
`[missing: ...]`), `date-format`, `number-format`, `currency-format`. The step
fails when it finds an issue and lists each rule, severity and message. It
passes with `no i18n issues found (de-DE)`.

#### Right-to-left languages

RTL locales (`ar`, `he`, `fa`, `ur`, `ps`, `yi`, `sd`, `ug`, `dv`) expect the
page direction `rtl`. RUVI reads the document direction and fails with
`text-direction` when the page stays left-to-right. LTR locales fail when the
page sets `dir="rtl"`. Override the expectation with `direction`:

```yaml
locale: ar-SA
steps:
  - i18n: {}                     # ar-SA expects rtl
  - i18n: { direction: ltr }     # force ltr for this step
```

Run one test across locales from the command line:

```bash
ruvi run tests/checkout.yaml --locales de-DE,ar-SA,he-IL,en-XA
ruvi run tests/checkout.yaml --locale ar-SA
```

The `--locales` matrix runs the test once per locale (like `--browser`),
records `locale` in each result, and gives each run a different fingerprint.
`--locales` needs web tests.

#### Pseudo-locales

Add `pseudo: true` to the `i18n` step to check that the page really shows
pseudo-localized text. The check passes when the text has accented pseudo
letters (for example `Çĥéçķöûţ`) or bracket markers (`[!! ... !!]`). Plain
English text fails with `pseudo-locale`. Turn on the pseudo locale in the app
(usually `en-XA` or `ar-XB`), pass `--locale en-XA` (or `locale: en-XA`), then:

```yaml
steps:
  - i18n: { pseudo: true }
```

Pseudo runs also use the untranslated scan, so raw keys and `{{name}}`
placeholders are still caught. `untranslated: false` turns that scan off.

- The checks use local `Intl` formatting and need no model call.
- A number may have extra trailing fractional zeros. Currency uses the
  precision of the currency code, such as two decimal places for USD.
- The step locale wins over the test `locale` (which you can also set with
  `ruvi run --locale`).
- `date-format`, `number-format`, and `currency-format` need a locale. The
  untranslated scan can also run without one. Use an ISO calendar date such as
  `2026-12-31`. Set `dateStyle` to require a particular format.
- `untranslated: false` turns off the key scan for a step that shows raw
  data on purpose.
- Domain names, file names, and version numbers are skipped in the
  untranslated scan to avoid false alarms.
- Web, Electron, Android and iOS. Native desktop is not supported.

#### Android and iOS

The `i18n` step also runs on Android and iOS tests. It reads visible text from
the native screen tree (Android: `adb shell uiautomator dump`; iOS:
WebDriverAgent `/source?format=json`) and runs `untranslated`, `pseudo-locale`,
`date-format`, `number-format`, and `currency-format`. The `html-lang` and
`text-direction` rules need a document, so they run on web and Electron only.

```yaml
platform: android
target:
  appId: com.example.shop
locale: de-DE
steps:
  - i18n: { date: "2026-12-31", currency: { amount: 1234.5, code: EUR } }
```

On mobile, `locale` sets the expected format. Set the device language separately.
Native desktop is unsupported because the driver only sees screenshots.

### Accessibility testing

```yaml
steps:
  - a11y: {}                                  # all built-in rules
  - a11y: { rules: [image-alt, button-name] } # only these rules
```

Rules: `html-lang`, `document-title`, `image-alt`, `input-label`,
`button-name`, `link-name`, `frame-title`, `duplicate-id`,
`positive-tabindex`. A step fails when it finds an issue and lists each rule,
severity, message and selector. It passes with `no accessibility issues found`.
Unknown rule names are rejected instead of silently filtering out every issue.
The check covers blank `lang`/`title` values, empty labels, broken
`aria-labelledby` references, image buttons, button-style inputs with empty
values, `role="img"` without a name and image-map areas without alt text. Rule
filters run before the 200-item limit, so filtering cannot hide later issues.
This is a fast built-in check, not a full WCAG audit.

### Performance checks

```yaml
steps:
  - performance:
      maxLoadMs: 2000
      maxDomContentLoadedMs: 1500
      maxDurationMs: 2500
      maxRequests: 40
      maxTransferBytes: 1500000
```

Thresholds are optional. The step reads browser navigation and resource timing
and fails if a value is over its limit. Passing detail shows load time,
DOMContentLoaded, TTFB, request count and transfer size. Run it after the page
has loaded.

## 6. Environment profiles

Put profiles in `.ruvi/config.yaml` (alongside `quarantine:` if present):

```yaml
profiles:
  local:
    target:
      url: http://127.0.0.1:8799/index.html
    browser: chromium
  staging:
    target:
      url: https://staging.example.com
      viewport: { width: 1440, height: 900 }
      headless: true
    env:
      API_URL: https://staging.example.com/api
    vars:
      tenant: qa
    browser: firefox
    timeoutMs: 20000
  production:
    target:
      url: https://www.example.com
    vars:
      tenant: public
```

```bash
ruvi run tests --profile staging
RUVI_PROFILE=staging ruvi run tests
ruvi verify --last-failure --profile staging
```

Profile fields: `target.url`, `target.viewport`, `target.headless`, `env`,
`vars`, `browser`, and `timeoutMs`. `env` values fill `{{env.NAME}}` while the
profile runs (and are restored afterwards). `vars` fill `{{name}}` templates.
`target` values override the test target. A missing profile name is an error
that lists the available profiles. `--profile` also works on `watch`, `verify`,
`reproduce`, `regression create`, and the MCP workflow tools. The dashboard
and MCP `ruvi_run_test` use `RUVI_PROFILE` for every data row. An explicit
MCP `profile` argument overrides it.

## 7. Watch mode

```bash
ruvi watch                         # run tests, then rerun affected tests on changes
ruvi watch tests --tags smoke --browser chromium --headed
ruvi watch tests/checkout.yaml --dry-run
```

Watch mode runs the selected tests once at start. It then watches project files
(ignoring `node_modules`, `.git`, `dist`, `runs`, `explores`, build output and
app bundles; `.ruvi/config.yaml` is watched because it changes profiles) and
reruns only tests affected by the changed files, using the same matching as
`ruvi affected`. Changes to `.ruvi/config.yaml` rerun all watched tests. File
snapshots include a content hash, so edits are caught even when a tool restores
the old mtime and size, and edits made during a run trigger another pass. Pass
through `--headed`, `--video`, `--trace`, `--diagnose`, `--dry-run`, `--browser`,
`--viewport`, `--viewports`, `--tags`, `--profile`, and `--parallel`. Stop with
Ctrl+C.

## 8. Adoption and team features

### AI usage tracking

Every run result includes `aiUsage` when any AI call or AI step ran:

```json
{
  "calls": 2,
  "durationMs": 1840,
  "promptTokens": 1200,
  "completionTokens": 240,
  "totalTokens": 1440,
  "estimatedCostUsd": 0.000324,
  "models": ["gpt-4o-mini"]
}
```

The HTML/Markdown reports and dashboard show calls, duration, tokens and
estimated cost. Token counts and cost come from OpenAI-compatible responses
that include a `usage` field. Midscene vision steps are counted with their
duration; Midscene does not expose token counts to RUVI, so their token/cost
share is not estimated. Local Ollama calls show cost 0. Cost estimates use
built-in rates for common OpenAI/Claude model names. Override them with
`RUVI_AI_PRICE_INPUT_PER_1M` and `RUVI_AI_PRICE_OUTPUT_PER_1M` (US dollars per
1 million tokens). Unknown cloud model names default to 0 until you set these
variables. Estimates are approximate.

### Failure clustering

```bash
ruvi cluster                      # unresolved failures
ruvi cluster <run-id> <run-id>    # specific runs
ruvi cluster --json
```

By default, clustering includes every failed run after the last real passing run
for each test/case/browser/viewport/profile. Repeated failures and matrix runs
are not hidden, and failures fixed by a later pass are left out. Failed runs are
grouped by cause and a normalized diagnosis/error signature (quoted text and
numbers are normalized). The output shows the cluster count, representative
issue, cause, and the failed test files/run ids. This helps group many failures
caused by one underlying problem.

### Playwright export

```bash
ruvi export-playwright tests/checkout.yaml
ruvi export-playwright tests --out playwright-tests
ruvi export-playwright tests/checkout.yaml --json
```

Writes standalone TypeScript tests (`.spec.ts`) for `@playwright/test`. It
supports deterministic steps: `goto`, `click`, `fill`, `select`, `upload`,
`download`, `drag`, `press`, `wait`, `expectText`, `expectNotText`,
`expectVisible`, `expectHidden`, `mock`, `unmock`, `request` (including
`save`/`{{saved}}` templates and expectations), `performance`, `visual`
(`toHaveScreenshot`), `before`/`after` hooks, `browser`, viewport, `vars`, and
data-driven `cases` (one `test()` per case). Web tests use the Playwright
`page` fixture. Electron tests use `_electron.launch` with the resolved
executable path, so a missing app fails in Playwright instead of passing.
Only web and Electron tests can be exported. AI steps (`act`, `tap`, `input`,
`assert`, `query`), `email`, `sms`, and `a11y` are not exported; the command
reports exactly which step cannot be exported. Generated tests need
`@playwright/test` in your project (`npx playwright test`).

- `browser` is set with a top-level `test.use({ browserName })`, which
  Playwright requires outside `test.describe`.
- Web exports default to the same 1280x800 viewport that RUVI uses unless the
  test sets `target.viewport`. Visual checks use the same pixel color
  threshold (`0.12`) and allowed diff ratio as RUVI, so they catch the same
  changes.
- Visual exports use a safe name ending in `.png` (for example
  `checkout-screen.png`). If a RUVI baseline exists, export copies it to
  Playwright's default snapshot path so the test can run without
  `--update-snapshots`.
- Export never overwrites a different existing file in the output folder.
  Identical generated output is reused; manual edits cause an error and stay
  untouched.

### Baseline approval UI

When a visual step fails, RUVI saves the current screenshot as a pending
candidate in `.ruvi/visual-pending/<id>/candidate.png` with `meta.json`. The
run report shows the diff and the current screenshot. In the dashboard
(`ruvi serve`, then open the printed `/app?token=...` URL), the **Pending
visual changes** card shows each candidate with **Approve baseline** and
**Reject**.

- A pending item includes a `sha256` review hash that covers the screenshot
  bytes and its visible metadata. The dashboard shows that version of the
  image and sends its hash with **Approve baseline**.
- Approve copies the reviewed candidate onto `visual-baselines/...` and removes
  the pending entry. If the screenshot or metadata changed since the list was
  loaded, approval is rejected with HTTP 409 and nothing is written. A new
  pending list shows the changed screenshot with a new hash.
- Reject removes the pending entry and keeps the old baseline.
- Candidate metadata lists the test file, baseline path, diff percent, detail,
  run id and time.

Server API (all require the access token): `GET /api/visual/pending` returns
`{ pending: [...] }` with each item's `sha256`, `GET /api/visual/image?id=<id>`
serves the current candidate, `POST /api/visual/approve` needs
`{ "id": ..., "sha256": ... }` (missing or stale hash returns 400 or 409), and
`POST /api/visual/reject` takes `{ "id": ... }`. The image endpoint only serves
files inside `.ruvi/visual-pending/` whose saved hash matches.

## 9. What is not built

RUVI does not include hosted cloud browsers, device farms, billing or
subscriptions, enterprise administration, team management, or extra AI provider
integrations. It stays local-first and MIT-licensed.

## 10. What was checked

- The demo was run end to end in Chromium (passing checkout, failing buggy
  checkout, diagnosis, trace file, report, regression file, last-failure file,
  verify fail then verify pass).
- Tags, data cases, hooks, viewport matrix, traces, API requests, mocks,
  accessibility failures, performance failures, profiles, regression workflow,
  diagnosis, clustering, Playwright export syntax, git diff verification,
  watch mode, MCP tools, AI usage tracking, AI diagnosis with a mock model
  server, and pending baseline approval endpoints are covered by automated
  tests.
- Cross-browser code supports Chromium, Firefox and WebKit. Chromium was
  installed and tested; Firefox and WebKit binaries were not installed during
  this check. Run `npx playwright install firefox webkit` to use them.
