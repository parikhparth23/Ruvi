# iOS tests

iOS tests run on an iPhone simulator from a Mac. RUVI drives the simulator
through **WebDriverAgent** (WDA), the Appium HTTP agent that runs inside the
simulator and listens on port 8100. AI steps use Midscene; the Maestro CLI is
an option for text-based flows. Only the simulator flow was tested; a real
iPhone was not tested.

## What you need

- A Mac with Xcode and an iOS Simulator runtime
- A booted simulator (real iPhone not tested — see the note below)
- WebDriverAgent running and reachable at `http://127.0.0.1:8100`
- Node.js `^20.19` or `^22.12` or `>=24`, RUVI installed and built
- A vision model for AI steps ([install.md](install.md#2-choose-a-model))
- For AI steps, run `npm install --no-save @midscene/ios@1.21.2` in the
  source checkout. Maestro skips this [optional engine](install.md#optional-ai-engines).

`node dist/cli.js doctor` shows:

```
[ ok ] xcrun (iOS simulators via WebDriverAgent)
[ ok ] AI engine @midscene/ios
```

## Accessibility checks on iOS

An `a11y` step reads the accessibility tree from WebDriverAgent
(`GET /source?format=json`) and checks for controls or images without a
label, touch targets under 44x44 pt, duplicate control labels, overlapping
clickable areas, and a control that repeats its text as its label.

```yaml
platform: ios
target:
  bundleId: com.example.shop
  wdaHost: 127.0.0.1
  wdaPort: 8100
steps:
  - a11y: {}
  - a11y: { rules: [control-label, touch-target] }
```

The check needs an open screen and WebDriverAgent (port 8100 by default).
It does not check text contrast. WebDriverAgent often returns the same
label and value for static text. The `redundant-description` check ignores
those text nodes.

## 1. Boot a simulator

List the available simulators and pick one:

```bash
xcrun simctl list devices available | grep -i iphone
```

```
iPhone 17 (CD1B1613-8527-4435-A507-DB15A0875402) (Shutdown)
```

Write down the UDID in parentheses and boot it:

```bash
xcrun simctl boot CD1B1613-8527-4435-A507-DB15A0875402
open -a Simulator        # optional: show the simulator window
```

Wait until `xcrun simctl list devices booted` shows it.

## 2. Build and start WebDriverAgent

WDA is not part of Xcode. Use the current WebDriverAgent package from the
`appium-ios` monorepo. (The old `appium/WebDriverAgent` repo is a pre-built
download archive; version 16.15.3 failed to launch its test runner on the
iOS 27.3 simulator in our check. Version 17.6.0 from `appium-ios` worked.)

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/appium/appium-ios /tmp/appium-ios
git -C /tmp/appium-ios sparse-checkout set packages/webdriveragent
cd /tmp/appium-ios/packages/webdriveragent

xcodebuild -project WebDriverAgent.xcodeproj -scheme WebDriverAgentRunner \
  -destination 'platform=iOS Simulator,id=CD1B1613-8527-4435-A507-DB15A0875402' \
  -derivedDataPath /tmp/wda-dd test
```

Replace the id with your simulator's UDID. The first build takes a few
minutes (it fetches Swift packages). When it prints `ServerURLHere->http://...:8100<-ServerURLHere`
and `Testing started`, WDA is up.

**Keep that terminal open.** Closing it (or stopping `xcodebuild`) stops WDA.

Check from another terminal:

```bash
curl http://127.0.0.1:8100/status
```

You should get JSON with `"version": "17.6.0"` (or a newer WDA build).

## 3. Run the iOS demo

`examples/tests/ios-demo.yaml`:

```yaml
name: iOS demo - plain-English smoke test
platform: ios
target:
  wdaPort: 8100                     # WebDriverAgent must be running (macOS + Xcode)
  bundleId: "com.apple.Preferences" # launch this app before the steps
  # url: "https://example.com"      # optional: open this URL
steps:
  - assert: "The Settings screen is visible (it lists items such as General, Accessibility, Appearance, or Camera)."
  - act: "Tap the General setting."
  - assert: "A General settings screen is visible (for example About, Software Update, or AirDrop)."
```

```bash
node dist/cli.js run examples/tests/ios-demo.yaml
```

What happens:

1. RUVI connects to WDA at `localhost:8100`.
2. It launches `bundleId` (or opens `url`), then waits 2.5 s.
3. Each AI step takes a screenshot through WDA, asks the model, and acts.

## Test format for iOS

Target fields:

| Field | Meaning |
| --- | --- |
| `wdaHost` | WDA host (default `localhost`) |
| `wdaPort` | WDA port (default `8100`) |
| `bundleId` | Optional app bundle id to launch (for Settings: `com.apple.Preferences`) |
| `url` | Optional URL to open (for example a universal link) |

Steps: iOS has **AI steps only**: `launch`, `act`, `tap`, `input`, `assert`,
`query` — the same as Android. The device drivers ignore `timeoutMs`.

## Tips

- Launch the app with `bundleId` and then tap inside the app. Tapping home
  screen icons is less reliable with small local models: the model has to find
  a tiny icon and return exact coordinates. In our 4b test, a home-screen tap
  plan failed with an AI output parse error; launching the app first fixed it.
- If the model says the tap target has no bbox, retry with a bigger model or a
  clearer prompt ("Tap the General row in the Settings list").
- One WDA session serves one test at a time. Do not run iOS tests in parallel.

## Real iPhone (not simulator)

The same Midscene WDA agent works with a real phone, but you must build and
sign `WebDriverAgentRunner` with your Apple developer team, trust the developer
certificate on the phone, and forward port 8100 (for example with
`iproxy 8100 8100`). Only the simulator flow was tested here.

## Maestro on iOS

Maestro can drive iOS simulators too (`engine: maestro`, `target.bundleId` or
`appId`). It needs the Maestro CLI and Java. Only the Android Maestro flow was
tested; see [maestro.md](maestro.md).

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `connect ECONNREFUSED 127.0.0.1:8100` | WDA is not running: start `xcodebuild ... test` in another terminal and keep it open |
| `xcrun: error: unable to find utility` | Install Xcode and run `sudo xcode-select -s /Applications/Xcode.app` |
| No simulators listed | Install an iOS Simulator runtime in Xcode Settings → Components |
| WDA build fails with "Failed to install or launch the test runner ... server died" | Use the `appium-ios` monorepo package (version 17.6+), not the old `appium/WebDriverAgent` archive |
| Simulator is shut down | `xcrun simctl boot <UDID>` and wait for it to boot |
| AI step fails with `XML parse error` | The model returned a plan RUVI could not read. Retry, use a bigger model, or launch the app with `bundleId` and use shorter prompts |

## Tested results (December 2026)

On a Mac with Xcode 27.3, iOS 27.3 simulator (iPhone 17), WebDriverAgent 17.6.0
and Ollama `qwen3-vl:4b-instruct`:

- `examples/tests/ios-demo.yaml`: PASS 3/3 in 35 s (assert 6.1 s, act 18.2 s,
  assert 7.0 s).
- A direct WDA tap and session check worked on the booted simulator.
- The older `appium/WebDriverAgent` 16.15.3 build compiled but its runner
  failed to launch on the iOS 27.3 simulator ("server died").

An `i18n` step also runs on iOS. It reads visible text from the same WDA tree
and checks untranslated keys, pseudo-locale text, and date, number and currency
formats for the test `locale` or step `locale`. The `html-lang` and
`text-direction` rules need a web document, so they run on web and Electron
only.

Set the device language separately. The locale below sets the expected format.

```yaml
platform: ios
locale: de-DE
steps:
  - i18n: { date: "2026-12-31", currency: { amount: 1234.5, code: EUR } }
```
