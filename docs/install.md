# Install and set up RUVI

## Requirements

- Node.js `^20.19` or `^22.12` or `>=24`
- npm (or bun)
- git (for `ruvi affected` and `ruvi run --changed`)
- A browser engine for web tests: Playwright Chromium (installed below)

Each platform has extra needs:

| Platform | Extra needs | Guide |
| --- | --- | --- |
| Web | Playwright Chromium | [web.md](web.md) |
| Android | Android SDK (`adb`), emulator (real phones were not tested) | [android.md](android.md) |
| iOS | macOS, Xcode, booted simulator, WebDriverAgent (real phones were not tested) | [ios.md](ios.md) |
| Desktop | `@midscene/computer`; tested on macOS only; two privacy permissions | [desktop.md](desktop.md) |
| Electron | Path to a built Electron app | [desktop.md](desktop.md#electron-apps) |
| Maestro engine | Java + Maestro CLI + emulator or device | [maestro.md](maestro.md) |

## 1. Install

Install RUVI from npm and run the bundled checkout:

```bash
npm install -g ruviqa
npx playwright install chromium
ruvi demo
```

### Run from a source checkout

Clone the project and run the bundled checkout. The `prepare` script builds
the CLI during `npm ci`.

```bash
git clone https://github.com/parikhparth23/Ruvi.git
cd Ruvi
npm ci
npx playwright install chromium
node dist/cli.js demo
```

In a source checkout, use `node dist/cli.js` in place of `ruvi` in the examples.
Run `npm run build` after editing the TypeScript source. The optional
`node dist/cli.js doctor` command checks all platforms and may report missing
mobile tools on a web-only setup.

On Linux CI or in a container, Playwright needs system libraries and fonts:

```bash
sudo npx playwright install --with-deps chromium
```

If `npm install` fails on macOS with `EPERM`, macOS privacy rules are blocking
reads in that folder. Move the project to a normal folder, or use
`bun install` and delete the generated `bun.lock`.

### Optional AI engines

The checkout demo, selector-based web and Electron tests, and Maestro flows
work without Midscene. For AI steps, install the adapter for your platform
and [choose a vision model](#2-choose-a-model).

**Some upstream dependencies of these adapters still have npm advisories.**
Use them only in an isolated test workspace with synthetic data.

After `npm ci`, run the matching command from the repository root.

| Platform | Install from source |
| --- | --- |
| Web or Electron | `npm install --no-save @midscene/web@1.21.2` |
| Android | `npm install --no-save @midscene/android@1.21.2` |
| iOS | `npm install --no-save @midscene/ios@1.21.2` |
| Native desktop | `npm install --no-save @midscene/computer@1.21.2` |

If you need several adapters, install them together in one command, for example
`npm install --no-save @midscene/web@1.21.2 @midscene/android@1.21.2`.
Repeat that command after each `npm ci`, which removes unsaved packages.
In a separate project that already depends on RUVI, save the adapter alongside
it with `npm install --save-dev @midscene/web@1.21.2` or the equivalent for
your platform.

### Check your setup

Run `node dist/cli.js doctor` to see which engines are installed. This example
shows a Mac with all four adapters installed.

```
[ ok ] Node.js (^20.19, ^22.12, or >=24)
[ ok ] Playwright Chromium (web and Electron tests)
[ ok ] AI engine @midscene/web
[ ok ] AI engine @midscene/android
[ ok ] AI engine @midscene/ios
[ ok ] AI engine @midscene/computer
[ ok ] adb (Android devices and emulators)
[ ok ] xcrun (iOS simulators via WebDriverAgent)
[ ok ] AI model (AI steps, explore, generate, heal)
[ ok ] Local Ollama server (optional)
[ -- ] Tests folder: .../tests
[ -- ] Email provider: local inbox ... · SMS provider: local inbox ...
```

`[ -- ]` means "not set up yet, or optional". `[FAIL]` means RUVI needs it.

## 2. Choose a model

AI steps (`act`, `tap`, `input`, `assert`, `query`), `explore`, `generate`, and
`heal` need a vision model. Everything else (selectors, reports, dashboard,
Maestro) works without one.

### Free local model with Ollama

```bash
# 1. Install Ollama from https://ollama.com/download
# 2. Pull a vision model (about 5 GB for 8b)
ollama pull qwen3-vl:8b-instruct

# 3. Save the settings to .env
node dist/cli.js local --write --model qwen3-vl:8b-instruct

# 4. Check
node dist/cli.js doctor
```

`local --write` writes four values to `.env`:

```env
MIDSCENE_MODEL_BASE_URL=http://127.0.0.1:11434/v1
MIDSCENE_MODEL_API_KEY=ollama
MIDSCENE_MODEL_NAME=qwen3-vl:8b-instruct
MIDSCENE_MODEL_FAMILY=qwen3-vl
```

Options: `--model <name>` picks a model, `--pull` runs `ollama pull` for you,
`--write` saves `.env`. With no flags, `local` shows what Ollama has and which
model RUVI would use.

Use the `-instruct` tag. The plain `qwen3-vl` tags are thinking models: they
write reasoning before every answer and are slower. More about models,
context size, and hardware in [local-models.md](local-models.md).

### Cloud or other OpenAI-compatible model

Set these in `.env` (see `.env.example`):

```env
MIDSCENE_MODEL_BASE_URL=https://your-provider.example/v1
MIDSCENE_MODEL_API_KEY=your-key
MIDSCENE_MODEL_NAME=your-vision-model
MIDSCENE_MODEL_FAMILY=your-family
```

RUVI passes these to Midscene for AI steps and uses the same endpoint for
`explore`, `generate`, and `heal`. With a remote endpoint, screenshots, page
text, prompts, run memory, and (for `affected --ai`) git diffs are sent to
that endpoint. With a local Ollama endpoint on `127.0.0.1`, they stay on your
machine. Optional integrations send data only when you enable them: bug export
sends bug details and screenshots to `api.github.com` or `api.linear.app`; PR
comments send run details to `api.github.com`; hosted one-time-code providers
read messages through `api.mailslurp.com` or `api.twilio.com`; and Slack
alerts go to your webhook URL. The `ollama.com` and `maestro.mobile.dev`
links in help text are install references only.

## 3. Run your first test

```bash
node dist/cli.js run examples/tests/web-demo.yaml
```

Open `runs/<id>/report.html` in a browser, or start the dashboard:

```bash
node dist/cli.js serve
# prints the dashboard URL with an access token
```

The server listens on `127.0.0.1` only. Open the URL with the access token that
`ruvi serve` prints; the `/app`, `/app/editor`, and `/app/gallery` pages and
the API need it.

For the AI example, set up the [web adapter](#optional-ai-engines) and a model.
To serve the demo shop over HTTP, start a local server in another terminal.

```bash
python3 -m http.server 8799 --bind 127.0.0.1 --directory examples/demo-app
```

Then run `examples/tests/web-ai.yaml` too. See [web.md](web.md).

## Commands

```bash
ruvi doctor                         Check the setup for each platform
ruvi local [--model M] [--pull] [--write]   Set up a local Ollama model
ruvi list [dir]                     List YAML tests
ruvi run [file|dir ...] [options]   Run tests and write reports
ruvi generate <url> --brief "..."   Write a YAML test from a page
ruvi explore <target> --brief "..." AI bug bash: plan cases, run them, report bugs
ruvi record <url> [options]         Record clicks and typing into a YAML test
ruvi affected [--base ref] [--ai]   Pick tests touched by the git diff
ruvi export [explore-id | latest]   Export bugs as Markdown/JSON, or create GitHub/Linear issues
ruvi inbox [--smtp-port 1025] [--http-port 8025]   Local test inbox for email and SMS steps
ruvi knowledge [add "note" | list | clear]   Notes the AI agents read
ruvi memory [add "note" | list | clear]      What RUVI learned from past runs
ruvi quarantine [list | add <test> | remove <test> | scan]   Skip flaky tests
ruvi stats [--json]                 Pass rates and flaky tests from run history
ruvi maestro <test.yaml>            Print the Maestro flow for a test
ruvi init [--dir d]                 Starter test + GitHub workflow
ruvi serve [--port 3000] [--dir d]  Landing site at / and dashboard at /app
ruvi mcp                            MCP server on stdio (for AI coding agents)
```

Replace `ruvi` with `node dist/cli.js` when you have not linked the command.

### `ruvi run` options

| Option | What it does |
| --- | --- |
| `--dry-run` | Check the flow and write a report without an app or a model |
| `--headed` | Show the browser window (web and Electron) |
| `--video` | Record `artifacts/video.webm` (web and Electron) |
| `--heal` | Ask the model to repair failed `click`/`fill`/`select`/`upload` selectors (web and Electron) |
| `--update-baselines` | Replace visual baselines with current screenshots |
| `--require-baselines` | Fail a `visual` step when no baseline exists (do not save a new one) |
| `--cache` / `--no-cache` | Replay saved queries when the test and settings match (`--no-cache` turns it off, even with `cache: true`) |
| `--parallel N` | Run up to N test files at the same time |
| `--retries N` | Retry a failed test up to N times |
| `--changed [--ai]` | Run only tests affected by the git diff |
| `--base ref` | Git ref for `--changed` / `ruvi affected` (default `HEAD`) |
| `--junit file` | Write JUnit XML for CI (`-` prints it) |
| `--shard N/M` | Run one shard. Supports `--changed` and requires AI selection to be off. |
| `--include-quarantined` | Also run quarantined tests (their failures do not fail the run) |
| `--slack url` | Post a Slack message when tests fail (or `RUVI_SLACK_WEBHOOK`) |
| `--pr-comment [--pr N]` | Post a result comment on a pull request |
| `--json` | Print the run result as JSON |

## Test file format (short version)

```yaml
name: Login and checkout
platform: web            # web | android | ios | desktop | electron
timeoutMs: 15000         # optional: per-step AI timeout (web and Electron)
target:
  url: https://shop.example.com/login
steps:
  - fill: { selector: "#email", value: "buyer@example.com" }
  - click: "button[type=submit]"
  - expectVisible: "text=Welcome back"
  - act: "Add the cheapest headphones to the cart"
  - assert: "The cart shows one item"
```

Each platform guide lists the allowed target fields and steps. Common rules:

- Relative `url` values resolve from the test file's folder.
- `{{name}}` uses a value saved by an earlier `query`, `email`, or `sms` step.
- `{{env.NAME}}` reads a value from the environment or `.env`.
- `secret: true` on a `fill`/`select`/`input` value (or module `vars`) hides
  the value in reports, history, memory, and logs.
- `use: <module>` includes steps from `modules/<name>.yaml`.
- Unknown steps or fields fail at load time with the line and reason.

## Next steps

- Pick your platform: [web.md](web.md), [android.md](android.md),
  [ios.md](ios.md), [desktop.md](desktop.md), [maestro.md](maestro.md).
- Try the AI bug bash: [explore.md](explore.md).
- Add CI, Slack, or GitHub: [integrations.md](integrations.md).
