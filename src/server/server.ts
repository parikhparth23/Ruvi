import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aiStatus } from '../core/ai.js';
import { isHttpUrl, isInside } from '../core/security.js';
import { explore, exploreTarget, findExploreResults } from '../core/explore.js';
import { listGallery } from '../core/gallery.js';
import { generateTest } from '../core/generate.js';
import { runTestFile } from '../core/runner.js';
import { findTestFiles, loadSpec, parseSpec } from '../core/spec.js';
import type { Platform } from '../core/types.js';
import {
  approvePendingVisual,
  listPendingVisuals,
  pendingVisualImagePath,
  rejectPendingVisual,
} from '../core/visual.js';
import { errorMessage } from '../drivers/util.js';
import { editorHtml } from './editor-ui.js';
import { EditorSessions } from './editor-session.js';
import { galleryHtml } from './gallery-ui.js';
import { dashboardHtml } from './ui.js';

export interface ServerOptions {
  port: number;
  testsDir: string;
  cwd?: string;
  /** Listen address. Default 127.0.0.1 (local only). */
  host?: string;
  /** Access token. Default: random token generated for this process. */
  token?: string;
}

export interface RuviServer extends http.Server {
  token: string;
}

interface TestItem {
  file: string;
  abs: string;
  name?: string;
  platform?: string;
  error?: string;
}

const PLATFORMS: Platform[] = ['web', 'android', 'ios', 'desktop', 'electron'];

/** Compare two tokens in constant time (hash first, so lengths always match). */
function tokensEqual(a: string, b: string): boolean {
  if (!a) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function contentType(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.ico') return 'image/x-icon';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.md') return 'text/markdown; charset=utf-8';
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  return 'application/octet-stream';
}

