# Desktop and Electron tests

RUVI tests native desktop apps with Midscene's computer engine, and Electron
apps with Playwright. Native desktop runs were tested on macOS only. Windows
and Linux were not tested, and the macOS run stopped at the first step until
Screen Recording permission is granted (see the tested status below).

- **Native desktop apps** (`platform: desktop`): AI steps only. The model sees
  the screen and moves the mouse or types.
- **Electron apps** (`platform: electron`): deterministic Playwright steps and
  AI steps, like a web page.

## Native desktop apps

Native desktop tests do not support the `a11y` step: the desktop driver only
sees screenshots, not an accessibility tree. The step returns a clear error.
For a desktop check, use the `a11y` step on web, Electron, Android, or iOS, or
write an AI `assert` step (for example "Check that the Save button has a text
label").

### What you need

- A desktop session with a screen (not a headless server)
- Install the [desktop engine](install.md#optional-ai-engines) in the source
  checkout with `npm install --no-save @midscene/computer@1.21.2`.
- A vision model for AI steps ([install.md](install.md#2-choose-a-model))
- On macOS: two privacy permissions (below)

`node dist/cli.js doctor` shows:

```
[ ok ] AI engine @midscene/computer
```

### macOS permissions (important)

macOS blocks screen capture and mouse/keyboard control until you allow them.
Grant both to **the app that runs the `ruvi` command**: Terminal, iTerm2,
or VS Code.

1. Open **System Settings → Privacy & Security → Screen Recording**.
2. Turn on the switch for Terminal / iTerm / VS Code.
3. Open **System Settings → Privacy & Security → Accessibility**.
4. Turn on the switch for the same app.
5. **Quit that app completely (Cmd+Q) and reopen it.** macOS reads these
   permissions only when the app starts.

If a permission is missing, the run fails with a clear message:

```
Failed to take screenshot on macOS: the host process is missing Screen Recording permission, or the target display is locked/sleeping.
Please follow these steps:
1. Open System Settings > Privacy & Security > Screen Recording
2. Enable the application running this script (e.g., Terminal, iTerm2, VS Code, WebStorm, or Midscene Studio)
3. Fully quit and relaunch that application after granting permission ...
```

If you see a warning about accessibility:

```
##### WARNING! The application running this script tries to access accessibility features to execute getScreenSize! ...
```

grant Accessibility as described above.

Windows and Linux were not tested. On Linux with Wayland, screen capture can
need X11 or portal settings.

### 1. Run the desktop demo

`examples/tests/desktop-demo.yaml` checks that a desktop is visible and reads
the screen:

```yaml
name: Desktop demo - plain-English smoke test
platform: desktop
target:
  # appPath: "/Applications/Notes.app"   # optional: start this app first
  # args: []
  # displayId: 1                         # optional: pick a screen when you have more than one
steps:
  - assert: "A desktop is visible with at least one app window or the desktop itself shown."
  - query: { prompt: "List the names of the visible apps or window titles, or say 'desktop only'.", name: screen }
```

```bash
node dist/cli.js run examples/tests/desktop-demo.yaml
```

### 2. Test a specific app

Start the app yourself first, or let RUVI start it. Put the app in `target`.
This example starts Notes and checks its window. Save it as `tests/notes.yaml`:

```yaml
name: Notes desktop - plain-English smoke test
platform: desktop
target:
  appPath: "/Applications/Notes.app"
steps:
  - assert: "The Notes app window is visible (a list of notes or an open note)."
  - query: { prompt: "In one sentence, what does the Notes window show?", name: notesWindow }
```

```bash
node dist/cli.js run tests/notes.yaml
```

How `appPath` works:

- On macOS, a `.app` bundle is a folder. RUVI starts it with
  `open -na "/Applications/Notes.app"` (new instance). Do not point `appPath`
  at the folder itself with a plain spawn — that fails.
- Other executables are started directly with `args`.
- Relative paths resolve from the test file's folder.
- RUVI waits 2.5 s after starting the app, then runs the steps. The app stays
  open after the run.

Target fields:

| Field | Meaning |
| --- | --- |
| `appPath` | Optional path to an `.app` bundle (macOS) or an executable |
| `args` | Optional arguments for the app |
| `displayId` | Optional screen id when you have more than one display |
| `headless` | Optional: run without a visible window where supported |

Steps: desktop has **AI steps only**: `act`, `tap`, `input`, `assert`,
`query`, plus `launch`.

### Limits

- Desktop tests move the real mouse and keyboard. Do not touch the computer
  while a desktop test runs.
- Keep prompts short and specific ("Click the Compose button", "Type hello in
  the search box"). Small models make more mistakes on dense screens.
- Explore on desktop: `node dist/cli.js explore --platform desktop --brief "..."`
  (optional target: the app path).

## Electron apps

Electron apps use Playwright under the hood, so they get deterministic steps,
AI steps, `visual`, and `--video` just like web tests. For the AI steps below,
install the [web adapter](install.md#optional-ai-engines) with
`npm install --no-save @midscene/web@1.21.2` in the source checkout.

```yaml
name: Electron demo - plain-English smoke test
platform: electron
target:
  executable: "./path/to/your-electron-app"   # built app folder (with package.json) or a binary
  args: []
steps:
  - expectVisible: "body"
  - act: "Open the main menu if one exists."
  - assert: "The app is showing a usable window."
```

```bash
node dist/cli.js run examples/tests/electron-demo.yaml
```

`executable` is the path to a built Electron app (a folder with `package.json`,
or the app binary). See [web.md](web.md) for the step list. Electron was not
re-tested on a real app in the latest Mac check; it uses the same driver code
as web.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Screenshot permission error on macOS | Enable Screen Recording for Terminal/iTerm/VS Code, quit and reopen it |
| Accessibility warning | Enable Accessibility for the same app, quit and reopen it |
| `EACCES` when starting an app | Use the `.app` bundle path on macOS (or the real binary inside `Contents/MacOS`); RUVI handles `.app` bundles with `open` |
| App starts but steps do not see it | Add a short `wait` or a first `assert`; the default wait is 2.5 s |
| Model clicks the wrong thing | Use a bigger model, close extra windows, or make the prompt more specific |
| Permission still fails | Check which app is running RUVI: `ps -o comm= -p $PPID` in the terminal that starts it |

## Tested status (December 2026)

- `@midscene/computer` loads and `doctor` shows `[ ok ] AI engine @midscene/computer`.
- On the test Mac, the app that ran RUVI lacked Screen Recording permission,
  so desktop tests stopped at the first step with the message above. The
  screen capture command itself failed the same way (`screencapture: could not
  create image from display`). So the native desktop flow was **not** verified
  end-to-end here until those permissions are granted.
- Launching a macOS `.app` with `appPath` failed with `EACCES` before the fix
  in `src/drivers/device.ts` (`open -na` is used now). That fix is built but
  still needs a run with permissions granted.

Native desktop tests also do not support the `i18n` step for the same reason:
the driver sees no screen text. The step returns a clear error. Use `i18n` on
web, Electron, Android, or iOS.
