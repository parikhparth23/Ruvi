# Ruvi

**Test web, Android, iOS and desktop apps in plain English or YAML.** RUVI runs
on your machine, captures the steps behind a bug and saves a regression test
you can rerun after a fix.

[Try the browser demo](https://parikhparth23.github.io/Ruvi/#try-demo) · [Installation](docs/install.md) · [Platform guides](#choose-your-platform) · [Discord](https://discord.gg/dG7m3GevBP)

## From a failing checkout to a verified fix

The demo shop applies `SAVE10` twice. A 10% discount on a $148 cart should
leave **$133.20** to pay. RUVI catches the incorrect total of **$118.40**.

![RUVI checkout report showing the expected and actual totals after a double discount](site/media/report.png)

1. **Catch the bug.** RUVI runs the checkout in Chromium and shows which assertion failed.
2. **Reproduce it.** Inspect the Playwright trace and rerun the saved YAML test.
3. **Verify the fix.** Correct the shop and run the original test again. RUVI checks that the same assertion now passes.

## Try it locally

You'll need npm and Node.js `^20.19`, `^22.12` or `>=24`. The bundled shop
runs locally without an AI model or an API key.

Install RUVI from npm:

```bash
npm install -g ruviqa
npx playwright install chromium
ruvi demo
```

Or run it from a source checkout (needs Git):

```bash
git clone https://github.com/parikhparth23/Ruvi.git
cd Ruvi
npm ci
npx playwright install chromium
node dist/cli.js demo
```

The demo opens an HTML report. Its second checkout fails on purpose. To fix
it, open `.ruvi/demo/shop-demo.html`, change `var bugMode = true;` to
`var bugMode = false;` and save the file. Then run this in the same folder.

```bash
ruvi verify --last-failure
```

Look for **FIX VERIFIED**. The regression test is in
`.ruvi/demo/regression-checkout-total.yaml`. Use `demo --no-open` in CI or
`demo --json` for machine-readable output.

## Test your own app

- **[Record a browser session](docs/web.md#make-tests-for-you).** Walk through
  checkout once, then add an `expectText` step to the saved YAML to check the
  order total.
- **[Replay saved AI queries](docs/features.md#replay-cache-no-model-calls).**
  Add `cache: true` or run with `--cache`. A query replays only when the test
  and settings are the same, and `ruvi cache clear` removes saved steps.
- **[Explore edge cases with AI](docs/explore.md).** Give `ruvi explore` a goal
  like “Apply the same coupon twice and check that the discount only applies once.”
- **[Compare layouts](docs/features.md#responsive-viewports).** Run the same test
  at phone, tablet and desktop widths. Review the screenshots side by side
  in the dashboard.
- **[Verify a fix with your coding agent](docs/features.md#mcp-tools-for-coding-agents).**
  Connect the agent to RUVI over MCP to reproduce a bug, save a regression test
  and rerun it after the fix.
- **[Run checks in CI](docs/integrations.md#ci).** Use `--changed` to select tests
  affected by a Git diff and `--junit` to save results. You can also
  [export supported tests to Playwright](docs/features.md#playwright-export).

Run `ruvi serve` to open the [dashboard](docs/dashboard.md).
Use the local URL printed in the terminal to inspect runs, edit tests and
compare screenshots.

### Try AI exploration with Ollama

Start [Ollama](https://ollama.com/download). In the source checkout, install
the optional web adapter and download a vision model. The adapter has
[upstream dependency advisories](docs/install.md#optional-ai-engines), so use
an isolated test project with synthetic data.

```bash
npm install --no-save @midscene/web@1.21.2
ollama pull qwen3-vl:8b-instruct
```

From the repository root, serve the example shop with Python 3 in a separate
terminal. Leave it running while RUVI explores.

```bash
python3 -m http.server 8799 --bind 127.0.0.1 --directory examples/demo-app
```

Back in the original terminal, save the local model settings and try a checkout.

```bash
node dist/cli.js local --write
node dist/cli.js explore http://127.0.0.1:8799/index.html --brief "Search for headphones, add them to the cart, check out and verify the total is 59 dollars."
```

See the [local model guide](docs/local-models.md) for context size and model
selection, or [configure a compatible cloud vision API](docs/install.md).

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

## Choose your platform

For AI steps, [install the adapter for your platform](docs/install.md#optional-ai-engines)
and configure a vision model. The first web test and Maestro flows work without either.

| Platform | One-time setup | First test | Guide |
| --- | --- | --- | --- |
| Web | `npx playwright install chromium` | `node dist/cli.js run examples/tests/web-demo.yaml` | [docs/web.md](docs/web.md) |
| Android | Start an emulator and confirm it appears in `adb devices` | `node dist/cli.js run examples/tests/android-demo.yaml` | [docs/android.md](docs/android.md) |
| iOS | Boot a simulator and run WebDriverAgent on port 8100 | `node dist/cli.js run examples/tests/ios-demo.yaml` | [docs/ios.md](docs/ios.md) |
| Desktop | macOS only: allow Screen Recording and Accessibility, then reopen the terminal or app that runs RUVI | `node dist/cli.js run examples/tests/desktop-demo.yaml` | [docs/desktop.md](docs/desktop.md) |
| Electron | Set `target.executable` to a built Electron app | `node dist/cli.js run examples/tests/electron-demo.yaml` | [docs/desktop.md](docs/desktop.md#electron-apps) |
| Maestro engine | Install Java 17+ and the Maestro CLI, add `~/.maestro/bin` to PATH | `node dist/cli.js run examples/tests/android-maestro.yaml` | [docs/maestro.md](docs/maestro.md) |

Every guide is listed in [docs/README.md](docs/README.md).

## Commands

In a source checkout, use `node dist/cli.js` wherever the examples use `ruvi`.
The optional `doctor` check also looks for mobile tools, even if you only run web tests.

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
ruvi memory [add "note" | list | forget <id|text> | clear]   # what RUVI learned from past runs
ruvi cache [clear]                # remove saved query replay entries (.ruvi/cache)
ruvi data [--users N] [--products N] [--orders N] [--seed S] [--out file]   # write fake test data (.ruvi/data.json)
ruvi quarantine [list | add <test> | remove <test> | scan]
ruvi stats [--json]               # pass rates and flaky tests from history
ruvi maestro <test.yaml>          # print the Maestro flow for a test
ruvi init [--dir d]               # starter test + GitHub workflow
ruvi serve [--port 3000] [--dir d]  # open the local dashboard at /app
ruvi mcp                          # MCP server on stdio
```

`ruvi run` options: `--dry-run`, `--headed`, `--video`, `--trace`,
`--diagnose`, `--heal`, `--cache` / `--no-cache`, `--tags smoke`, `--browser chromium,firefox,webkit`,
`--viewport phone`, `--viewports desktop,tablet,phone`, `--profile staging`, `--locale de-DE`, `--locales de-DE,ar-SA,he-IL,en-XA`, `--timezone Europe/Berlin`,
`--update-baselines`, `--require-baselines`, `--visual-note` (shares mismatched screenshots with your model),
`--parallel N`, `--retries N`, `--changed`, `--changed --ai`, `--base ref`,
`--junit out.xml`, `--json`, `--shard N/M`, `--include-quarantined`,
`--slack url`, `--pr-comment`, `--pr N`.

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
locale: de-DE             # browser language (web only)
timezone: Europe/Berlin  # browser time zone (web only)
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
  - network: 4g                   # presets: 5g | 4g | fast-wifi | 3g | slow-wifi | slow-3g | 2g | offline | airplane
  - network: { preset: 4g, latencyMs: 150 }   # preset with a change
  - network: { latencyMs: 400, downloadKbps: 500, uploadKbps: 250 }   # custom limits
  - network: reset                # back online with no limits
  - a11y: {}                     # options: rules, ignore, wcag: A|AA, exclude
  - i18n: { date: "2026-12-31", currency: { amount: 1234.5, code: EUR } }   # needs locale: de-DE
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

### Fake test data

Run `ruvi data` to write fake users, products, and orders to `.ruvi/data.json`.
Every test can then use the values as template variables:

```yaml
steps:
  - fill: { selector: "#email", value: "{{user1.email}}" }
  - fill: { selector: "#password", value: "{{user1.password}}", secret: true }
  - fill: { selector: "#coupon", value: "{{order1.id}}" }
  - expectText: "{{product1.name}}"
```

```bash
ruvi data --users 3 --products 5 --orders 2 --seed 7 --currency EUR
```

- `ruvi data` needs no model and no internet. Values are deterministic for a
  seed, so a run is repeatable.
- Values in the test file's own `vars` win over data values.
- Tests read only `.ruvi/data.json`. Use `--out file` to export a separate copy
  or `--json` to print the full data.
- The values are fake (`@example.test` emails). Do not use them on a live
  system.

### Plain-English tests

With the [web adapter and a vision model](#try-ai-exploration-with-ollama),
write one step per line in a `.txt` file for web flows.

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
| [docs/troubleshooting.md](docs/troubleshooting.md) | Common errors, fixes and platform requirements |

Project: [Contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md).

## License

RUVI is released under the [MIT License](LICENSE).
