# Contributing to RUVI

Thanks for helping. These rules keep changes small and safe.

## Setup

```bash
npm install
npx playwright install chromium
npm run build
npm test
```

`npm install` runs `tsc` through the `prepare` script and builds `dist/`.

Use Node `^20.19`, `^22.12`, or `>=24` (the Midscene packages need it).

## Code style

- TypeScript ESM (`NodeNext`). Keep modules small and focused.
- Match the style of the file you edit: early returns, clear error messages,
  no new dependencies unless the project already needs them.
- Type-check with `npm run typecheck` before you open a pull request.
- Do not add a lint tool just for one change.

## Tests

- `npm test` runs the core suite without the optional AI adapters.
- To test Midscene compatibility, use a separate checkout and follow the
  [adapter notes](docs/install.md#optional-ai-engines). CI runs these tests
  separately without a model or physical devices.

  ```bash
  npm install --no-save @midscene/web@1.21.2 @midscene/android@1.21.2 @midscene/ios@1.21.2 @midscene/computer@1.21.2
  npm run test:adapters
  ```

- Add a test when you change the YAML parser, the runner, secret handling,
  cache/heal/visual behavior, or the server auth checks.
- Run the example tests when you change a driver:
  `node dist/cli.js run examples/tests/web-demo.yaml`

## Pull request checklist

- [ ] `npm run typecheck` passes.
- [ ] `npm test` passes.
- [ ] New or changed behavior has a test or a clear manual check in the PR.
- [ ] No real secrets, emails, tokens, or personal paths in tests or fixtures.
- [ ] `runs/`, `explores/`, `.ruvi/`, and `.env` are not committed.
- [ ] Docs are updated when flags, defaults, or limits change.

## Do not commit

`runs/`, `explores/`, `.ruvi/`, `.env`, `node_modules/`, `dist/`, and `*.vsix`.

## Security

Do not open a public issue for a vulnerability. Follow [SECURITY.md](SECURITY.md).
