# Maestro engine (Android and iOS)

RUVI can hand an Android or iOS test to [Maestro](https://maestro.mobile.dev),
an open-source mobile UI test tool. Add `engine: maestro` to the test. RUVI
turns the YAML steps into a Maestro flow, runs `maestro test <flow>`, and saves
the flow and output with the normal HTML and Markdown reports.

## What you need

- **Java** (JRE 17 or newer) on your PATH or `JAVA_HOME`. Maestro is a Java
  app. On macOS:
  `brew install openjdk` (Homebrew keeps it outside PATH by default; add
  `/opt/homebrew/opt/openjdk/bin` to PATH, or run
  `sudo ln -sfn /opt/homebrew/opt/openjdk/libexec/openjdk.jdk /Library/Java/JavaVirtualMachines/openjdk.jdk`).
  Tested with OpenJDK 27 (`brew install openjdk`) and Maestro 2.14.0.
- **The Maestro CLI** on your PATH:
  `curl -Ls "https://get.maestro.mobile.dev" | bash` installs it to
  `~/.maestro/bin/maestro`. Add `~/.maestro/bin` to PATH. Check with
  `maestro --version`.
- A running Android emulator/device or an iOS simulator (see
  [android.md](android.md) and [ios.md](ios.md)).
- `maestro` must be on the PATH of the terminal that runs `node dist/cli.js`.

Check:

```bash
maestro --version
node dist/cli.js run examples/tests/android-maestro.yaml --dry-run   # checks the flow without Maestro
```

## Test format

A Maestro test uses the same YAML format, with `engine: maestro` and an
`appId` (Android) or `bundleId` (iOS) in `target`.

`examples/tests/android-maestro.yaml`:

```yaml
name: Android demo - Maestro flow
platform: android
engine: maestro          # runs with the Maestro CLI (maestro test <flow>)
target:
  appId: com.android.settings
  # deviceId: "emulator-5554"   # optional: pick a device when more than one is connected
steps:
  - launch: com.android.settings
  - wait: 500
  - tap: "Network & internet"
  - assert: "Airplane mode"
```

Run it:

```bash
node dist/cli.js run examples/tests/android-maestro.yaml
```

Print the flow without running it:

```bash
node dist/cli.js maestro examples/tests/android-maestro.yaml
```

## Supported steps

Maestro uses text and accessibility ids, not screenshots. Plain-English steps
must be short and match visible text or ids.

| RUVI step | Maestro flow line | Notes |
| --- | --- | --- |
| `launch` | `launchApp` | `launch: <other appId>` sets `appId` |
| `goto` | `openLink` | Opens a URL/deep link |
| `tap` | `tapOn` | Prompt is the visible text or id |
| `input` | `tapOn` + `inputText` | Taps the field, then types |
| `assert` | `assertVisible` | Prompt is the visible text or id |
| `wait` | `waitForAnimationToEnd` | Any number of ms is ignored |

Other steps (`click`, `fill`, `act`, `query`, `visual`, ...) are rejected with
a clear error. Remove `engine: maestro` to use the default Midscene engine
(AI steps) instead.

On Android, set `target.deviceId` to pick a device when several are connected
(RUVI passes it to Maestro as `--udid`).

## What gets saved

Each run writes `runs/<id>/`:

- `artifacts/maestro-flow.yaml` — the flow RUVI gave to Maestro
- `artifacts/maestro-output.txt` — Maestro's output
- `result.json`, `report.html`, `report.md` — the normal reports. Maestro runs
  the whole flow at once, so RUVI cannot report one status per step: a passed
  flow marks every step passed; a failed flow marks the last step failed with
  Maestro's output.

Maestro's timeout is `max(60 s, timeoutMs × number of steps)` (default
`timeoutMs` is 30 s).

## First run on a device

The first Maestro run installs its test helper on the device and can take
1-3 minutes. Later runs are faster. If it fails, read
`runs/<id>/artifacts/maestro-output.txt`.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `The "maestro" command was not found` | Install Java and the Maestro CLI; add `~/.maestro/bin` to PATH for the terminal that runs RUVI |
| `java not found` / Maestro exits asking for Java | Install Java 17+; put `java` on PATH or set `JAVA_HOME` |
| `No devices found` | Start an emulator or connect a device; run `adb devices` |
| Step fails to find text | Use the exact visible text; check the app language; run `ruvi maestro <test>` to review the flow |
| Unsupported step error | Maestro supports only the steps in the table above |
| `Maestro Android driver did not start up in time` or `Device server died` | Another instrumentation test is running on that emulator (Android allows one at a time), or the emulator is busy. Use an idle emulator, or add `deviceId` in `target` to pick a free one |

## Tested results (December 2026)

- Mac + OpenJDK 27 (Homebrew `openjdk`) + Maestro 2.14.0 + `Medium_Phone_API_37.0`
  emulator (`emulator-5622`) + RUVI `target.deviceId`: the example flow
  (`launch com.android.settings`, `wait 500`, `tap "Network & internet"`,
  `assert "Airplane mode"`) PASSED 4/4 in 36 s.
- On an Android 14 emulator with a different Settings layout, the older example
  (`tap "Settings"`) failed because that screen has no "Settings" text. The
  example now uses rows that exist on both Android 14 and Android 17.
- When another instrumentation test was running on the same emulator, Maestro's
  driver timed out or died (`Device server died during 'deviceInfo'`). On an
  idle emulator it started normally.
- iOS Maestro flows were not tested.
