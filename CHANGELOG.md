# Changelog

All notable changes to RUVI. The project was called QAgent before v0.8.0.

## Unreleased — native i18n

- The `i18n` step now runs on Android and iOS. It reads visible text from the native screen tree and runs `untranslated`, `pseudo-locale`, `date-format`, `number-format`, and `currency-format`. `html-lang` and `text-direction` stay web and Electron only. Native desktop returns a clear not-supported error. Tests used recorded trees, an Android API 37 emulator and an iOS 27.3 simulator.

## Unreleased — i18n for RTL, pseudo-locales and locale matrices

- `i18n` step: new `text-direction` rule. RTL locales (`ar`, `he`, `fa`, `ur`, `ps`, `yi`, `sd`, `ug`, `dv`) expect `dir="rtl"`; LTR locales fail on an rtl page. Override with `direction: ltr|rtl`. New `pseudo: true` option with the `pseudo-locale` rule: passes on accented pseudo text (`Çĥéçķöûţ`) or bracket markers (`[!! ... !!]`), fails on plain English.
- `ruvi run --locales de-DE,ar-SA,he-IL,en-XA` runs a web test once per locale (matrix like `--browser`), with a separate result and fingerprint per locale.

## Unreleased — i18n checks

- The new `i18n` step checks the page language, untranslated keys and placeholders, and localized dates, numbers and currency on web and Electron. Use `ignore` to skip expected text or `untranslated: false` to turn off the key scan.
- A step can specify its own locale or inherit it from the test or `--locale`. For Electron this sets the expected format and language. It leaves the app and OS settings unchanged.
- Number checks accept trailing fractional zeros such as `1,234.50` for `1234.5` in English (US). Number and currency checks reject partial matches inside larger amounts.

## Unreleased — accessibility upgrade warning