/** Send a file with HTTP Range support, so audio and video can seek in the browser. */
function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string): void {
  const size = fs.statSync(file).size;
  const type = contentType(file);
  const m = req.headers.range ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range.trim()) : null;
  if (m && (m[1] !== '' || m[2] !== '')) {
    let start: number;
    let end: number;
    if (m[1] === '') {
      start = Math.max(0, size - parseInt(m[2], 10));
      end = size - 1;
    } else {
      start = parseInt(m[1], 10);
      end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(file).pipe(res);
}

function readBody(req: http.IncomingMessage, limit = 1_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function listTests(testsDir: string, cwd: string): TestItem[] {
  return findTestFiles(testsDir).map((abs) => {
    const item: TestItem = { file: path.relative(cwd, abs), abs };
    try {
      const spec = loadSpec(abs, undefined, cwd);
      item.name = spec.name;
      item.platform = spec.platform;
    } catch (err) {
      item.error = errorMessage(err);
    }
    return item;
  });
}

function listRuns(runsRoot: string): unknown[] {
  if (!fs.existsSync(runsRoot)) return [];
  const out: unknown[] = [];
  for (const entry of fs.readdirSync(runsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(runsRoot, entry.name, 'result.json');
    try {
      out.push(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      // skip incomplete runs
    }
  }
  return (out as Array<{ startedAt?: string }>).sort((a, b) =>
    String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')),
  );
}

export function startServer(opts: ServerOptions): Promise<RuviServer> {
  const cwd = opts.cwd ?? process.cwd();
  const testsDir = path.resolve(opts.testsDir);
  const host = opts.host ?? '127.0.0.1';
  const accessToken = opts.token ?? crypto.randomBytes(16).toString('hex');
  const runsRoot = path.join(cwd, 'runs');
  const exploresRoot = path.join(cwd, 'explores');
  let queue: Promise<unknown> = Promise.resolve();
  let exploreQueue: Promise<unknown> = Promise.resolve();
  const editorSessions = new EditorSessions();
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') allowedHosts.add(host);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      // Resolve the landing page’s relative media URLs just as a static host would.
      const pathname = decodeURIComponent(url.pathname).replace(/^\/media\//, '/site/media/');
      const method = req.method ?? 'GET';
      const hostHeader = String(req.headers.host ?? '');

      // 1. Host check: stops DNS rebinding and requests that use a foreign host name.
      let hostName = '';
      try {
        hostName = new URL(`http://${hostHeader}`).hostname;
      } catch {
        hostName = '';
      }
      if (!hostName || !allowedHosts.has(hostName)) {
        res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Host not allowed.');
      }

      // 2. State-changing requests: same-origin only, and JSON content type only.
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        const origin = req.headers.origin;
        if (origin) {
          let originHost = '';
          try {
            originHost = new URL(origin).host;
          } catch {
            originHost = '';
          }
          if (!originHost || originHost !== hostHeader) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('Cross-origin request blocked.');
          }
        }
        const hasBody =
          method !== 'DELETE' || Number(req.headers['content-length'] ?? 0) > 0 || !!req.headers['transfer-encoding'];
        const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
        if (hasBody && !contentType.startsWith('application/json')) {
          return sendJson(res, 415, { error: 'Content-Type must be application/json.' });
        }
      }

      // 3. Access token: required for the dashboard, editor, gallery, API, runs and explores.
      const headerToken = Array.isArray(req.headers['x-ruvi-token'])
        ? req.headers['x-ruvi-token'][0]
        : String(req.headers['x-ruvi-token'] ?? '');
      const authHeader = String(req.headers.authorization ?? '');
      const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
      const queryToken = url.searchParams.get('token') ?? '';
      const cookieMatch = /(?:^|;\s*)ruvi_token=([^;]+)/.exec(String(req.headers.cookie ?? ''));
      const cookieToken = cookieMatch ? decodeURIComponent(cookieMatch[1]) : '';
      const requestToken = headerToken || bearer || queryToken || cookieToken;
      const authed = tokensEqual(requestToken, accessToken);
      const publicPath =
        pathname === '/health' ||
        pathname === '/favicon.ico' ||
        pathname === '/landing' ||
        pathname === '/' ||
        pathname.startsWith('/site/');
      if (!publicPath && !authed) {
        if (pathname.startsWith('/api/')) {
          return sendJson(res, 401, { error: 'Unauthorized. Open the dashboard with the token URL printed by "ruvi serve".' });
        }
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Unauthorized. Open the dashboard with the URL (it includes ?token=...) printed by "ruvi serve".');
      }
      const pageHeaders = (extra: Record<string, string | number> = {}) => ({
        'Content-Type': 'text/html; charset=utf-8',
        ...(queryToken && authed ? { 'Set-Cookie': `ruvi_token=${accessToken}; HttpOnly; SameSite=Strict; Path=/` } : {}),
        ...extra,
      });

      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true });
      }

      if ((method === 'GET' || method === 'HEAD') && pathname === '/favicon.ico') {
        // The installed CLI may be serving a project without its own site directory.
        return sendFile(req, res, fileURLToPath(new URL('../../site/favicon.ico', import.meta.url)));
      }

      // The landing website lives at /, the QA dashboard lives at /app.
      if (req.method === 'GET' && (pathname === '/' || pathname === '/landing')) {
        const siteIndex = path.join(cwd, 'site', 'index.html');
        if (fs.existsSync(siteIndex)) {
          const data = fs.readFileSync(siteIndex);
          res.writeHead(200, pageHeaders({ 'Content-Length': data.length }));
          return res.end(data);
        }
        if (!authed) {
          res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Unauthorized. Open the URL with the token printed by "ruvi serve".');
        }
        res.writeHead(200, pageHeaders());
        return res.end(dashboardHtml);
      }

      if (req.method === 'GET' && (pathname === '/app' || pathname === '/dashboard')) {
        res.writeHead(200, pageHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
        return res.end(dashboardHtml);
      }

      // Visual editor for test YAML files in the tests folder.
      if (req.method === 'GET' && (pathname === '/editor' || pathname === '/app/editor')) {
        res.writeHead(200, pageHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
        return res.end(editorHtml);
      }

      // Screenshot gallery: all screenshots from runs and explores.
      if (req.method === 'GET' && (pathname === '/gallery' || pathname === '/app/gallery')) {
        res.writeHead(200, pageHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
        return res.end(galleryHtml);
      }

      if (req.method === 'GET' && pathname === '/api/gallery') {
        return sendJson(res, 200, listGallery(cwd));
      }

      if (req.method === 'GET' && pathname === '/api/visual/pending') {
        return sendJson(res, 200, { pending: listPendingVisuals(cwd) });
      }

      if (req.method === 'GET' && pathname === '/api/visual/image') {
        const id = url.searchParams.get('id') ?? '';
        const file = pendingVisualImagePath(cwd, id);
        if (!file) return sendJson(res, 404, { error: 'Pending visual image not found.' });
        return sendFile(req, res, file);
      }

      if (req.method === 'POST' && (pathname === '/api/visual/approve' || pathname === '/api/visual/reject')) {
        let body: { id?: string; sha256?: string };
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return sendJson(res, 400, { error: `Bad request: ${errorMessage(err)}` });
        }
        const id = typeof body.id === 'string' ? body.id : '';
        if (!/^[A-Za-z0-9._-]+$/.test(id) || id.includes('..')) {
          return sendJson(res, 400, { error: 'Missing or invalid "id".' });
        }
        try {
          if (pathname === '/api/visual/approve') {
            const sha256 = typeof body.sha256 === 'string' ? body.sha256.trim().toLowerCase() : '';
            if (!/^[0-9a-f]{64}$/.test(sha256)) {
              return sendJson(res, 400, {
                error: 'Missing or invalid "sha256". Refresh the pending list and approve the screenshot you reviewed.',
              });
            }
            const meta = approvePendingVisual(cwd, id, sha256);
            return sendJson(res, 200, { ok: true, approved: meta });
          }
          const meta = rejectPendingVisual(cwd, id);
          return sendJson(res, 200, { ok: true, rejected: meta });
        } catch (err) {
          const msg = errorMessage(err);
          const status = /not found/i.test(msg) ? 404 : /changed since review/i.test(msg) ? 409 : 400;
          return sendJson(res, status, { error: msg });
        }
      }

      if (req.method === 'DELETE' && pathname === '/api/gallery') {
        let body: { kind?: string; id?: string };
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return sendJson(res, 400, { error: `Bad request: ${errorMessage(err)}` });
        }
        const kind = body.kind;
        const id = String(body.id ?? '');
        if ((kind !== 'run' && kind !== 'explore') || !/^[A-Za-z0-9._-]+$/.test(id)) {
          return sendJson(res, 400, { error: 'Send {"kind":"run"|"explore","id":"..."}.' });
        }
        const root = kind === 'run' ? runsRoot : exploresRoot;
        const dir = path.join(root, id);
        if (!isInside(root, dir) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
          return sendJson(res, 404, { error: `${kind === 'run' ? 'Run' : 'Explore'} not found: ${id}` });
        }
        fs.rmSync(dir, { recursive: true, force: true });
        return sendJson(res, 200, { ok: true, kind, id });
      }

      if (req.method === 'GET' && pathname === '/api/test') {
        const file = url.searchParams.get('file') ?? '';
        const candidate = path.isAbsolute(file) ? file : path.resolve(cwd, file);
        if (!file || !isInside(testsDir, candidate)) {
          return sendJson(res, 403, { error: 'Test file is outside the tests folder.' });
        }
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
          return sendJson(res, 404, { error: `Test file not found: ${file}` });
        }
        return sendJson(res, 200, {
          file: path.relative(cwd, candidate).split(path.sep).join('/'),
          yaml: fs.readFileSync(candidate, 'utf8'),
        });
      }

      if (req.method === 'PUT' && pathname === '/api/test') {
        let body: { file?: string; yaml?: string; create?: boolean; original?: string };
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return sendJson(res, 400, { error: `Bad request: ${errorMessage(err)}` });
        }
        if (typeof body.file !== 'string' || !body.file.trim()) return sendJson(res, 400, { error: 'Missing "file".' });
        if (typeof body.yaml !== 'string' || !body.yaml.trim()) return sendJson(res, 400, { error: 'Missing "yaml".' });
        if (!/\.(ya?ml|txt)$/i.test(body.file)) return sendJson(res, 400, { error: 'Test file must end with .yaml, .yml, or .txt.' });
        const candidate = path.isAbsolute(body.file) ? body.file : path.resolve(cwd, body.file);
        if (!isInside(testsDir, candidate)) {
          return sendJson(res, 403, { error: 'Test file is outside the tests folder.' });
        }
        const filePath = path.relative(cwd, candidate).split(path.sep).join('/');
        let originalPath = '';
        if (typeof body.original === 'string' && body.original.trim()) {
          const originalAbs = path.isAbsolute(body.original) ? body.original : path.resolve(cwd, body.original);
          if (!isInside(testsDir, originalAbs)) {
            return sendJson(res, 403, { error: 'The original test file is outside the tests folder.' });
          }
          originalPath = path.resolve(originalAbs);
        }
        // A new test must never silently replace an existing file.
        if (body.create === true && fs.existsSync(candidate)) {
          return sendJson(res, 409, { error: `File already exists: ${filePath}. Choose another file name.` });
        }
        // Renaming a saved test must not replace a different test file.
        if (
          body.create !== true &&
          originalPath &&
          path.resolve(candidate) !== originalPath &&
          fs.existsSync(candidate)
        ) {
          return sendJson(res, 409, {
            error: `File already exists: ${filePath}. Choose another name, or open that test to edit it.`,
          });
        }
        let spec;
        try {
          spec = parseSpec(body.yaml, filePath);
        } catch (err) {
          return sendJson(res, 400, { error: errorMessage(err) });
        }
        fs.mkdirSync(path.dirname(candidate), { recursive: true });
        fs.writeFileSync(candidate, body.yaml);
        return sendJson(res, 200, { ok: true, file: filePath, name: spec.name, platform: spec.platform });
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/site/')) {
        const siteRoot = path.join(cwd, 'site');
        const file = path.resolve(siteRoot, pathname.slice('/site/'.length));
        if (!isInside(siteRoot, file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          return res.end('Not found');
        }
        return sendFile(req, res, file);
      }

      if (req.method === 'POST' && pathname === '/api/editor/session') {
        let body: { url?: string };
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return sendJson(res, 400, { error: `Bad request: ${errorMessage(err)}` });
        }
        try {
          return sendJson(res, 200, await editorSessions.open(String(body.url ?? ''), cwd));
        } catch (err) {
          return sendJson(res, 400, { error: errorMessage(err) });
        }
      }

      if (req.method === 'POST' && pathname === '/api/editor/refresh') {
        let body: { id?: string };
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return sendJson(res, 400, { error: `Bad request: ${errorMessage(err)}` });
        }
        try {
          return sendJson(res, 200, { snapshot: await editorSessions.snapshot(String(body.id ?? '')) });
        } catch (err) {
          return sendJson(res, 400, { error: errorMessage(err) });
        }
      }

      if (req.method === 'POST' && pathname === '/api/editor/act') {
        let body: { id?: string; action?: string; selector?: string; text?: string; value?: string; live?: boolean };
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return sendJson(res, 400, { error: `Bad request: ${errorMessage(err)}` });
        }
        try {
          return sendJson(res, 200, await editorSessions.act(String(body.id ?? ''), body));
        } catch (err) {
          return sendJson(res, 400, { error: errorMessage(err) });
        }
      }

      if (req.method === 'DELETE' && pathname === '/api/editor/session') {
        const id = url.searchParams.get('id') ?? '';
        await editorSessions.close(id).catch(() => {});
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        const ai = await aiStatus();
        return sendJson(res, 200, {
          ai,
          testsDir: path.relative(cwd, testsDir) || testsDir,
          cwd,
          gallery: listGallery(cwd).length,
        });
      }

      if (req.method === 'GET' && pathname === '/api/tests') {
        return sendJson(res, 200, listTests(testsDir, cwd));
      }

      if (req.method === 'GET' && pathname === '/api/runs') {
        return sendJson(res, 200, listRuns(runsRoot));
      }

      if (req.method === 'GET' && pathname === '/api/explores') {
        return sendJson(res, 200, findExploreResults(cwd));
      }

      if (req.method === 'GET' && pathname.startsWith('/api/runs/')) {
        const id = pathname.slice('/api/runs/'.length);
        if (!/^[A-Za-z0-9._-]+$/.test(id)) return sendJson(res, 400, { error: 'Bad run id.' });
        const file = path.join(runsRoot, id, 'result.json');
        if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'Run not found.' });
        return sendJson(res, 200, JSON.parse(fs.readFileSync(file, 'utf8')));
      }

      if (req.method === 'POST' && pathname === '/api/run') {
        let body: { file?: string; dryRun?: boolean; video?: boolean; heal?: boolean };
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return sendJson(res, 400, { error: `Bad request: ${errorMessage(err)}` });
        }
        if (!body.file || typeof body.file !== 'string') {
          return sendJson(res, 400, { error: 'Missing "file".' });
        }
        const candidate = path.isAbsolute(body.file) ? body.file : path.resolve(cwd, body.file);
        if (!isInside(testsDir, candidate)) {
          return sendJson(res, 403, { error: 'Test file is outside the tests folder.' });
        }
        if (!fs.existsSync(candidate)) {
          return sendJson(res, 404, { error: `Test file not found: ${body.file}` });
        }

        // Run one test at a time to keep device and browser use safe.
        const job = queue.then(async () => {
          const { spec, runs } = await runTestFile(candidate, {
            cwd,
            dryRun: !!body.dryRun,
            video: !!body.video,
            heal: !!body.heal,
          });
          if (runs.length === 1) return runs[0];
          const failedRun = runs.find((r) => r.status !== 'passed');
          const shown = failedRun ?? runs[0];
          return {
            ...shown,
            name: spec.name,
            status: failedRun ? 'failed' : 'passed',
            startedAt: runs[0].startedAt,
            endedAt: runs[runs.length - 1].endedAt,
            durationMs: runs.reduce((sum, r) => sum + r.durationMs, 0),
            runs,
            cases: runs.map((r) => ({
              caseLabel: r.caseLabel,
              name: r.name,
              status: r.status,
              runId: r.id,
              ...(r.error || r.steps.find((s) => s.status === 'failed')?.error
                ? { error: r.error ?? r.steps.find((s) => s.status === 'failed')?.error }
                : {}),
            })),
          };
        });
        queue = job.catch(() => undefined);
        try {
          const result = await job;
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, 400, { error: errorMessage(err) });
        }
      }

      if (req.method === 'POST' && pathname === '/api/explore') {
        let body: {
          url?: string;
          brief?: string;
          platform?: string;
          maxCases?: number;
          maxSteps?: number;
          dryRun?: boolean;
          saveTests?: boolean;
        };
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return sendJson(res, 400, { error: `Bad request: ${errorMessage(err)}` });
        }
        if (typeof body.brief !== 'string' || !body.brief.trim()) {
          return sendJson(res, 400, { error: 'A brief is required: say what the agent should try.' });
        }
        const platform = (body.platform ?? 'web') as Platform;
        if (!PLATFORMS.includes(platform)) {
          return sendJson(res, 400, { error: `Unknown platform: ${body.platform}` });
        }
        if (platform === 'web' && !body.url) {
          return sendJson(res, 400, { error: 'A URL is required for web explore.' });
        }
        if (platform === 'web' && body.url && !isHttpUrl(String(body.url))) {
          return sendJson(res, 400, { error: 'The URL must start with http:// or https://.' });
        }
        const target = exploreTarget(platform, body.url);
        const job = exploreQueue.then(() =>
          explore({
            platform,
            target,
            brief: body.brief!,
            maxCases: typeof body.maxCases === 'number' && body.maxCases > 0 ? Math.min(20, body.maxCases) : 5,
            maxSteps: typeof body.maxSteps === 'number' && body.maxSteps > 0 ? Math.min(25, body.maxSteps) : 8,
            dryRun: !!body.dryRun,
            saveTests: !!body.saveTests,
            testsDir,
            cwd,
          }),
        );
        exploreQueue = job.catch(() => undefined);
        try {
          return sendJson(res, 200, await job);
        } catch (err) {
          return sendJson(res, 400, { error: errorMessage(err) });
        }
      }

      if (req.method === 'POST' && pathname === '/api/generate') {
        let body: { url?: string; brief?: string; out?: string; name?: string };
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return sendJson(res, 400, { error: `Bad request: ${errorMessage(err)}` });
        }
        if (typeof body.url !== 'string' || !body.url.trim()) {
          return sendJson(res, 400, { error: 'A URL is required.' });
        }
        if (!isHttpUrl(body.url)) {
          return sendJson(res, 400, { error: 'The URL must start with http:// or https://.' });
        }
        if (body.out !== undefined) {
          if (typeof body.out !== 'string' || !body.out.trim()) {
            return sendJson(res, 400, { error: '"out" must be a .yaml path inside the tests folder.' });
          }
          const outFile = path.isAbsolute(body.out) ? body.out : path.resolve(cwd, body.out);
          if (!isInside(testsDir, outFile) || !/\.ya?ml$/i.test(outFile)) {
            return sendJson(res, 403, { error: 'The output file must be a .yaml file inside the tests folder.' });
          }
        }
        try {
          const result = await generateTest({
            url: body.url,
            brief: body.brief,
            name: body.name,
            out: body.out,
            cwd,
            testsDir: path.relative(cwd, testsDir) || '.',
            confineOutTo: testsDir,
          });
          return sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          return sendJson(res, 400, { error: errorMessage(err) });
        }
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && (pathname.startsWith('/runs/') || pathname.startsWith('/explores/'))) {
        const isRuns = pathname.startsWith('/runs/');
        const root = isRuns ? runsRoot : exploresRoot;
        const rel = isRuns ? pathname.slice('/runs/'.length) : pathname.slice('/explores/'.length);
        const file = path.resolve(root, rel);
        if (!isInside(root, file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          return res.end('Not found');
        }
        return sendFile(req, res, file);
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    } catch (err) {
      sendJson(res, 500, { error: errorMessage(err) });
    }
  });

  server.on('close', () => {
    void editorSessions.closeAll();
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, host, () => {
      (server as RuviServer).token = accessToken;
      resolve(server as RuviServer);
    });
  });
}
