# RUVI

Open, local-first AI QA for **web, Android, iOS, and desktop** apps. Write
tests in YAML or plain-English `.txt` files, let an AI agent explore the app and
report bugs, generate tests, repair broken selectors, and run everything on
your own machine with **free local Ollama models** or any OpenAI-compatible
vision API.

RUVI is also the QA agent for AI coding agents: explore a flow, find a bug,
save a regression test, fix the app, and verify the fix over MCP or the CLI.
Check totals, API responses, accessibility and performance in the same test.

RUVI is MIT-licensed. There is no account, no hosted service, and no seat
price. Version 0.8.0.

## Install the CLI

Use Node.js `^20.19`, `^22.12` or `>=24`. From your project directory, install
the CLI and try the bundled demo. It needs no API key and no Ollama model.

```bash
npm install -g ruviqa
npx --yes -p ruviqa playwright install chromium      # one time
npx ruviqa demo                                    # bundled shop demo
ruvi init
ruvi run tests --dry-run
ruvi doctor
```

The npm package is `ruviqa` and the command is `ruvi`. The `ruvi` package on
npm is a different project. Run `ruvi run tests` to execute the tests in Chromium.
`ruvi demo` runs a passing checkout (total $133.20) and a buggy checkout
(double discount, total $118.40), then writes a diagnosis, a trace, a report
and a YAML regression test in `.ruvi/demo/`. Use `--no-open` in CI and `--json`
for machine-readable output.

## Run the demo from source

In a clone of this repository, run the following commands from the root.
The demo uses the included shop and needs no model.

```bash
npm ci
npx playwright install chromium   # for web and Electron tests
npm run build

node dist/cli.js doctor
node dist/cli.js demo --no-open    # bundled demo: one pass and one real bug
node dist/cli.js run examples/tests/web-demo.yaml
node dist/cli.js serve            # prints the dashboard URL with an access token
```

Requirements: Node.js `^20.19` or `^22.12` or `>=24`, and git for the
changed-file commands.

### Free local AI with Ollama

```bash
# 1. Install Ollama from https://ollama.com/download
ollama pull qwen3-vl:8b-instruct  # vision model for UI grounding (about 5 GB)
OLLAMA_CONTEXT_LENGTH=16384 ollama serve   # default context (4096) is too small for AI steps
node dist/cli.js local --write    # saves MIDSCENE_MODEL_* settings to .env
node dist/cli.js doctor           # should show the local model
node dist/cli.js explore http://127.0.0.1:8799/index.html --brief "Sign up and place an order"
```

Use the `-instruct` tag: plain `qwen3-vl` tags are thinking models, which are
slower. If Ollama runs and a vision model is installed, RUVI finds it
automatically even without `.env`. More models and hardware notes:
[docs/local-models.md](docs/local-models.md).

Any OpenAI-compatible cloud model also works. Set `MIDSCENE_MODEL_NAME`,
`MIDSCENE_MODEL_API_KEY`, `MIDSCENE_MODEL_BASE_URL`, and
`MIDSCENE_MODEL_FAMILY` in `.env` (see `.env.example`).

## Data flow

- **Local model (Ollama on `127.0.0.1`):** screenshots, page text, run memory,
  and prompts go only to your local Ollama server. Reports, history, and
  baselines (`visual-baselines/`) are written to files on your machine.
- **Remote or cloud model:** if `MIDSCENE_MODEL_BASE_URL` points at a remote
  endpoint, RUVI sends screenshots, page text, prompts, run memory, and (for
  `affected --ai`) git diffs to that endpoint. The model provider can see that
  data. Do not point RUVI at a remote model if the app under test has data
  that must not leave your machine.
- `ruvi serve` listens on `127.0.0.1` only and needs the access token that it
  prints at startup.
- **Optional integrations:** they send data only when you enable them. Bug
  export sends bug details and screenshots to GitHub (`api.github.com`) or
  Linear (`api.linear.app`). PR comments send run details to GitHub. Hosted
  one-time-code providers read messages through MailSlurp
  (`api.mailslurp.com`) or Twilio (`api.twilio.com`). Slack alerts go to your
  webhook URL. The Ollama and Maestro links in help text point to `ollama.com`
  and `maestro.mobile.dev`; RUVI sends no app data there.

## What works today

