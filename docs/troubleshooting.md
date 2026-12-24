# Troubleshooting and honest limits

## Setup

| Problem | Fix |
| --- | --- |
| `npm install` fails on macOS with `EPERM` | macOS privacy rules block that folder. Move the project, or run `bun install` (then delete `bun.lock`) |
| Missing AI engine | [Install the platform adapter](install.md#optional-ai-engines). For web, run `npm install --no-save @midscene/web@1.21.2` in the source checkout after each `npm ci`. |
| Browser missing (`Executable doesn't exist`) | `npx playwright install chromium` |
| `doctor` shows `[ -- ] Tests folder` | Create a `tests/` folder and add a test (`ruvi init` writes a starter test) |
| `doctor` shows `[ -- ]` for email/SMS | Optional. Start `ruvi inbox` or set a provider in `.env` |

## Local model (Ollama)

| Problem | Fix |
| --- | --- |
| `doctor` shows no AI model | Start Ollama and pull a vision model: `ollama pull qwen3-vl:8b-instruct`, then `node dist/cli.js local --write` |
| Error mentions context size / `400` | Ollama's default context is 4096 tokens and AI steps send about 10k. Start Ollama with `OLLAMA_CONTEXT_LENGTH=16384` (for the macOS app, set it in your environment and restart Ollama) |
| Steps are very slow | Use `qwen3-vl:4b-instruct` or `qwen3-vl:2b-instruct`; close other heavy apps; Ollama uses the GPU on Apple silicon automatically |
| Plain `qwen3-vl` model writes long reasoning | That tag is a thinking model. Use `qwen3-vl:8b-instruct` (or `:4b-instruct`) |
| Model gives a silly plan or picks 0 tests | Small models make mistakes. Try `qwen3-vl:8b-instruct`; check `ruvi knowledge` notes; rerun. With 8b on a Mac, `affected --ai` returned 0 tests for a diff that only added an unused function (correct) and picked the checkout test for a diff touching the checkout status (2 s) |
| 8b model is slow on Android | Measured 162 s for one `act` step vs 28 s with 4b. Use 4b (`qwen3-vl:4b-instruct`) for device tests |

## Web

| Problem | Fix |
| --- | --- |
| `net::ERR_CONNECTION_REFUSED` | Start the app or the demo server: `python3 -m http.server 8799 --bind 127.0.0.1 --directory examples/demo-app` |
| `download` step does nothing | Downloads need an `http(s)` page; a `file://` page did not fire a download in our check |
| Visual step always fails | Take baselines on the same OS and browser. Font rendering differs between machines |
| Heal did not fix a selector | `--heal` works for `click`, `fill`, `select`, and `upload` only. It never changes `expect*` steps. The new selector must match a visible element |

## Android

| Problem | Fix |
| --- | --- |
| `adb` not found | Install Android SDK Platform Tools or set `ANDROID_HOME` / `MIDSCENE_ADB_PATH` |
| No devices | Start an emulator or connect a phone; `adb devices` must show `device` |
| `unauthorized` | Accept the USB debugging dialog on the phone |
| Wrong device | Set `deviceId` in `target` (see `adb devices`) |
| First step fails while the app is opening | RUVI waits 2.5 s after `launch`. Add an `assert` that matches the loaded screen |
| AI step is slow or times out | Check that the model is running; use `qwen3-vl:4b-instruct` or a smaller model for device screenshots |

## iOS

| Problem | Fix |
| --- | --- |
| `connect ECONNREFUSED 127.0.0.1:8100` | WebDriverAgent is not running. Build and run it from `appium-ios/packages/webdriveragent` with `xcodebuild test` on a booted simulator ([ios.md](ios.md#2-build-and-start-webdriveragent)) |
| WDA says "Failed to install or launch the test runner ... server died" | You used the old `appium/WebDriverAgent` (16.15.3). Use the current package in the `appium-ios` monorepo (17.6.0 worked on iOS 27.3) |
| Simulator shut down | `xcrun simctl boot <UDID>` or open Simulator.app |
| AI `act` fails with `XML parse error` | The model's plan could not be read. Retry with a bigger model, or launch the app with `bundleId` and tap inside the app instead of tapping a home-screen icon |

## Desktop

| Problem | Fix |
| --- | --- |
| `Failed to take screenshot on macOS: the host process is missing Screen Recording permission` | System Settings → Privacy & Security → Screen Recording → enable for the app that runs RUVI (Terminal, iTerm, VS Code) → quit and reopen that app |
| Accessibility warning from nut.js | System Settings → Privacy & Security → Accessibility → enable for the same app → quit and reopen it |
| `EACCES` starting a macOS app | Use the `.app` path (e.g. `/Applications/Notes.app`); RUVI starts it with `open -na` |
| Steps click the wrong place | Close extra windows, use short prompts, use a bigger model |

## Maestro

| Problem | Fix |
| --- | --- |
| `The "maestro" command was not found` | Install Java 17+ and Maestro (`curl -Ls https://get.maestro.mobile.dev \| bash`), then add `~/.maestro/bin` to PATH |
| Java not found | Homebrew's `openjdk` is keg-only: add `/opt/homebrew/opt/openjdk/bin` to PATH or set `JAVA_HOME` |
| Unsupported step | Maestro tests support only `launch`, `goto`, `tap`, `input`, `assert`, `wait` ([maestro.md](maestro.md)) |
| Flow fails on a text step | Use the exact visible text; print the flow with `ruvi maestro <test.yaml>` |
| `Maestro Android driver did not start up in time` / `Device server died` | Another instrumentation test is running on that emulator, or it is busy. Use an idle emulator or set `deviceId` in `target` |

## External services

Real Slack, GitHub, Linear, MailSlurp, Twilio, and IMAP accounts were **not**
tested in this build. Their calls were checked against local mock servers, and
export files plus dry-run paths were checked. Use `--dry-run` first
(`ruvi export ... --github --dry-run`).

## Honest limits

- **Local models are slower and less accurate than cloud models.** With a CPU
  only, one screenshot question can take 30-60 s. On a Mac,
  `qwen3-vl:4b-instruct` took 10-30 s per web `act` step and 28 s per Android
  step; `qwen3-vl:8b-instruct` took 13-40 s per web step and 162 s per Android
  step. The 8b model made better plans: `explore` had 0 false bugs and
  `affected --ai` picked the right test. The 4b model once planned a bad explore
  case.
- **Android and iOS use AI steps only** in the default engine (Midscene).
  Maestro adds deterministic text-based flows.
- **Desktop tests are AI-only** and move the real mouse and keyboard. On macOS
  they need Screen Recording and Accessibility permissions.
- **iOS needs WebDriverAgent running** on the Mac. Only the simulator flow was
  tested; a real iPhone needs a signed WDA build.
- **Not a hosted product.** There are no cloud browsers, device farm, team
  login, SSO, or billing. Those were skipped on purpose.
- **Tested on macOS only.** Windows and Linux were not tested. Android and
  iOS were tested on emulators and simulators only; real phones were not
  tested.
- **Data flow:** with a local Ollama model, screenshots, page text, prompts,
  and run memory stay on your machine. With a remote or cloud model
  (`MIDSCENE_MODEL_BASE_URL`), those inputs and git diffs for `affected --ai`
  are sent to that endpoint.
- **Desktop runs were not verified end-to-end.** On the test Mac, desktop
  tests stopped at step 1 because the terminal app lacked Screen Recording
  permission. Only macOS was tried.
- **Maestro** passed an Android flow run (4/4, 36 s) on an Android 17
  emulator with Maestro 2.14.0. iOS Maestro flows were not tested.
- **Some features were tested only with mocks or not on real apps:** Slack,
  GitHub, Linear, MailSlurp, Twilio, IMAP, the GitHub Actions workflow, real
  Electron apps, real iPhones, Maestro on iOS, and native desktop runs with
  permissions granted.