**Existing web and Electron tests using `a11y: {}` may start failing.** The default audit now runs 21 rules, up from 9, and also checks open shadow trees and visible same-origin frames. Review new findings before upgrading CI. To keep the previous rule list while you investigate, use the [explicit nine-rule example](docs/features.md#accessibility-testing).

## Unreleased — more native accessibility checks

- New Android and iOS `a11y` rules include `duplicate-label`, `duplicate-bounds`, `redundant-description` and Android `editable-content-desc`. Native steps accept `rules`, `ignore` and `wcag`. The `exclude` option applies only to web and Electron. Screen trees lack the colors and font sizes needed to check contrast, clipped text and Dynamic Type.

## Unreleased — more web accessibility checks

- New web rules include `empty-heading`, `aria-valid`, `aria-structure`, `list-structure`, `meta-viewport`, `target-size` (small controls without enough spacing), `video-captions` and `same-link-text`.
- Use `ignore`, `wcag` and `exclude` to narrow the audit. The 1000-issue limit applies after filtering. Page title, language and main landmark checks apply to the top-level page. The audit checks visible frame names and skips the contents of hidden, excluded and cross-origin frames.

## Unreleased — accessibility checks on Android and iOS

- The `a11y` step now reads Android and iOS screen trees. Checks include `control-label`, `image-alt`, `touch-target` (48 dp on Android, 44 pt on iOS) and Android `duplicate-id`. Native desktop remains unsupported. Tests covered recorded trees and verified labels and touch targets on an Android API 37 emulator and an iOS 27.3 simulator.

## Unreleased — deeper accessibility checks

- Added four built-in `a11y` rules: `heading-order` (skipped heading levels), `color-contrast` (text below WCAG AA contrast, using the nearest opaque background), `aria-hidden-focus` (focusable content inside `aria-hidden="true"`), and `main-landmark` (no `<main>` or `role="main"`). Use `a11y: { rules: [...] }` to run only some rules.

## Unreleased — fake test data

- New `ruvi data` command writes fake users, products, and orders to `.ruvi/data.json` (`--users`, `--products`, `--orders`, `--seed`, `--currency`, `--out`, `--json`). Tests load the flat `vars` automatically, so steps can use `{{user1.email}}`, `{{product1.price}}`, `{{order1.id}}`, and more. Values are deterministic for a seed and test `vars` win.

## Unreleased — visual change notes

- With `--visual-note`, when a `visual` step mismatches and an AI model is configured, RUVI sends the baseline and current screenshots to the model and appends a short plain-English `What changed:` note to the failure. The note is best-effort and never changes the result. Visual notes are off by default.

## Unreleased — locale and time zone settings

- Web tests accept `locale` and `timezone` (for example `de-DE` and `Europe/Berlin`), and `ruvi run` accepts `--locale` and `--timezone` to override them. Values are validated, passed to the browser context, recorded in the run result and last-failure record, and included in the run fingerprint, so verify and the replay cache treat a changed locale or time zone as a new setting.

## Unreleased — network presets

- `network` step presets: `5g`, `4g`, `fast-wifi`, `3g`, `slow-wifi`, `slow-3g`, `2g`, `offline`, and `airplane` (no connection). The object form accepts `preset` with changes, for example `network: { preset: 4g, latencyMs: 150 }`. Preset limits use Chromium emulation; `offline` and `airplane` work in all browsers and Electron.

## Unreleased — network conditions

- Playwright exports now preserve `network` steps. Offline mode and resets work across supported browsers and Electron. Throttling requires a Chromium web test.

- New `network` step for web and Electron tests: `offline`, `reset`/`online`, and an object with `offline`, `latencyMs`, `downloadKbps`, and `uploadKbps`. Offline works in Chromium, Firefox, WebKit, and Electron. Latency and speed limits use Chromium CDP emulation on web tests and give a clear error on other browsers.

## Unreleased — better run memory

- Run memory now also records when a test passes after a saved failure (kind `fix`), and failure diagnosis sends recent memory to the AI model. `ruvi memory forget <id|text>` removes one entry, `ruvi memory list` shows short ids, and prompts receive up to 20 recent entries.

## Unreleased — replay cache

- `cache: true` or `ruvi run --cache` now replays AI queries from passing runs in `.ruvi/cache/` without a model call. Automatic retries refresh queries, and failed runs leave the cache unchanged. The cache key includes the test fingerprint (steps, target, vars, browser, viewport, profile) and the step, so a changed test or setting runs again. Actions, assertions and tests containing secrets always run live. Dry runs, `verify`, `reproduce`, and `regression create` never read or fill the cache. `--no-cache` turns replay off. Added `ruvi cache clear` and an MCP `cache` option for `ruvi_run_test`.

## Unreleased — release-review correctness fixes

- Fixed dashboard startup and added a report link for each case. The dashboard and MCP now honor `RUVI_PROFILE`.
- Cached results and separate reproductions must match the saved test settings before they can confirm a regression or verify its fix.
- Git verification reports local results as unverified if tracked files differ from the requested `--after` tree.
- Rebuilding regressions preserves moved files across LF/CRLF conversions and protects both edits when two tests swap filenames.
- Playwright exports resolve API requests against the declared target and enforce the same JSON object and array checks as RUVI.
- `verify --last-failure` compares the test content with the original explore case. Editing a regression or reproduction assertion no longer marks a bug fixed, even when the last-failure hash matches the edited file.
- `regression create --dry-run` writes no test file and no record. With `--force`, it leaves manually edited tests untouched.
- `regression create --force` checks file ownership before overwriting. A moved test that belongs to another Explore session, by claimed path or generated file hash, is preserved and the new test uses a free name.
- The dashboard (`/api/run`) and MCP `ruvi_run_test` run every data-driven case, report the failing case, and return a failed status when any case fails.
- Playwright export launches Electron tests with `_electron.launch` and the resolved executable path, so a missing executable fails in Playwright. Unsupported platforms are rejected.
- `reproduce --dry-run` now simulates steps in a dry driver. It does not call the app, does not save a reproduction link, and reports `reproduced: false` with a dry-run reason.
- `verify --before/--after` expands data-driven `cases` and runs every case. A failing case fails verification. A dry run reports `NOT VERIFIED`.
- `verify --last-failure` and `verify --before/--after` run with `requireBaselines` on, so a missing visual baseline fails verification instead of being saved as a new baseline and reported as fixed.
- A bug marked `not-reproduced` cannot later become a verified regression. `reproduce` records its result in the reproduction link, and `verify --last-failure` requires a confirmed reproduction before it marks or promotes a regression test.
- Regression records and reproduction files are keyed by bug id and explore id. Two explore sessions that both use `BUG-1` keep separate records, reproduction files and test files instead of overwriting each other.
- Playwright visual exports now set `threshold: 0.12` to match RUVI's pixelmatch color threshold and catch the same regressions.
- `a11y` filters issues before the 200-item limit so a rule filter cannot silently miss later findings. Empty `submit`/`reset`/`button` values, `role="img"` without a name and image-map areas without alt text are now flagged.
- `watch` snapshots include a content hash, so edits are detected even when mtime and size are unchanged. Changes to `.ruvi/config.yaml` rerun all watched tests.
- `verify --last-failure` now verifies only a real, matching run. It reruns the
  same browser, viewport, profile and data case from the last failure record,
  and requires the effective test spec to be unchanged. Rewritten tests,
  changed targets/profiles, forged last-failure records, dry runs and
  unavailable apps no longer report `FIX VERIFIED`; they report `NOT VERIFIED`,
  `INCONCLUSIVE`, `STILL FAILING` or `DRY RUN` as appropriate. Run results now
  include `specHash`, and last-failure records include `specHash`, `browser`,
  `viewport`, `profile` and `caseLabel`.
- `reproduce` and `regression create` no longer count an unavailable app or a
  failure at a different step as a reproduced bug. Results include
  `reproductionReason` when reproduction is inconclusive.
- Regression creation and automatic promotion never overwrite a different
  existing test file; a free `-2`, `-3`, ... name is used. `--force` is the
  explicit overwrite path for a recorded regression test.
- `export-playwright` now puts `browserName` at file level (top-level
  `test.use`), uses `.png` visual snapshot names, defaults web viewports to
  1280x800, copies existing RUVI visual baselines into Playwright's snapshot
  folder, and refuses to overwrite a different existing output file.
- Visual baseline approval is bound to a `sha256` review hash covering the
  screenshot and its metadata. `GET /api/visual/pending` returns the hash;
  `POST /api/visual/approve` requires `{ id, sha256 }`; stale or tampered
  candidates return 409 and are not written. The dashboard sends the listed
  hash.
- `a11y` now rejects unknown rule names, catches blank `lang`/`title`, empty
  labels, broken `aria-labelledby`, `input[type=image]` without a name and
  button-style inputs without a name.
- `ruvi cluster` now clusters all unresolved failures after the last real
  passing run for each test/case/browser/viewport/profile. Repeated failures
  and matrix cases are not hidden, and fixed failures drop out.
- `ruvi watch` keeps the pre-run snapshot, so edits made while a test run is in
  progress trigger another pass instead of being missed.
- `ruvi demo` keeps the buggy app in `.ruvi/demo/shop-demo.html`; fixing that
  app copy (not editing the regression test) is what `verify --last-failure`
  verifies.

## Unreleased — daily-driver QA-agent workflow

- `ruvi demo`: bundled shop demo (`examples/demo-app/shop-demo.html`) with a
  passing checkout and a deliberate double-discount bug ($118.40 vs $133.20).
  Runs with no API key or model, writes a diagnosis, a trace, a report and a
  YAML regression test in `.ruvi/demo/`. Options: `--no-open`, `--json`, `--headed`.
- AI failure diagnosis: every failed run gets a local diagnosis (summary,
  cause, evidence, suggestions) in results, reports and CLI output. Add
  `--diagnose` to use the configured AI model; `ruvi diagnose [run-id |
  latest-failed]` diagnoses a saved run; `ruvi diagnose --no-ai` uses local rules.
- Playwright traces: `--trace` writes `artifacts/trace.zip`; `ruvi trace <run>
  [--path] [--json]` opens or prints it. Reports and dashboard link the trace.
- Bug-to-regression workflow: `ruvi reproduce BUG-12`, `ruvi regression create
  BUG-12 [--no-run] [--force]`, `ruvi verify --last-failure`, and `ruvi verify
  --before <ref> --after <ref>`. Metadata lives in `.ruvi/regressions/`; the
  last failure is tracked in `.ruvi/last-failure.json`. Verify promotes a fixed
  reproduction into a saved, verified regression test.
- MCP tools: `ruvi_verify`, `ruvi_reproduce`, `ruvi_regression_create`,
  `ruvi_diagnose` (9 tools total).
- New test features: `browser` and `--browser chromium,firefox,webkit` matrix;
  `--viewport`/`--viewports desktop,tablet,phone`; `tags` and `--tags`;
  data-driven `cases` with `caseName`; top-level `vars`; `before`/`after` hooks
  (aliases `setup`/`cleanup`); `request`, `mock`/`unmock`, `a11y` and
  `performance` steps; network delay/abort mocks; JSON subset checks; saved
  response values.
- Environment profiles in `.ruvi/config.yaml` (`profiles:` with `target`,
  `env`, `vars`, `browser`, `timeoutMs`) via `--profile` or `RUVI_PROFILE`.
- `ruvi watch`: run tests at start and rerun only affected tests on file changes.
- AI usage tracking per run: calls, duration, tokens and estimated cost (cost
  overrides: `RUVI_AI_PRICE_INPUT_PER_1M`, `RUVI_AI_PRICE_OUTPUT_PER_1M`).
  Reports and dashboard show usage.
- `ruvi cluster [run ids ...]`: group failed tests by a shared normalized
  cause/error.
- `ruvi export-playwright [files|dir] [--out dir]`: convert deterministic tests
  (including cases, mocks, requests, performance and visual steps) into
  standalone Playwright TypeScript. AI steps are rejected with a clear error.
- Baseline approval UI: visual mismatches save pending candidates in
  `.ruvi/visual-pending/`; the dashboard card and
  `/api/visual/pending|image|approve|reject` endpoints review them.
- Reports and dashboard show diagnosis, AI usage, trace links, browser/viewport/
  profile/case metadata, pending visual screenshots and browser logs.
- Docs: new [docs/features.md](docs/features.md) and README updates. No hosted
  cloud browsers, device farms, billing, enterprise admin, team management or
  additional AI providers were added.

## v0.8.0 — Renamed to RUVI

The product was called QAgent before v0.8.0. What changed for users:

- Command: `ruvi` (was `qagent`). npm package name: `ruviqa`.
- Environment variables: `RUVI_*` (was `QAGENT_*`), for example
  `RUVI_OLLAMA_MODEL`, `RUVI_PORT`, `RUVI_TESTS_DIR`, `RUVI_EMAIL_PROVIDER`.
- Data folder: `.ruvi/` (was `.qagent/`): memory, history, knowledge, evidence.
  Visual baselines go to `visual-baselines/` so you can commit them. Old
  `.qagent/` folders are not read. Move the folder or start fresh:
  `mv .qagent .ruvi`.
- VS Code extension: `ide/vscode/ruvi-vscode-0.1.0.vsix`, extension settings
  `ruvi.cliPath`, commands `ruvi.runTest` and so on. Remove the old extension
  first.
- GitHub evidence branch: `ruvi/evidence/<explore-id>`.

### Set up on macOS, tested end to end

Checked on a Mac (18 cores, 48 GB RAM) with Ollama 0.40.25 (real
`qwen3-vl:4b-instruct` and `qwen3-vl:8b-instruct` on Metal), Android
emulators, an iPhone 17 simulator with WebDriverAgent 17.6.0, Maestro 2.14.0,
and VS Code 1.151.1 (no cloud; no mocks for local runs):

- Install: `bun install` (`npm` hit macOS privacy blocks on that machine),
  `node node_modules/playwright/cli.js install chromium`, and
  `node node_modules/typescript/bin/tsc -p tsconfig.json`.
- `node dist/cli.js local --write --model qwen3-vl:8b-instruct` wrote `.env`
  (the 8b model is 6.2 GB; the 4b model was tested first).
  `node dist/cli.js doctor` reported every check ok.
- `web-demo.yaml`: PASS 7/7 (2.1 s). `web-ai.yaml`: PASS 5/5 in 65 s with
  `qwen3-vl:8b-instruct` (act 40.5 s including model load, assert 4.8 s, act
  13.4 s, assert 4.3 s, query 1.8 s; with 4b it took 45 s).
- `android-demo.yaml` on an Android 14 emulator with 4b: PASS 3/3 in 39 s
  (assert 1.6 s, act 27.7 s, assert 5.9 s). With 8b on an Android 17 (API 37)
  emulator: PASS 3/3 in 189 s (assert 11.8 s, act 162.5 s, assert 9.7 s).
- `examples/tests/android-maestro.yaml` (launch Settings, tap "Network &
  internet", assert "Airplane mode") with Maestro 2.14.0 and OpenJDK 27:
  PASS 4/4 in 36 s on the Android 17 emulator. `target.deviceId` passes
  Maestro's `--udid`.
- `ios-demo.yaml` on an iPhone 17 simulator (iOS 27.3) with WebDriverAgent
  17.6.0: PASS 3/3 in 35 s (assert 6.1 s, act 18.2 s, assert 7.0 s).
  WebDriverAgent was built from the `appium-ios` monorepo
  (`packages/webdriveragent`, `xcodebuild test` on a booted simulator, port
  8100).
- `generate`: wrote a 3-step test in 6 s; the generated test passed 3/3 in
  24 s.
- `run --heal`: repaired `#old-checkout-button` → `#checkout` in 18 s.
- `explore` with 8b on the demo shop (1 case, up to 4 steps): planned
  search → type headphones → add to cart and PASSED with 0 bugs in 4.4 s.
  With 4b the plan skipped "add to cart" and reported a false bug.
- `affected --ai` with 8b: for a diff that only adds an unused function it
  returned 0 tests; for a diff touching the checkout status element it picked
  `tests/checkout.yaml` in 2 s, and `run --changed --ai` passed (0.7 s).
- VS Code: installed `ide/vscode/ruvi-vscode-0.1.0.vsix` in VS Code 1.151.1
  (`code --install-extension ...`). A real extension-host test opened a failing
  YAML test, saw the 3 CodeLens buttons, ran `ruvi.runTest`, and found the RUVI
  error marker on the failed step line.
- Desktop: `@midscene/computer` loads, but tests stopped at the first step on
  that Mac with "the host process is missing Screen Recording permission".
- Docs and site: `docs/` has guides for install, every platform, Maestro,
  explore, integrations, dashboard/VS Code, local models, and troubleshooting.
  `site/index.html` has per-platform setup steps, measured numbers, and a
  paper-and-ink look.

Fixes found by that check:

- Android and iOS tests now wait 2.5 s after `launch`.
- `examples/tests/android-demo.yaml` and `ios-demo.yaml` launch Settings and
  tap a stable row.
- `examples/tests/android-maestro.yaml` taps "Network & internet" and asserts
  "Airplane mode".
- Desktop `appPath` opens macOS `.app` bundles with `open -na`.
- The Maestro engine reads `target.deviceId` and passes it as `--udid`.
- The landing site and docs were rewritten.

### Pre-release fixes (v0.8.0)

- `ruvi serve` binds to `127.0.0.1` by default, requires an access token,
  checks the `Host` and `Origin` headers, requires JSON for API writes, allows
  only `http(s)` page URLs, and confines file paths to the tests folder.
- MCP tools use the same path and URL checks.
- Secret values: `secret: true` and `{{env.NAME}}` hide values in reports,
  history, memory, issue text, and logs.
- False passes: `--heal` no longer applies to `expect*` steps, AI steps are
  never replayed from a cache (every run calls the model and does the action),
  and `--require-baselines` fails a `visual` step when no baseline exists.
- The generated GitHub Actions workflow runs `tests/example.yaml`.
- CLI options reject missing values and values that start with `-`.
- `ruvi init` writes a workflow that matches the starter test and needs no
  lockfile; `prepack` builds `dist/` before packing.
- `--changed` reports invalid tests and exits 1; it never skips them silently.
- Explore fails when no case starts, and confirms a bug only when the same
  failed step repeats on the second run.
- Dry runs never send Slack or GitHub updates, and `--open-pr` with
  `--dry-run` is rejected.
- `generate` and `record` refuse to overwrite an existing file.
- AI `input` sends the locate prompt and the value in Midscene's order.
- Visual baselines are stored in `visual-baselines/` (not gitignored).
- The browser editor uses the server's tests folder for new tests.

## v0.7.1 — Local Ollama, tested end to end

Checked with a real Ollama 0.40.25 server and `qwen3-vl:2b-instruct` on a
2-core CPU machine:

- `ruvi local`, `ruvi doctor`, and the dashboard status detect the model.
- `ruvi generate` wrote a YAML test from the live page and the brief (50 s).
- AI steps passed on the demo shop: `act`, `assert`, `act`, `assert`, `query`
  (the 5-step flow took 11 min on CPU; one screenshot call takes 30-60 s).
- `ruvi run --heal` repaired a broken selector and saved the reason in run
  memory.
- `ruvi explore` planned a case, ran an `act` step, and saved it as a test.
- `ruvi affected --ai` and `ruvi run --changed --ai` picked the right test
  from a real git diff.

Fixes found by that check:

- `@playwright/test` is a dependency.
- The recommended model is `qwen3-vl:8b-instruct` (smaller: `:4b-instruct`,
  `:2b-instruct`). Plain `qwen3-vl` tags are thinking models.
- Ollama's default context is 4096 tokens; start Ollama with
  `OLLAMA_CONTEXT_LENGTH=16384`.
- Model auto-detection prefers an installed `-instruct` model.
- `ruvi doctor` loads `@midscene/web/playwright`.

## v0.6.0 and v0.7.0 — VS Code extension, bug export, gallery

- VS Code extension (`ide/vscode`): CodeLens buttons (Run test, Dry run, Run
  with heal), editor title button, Explorer menu, keybinding, failed-step
  markers, status bar item, and a RUVI output channel.
- `ruvi export`: Markdown/JSON bug files and GitHub Issues / Linear issues
  with evidence upload and Linear labels.
- Screenshot gallery (`/gallery`): filters, search, compare (side by side,
  fade overlay, pixel difference), and delete.
- Browser editor (`/editor`) with a live point-and-click builder.

## v0.5.0 — Live builder, AI test selection, memory, inboxes, recording

- Point-and-click builder on the live page in the editor.
- `ruvi affected --ai` and `ruvi run --changed --ai`.
- Run memory (`.ruvi/memory.json`) used in explore, generate, and heal prompts.
- Real email and SMS providers: MailSlurp, IMAP, Twilio; inbox webhooks.
- `ruvi record` records selects, uploads, and drags.

## v0.4.0 — More steps, modules, inbox, quarantine, CI, editor

- Web steps: `select`, `upload`, `download`, `drag`; visual `mask` and `clip`.
- Modules with `use`, and `{{variables}}` from `query`, `email`, and `sms`.
- Local test inbox (`ruvi inbox`) with SMTP and HTTP.
- Quarantine and flaky detection (`ruvi quarantine`, `ruvi stats`).
- CI helpers: `--shard`, `--slack`, `--pr-comment`.
- Explore: reproduction run, `--open-pr`, knowledge notes.
- Browser editor (`/editor`).

## Earlier versions

- YAML runner, deterministic web/Electron steps, AI steps via Midscene,
  step cache, HTML/Markdown/JUnit reports, dashboard, doctor, video.
- `ruvi explore` bug bash, `ruvi generate`, selector healing, parallel runs,
  retries, MCP server, local Ollama setup, `ruvi init` + GitHub workflow.
- Visual diff, flow recording, git-diff test selection, Maestro engine,
  landing website.
