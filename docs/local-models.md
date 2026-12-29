# Local models with Ollama

RUVI can run fully on your machine. No API key: Ollama serves a vision model
on `http://127.0.0.1:11434`, and RUVI talks to it through the
OpenAI-compatible endpoint `/v1`. With this local endpoint, screenshots, page
text, prompts, and run memory stay on your machine. If you point
`MIDSCENE_MODEL_BASE_URL` at a remote host, that data is sent to that host
instead.

## Setup

For AI steps, [install the adapter for your platform](install.md#optional-ai-engines)
in addition to the model. The web and Electron adapter is `@midscene/web`.

```bash
# 1. Install Ollama: https://ollama.com/download (Windows, macOS, Linux)
# 2. Pull a vision model
ollama pull qwen3-vl:8b-instruct

# 3. Give Ollama a larger context (default is 4096 tokens; AI steps send ~10k)
OLLAMA_CONTEXT_LENGTH=16384 ollama serve
#    macOS/Windows desktop app: set OLLAMA_CONTEXT_LENGTH=16384 as an
#    environment variable for your user, then quit and reopen Ollama.

# 4. Save RUVI settings to .env
ruvi local --write

# 5. Check
ruvi doctor
```

`ruvi local --write` writes:

```env
MIDSCENE_MODEL_BASE_URL=http://127.0.0.1:11434/v1
MIDSCENE_MODEL_API_KEY=ollama
MIDSCENE_MODEL_NAME=qwen3-vl:8b-instruct
MIDSCENE_MODEL_FAMILY=qwen3-vl
```

Other `ruvi local` options:

- `--model <name>`: use another model, for example `qwen3-vl:4b-instruct` (smaller, faster).
- `--pull`: run `ollama pull <model>` for you.
- No flags: show what Ollama has and which model RUVI would use.

If `MIDSCENE_MODEL_NAME` is not set and Ollama runs with a vision model, RUVI
picks one automatically (prefers a `qwen3-vl` `-instruct` tag, then other
`qwen3-vl` tags, then UI-TARS, then other vision models). Set
`RUVI_OLLAMA_MODEL` to force one. Set `OLLAMA_HOST` if Ollama runs
on another machine or port, for example `http://192.168.1.20:11434`.

## Which models

| Model | Size (about) | Notes |
| --- | --- | --- |
| `qwen3-vl:8b-instruct` | 5 GB | Recommended default. Strong UI understanding, OCR, grounding, JSON output. |
| `qwen3-vl:4b-instruct` | 2.5 GB | Faster on laptops; weaker on dense screens and small icons. |
| `qwen3-vl:2b-instruct` | 1.1 GB | Small screens and simple flows only. |
| `qwen3-vl:8b` / `:4b` / `:2b` (plain tags) | 2-6 GB | Thinking builds: the model writes a long reasoning text before each answer. Slower, and a small token limit can cut the answer off. RUVI reads the `reasoning` field and retries once with a larger limit, but the `-instruct` tags are faster and more reliable. |
| `qwen2.5vl:7b` / `qwen2.5vl:3b` | 6 GB / 3 GB | Qwen 2.5 vision; family `qwen2.5-vl`. |
| UI-TARS (`ui-tars`) | 2-7 GB | Made for GUI actions. Midscene family `vlm-ui-tars`. Weaker at assertions. |

`qwen3-vl:8b-instruct` needs about 8-10 GB of video memory or unified memory for
smooth use. On CPU it works but is slow: a 2-core test machine with
`qwen3-vl:2b-instruct` spent about 30-40 s on one screenshot question, and
minutes on a full explore session. Give the model at least 6 GB of RAM (browser
and model run together); with 4 GB the model process was killed while it read
the screenshot. Prefer a smaller model for low-memory machines.

The ``family`` value tells Midscene how to prompt the model and read its
coordinates. RUVI sets it for known models. For other vision models, leave it
unset or use `gpt-5` (Midscene's OpenAI-compatible path; the old name `openai`
also works and maps to `gpt-5`). Local models other than Qwen-VL and UI-TARS
may be less reliable at clicking exact elements.

## Tested on a Mac (December 2026)

Ollama 0.40.25 on an 18-core Mac (48 GB memory, Apple GPU through Metal):

| Model | Size | `web-ai.yaml` (5 steps) | Android demo `act` step |
| --- | --- | --- | --- |
| `qwen3-vl:4b-instruct` | 3.3 GB | PASS 5/5 in 45 s (act 27.6 s / 9.6 s) | PASS in 27.7 s (Android 14) |
| `qwen3-vl:8b-instruct` | 6.2 GB | PASS 5/5 in 65 s (first act 40.5 s with model load, then 13.4 s) | PASS in 162.5 s (Android 17) |
| `qwen3-vl:2b-instruct` | 1.1 GB | CPU-only machine: the 5-step flow took 11 min | not tested |

Which one to pick:

- **8b-instruct** gave better plans: `explore` planned a correct case with 0
  false bugs (4b skipped "add to cart" and reported a false bug), and
  `affected --ai` picked the right test for a checkout change in 2 s. On device
  screenshots the 8b Android `act` step took 162 s against 28 s for 4b; use
  4b for faster device runs.
- **4b-instruct** is the faster choice for quick checks and small laptops.
- **2b-instruct** is only for simple screens. Raise timeouts.

## What uses the model

- AI test steps: `act`, `tap`, `input`, `assert`, `query` on web, Electron,
  Android, iOS, and desktop (through Midscene).
- `ruvi explore`: case planning, failure triage, bug report text.
- `ruvi generate`: turns a page snapshot and a brief into YAML steps.
- `ruvi run --heal`: suggests a new selector for a failed web/Electron step.

Deterministic steps (`click`, `fill`, `expectText`, ...) do not need a model.
AI steps need the model on the first run. With `cache: true` or `--cache`,
RUVI can reuse answers to queries when the test and settings match.
Actions, assertions and tests with secrets always run live. Use `--no-cache` or
`ruvi cache clear` after an app change.

## Open-source projects for local vision and image processing

These are the projects RUVI uses or can use. Verified licenses are shown.

| Project | License | Role | Status in RUVI |
| --- | --- | --- | --- |
| [Ollama](https://github.com/ollama/ollama) | MIT | Runs local vision models with an OpenAI-compatible API | Used |
| [Qwen3-VL](https://github.com/QwenLM/Qwen3-VL) / [Qwen2.5-VL](https://github.com/QwenLM/Qwen2.5-VL) | Apache-2.0 | Open vision-language models: screen understanding, OCR, bounding boxes, JSON | Default local model |
| [UI-TARS](https://github.com/bytedance/UI-TARS) | Apache-2.0 | Open GUI agent model built for screenshots and actions | Supported via Midscene family `vlm-ui-tars` |
| [Midscene](https://github.com/web-infra-dev/midscene) | MIT | Vision agent for web, Android, iOS, desktop; model-agnostic | Used for AI steps |
| [Playwright](https://github.com/microsoft/playwright) | Apache-2.0 | Browser automation, screenshots, video capture (ships ffmpeg) | Used |
| [OmniParser](https://github.com/microsoft/OmniParser) | MIT (v2 models) | Parses screenshots into elements: YOLO icon detection + icon captioning (set-of-marks) | Not wired; optional add-on for weak local models |
| [ShowUI](https://github.com/showlab/ShowUI) | open source | Vision-language-action model for GUI agents | Not wired; alternative grounding model |
| [browserground](https://github.com/renezander030/browserground) | Apache-2.0 | Local UI grounding model (Qwen3-VL-2B LoRA), screenshot + text → JSON box | Not wired; small local grounding option |
| [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) | Apache-2.0 | OCR for screenshots (text + boxes), many languages | Not wired; would feed text boxes to prompts |
| [Tesseract](https://github.com/tesseract-ocr/tesseract) | Apache-2.0 | OCR engine | Not wired |
| [OpenCV](https://github.com/opencv/opencv) | Apache-2.0 | Image processing: crops, regions, diffs, template match | Not wired |
| [Sharp](https://github.com/lovell/sharp) | Apache-2.0 | Fast Node image resize, crop, composite (libvips) | Not wired; candidate for annotated screenshots |
| [pixelmatch](https://github.com/mapbox/pixelmatch) | ISC | Pixel-level image diff | Not wired; candidate for visual assertions |

How they fit together:

- **Grounding** (where is the button?): Qwen3-VL, UI-TARS, ShowUI, browserground.
  Midscene already sends the screenshot and prompt and gets actions back.
- **Parsing** (what is on the screen?): OmniParser, PaddleOCR, Tesseract. A
  parser is useful when a small local model misses icons; it adds text labels
  and boxes to the prompt.
- **Image utilities** (resize, crop, annotate, diff): Sharp, OpenCV, pixelmatch.
  Useful for smaller screenshots, highlighted click targets, and visual diffs.

RUVI does not bundle these sidecars today. The model layer
(`src/core/ai.ts`) is OpenAI-compatible, so any of them can be added as an
optional service without changing tests.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `MIDSCENE_MODEL_BASE_URL` | Model endpoint. For Ollama: `http://127.0.0.1:11434/v1` |
| `MIDSCENE_MODEL_API_KEY` | Any text for Ollama, for example `ollama`. Real key for cloud APIs. |
| `MIDSCENE_MODEL_NAME` | Model name as Ollama shows it, for example `qwen3-vl:8b-instruct` |
| `MIDSCENE_MODEL_FAMILY` | Midscene adapter: `qwen3-vl`, `qwen2.5-vl`, `vlm-ui-tars`, `gpt-5` (OpenAI), `gemini`, ... |
| `OLLAMA_HOST` | Ollama address if not `http://127.0.0.1:11434` |
| `RUVI_OLLAMA_MODEL` | Force one installed Ollama model when several exist |

## Troubleshooting

- **"No AI model is configured"**: Ollama is not running or has no vision model.
  Start `ollama serve`, pull a model, run `ruvi local --write`.
- **"Cannot reach the AI model"**: check `ollama list`, the port, and the base
  URL. The URL must end with `/v1` for Ollama.
- **HTTP 404 for the model**: the model name in `.env` does not match
  `ollama list`. Names include the tag, for example `qwen3-vl:8b-instruct`.
- **HTTP 400 "request (N tokens) exceeds the available context size (4096 tokens)"**:
  Ollama's default context is too small for an AI `act` step. Start Ollama with
  `OLLAMA_CONTEXT_LENGTH=16384` (see Setup) and run again. On macOS/Windows, set
  the variable for your user and restart the Ollama app. A 16k context needs
  about 1-2 GB more memory.
- **Very slow steps**: use a smaller model, close other GPU users, or raise
  `timeoutMs` in the YAML test (web and Electron only; device drivers ignore
  it). The first call also loads the model into memory.
- **Wrong clicks on local models**: use `qwen3-vl:8b-instruct` or UI-TARS, add
  `expect*` checks, or use deterministic selectors for critical clicks.
