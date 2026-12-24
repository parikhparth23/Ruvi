# RUVI for VS Code

Run RUVI YAML tests from inside VS Code and see the result where you write
the test.

## What it does

- **CodeLens buttons** on every RUVI test file (`platform:` + `steps:`):
  **Run test**, **Dry run**, **Run with heal**.
- **Editor title button** (play icon) and **Explorer right-click** on `.yaml`
  files: run the test.
- **Shortcut**: `Ctrl+Alt+R` (macOS: `Cmd+Alt+R`) runs the current test.
- **Error markers** on the YAML line of each failed step, with the error text.
- **Status bar**: shows running, passed, or failed. Click it to open the last
  HTML report.
- **Output channel "RUVI"** with the CLI output.
- **Command palette**: `RUVI: Run Current Test`, `RUVI: Run Current Test with Heal`,
  `RUVI: Dry Run Current Test`, `RUVI: Run Tests Affected by Git Change`,
  `RUVI: Open Last Report`.

## How it finds RUVI

The extension runs RUVI in the workspace folder containing your test. It
uses the first available option in this order.

1. The user setting `ruvi.cliPath`, which can name a command or point to
   `dist/cli.js`. The extension ignores workspace and folder overrides.
2. `./dist/cli.js` in the workspace folder.
3. The `ruvi` command on your `PATH`.

## Install from source

From a RUVI checkout, build the extension package and install it with the
VS Code command-line tool. The npm package for the separate CLI is
`ruviqa`, and its command is `ruvi`.

```bash
cd ide/vscode
npx @vscode/vsce package --no-dependencies --allow-missing-repository
code --install-extension ruvi-vscode-0.1.0.vsix
```

Alternatively, copy the unpacked extension into VS Code’s extension folder.
Run the appropriate command from the repository root.

```bash
# macOS and Linux
cp -R ide/vscode ~/.vscode/extensions/ruvi-vscode-0.1.0
```

```powershell
# Windows
Copy-Item -Recurse ide/vscode "$env:USERPROFILE\.vscode\extensions\ruvi-vscode-0.1.0"
```

Reload VS Code, open a project that has RUVI installed, and open a YAML
test. For a source checkout, run `npm run build` at the repository root
before launching a test.

## Running tests

The extension saves the selected document before launching RUVI. If the
save is canceled or fails, the command stops. **Run Tests Affected by Git
Change** uses the workspace’s default tests folder. Save changes to other
files before using that command.

When several tests run, **Open report** opens the first failure shown in
the notification. A test that failed to load may have no report. Choose
**Show output** to read the error.

## Requirements

- Use a Node.js version supported by RUVI.
- Web and Electron tests need Chromium (`npx playwright install chromium`).
- AI steps and healing require a configured model.
