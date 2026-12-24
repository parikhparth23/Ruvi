# RUVI documentation

RUVI is a local AI QA agent for web, mobile, and desktop apps. Tests are small
YAML files. AI steps run on a model you choose: a free local Ollama model or
any OpenAI-compatible API.

New here? Read [install.md](install.md), then open the guide for your platform.
To see RUVI work in under a minute with no model: `npx ruviqa demo` (or
`node dist/cli.js demo --no-open` in a clone). More workflows in
[features.md](features.md).

| Guide | What it covers |
| --- | --- |
| [install.md](install.md) | Install, local model setup, `doctor`, commands, run options |
| [features.md](features.md) | Demo, AI diagnosis, traces, regression workflow, API tests, cases, a11y, performance, profiles, watch, clustering, Playwright export, baseline approval |
| [local-models.md](local-models.md) | Ollama models, hardware notes, model choice, tested results |
| [web.md](web.md) | Web tests: steps, AI steps, visual diff, recording, generate, heal, cache |
| [android.md](android.md) | Android emulator tests: adb setup, examples, AI steps |
| [ios.md](ios.md) | iPhone simulator tests: Xcode, WebDriverAgent, examples, AI steps |
| [desktop.md](desktop.md) | Native desktop apps (tested on macOS only) and Electron apps |
| [maestro.md](maestro.md) | Run Android and iOS tests with the Maestro CLI engine |
| [explore.md](explore.md) | AI bug bash: plan, run, triage, bug reports, export, PRs |
| [integrations.md](integrations.md) | Email and SMS inbox, real providers, Slack, GitHub, Linear, MCP |
| [dashboard.md](dashboard.md) | Dashboard, browser editor, screenshot gallery, VS Code extension |
| [troubleshooting.md](troubleshooting.md) | Common errors and fixes, honest limits |

## The 30-second version

```bash
# 1. Install and check
npm install
npx playwright install chromium
npm run build
node dist/cli.js doctor

# 2. Local AI (free, no API key)
ollama pull qwen3-vl:8b-instruct
node dist/cli.js local --write

# 2.5 Try the bundled demo (no model)
node dist/cli.js demo --no-open

# 3. Run a test
node dist/cli.js run examples/tests/web-demo.yaml

# 4. Open the dashboard
node dist/cli.js serve        # prints the URL with an access token
```

The server listens on `127.0.0.1` only. Open the URL that `ruvi serve` prints;
it includes the access token.

## Data flow

With a local Ollama model on `127.0.0.1`, screenshots, page text, prompts,
and run memory stay on your machine. If `MIDSCENE_MODEL_BASE_URL` points at a
remote or cloud model, those inputs (and git diffs for `affected --ai`) are
sent to that endpoint. Optional integrations send data only when you enable
them: bug export sends bug details and screenshots to `api.github.com` or
`api.linear.app`; PR comments send run details to `api.github.com`; hosted
one-time-code providers read messages through `api.mailslurp.com` or
`api.twilio.com`; and Slack alerts go to your webhook URL. The `ollama.com`
and `maestro.mobile.dev` links in help text are install references only.

## Platforms at a glance

| Platform | What you need | Example test |
| --- | --- | --- |
| `web` | Node.js + Playwright Chromium | `examples/tests/web-demo.yaml`, `web-ai.yaml` |
| `android` | adb + a running emulator (real phones were not tested) | `examples/tests/android-demo.yaml` |
| `ios` | macOS + Xcode + booted simulator + WebDriverAgent on port 8100 (real phones were not tested) | `examples/tests/ios-demo.yaml` |
| `desktop` | `@midscene/computer`; tested on macOS only; Screen Recording + Accessibility permission | `examples/tests/desktop-demo.yaml` |
| `electron` | Path to a built Electron app | `examples/tests/electron-demo.yaml` |

Each platform guide has the full setup steps, the test file format, and
troubleshooting.

## Where files go

| Path | What it is |
| --- | --- |
| `tests/` | Your YAML tests (`ruvi run` with no arguments runs this folder) |
| `runs/<id>/` | One test run: `result.json`, `report.html`, `report.md`, `artifacts/` |
| `explores/<id>/` | One explore session: bug report, screenshots, `exports/` |
| `.ruvi/` | Local data: memory, history, knowledge, config, last failure, regressions, pending visuals |
| `visual-baselines/` | Visual diff baselines (commit this folder to share them) |
| `site/index.html` | Landing website served at `/` by `ruvi serve` |
| `docs/` | These guides |
