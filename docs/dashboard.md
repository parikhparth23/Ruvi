# Dashboard, editor, gallery, and VS Code

## Start the server

```bash
node dist/cli.js serve                 # default port 3000
node dist/cli.js serve --port 8080 --dir my-tests
```

The server binds to `127.0.0.1` only and requires an access token. `ruvi serve`
prints the dashboard URL with the token at startup. Open that URL, and keep
the token private. The API rejects requests without the token, requests with
an unexpected `Host` or `Origin`, and write requests that are not
`Content-Type: application/json`.

Pages (add the printed `?token=...` to the URL, or use the token how the page
stores it):

| URL | Page |
| --- | --- |
| `http://127.0.0.1:3000/` | Landing website (`site/index.html`) |
| `http://127.0.0.1:3000/app` | Dashboard: runs, explores, model status, tests |
| `http://127.0.0.1:3000/app/editor` | Browser editor for YAML tests in the tests folder |
| `http://127.0.0.1:3000/app/gallery` | Screenshot gallery (runs and explores) |

Set `RUVI_PORT` to change the default port. `--dir` changes the tests folder.
Stop the server with Ctrl+C. The editor only opens `http(s)` pages, and the
editor and dashboard only read and write test files inside the tests folder.

## Dashboard (`/app`)

- Shows the current model and Ollama status (model name, endpoint, installed
  models, recommended model).
- Lists tests in the tests folder, recent runs, and explore sessions with
  pass/fail status and durations.
- Each run links to its HTML report, Markdown report, and screenshots. Failed
  runs show the diagnosis (summary, evidence, suggested fixes), AI usage,
  trace download and browser logs.
- **Pending visual changes** lists failed visual steps with the current
  screenshot and a `sha256` review hash. **Approve baseline** sends that hash
  and replaces the baseline only if the screenshot and metadata still match;
  otherwise it asks you to refresh and review the new screenshot. **Reject**
  removes the candidate. The same actions are available as APIs:
  `GET /api/visual/pending`, `GET /api/visual/image?id=...`,
  `POST /api/visual/approve` with `{ "id": ..., "sha256": ... }` (400 when the
  hash is missing, 409 when it is stale) and `POST /api/visual/reject` with
  `{ "id": ... }`. Pending files live in `.ruvi/visual-pending/`.
- Status API: `GET /api/status` returns JSON with the model and Ollama state.
- Buttons open the editor and the gallery.

The dashboard reads `runs/` and `explores/` in the project folder where you
started `serve`.

## Browser editor (`/app/editor`)

- Pick or create a test in the tests folder.
- Edit YAML with step snippets from the palette.
- Save with Ctrl+S. Saves are validated before writing; only paths inside the
  tests folder are allowed.
- Run the test from the editor (default run options: no video or heal).
- **Point-and-click builder:** enter a page URL, press **Open live page**, and
  click a blue box over a clickable element to add a `click`, `fill`, `select`,
  `expectVisible`, or `expectText` step. With **Do it on the live page** on,
  RUVI also performs the action in the server-side browser and shows a new
  screenshot. The page must be reachable from the machine running `ruvi serve`.

It uses a screenshot with blue boxes, not an embedded browser. Elements inside
iframes or scrolled out of view need **Refresh**.

## Screenshot gallery (`/app/gallery`)

- Shows every screenshot RUVI saved: run step screenshots and visual diffs,
  explore case screenshots and bug evidence, and other images in `artifacts/`.
- Filter: Runs, Explores, Failed & bugs. Search by test or step name.
- Click a screenshot to open it full size, or open its report.
- **Compare:** tick Compare on two screenshots and press Compare. Views: side
  by side, overlay with a fade slider, and difference (changed pixels in red,
  with the percent changed). The difference view needs two images of the same
  size; different sizes are shown side by side with a note.
- **Delete:** removes that run or explore session and its artifacts folder
  after a confirmation.

## VS Code extension

The extension is in `ide/vscode`, packaged as
`ide/vscode/ruvi-vscode-0.1.0.vsix`.

Install:

```bash
code --install-extension ide/vscode/ruvi-vscode-0.1.0.vsix
code --list-extensions --show-versions     # shows ruvi.ruvi-vscode@0.1.0
```

On macOS, `code` is inside the app:
`/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`.

What you get on any RUVI YAML test (a file with `platform:` and `steps:`):

- CodeLens buttons: **Run test**, **Dry run**, **Run with heal**
- Run button in the editor title, right-click in the Explorer, and
  `Cmd+Alt+R` (macOS) / `Ctrl+Alt+R` (Windows/Linux)
- Red error markers on the YAML line of each failed step, with the error text
- A status bar item ("RUVI: N passed" / "N failed"); click it to open the last
  HTML report
- A **RUVI** output channel with the command line and result lines

The extension runs the CLI with `ruvi run <file> --json` in the workspace
folder. It uses, in order: the `ruvi.cliPath` setting, `./dist/cli.js` in the
workspace, the `ruvi` command on PATH. It needs Node.js.

How to use: open the project folder in VS Code, open a test YAML file, and
click **Run test**. You need a working `node` on PATH for the VS Code process
(for example start VS Code from a terminal, or set `ruvi.cliPath` to the full
path of `dist/cli.js` and make sure `node` is found).

Status: installed and tested in real VS Code 1.151.1 with an extension-host
test (activation, 3 CodeLens buttons, running a failing test, error marker on
the failed YAML step line). Not published on the VS Code Marketplace.

## Status of the server features

The landing page, dashboard pages, and APIs were exercised on a Mac
(`/` returned HTTP 200; `/api/status` showed Ollama running with the configured
model). Earlier checks covered the editor, live builder, and gallery in
Chromium. The website at `/` was rewritten in v0.8.0 (`site/index.html`): warm
paper look, platform setup tabs, measured results. It was viewed in Chromium at
1440 px, with the tabs switched and the copy buttons checked.
