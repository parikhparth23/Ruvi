# Web tests

Web tests use Playwright for deterministic steps and Midscene (with your
model) for plain-English steps.

## Setup

```bash
npm install
npx playwright install chromium
npm run build
node dist/cli.js doctor        # Playwright Chromium: [ ok ]
```

For plain-English tests and AI steps, run
`npm install --no-save @midscene/web@1.21.2` in the source checkout and
[choose a model](install.md#2-choose-a-model). Selector tests work without
the [optional web adapter](install.md#optional-ai-engines).

## 1. Run the demo tests

The examples use `examples/demo-app/index.html` (a small shop page). Start a
local web server in another terminal:

```bash
python3 -m http.server 8799 --bind 127.0.0.1 --directory examples/demo-app
```

Then run:

```bash
node dist/cli.js run examples/tests/web-demo.yaml     # selectors only, about 2 s
node dist/cli.js run examples/tests/web-ai.yaml       # real AI steps
```

`web-demo.yaml` checks search, cart, and the checkout message with
selectors. `web-ai.yaml` does the same flow with English steps (`act`,
`assert`, `query`).

The tests use relative URLs (`../demo-app/index.html`), so they also work
without a server. `download` steps need an `http://` or `https://` page.

## 2. Write a test

Save this as `tests/login.yaml`:

```yaml
name: Search and add to cart
platform: web
target:
  url: http://127.0.0.1:8799/index.html
steps:
  # Deterministic steps (fast, stable)
  - fill: { selector: "#search", value: "monitor" }
  - expectVisible: "text=Monitor"
  - click: "[data-add='monitor']"
  - expectText: "Cart: 1"

  # AI steps (the model looks at the screen)
  - act: "Click the Checkout button"
  - assert: "The page shows a thank-you message with the order total"
  - query: { prompt: "Read the order total", name: total }
```

Run it with your model configured. To try the example without a model,
remove the three AI steps at the end.

```bash
node dist/cli.js run tests/login.yaml
```

Add `--headed` to watch the browser, `--video` to record WebM video, or
`--dry-run` to check the YAML without opening a browser.

Target fields for web:

| Field | Meaning |
| --- | --- |
| `url` | Page to open (relative paths resolve from the test file folder) |
| `viewport` | Optional browser size, for example `{ width: 1280, height: 800 }` |

## Plain-English tests (.txt)

For web flows, you can skip YAML and write one step per line in a `.txt`
file:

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

Save it as `tests/saucedemo-checkout.txt` and run it:

```bash
node dist/cli.js run tests/saucedemo-checkout.txt
```

`standard_user` and `secret_sauce` are public credentials from the Swag Labs
demo shop, which is made for test automation.

- Start with `Open <url>` before any actions or checks. Use an `http(s)` URL or a
  relative path such as `../demo-app/index.html`.
- Lines that start with `Check`, `Verify`, `Assert`, `Expect`, `Ensure`, or
  `Confirm`, or a sentence like "The total should be $5", become `assert`
  steps. Every other line becomes an `act` step.
- YAML lines are rejected with an error, so a YAML test saved as `.txt` cannot
  run its checks as actions.
- Blank lines and lines that start with `#` are ignored. A list bullet (`- `)
  at the start of a line is ignored.
- When RUVI scans a folder, a `.txt` file with no `Open` page line (for example
  an upload fixture) is not treated as a test.
- Plain-English tests are web only. Every step calls the model, so a local
  8B model takes about 10-30 seconds per action. Use YAML selectors when you
  need fast, repeatable checks.

See [examples/tests/saucedemo-checkout.txt](../examples/tests/saucedemo-checkout.txt).

## Steps for web and Electron

| Step | Example | What it does |
| --- | --- | --- |
| `goto` | `- goto: "https://shop.example.com/orders"` | Open a URL |
| `click` | `- click: "button[type=submit]"` | Click a selector |
| `fill` | `- fill: { selector: "#email", value: "a@b.com" }` | Type into a field |
| `select` | `- select: { selector: "#country", value: "DE" }` | Choose an option |
| `upload` | `- upload: { selector: "#photo", files: ["receipt.png"] }` | Upload files (paths from the test folder) |
| `download` | `- download: "#report-link"` | Save the file to `artifacts/downloads/` (http pages only) |
| `drag` | `- drag: { from: "#item", to: "#drop-zone" }` | HTML5 drag and drop |
| `press` | `- press: "Enter"` | Press a key |
| `expectText` | `- expectText: "Welcome back"` | Wait for a visible match, ignoring case and normalizing whitespace |
| `expectNotText` | `- expectNotText: "Invalid password"` | Wait until no visible match remains, using the same text rules |
| `expectVisible` | `- expectVisible: "text=Welcome back"` | Wait for a visible element |
| `expectHidden` | `- expectHidden: ".spinner"` | Wait until an element is hidden |
| `wait` | `- wait: 500` | Sleep 500 ms |
| `visual` | `- visual: dashboard` | Compare pixels to a baseline (see below) |
| `use` | `- use: sign-in` | Include steps from `modules/sign-in.yaml` |
| `email` / `sms` | `- email: { name: otp, regex: "([0-9]{6})" }` | Read a code from the inbox ([integrations.md](integrations.md)) |

## AI steps for web

| Step | Example |
| --- | --- |
| `act` | `- act: "Add the cheapest headphones to the cart"` |
| `tap` | `- tap: "the checkout button"` |
| `input` | `- input: { prompt: "the coupon field", value: "SAVE10" }` |
| `assert` | `- assert: "The order summary shows one item and a discount"` |
| `query` | `- query: { prompt: "Read the order total", name: total }` |

AI steps send a screenshot and the page structure to the model. A local model
on a Mac takes about 10-30 seconds per `act` step; selectors take milliseconds.
Use selectors for the critical path and AI steps where the UI changes or you
do not want to write selectors.

`timeoutMs` in the test (default 15000 on web) sets the AI step timeout.

### Replay cache (no model calls)

Add `cache: true` to a test, or run `ruvi run --cache`, to save the result of
each AI `query`. Actions and assertions always run live. Tests with secrets
skip the cache entirely. Matching queries replay without a model call. A replayed
step shows a `cached` tag in the report.

- The cache key is the test fingerprint (steps, target, vars, browser,
  viewport, profile) plus the step. Each combination keeps its own answers.
  A new combination runs the query live.
- Deterministic steps (`click`, `fill`, `expectText`, ...) always run for real.
- Dry runs, `ruvi verify`, `ruvi reproduce`, and `ruvi regression create`
  never read or fill the cache.
- After you change the app under test, run `ruvi cache clear` (or pass
  `--no-cache`) so old steps cannot hide a new bug.
- Cache files live in `.ruvi/cache/`. Do not commit them.

AI steps send a screenshot and page text to the model endpoint. With a local
Ollama model on `127.0.0.1`, that data stays on your machine. With a remote
`MIDSCENE_MODEL_BASE_URL`, it is sent to that endpoint.

## Language and time zone

Set the browser language and time zone for a web test with `locale` and
`timezone`. Both take standard values: a language tag such as `de-DE`, and an
IANA time zone name such as `Europe/Berlin`.

```yaml
platform: web
locale: de-DE
timezone: Europe/Berlin
target:
  url: https://shop.example.com/login
steps:
  - goto: https://shop.example.com/account
  - expectText: "Bestellungen"
```

Override them for one run with `ruvi run tests/checkout.yaml --locale fr-FR
--timezone America/New_York`. RUVI opens the browser with that locale and time
zone, so the page renders dates, numbers, and text for that region. The values
are part of the run fingerprint: a change to `locale` or `timezone` makes
`verify` ask for a new run. Verification keeps explicit CLI overrides.
Playwright exports include both settings from the test file.


Add an `i18n` step to check page language, text direction, untranslated text,
pseudo-localized text, and locale formats (see
[features.md](features.md#internationalization-checks-i18n)):

```yaml
locale: de-DE
steps:
  - i18n: { date: "2026-12-31", currency: { amount: 1234.5, code: EUR } }
```


## Visual diff

```yaml
steps:
  - visual: home                                  # saves/compares a baseline
  - visual: { name: cart, threshold: 0.5 }        # allow up to 0.5% different pixels
  - visual: { name: cart, mask: ["#live-price", ".clock"] }
  - visual: { name: cart, clip: { x: 0, y: 0, width: 800, height: 400 } }
```

The first run saves the baseline to `visual-baselines/<test key>/<name>.png` in
the project folder. This folder is not gitignored, so commit it to share
baselines with other machines and CI. With `--require-baselines`, a missing
baseline fails the step instead of saving a new one; use this in CI.

Use `ruvi run --visual-note` to send the baseline and current screenshot
to the configured AI model when a visual check fails. A remote model receives
both images. Mask sensitive regions before creating the baseline and running
the check. The report shows a short description of what changed. A model error
leaves the mismatch in place. Visual notes are off by default.

Later runs compare pixels with `pixelmatch`. A mismatch fails the step and
writes `artifacts/step-NN-diff.png` (red = changed pixels). The default
threshold is 0.1%. `--update-baselines` accepts the current screen as the new
baseline. Compare only regions that render the same on the same OS and
browser; font rendering differs between machines.

## Make tests for you

- **Generate from a page:**

  ```bash
  node dist/cli.js generate http://127.0.0.1:8799/index.html \
    --brief "Search for monitor, add the monitor to the cart, click Checkout, and check the total is 199 dollars." \
    --out tests/monitor.yaml
  ```

  It reads the page, asks the model for steps, validates the YAML, and writes
  the file. Options: `--brief`, `--out`, `--name`, `--headed`, `--json`.

- **Record a flow in a real browser:**

  ```bash
  node dist/cli.js record http://127.0.0.1:8799/index.html --out tests/recorded.yaml
  ```

  It records clicks, typed values, Enter presses, `select`, file uploads, and
  HTML5 drags. Options: `--headless`, `--duration N`, `--cdp url`.

- **Explore (AI bug bash):**

  ```bash
  node dist/cli.js explore http://127.0.0.1:8799/index.html \
    --brief "Search for headphones, add one to the cart, and check out" --save-tests
  ```

  See [explore.md](explore.md).

- **Heal broken selectors:**

  ```bash
  node dist/cli.js run tests/login.yaml --heal
  ```

  When `click`, `fill`, `select`, or `upload` fails, the model picks a
  replacement selector, RUVI checks that it matches a visible element, and
  retries the step once. `expectVisible` and `expectHidden` are never healed,
  so a removed element cannot pass by moving to another selector. The report
  marks the step as `healed` with the old and new selector.

- **Secrets:** add `secret: true` to a `fill`, `select`, or `input` value (or
  write `{{env.NAME}}` to read from the environment). Secret values are hidden
  in reports, history, memory, and logs.

## Results and reports

Each run writes `runs/<id>/`:

- `result.json` — full result, step timings, errors, healed selectors
- `report.html` — the report to read, with screenshots
- `report.md` — Markdown version
- `artifacts/` — screenshots, video, downloads, visual diffs

Open the dashboard (`node dist/cli.js serve`; open the URL with the access
token that it prints) to see runs, explores, and screenshots in one place. See
[dashboard.md](dashboard.md).

## Things to know

- The first AI step on a page is slower; later steps on the same test reuse
  the page session.
- A failed step stops the test. The rest of the steps are marked `skipped`.
- `--dry-run` never calls the model and never opens a browser.

## Tested on a Mac (December 2026)

- `examples/tests/web-demo.yaml`: PASS 7/7 in 2.1 s.
- `examples/tests/web-ai.yaml` with Ollama `qwen3-vl:4b-instruct`: PASS 5/5 in
  45 s (act 27.6 s, assert 2.8 s, act 9.6 s, assert 3.0 s, query).
- `generate` wrote a 3-step test in 6 s; the generated test passed 3/3 in 24 s.
- `run --heal` repaired `#old-checkout-button` to `#checkout` in 18 s.

See [troubleshooting.md](troubleshooting.md) if a step fails.