Tested on macOS. Android and iOS were tested on emulators and simulators, not
on real phones. Windows and Linux were **not tested**. See
[Honest limits](#honest-limits).

| Area | Status |
| --- | --- |
| YAML tests with deterministic steps (web, Electron) | Works (Playwright) |
| Plain-English `.txt` tests (web) | One step per line; uses AI `act` and `assert` steps |
| Plain-English AI steps: `act`, `tap`, `input`, `assert`, `query` | Wired to Midscene on web, Electron, Android, iOS, desktop |
| AI step cache | Not used: every run calls the model and runs each action for real |
| Failure screenshots, HTML report, Markdown report, JUnit XML | Works |
| Video recording (`--video`, WebM) for web and Electron | Works |
| Dashboard, browser editor, gallery | Works; checked in Chromium |
| `ruvi explore`: AI bug bash with bug report and evidence | Works; checked with real local models (8b planned a correct case with 0 false bugs in one run; 4b once planned a bad case) |
| `ruvi generate`: YAML test from a URL and a brief | Works; checked with real local models (6 s; generated test passed) |
| Auto-heal (`--heal`): AI suggests a new selector and retries | Works for `click`, `fill`, `select`, `upload`; checked with a real local model (18 s) |
| Parallel runs, retries, sharding | Works (`--parallel`, `--retries`, `--shard`) |
| MCP server for AI coding agents (`ruvi mcp`) | Works (9 tools, including `ruvi_verify`, `ruvi_reproduce`, `ruvi_regression_create`, `ruvi_diagnose`) |
| One-command demo (`ruvi demo`) | Works in Chromium; no model needed; passes checkout, finds the double-discount bug ($118.40 vs $133.20) |
| AI failure diagnosis (`--diagnose`, `ruvi diagnose`) | Local rule-based diagnosis always on; AI diagnosis checked with a mock model server |
| Regression workflow (`ruvi reproduce`, `ruvi regression create`, `ruvi verify --last-failure`) | Works; rejects changed tests, dry runs and unavailable apps as false fix proofs; never overwrites manual tests |
| Git diff verification (`ruvi verify --before A --after B`) | Works; runs tests affected by the diff between two refs |
| Playwright trace (`--trace`, `ruvi trace`) | Works; trace file written and path command tested (trace viewer window not opened here) |
| Cross-browser testing (`browser:`, `--browser chromium,firefox,webkit`) | Chromium tested; Firefox and WebKit adapters are wired but their browsers were not installed during this check |
| API testing (`request` step) | Works; GET/POST, headers, JSON, status/body/JSON checks, saved values, relative URLs |
| Data-driven cases, tags, hooks (`cases`, `tags`, `before`/`after`) | Works; cases expand into separate runs, hooks always clean up |
| Responsive viewports (`--viewport`, `--viewports desktop,tablet,phone`) | Works; each viewport is a separate run with its own report |
| Network mocking (`mock`, `unmock`) | Works for web and Electron browser requests |
| Accessibility audit (`a11y` step) | Works; built-in rules for lang, title, alt, labels, names, iframe titles, duplicate ids, tabindex |
| Performance checks (`performance` step) | Works; load/DOMContentLoaded timing, requests and transfer size limits |
| Environment profiles (`--profile`, `RUVI_PROFILE`) | Works; target, env, vars, browser and timeout per profile |
| Watch mode (`ruvi watch`) | Works; initial run, rerun on edit (including edits made during a run) and Ctrl+C stop tested |
| AI usage tracking | Works; calls, duration, tokens and estimated cost when the provider returns usage |
| Failure clustering (`ruvi cluster`) | Works; groups all unresolved failures (including repeated runs and cases) by shared normalized cause/error |
| Playwright export (`ruvi export-playwright`) | Generated browser-specific and visual tests run in Chromium; AI steps are rejected with a clear error; never overwrites manual files |
| Baseline approval UI | Works; approval is bound to the reviewed screenshot hash and rejects stale or changed candidates |
| Local Ollama models: auto-detect, `ruvi local`, model family mapping | Works; checked with Ollama 0.40.25 and `qwen3-vl` 8b/4b on a Mac |
| `ruvi init`: starter test + GitHub Actions workflow | Works; workflow not run on real GitHub Actions |
| Visual diff (`visual` step on web and Electron) | Works; `--require-baselines` fails instead of saving new baselines |
| Flow recording (`ruvi record`) | Works (web; tested with an attached Chromium) |
| Git-diff test selection (`ruvi affected`, `run --changed`) | Works; `--ai` picks tests by reading the diff |
| Maestro engine (`engine: maestro`) | Works; an Android emulator flow passed 4/4 in 36 s (iOS not tested) |
| Modules (`use` step), `{{variables}}`, secret redaction | Works; `secret: true` hides values in reports and logs |
| `select`, `upload`, `download`, `drag`; visual `mask` and `clip` | Works on web (Playwright) |
| Local test inbox (`ruvi inbox`) with `email` and `sms` steps | Works |
| Run history, flaky detection, quarantine (`ruvi stats`, `ruvi quarantine`) | Works; quarantine is opt-in, failures are still reported |
| Slack alerts (`--slack`) and GitHub PR comments (`--pr-comment`) | Mock-tested only; real Slack and GitHub were not tested |
| Explore: reproduction run, `--open-pr`, knowledge notes | Mock-tested only for GitHub |
| Bug export (`ruvi export`): Markdown/JSON files, GitHub/Linear issues | Files work; issue creation and upload tested against mock APIs only |
| VS Code extension (`ide/vscode`) | Tested in VS Code 1.151.1 in an extension-host window; not on the Marketplace |
| Real email/SMS providers (MailSlurp, IMAP, Twilio) | Mock-tested only; real accounts not tested |
| Landing website (`/`) and dashboard (`/app`) from `ruvi serve` | Works; checked at phone and desktop sizes |
| Hosted cloud browsers, device farm, accounts, teams, billing | **Not built** |

## Choose your platform

| Platform | One-time setup | First test | Guide |
| --- | --- | --- | --- |
| Web | `npx playwright install chromium` | `node dist/cli.js run examples/tests/web-demo.yaml` | [docs/web.md](docs/web.md) |
| Android | Start an emulator (`adb devices` shows it); a USB phone uses the same path but real phones were not tested | `node dist/cli.js run examples/tests/android-demo.yaml` | [docs/android.md](docs/android.md) |
| iOS | Boot a simulator and run WebDriverAgent on port 8100 | `node dist/cli.js run examples/tests/ios-demo.yaml` | [docs/ios.md](docs/ios.md) |
| Desktop | macOS only: allow Screen Recording and Accessibility, then reopen the terminal or app that runs RUVI | `node dist/cli.js run examples/tests/desktop-demo.yaml` | [docs/desktop.md](docs/desktop.md) |
| Electron | Set `target.executable` to a built Electron app | `node dist/cli.js run examples/tests/electron-demo.yaml` | [docs/desktop.md](docs/desktop.md#electron-apps) |
| Maestro engine | Install Java 17+ and the Maestro CLI, add `~/.maestro/bin` to PATH | `node dist/cli.js run examples/tests/android-maestro.yaml` | [docs/maestro.md](docs/maestro.md) |

Every guide is listed in [docs/README.md](docs/README.md).

## Commands

```bash
ruvi doctor                       # check browser, engines, adb, model, Ollama
ruvi demo [--no-open] [--json]    # bundled shop demo: pass + real bug + diagnosis
ruvi local [--model M] [--pull] [--write]   # set up a local Ollama model
ruvi list [dir]                   # list tests
ruvi run [file|dir ...]           # run tests (no args: the tests folder)
ruvi watch [file|dir ...]         # rerun affected tests when files change
ruvi verify [--last-failure | --before A --after B]   # verify a fix or a diff
ruvi diagnose [run-id | latest-failed] [--json] [--no-ai]   # explain a failure
ruvi trace [run-id | latest-failed] [--path]   # open a Playwright trace
ruvi reproduce BUG-12 [--explore id]           # rerun an explore bug case
ruvi regression create BUG-12 [--explore id] [--no-run] [--force]   # save/verify a regression test
ruvi cluster [run ids ...] [--json]            # group failures by root cause
ruvi export-playwright [file|dir ...] [--out dir]   # standalone Playwright TypeScript
ruvi generate <url> --brief "..." # write a YAML test from a page
ruvi explore <target> --brief "..."         # AI bug bash
ruvi record <url> [--out f] [--headless] [--duration N] [--cdp url]   # record a flow
ruvi affected [--base ref] [--ai] [--json]   # tests touched by the git diff
ruvi export [explore-id | latest] [--github] [--linear]   # bug files or issues
ruvi inbox [--smtp-port 1025] [--http-port 8025]   # local test inbox
ruvi knowledge [add "note" | list | clear]         # notes the AI agents read
ruvi memory [add "note" | list | clear]            # what RUVI learned from past runs
ruvi quarantine [list | add <test> | remove <test> | scan]
ruvi stats [--json]               # pass rates and flaky tests from history
ruvi maestro <test.yaml>          # print the Maestro flow for a test
ruvi init [--dir d]               # starter test + GitHub workflow
ruvi serve [--port 3000] [--dir d]  # website at / and dashboard at /app
ruvi mcp                          # MCP server on stdio
```

`ruvi run` options: `--dry-run`, `--headed`, `--video`, `--trace`,
`--diagnose`, `--heal`, `--tags smoke`, `--browser chromium,firefox,webkit`,
`--viewport phone`, `--viewports desktop,tablet,phone`, `--profile staging`,
`--update-baselines`, `--require-baselines`,
`--parallel N`, `--retries N`, `--changed`, `--changed --ai`, `--base ref`,
`--junit out.xml`, `--json`, `--shard N/M`, `--include-quarantined`,
`--slack url`, `--pr-comment`, `--pr N`.

New in the daily-driver workflow: the `ruvi demo` quick start, failure
diagnosis, Playwright traces, bug-to-regression workflow and MCP verification
tools, API testing, data cases, accessibility, performance, profiles, watch
mode, clustering, Playwright export and baseline approval. See
[docs/features.md](docs/features.md) for examples and the full workflow.

Use `--changed --shard N/M` for sharded CI. Keep the same checkout and
configuration on each worker. AI selection requires an unsharded run because
the model can choose different files on each worker.

`ruvi explore` options: `--platform web|electron|android|ios|desktop`,
`--brief "..."`, `--max-cases N`, `--max-steps N`, `--save-tests`, `--open-pr`,
`--dry-run`, `--headed`, `--json`. Reports go to `explores/<id>/report.html`,
`report.md`, and `result.json`, with screenshots in `artifacts/`.

## Test format

```yaml
name: Login and checkout
platform: web          # web | android | ios | desktop | electron
target:
  url: https://shop.example.com/login
timeoutMs: 15000
steps:
  # Deterministic steps (web and electron)
  - fill: { selector: "#email", value: "{{env.RUVI_EMAIL}}", secret: true }
  - click: "button[type=submit]"
  - expectVisible: "text=Welcome back"
  - expectHidden: ".spinner"
  - expectText: "Welcome back"
  - expectNotText: "Invalid password"
  - press: "Enter"
  - goto: "https://shop.example.com/orders"
  - wait: 500
  - visual: dashboard   # compare pixels to a baseline
  - select: { selector: "#country", value: "DE" }
  - upload: { selector: "#photo", files: ["receipt.png"] }
  - download: "#report-link"
  - drag: { from: "#item", to: "#drop-zone" }
  - request: { method: GET, url: /api/cart, expectStatus: 200, expectJson: { items: 1 }, save: cart }
  - mock: { url: /api/pay, status: 500, json: { ok: false } }
  - unmock: all
  - a11y: {}
  - performance: { maxLoadMs: 2000, maxRequests: 40 }
  - use: sign-in
  - email: { name: otp, subject: "code", regex: "([0-9]{6})" }
  - fill: { selector: "#code", value: "{{otp}}", secret: true }

  # AI steps (all platforms)
  - act: "Search for headphones and add the cheapest one to the cart"
  - tap: "the checkout button"
  - input: { prompt: "the coupon field", value: "SAVE10", secret: true }
  - assert: "The order summary shows one item and a discount"
  - query: { prompt: "Read the order total", name: total }
```

Tests can also set `tags`, `browser` (`chromium`, `firefox`, `webkit`),
top-level `vars`, data-driven `cases`, `timeoutMs`, and `before`/`after`
hooks. `ruvi run --tags smoke --viewports desktop,tablet,phone --trace`
combines filters, viewports and traces. Profiles live in `.ruvi/config.yaml`
(`profiles:` with `target`, `env`, `vars`, `browser`, `timeoutMs`).

Use `{{env.NAME}}` to read an exported environment variable. For project
values in `.env`, use a `RUVI_` prefix, such as `RUVI_EMAIL`. Add
`secret: true` to a `fill`, `select`, `input`, or module `vars` value to hide
it in reports, history, and run memory. More steps and platform targets:
[docs/web.md](docs/web.md), [docs/android.md](docs/android.md),
[docs/ios.md](docs/ios.md), [docs/desktop.md](docs/desktop.md), and
[docs/features.md](docs/features.md).

### Plain-English tests

For web flows, skip YAML and write one step per line in a `.txt` file:

```text
Open https://www.saucedemo.com/
Login with username standard_user and password secret_sauce.
Add the Sauce Labs Backpack to the cart.
Check that the shopping cart badge shows 1.
Open the cart and click Checkout.
Enter First Name Ada, Last Name Lovelace, and Zip/Postal Code 94105, then click Continue.
Click Finish.
Check that the page shows "Thank you for your order!".
```

- Start with `Open <url>` before any actions or checks. Use a full URL or a
  relative path, like `../demo-app/index.html`.
- Lines that start with `Check`, `Verify`, `Assert`, `Expect`, `Ensure`, or
  `Confirm`, or a sentence like "The total should be $5", become AI checks.
- Every other line becomes an AI action.
- YAML lines are rejected with an error, so a YAML test saved as `.txt` cannot
  run its checks as actions.
- When RUVI scans a folder, a `.txt` file with no `Open` page line (for
  example an upload fixture) is not treated as a test.
- Plain-English tests are web only, and each step calls your model (about
  10-30 s per action with a local 8B model).

Run it like any test: `ruvi run examples/tests/saucedemo-checkout.txt`. Example:
[examples/tests/saucedemo-checkout.txt](examples/tests/saucedemo-checkout.txt).

These public credentials belong to the Swag Labs demo shop, which is made for
test automation.

## Docs

| Guide | What it covers |
| --- | --- |
| [docs/install.md](docs/install.md) | Install, local model setup, `doctor`, commands, run options |
| [docs/local-models.md](docs/local-models.md) | Ollama models, hardware notes, model choice |
| [docs/features.md](docs/features.md) | Demo, diagnosis, traces, regression/fix workflow, API tests, cases, a11y, performance, profiles, watch, clustering, export, baseline approval |
| [docs/web.md](docs/web.md) | Web tests: steps, AI steps, visual diff, recording, generate, heal |
| [docs/android.md](docs/android.md) | Android emulator tests: adb setup, examples, AI steps |
| [docs/ios.md](docs/ios.md) | iOS simulator tests: Xcode, WebDriverAgent, examples |
| [docs/desktop.md](docs/desktop.md) | Native desktop apps (macOS) and Electron apps |
| [docs/maestro.md](docs/maestro.md) | Run Android and iOS tests with the Maestro CLI |
| [docs/explore.md](docs/explore.md) | AI bug bash: plan, run, triage, bug reports, export, PRs |
| [docs/integrations.md](docs/integrations.md) | Email and SMS inbox, providers, Slack, GitHub, Linear, MCP, CI |
| [docs/dashboard.md](docs/dashboard.md) | Dashboard, browser editor, screenshot gallery, VS Code extension |
| [docs/troubleshooting.md](docs/troubleshooting.md) | Common errors with fixes, and honest limits |

Project: [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md).

## Honest limits

- **Tested on macOS only.** Android and iOS were tested on emulators and
  simulators, not on real phones. Windows and Linux were not tested.
- **Cross-browser:** Chromium was tested. Firefox and WebKit adapters are
  wired, but their browsers were not installed during this check. Run
  `npx playwright install firefox webkit` to use them.
- **Accessibility:** the `a11y` step is a built-in fast check, not a full WCAG
  audit or a replacement for axe-core.
- **AI paths need a model.** Local Ollama models are slower and less accurate
  than cloud models. The 8b Android `act` step took 162 s on device
  screenshots.
- **Desktop runs are not verified end-to-end.** On the test Mac they stopped at
  step 1 because the terminal app lacked Screen Recording permission.
- **External services were mock-tested.** Real Slack, GitHub, Linear,
  MailSlurp, Twilio, and IMAP accounts were not tested.
- **Not a hosted product.** There are no cloud browsers, device farms,
  accounts, teams, or billing.

The full list is in [docs/troubleshooting.md](docs/troubleshooting.md#honest-limits).

## License

RUVI is released under the [MIT License](LICENSE).
