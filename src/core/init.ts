import fs from 'node:fs';
import path from 'node:path';
import { findTestFiles } from './spec.js';

const STARTER_TEST = `name: Example smoke test
platform: web
target:
  url: https://example.com
steps:
  - expectText: "Example Domain"
  - expectVisible: "h1"
`;

const WORKFLOW = `name: RUVI tests

on:
  push:
  pull_request:

jobs:
  ruvi:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      # Installs the browser that web and Electron tests use, with ruvi's own Playwright version.
      - run: npx --yes -p ruviqa playwright install --with-deps chromium
      # Runs the tests in ./tests with the published ruviqa package. If ruviqa is already a
      # devDependency, use: npx ruviqa run tests --junit ruvi-junit.xml
      - run: npx --yes ruviqa run tests --junit ruvi-junit.xml
        env:
          MIDSCENE_MODEL_BASE_URL: \${{ secrets.MIDSCENE_MODEL_BASE_URL }}
          MIDSCENE_MODEL_API_KEY: \${{ secrets.MIDSCENE_MODEL_API_KEY }}
          MIDSCENE_MODEL_NAME: \${{ secrets.MIDSCENE_MODEL_NAME }}
          MIDSCENE_MODEL_FAMILY: \${{ secrets.MIDSCENE_MODEL_FAMILY }}
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: ruvi-runs
          path: runs
`;

/** Create starter files in a project. Never overwrites existing files. */
export function initProject(cwd = process.cwd()): { created: string[]; skipped: string[] } {
  const created: string[] = [];
  const skipped: string[] = [];
  const write = (rel: string, text: string) => {
    const file = path.join(cwd, rel);
    if (fs.existsSync(file)) {
      skipped.push(rel);
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    created.push(rel);
  };

  const testsDir = path.join(cwd, 'tests');
  const hasTests = findTestFiles(testsDir).length > 0;
  if (hasTests) skipped.push('tests/ (already has tests)');
  else write('tests/example.yaml', STARTER_TEST);

  write('.github/workflows/ruvi.yml', WORKFLOW);
  return { created, skipped };
}
