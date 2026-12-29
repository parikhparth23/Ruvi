# Android tests

Android tests drive an emulator or a USB-connected phone through `adb`. RUVI
uses Midscene over `adb` for AI steps, or the Maestro CLI when the test has
`engine: maestro`. Android runs were tested on emulators only; real phones
were not tested.

## What you need

- Android Studio or the Android SDK (you need `adb` from `platform-tools`)
- An Android emulator that is running, or a phone with USB debugging on
  (emulators were tested; real phones were not)
- Node.js `^20.19` or `^22.12` or `>=24`, RUVI installed and built
  (`npm install`, `npm run build`)
- A vision model for AI steps: Ollama or an OpenAI-compatible API
  ([install.md](install.md#2-choose-a-model))
- For AI steps, run `npm install --no-save @midscene/android@1.21.2` in the
  source checkout. Maestro skips this [optional engine](install.md#optional-ai-engines).

### Where RUVI looks for adb

You do not have to put `adb` on your PATH. RUVI checks, in order:

1. `MIDSCENE_ADB_PATH`
2. `ANDROID_HOME` or `ANDROID_SDK_ROOT` (then `platform-tools/adb`)
3. `~/Android/Sdk` (Android Studio's default)
4. `~/Library/Android/sdk` (macOS Android Studio default)
5. `%LOCALAPPDATA%\Android\Sdk` (Windows)
6. `/usr/lib/android-sdk`, `/opt/android-sdk`, `/usr/local/android-sdk` (Linux)
7. `adb` on your PATH

`node dist/cli.js doctor` prints the path it found:

```
[ ok ] adb (Android devices and emulators)
```

If it prints `[FAIL]`, install Android SDK Platform Tools or set
`MIDSCENE_ADB_PATH`.

## 1. Start a device

Start an emulator from Android Studio (Device Manager), or connect a phone and
turn on USB debugging. Check that adb sees it:

```bash
adb devices
```

```
List of devices attached
emulator-5554	device
```

- `device` means ready.
- `unauthorized` means accept the "Allow USB debugging" dialog on the phone.
- Empty list means no emulator is running and no phone is connected.

## 2. Check RUVI sees it

```bash
node dist/cli.js doctor
```

## Accessibility checks on Android

An `a11y` step reads the screen tree with `adb shell uiautomator dump` and
checks for controls or images without a label, small touch targets (under
48x48 dp), duplicate view ids, duplicate control labels, overlapping
clickable areas, a control that repeats its text as its label, and editable
fields that use a content description as their label.

```yaml
platform: android
target:
  appId: com.example.shop
steps:
  - launch: com.example.shop
  - a11y: {}
  - a11y: { rules: [control-label, touch-target] }
```

The check needs `adb` and an open screen. It does not check text contrast.
Ruvi reads the effective density with `adb shell wm density`, including a
display override. At 320 dpi, an 80 px button is 40 dp wide and fails
`touch-target`. A 96 px square meets the 48 dp minimum. Each audit uses a
new screen dump and reports an error if the dump fails.

## 3. Run the Android demo

`examples/tests/android-demo.yaml`:

```yaml
name: Android demo - plain-English smoke test
platform: android
target:
  # deviceId: "emulator-5554"   # optional; default uses the first connected device
  appId: "com.android.settings" # launch this app before the steps
  # url: "https://example.com"  # optional: open this URL instead
steps:
  - assert: "The Settings screen is visible (it lists items such as Network & internet, Connected devices, Apps, or Battery)."
  - act: "Tap the Battery setting."
  - assert: "A battery screen is visible (for example a battery percentage or Battery usage details)."
```

Run it:

```bash
node dist/cli.js run examples/tests/android-demo.yaml
```

What happens:

1. RUVI connects to the first device (or `deviceId` if you set it).
2. It launches `appId` (or opens `url`), then waits 2.5 s for the first screen.
3. Each `assert`/`act` step takes a screenshot, asks the model, and acts.

To run on a specific device:

```yaml
target:
  deviceId: "emulator-5556"
  appId: "com.yourapp.debug"
```

## Test format for Android

Target fields:

| Field | Meaning |
| --- | --- |
| `deviceId` | Optional adb device id (from `adb devices`). Default: first device. |
| `appId` | Optional app package to launch before the steps |
| `url` | Optional URL to open before the steps (for example a deep link) |

Steps: Android has **AI steps only**:

| Step | Example |
| --- | --- |
| `launch` | `- launch: "com.android.settings"` |
| `act` | `- act: "Open the Settings app and tap Battery"` |
| `tap` | `- tap: "the Battery row"` |
| `input` | `- input: { prompt: "the search field", value: "wifi" }` |
| `assert` | `- assert: "The Wi-Fi settings list is visible"` |
| `query` | `- query: { prompt: "What is the battery percentage?", name: pct }` |

The device drivers ignore `timeoutMs`. On a slow machine a single `act` step
can take minutes. On an 18-core Mac the demo `act` step took about 28 s with
`qwen3-vl:4b-instruct` and about 162 s with `qwen3-vl:8b-instruct` on an
Android 17 emulator. For faster device runs, use `qwen3-vl:4b-instruct`.

## Explore on Android

```bash
node dist/cli.js explore "com.android.settings" --platform android \
  --brief "Open Battery and check the battery level" --max-cases 1 --max-steps 3
```

The target is optional: with no target, RUVI uses the first device's current
screen. See [explore.md](explore.md).

## Maestro engine on Android

To run a test with Maestro instead of Midscene, add `engine: maestro`:

```yaml
name: Android demo - Maestro flow
platform: android
engine: maestro
target:
  appId: com.android.settings
steps:
  - launch: com.android.settings
  - wait: 500
  - tap: "Settings"
  - assert: "Network & internet"
```

This needs Java and the Maestro CLI. Add `deviceId` in `target` when more than
one emulator is connected. See [maestro.md](maestro.md).

## Results

Every run writes `runs/<id>/report.html`, `report.md`, `result.json`, and
screenshots in `artifacts/`. Open the dashboard with `node dist/cli.js serve`
(see [dashboard.md](dashboard.md)).

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `adb` not found | Install Platform Tools, set `ANDROID_HOME`, or set `MIDSCENE_ADB_PATH` |
| No devices | Start an emulator or connect a phone; run `adb devices` |
| `unauthorized` | Accept the USB debugging prompt on the phone |
| Wrong device used | Set `deviceId` in `target` |
| Step is slow or times out | Check that the model is running; use `qwen3-vl:4b-instruct` or a smaller model |
| First step fails right after launch | Add an `assert` after the app loads; RUVI waits 2.5 s after `launch` |
| Model returns nonsense on a busy screen | Use a bigger model (see [local-models.md](local-models.md)) or a simpler first step |

## Tested results (December 2026)

Tested on emulators only. A real phone was not tested.

- Android 14 emulator (`sdk_gphone64_arm64`) on a Mac with Ollama
  `qwen3-vl:4b-instruct`: `android-demo.yaml` PASS 3/3 in 39 s (assert 1.6 s,
  act "Tap the Battery setting" 27.7 s, assert 5.9 s).
- Android 17 (API 37) emulator with `qwen3-vl:8b-instruct`:
  `android-demo.yaml` PASS 3/3 in 189 s (assert 11.8 s, act 162.5 s, assert
  9.7 s). The 8b model got every step right but was much slower on device
  screenshots.
- `android-maestro.yaml` with Maestro 2.14.0 + OpenJDK 27 on the Android 17
  emulator using `deviceId`: PASS 4/4 in 36 s. See [maestro.md](maestro.md).
- adb was found at `~/Library/Android/sdk/platform-tools/adb` without
  `ANDROID_HOME` set.

## Internationalization checks on Android

An `i18n` step reads the visible text from the same screen tree and checks
untranslated keys, pseudo-locale text, and date, number and currency formats
for the test `locale` or step `locale`:

Set the device language separately. The locale below sets the expected format.

```yaml
platform: android
locale: de-DE
steps:
  - i18n: { date: "2026-12-31", currency: { amount: 1234.5, code: EUR } }
```

The `html-lang` and `text-direction` rules need a web document, so they run on
web and Electron only.
