import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { errorMessage, sleep } from '../drivers/util.js';

/**
 * Local test inbox: a tiny SMTP server (for your app to send mail to) plus a
 * small HTTP API (used by the `email` and `sms` test steps).
 *
 * Start it with: ruvi inbox
 * Defaults: SMTP on 127.0.0.1:1025, HTTP on 127.0.0.1:8025.
 */

export interface InboxEmail {
  id: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  receivedAt: string;
  raw: string;
}

export interface InboxSms {
  id: string;
  from: string;
  to: string;
  text: string;
  receivedAt: string;
}

export interface InboxOptions {
  smtpPort?: number;
  httpPort?: number;
  host?: string;
  onEmail?: (message: InboxEmail) => void;
  onSms?: (message: InboxSms) => void;
}

export interface InboxServer {
  emails: InboxEmail[];
  sms: InboxSms[];
  smtpPort: number;
  httpPort: number;
  host: string;
  url: string;
  close(): Promise<void>;
}

export const DEFAULT_INBOX_URL = 'http://127.0.0.1:8025';

export function inboxUrl(): string {
  return (process.env.RUVI_INBOX_URL || DEFAULT_INBOX_URL).replace(/\/+$/, '');
}

function decodeQuotedPrintable(s: string): string {
  return s.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function extractLinks(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) out.push(m[1]);
  return out;
}

function htmlToText(html: string): string {
  const links = extractLinks(html);
  const base = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
  const extra = links.filter((l) => !base.includes(l));
  return extra.length > 0 ? `${base}\n${extra.join('\n')}` : base;
}

function decodeHeader(value: string): string {
  return value
    .replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (_, _charset: string, enc: string, data: string) => {
      if (enc.toLowerCase() === 'b') {
        try {
          return Buffer.from(data, 'base64').toString('utf8');
        } catch {
          return data;
        }
      }
      return decodeQuotedPrintable(data.replace(/_/g, ' '));
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeBody(body: string, encoding: string): string {
  const t = body.trim();
  if (encoding === 'base64') {
    try {
      return Buffer.from(t.replace(/\s+/g, ''), 'base64').toString('utf8');
    } catch {
      return t;
    }
  }
  if (encoding === 'quoted-printable') return decodeQuotedPrintable(t);
  return t;
}

function parseHeaders(text: string): { headers: Record<string, string>; contentType: string } {
  const headers: Record<string, string> = {};
  let lastKey = '';
  for (const line of text.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && lastKey) {
      headers[lastKey] += ` ${line.trim()}`;
      continue;
    }
    const m = line.match(/^([A-Za-z-]+):\s*(.*)$/);
    if (m) {
      lastKey = m[1].toLowerCase();
      headers[lastKey] = m[2].trim();
    }
  }
  return { headers, contentType: (headers['content-type'] ?? 'text/plain').toLowerCase() };
}

/** Parse a raw RFC 822 message into an InboxEmail. Tolerates simple plain, HTML, and multipart mail. */
export function parseEmail(raw: string, envelopeFrom = '', envelopeTo: string[] = []): InboxEmail {
  const crlf = raw.indexOf('\r\n\r\n');
  const lf = raw.indexOf('\n\n');
  let sep = -1;
  let sepLen = 0;
  if (crlf >= 0 && (lf < 0 || crlf < lf)) {
    sep = crlf;
    sepLen = 4;
  } else if (lf >= 0) {
    sep = lf;
    sepLen = 2;
  }
  const head = sep >= 0 ? raw.slice(0, sep) : raw;
  const bodyRaw = sep >= 0 ? raw.slice(sep + sepLen) : '';
  const { headers, contentType } = parseHeaders(head);

  let text = '';
  let html = '';
  const boundaryMatch = headers['content-type']?.match(/boundary="?([^";]+)"?/i);
  if (contentType.startsWith('multipart/') && boundaryMatch) {
    const boundary = `--${boundaryMatch[1]}`;
    for (const part of bodyRaw.split(boundary)) {
      const p = part.replace(/^\r?\n/, '');
      if (!p.trim() || p.trim() === '--') continue;
      const psep = p.search(/\r?\n\r?\n/);
      if (psep < 0) continue;
      const phead = p.slice(0, psep);
      const pbody = p
        .slice(psep)
        .replace(/^\r?\n\r?\n/, '')
        .replace(/\r?\n--\s*$/, '');
      const pct = (phead.match(/content-type:\s*([^;\r\n]+)/i)?.[1] ?? 'text/plain').toLowerCase();
      const penc = (phead.match(/content-transfer-encoding:\s*([^\r\n]+)/i)?.[1] ?? '').trim().toLowerCase();
      const decoded = decodeBody(pbody, penc);
      if (pct.includes('text/html')) html += decoded;
      else if (!text) text += decoded;
    }
  } else {
    const decoded = decodeBody(bodyRaw, (headers['content-transfer-encoding'] ?? '').toLowerCase());
    if (contentType.includes('text/html')) html = decoded;
    else text = decoded;
  }
  if (!text.trim() && html) text = htmlToText(html);
  else if (html && text.trim()) {
    const links = extractLinks(html).filter((l) => !text.includes(l));
    if (links.length > 0) text += `\n${links.join('\n')}`;
  }

  const fromHeader = headers['from'] ?? '';
  const toHeader = headers['to'] ? [headers['to']] : [];
  return {
    id: crypto.randomUUID(),
    from: envelopeFrom || fromHeader,
    to: envelopeTo.length > 0 ? envelopeTo : toHeader,
    subject: decodeHeader(headers['subject'] ?? ''),
    text: text.trim(),
    html,
    receivedAt: new Date().toISOString(),
    raw,
  };
}

function extractAddress(line: string): string {
  const angle = line.match(/<([^>]+)>/);
  if (angle) return angle[1].trim();
  const rest = line.slice(line.indexOf(':') + 1).trim();
  return rest.replace(/^TO:/i, '').trim();
}

function listen(server: net.Server | http.Server, port: number, host: string, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      reject(
        new Error(
          `Cannot start the ${what} server on ${host}:${port}: ${err.code === 'EADDRINUSE' ? 'the port is already in use (is another "ruvi inbox" running?)' : err.message}`,
        ),
      );
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
}

function serverPort(server: net.Server | http.Server): number {
  const addr = server.address();
  return addr && typeof addr === 'object' ? addr.port : 0;
}

/** Start the SMTP + HTTP inbox servers. */
const MAX_KEPT = 500;

/** Keep the inbox memory bounded: drop the oldest messages. */
function keepLast<T>(list: T[]): void {
  if (list.length > MAX_KEPT) list.splice(0, list.length - MAX_KEPT);
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

/** Extra header for the inbox HTTP API when RUVI_INBOX_TOKEN is set. */
export function inboxHeaders(): Record<string, string> {
  const token = (process.env.RUVI_INBOX_TOKEN || '').trim();
  return token ? { 'x-ruvi-inbox-token': token } : {};
}

/** Compare two tokens in constant time (hash first, so lengths always match). */
function tokensEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** Start the SMTP + HTTP inbox servers. */
export async function startInbox(opts: InboxOptions = {}): Promise<InboxServer> {
  const host = opts.host ?? '127.0.0.1';
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') allowedHosts.add(host);
  const MAX_BODY_BYTES = 200_000;
  const smtpPortWanted = opts.smtpPort ?? 1025;
  const httpPortWanted = opts.httpPort ?? 8025;
  const token = (process.env.RUVI_INBOX_TOKEN || '').trim();
  if (!isLoopbackHost(host) && !token) {
    throw new Error('Binding the inbox to a non-local host needs RUVI_INBOX_TOKEN (a shared secret). Set it, or use the default 127.0.0.1.');
  }
  const emails: InboxEmail[] = [];
  const sms: InboxSms[] = [];

  const httpServer = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://localhost');
    const send = (status: number, body: unknown) => {
      const t = JSON.stringify(body);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(t) });
      res.end(t);
    };
    const refuse = (status: number, message: string) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(message);
    };
    const method = req.method ?? 'GET';
    const hostHeader = String(req.headers.host ?? '');

    // 1. Host check: stops DNS rebinding and requests that use a foreign host name.
    let hostUrl: URL | undefined;
    try {
      hostUrl = new URL(`http://${hostHeader}`);
    } catch {
      hostUrl = undefined;
    }
    if (!hostUrl || !allowedHosts.has(hostUrl.hostname)) {
      return refuse(421, 'Host not allowed.');
    }

    // 2. State-changing requests: same-origin only. Webhook providers and the CLI send no Origin.
    const hasBody =
      method !== 'DELETE' || Number(req.headers['content-length'] ?? 0) > 0 || !!req.headers['transfer-encoding'];
    const mime = String(req.headers['content-type'] ?? '').toLowerCase().split(';')[0].trim();
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const origin = req.headers.origin;
      if (origin) {
        let originHost = '';
        try {
          originHost = new URL(origin).host.toLowerCase();
        } catch {
          originHost = '';
        }
        if (!originHost || originHost !== hostUrl.host.toLowerCase()) {
          return refuse(403, 'Cross-origin request blocked.');
        }
      }
      // JSON posts need application/json. Mailgun, SendGrid and Twilio form posts use urlencoded forms.
      if (hasBody && mime !== 'application/json' && mime !== 'application/x-www-form-urlencoded') {
        return send(415, { error: 'Content-Type must be application/json or application/x-www-form-urlencoded.' });
      }
    }

    // 3. Access token, when RUVI_INBOX_TOKEN is set.
    if (token && !tokensEqual(String(req.headers['x-ruvi-inbox-token'] ?? ''), token)) {
      return send(401, { error: 'Missing or wrong x-ruvi-inbox-token header.' });
    }
    // Accept JSON and form posts, so real email/SMS gateways (Mailgun, SendGrid,
    // Twilio and similar) can forward messages to this inbox.
    const readFields = (): Promise<Record<string, unknown> | 'too_large'> =>
      new Promise((resolve) => {
        let size = 0;
        let done = false;
        const chunks: Buffer[] = [];
        const finish = (value: Record<string, unknown> | 'too_large') => {
          if (done) return;
          done = true;
          resolve(value);
        };
        req.on('data', (c: Buffer) => {
          if (done) return;
          size += c.length;
          if (size > MAX_BODY_BYTES) {
            chunks.length = 0;
            finish('too_large');
            req.resume();
            return;
          }
          chunks.push(c);
        });
        req.on('end', () => {
          if (done) return;
          const raw = Buffer.concat(chunks).toString('utf8');
          if (mime === 'application/x-www-form-urlencoded') {
            finish(Object.fromEntries(new URLSearchParams(raw)));
            return;
          }
          try {
            const parsed = JSON.parse(raw || '{}');
            finish(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {});
          } catch {
            finish({});
          }
        });
        req.on('error', () => finish({}));
      });

    if (req.method === 'GET' && u.pathname === '/health') {
      return send(200, { ok: true, emails: emails.length, sms: sms.length });
    }
    if (req.method === 'GET' && u.pathname === '/api/messages') {
      const to = (u.searchParams.get('to') ?? '').toLowerCase();
      const subject = (u.searchParams.get('subject') ?? '').toLowerCase();
      const list = emails.filter(
        (m) =>
          (!to || m.to.some((t) => t.toLowerCase().includes(to))) &&
          (!subject || m.subject.toLowerCase().includes(subject)),
      );
      return send(200, { messages: list });
    }
    if (req.method === 'POST' && (u.pathname === '/api/messages' || u.pathname === '/email')) {
      void readFields().then((body) => {
        if (body === 'too_large') {
          return send(413, { error: `Request body is too large. The limit is ${MAX_BODY_BYTES} bytes.` });
        }
        let from = String(body.from ?? body.sender ?? body.From ?? '');
        let toList: string[] = [];
        const toRaw = body.to ?? body.recipient ?? body.To ?? '';
        if (Array.isArray(toRaw)) toList = toRaw.map(String);
        else if (typeof toRaw === 'string' && toRaw.trim()) toList = toRaw.split(',').map((s) => s.trim()).filter(Boolean);
        if (typeof body.envelope === 'string') {
          try {
            const env = JSON.parse(body.envelope) as { from?: string; to?: unknown };
            if (env.from && !from) from = String(env.from);
            if (env.to && toList.length === 0) toList = Array.isArray(env.to) ? env.to.map(String) : [String(env.to)];
          } catch {
            // not a Mailgun envelope
          }
        }
        const subject = String(body.subject ?? body.Subject ?? '');
        const html = typeof body.html === 'string' ? body.html : typeof body['body-html'] === 'string' ? body['body-html'] : '';
        const candidate = [body.text, body['body-plain'], body['stripped-text'], body.Body, body.message, html]
          .find((v): v is string => typeof v === 'string' && v.trim() !== '');
        const text = candidate ?? '';
        if (!text && !subject) {
          return send(400, { error: 'Missing email content. Send JSON {"from":"...","to":"...","subject":"...","text":"..."} or a form from your email provider.' });
        }
        const entry: InboxEmail = {
          id: crypto.randomUUID(),
          from,
          to: toList,
          subject,
          text: text.trim() || htmlToText(html),
          html,
          receivedAt: new Date().toISOString(),
          raw: JSON.stringify(body),
        };
        emails.push(entry);
        keepLast(emails);
        opts.onEmail?.(entry);
        return send(201, { ok: true, id: entry.id });
      });
      return;
    }
    if (req.method === 'DELETE' && u.pathname === '/api/messages') {
      emails.length = 0;
      return send(200, { ok: true });
    }
    if (req.method === 'GET' && u.pathname === '/api/sms') {
      const from = (u.searchParams.get('from') ?? '').toLowerCase();
      const list = sms.filter((m) => !from || m.from.toLowerCase().includes(from));
      return send(200, { messages: list });
    }
    if (req.method === 'DELETE' && u.pathname === '/api/sms') {
      sms.length = 0;
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && (u.pathname === '/api/sms' || u.pathname === '/sms')) {
      void readFields().then((body) => {
        if (body === 'too_large') {
          return send(413, { error: `Request body is too large. The limit is ${MAX_BODY_BYTES} bytes.` });
        }
        const pick = (v: unknown) => (typeof v === 'string' ? v : '');
        const text = pick(body.text) || pick(body.body) || pick(body.Body) || pick(body.message);
        if (!text) return send(400, { error: 'Missing "text" (or a gateway field such as "Body"). Example: {"from":"+15550100","to":"+15550101","text":"Code 123456"}' });
        const entry: InboxSms = {
          id: crypto.randomUUID(),
          from: pick(body.from) || pick(body.From),
          to: pick(body.to) || pick(body.To),
          text,
          receivedAt: new Date().toISOString(),
        };
        sms.push(entry);
        keepLast(sms);
        opts.onSms?.(entry);
        return send(201, { ok: true, id: entry.id });
      });
      return;
    }
    return send(404, { error: 'Not found. Try GET /health, GET /api/messages, POST /api/sms.' });
  });

  const smtpServer = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let dataLines: string[] = [];
    let mailFrom = '';
    let rcpt: string[] = [];
    socket.write('220 ruvi-inbox ESMTP\r\n');

    const handleLine = (line: string) => {
      if (inData) {
        if (line === '.') {
          inData = false;
          const message = parseEmail(dataLines.join('\r\n'), mailFrom, rcpt);
          emails.push(message);
          keepLast(emails);
          opts.onEmail?.(message);
          dataLines = [];
          mailFrom = '';
          rcpt = [];
          socket.write('250 OK\r\n');
        } else {
          dataLines.push(line.startsWith('..') ? line.slice(1) : line);
        }
        return;
      }
      const upper = line.toUpperCase();
      if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
        socket.write('250 ruvi-inbox\r\n');
      } else if (upper.startsWith('MAIL FROM')) {
        mailFrom = extractAddress(line);
        socket.write('250 OK\r\n');
      } else if (upper.startsWith('RCPT TO')) {
        rcpt.push(extractAddress(line));
        socket.write('250 OK\r\n');
      } else if (upper === 'DATA') {
        inData = true;
        dataLines = [];
        socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
      } else if (upper === 'RSET') {
        mailFrom = '';
        rcpt = [];
        socket.write('250 OK\r\n');
      } else if (upper === 'NOOP' || upper === 'RSET ') {
        socket.write('250 OK\r\n');
      } else if (upper === 'QUIT') {
        socket.write('221 Bye\r\n');
        socket.end();
      } else {
        socket.write('502 Command not implemented\r\n');
      }
    };

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let idx = buffer.indexOf('\n');
      while (idx >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        try {
          handleLine(line);
        } catch {
          socket.write('451 Local error\r\n');
        }
        idx = buffer.indexOf('\n');
      }
    });
    socket.on('error', () => {
      // client went away; nothing to clean up
    });
  });

  await listen(httpServer, httpPortWanted, host, 'inbox HTTP');
  try {
    await listen(smtpServer, smtpPortWanted, host, 'inbox SMTP');
  } catch (err) {
    httpServer.close();
    throw err;
  }
  const httpPort = serverPort(httpServer);
  const smtpPort = serverPort(smtpServer);
  return {
    emails,
    sms,
    smtpPort,
    httpPort,
    host,
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${httpPort}`,
    async close() {
      await new Promise<void>((resolve) => smtpServer.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

export interface WaitEmailOptions {
  to?: string;
  from?: string;
  subject?: string;
  regex?: string;
  timeoutMs?: number;
  url?: string;
  /** Only accept messages received at or after this time (ms since epoch). */
  since?: number;
}

export interface WaitEmailResult {
  message: InboxEmail;
  /** The regex capture, or the whole message text when no regex is given. */
  value: string;
}

function inboxUnreachable(url: string): Error {
  return new Error(
    `Cannot reach the RUVI inbox at ${url}. Start it in another terminal with: ruvi inbox (or set RUVI_INBOX_URL to your inbox).`,
  );
}

/** Wait for an email in the inbox that matches the filters (and the regex, when given). */
export async function waitForEmail(opts: WaitEmailOptions = {}): Promise<WaitEmailResult> {
  const url = opts.url ?? inboxUrl();
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const deadline = Date.now() + timeoutMs;
  let pattern: RegExp | undefined;
  if (opts.regex) {
    try {
      pattern = new RegExp(opts.regex);
    } catch {
      throw new Error(`Invalid email regex: ${opts.regex}`);
    }
  }
  let connectionError = false;
  const notBefore = opts.since !== undefined ? opts.since - 2000 : undefined;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/messages`, { headers: inboxHeaders(), signal: AbortSignal.timeout(1500) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      connectionError = false;
      const data = (await res.json()) as { messages?: InboxEmail[] };
      for (const m of data.messages ?? []) {
        if (notBefore !== undefined && Date.parse(m.receivedAt) < notBefore) continue;
        if (opts.to && !m.to.some((t) => t.toLowerCase().includes(opts.to!.toLowerCase()))) continue;
        if (opts.from && !m.from.toLowerCase().includes(opts.from.toLowerCase())) continue;
        if (opts.subject && !m.subject.toLowerCase().includes(opts.subject.toLowerCase())) continue;
        if (pattern) {
          const hit = m.text.match(pattern);
          if (!hit) continue;
          return { message: m, value: hit[1] ?? hit[0] };
        }
        return { message: m, value: m.text };
      }
    } catch (err) {
      const msg = errorMessage(err);
      connectionError = /fetch failed|ECONNREFUSED|ECONNRESET|HTTP 5/i.test(msg);
      if (!connectionError) throw err;
    }
    await sleep(200);
  }
  if (connectionError) throw inboxUnreachable(url);
  const filters = [opts.to ? `to "${opts.to}"` : '', opts.subject ? `subject "${opts.subject}"` : '', opts.regex ? `regex /${opts.regex}/` : '']
    .filter(Boolean)
    .join(', ');
  throw new Error(`No matching email arrived within ${timeoutMs} ms${filters ? ` (${filters})` : ''}.`);
}

export interface WaitSmsOptions {
  from?: string;
  regex?: string;
  timeoutMs?: number;
  url?: string;
  /** Only accept messages received at or after this time (ms since epoch). */
  since?: number;
}

export interface WaitSmsResult {
  message: InboxSms;
  value: string;
}

/** Wait for an SMS in the inbox (POST one to /api/sms from your SMS gateway) that matches. */
export async function waitForSms(opts: WaitSmsOptions = {}): Promise<WaitSmsResult> {
  const url = opts.url ?? inboxUrl();
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const deadline = Date.now() + timeoutMs;
  let pattern: RegExp | undefined;
  if (opts.regex) {
    try {
      pattern = new RegExp(opts.regex);
    } catch {
      throw new Error(`Invalid SMS regex: ${opts.regex}`);
    }
  }
  let connectionError = false;
  const notBefore = opts.since !== undefined ? opts.since - 2000 : undefined;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/sms`, { headers: inboxHeaders(), signal: AbortSignal.timeout(1500) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      connectionError = false;
      const data = (await res.json()) as { messages?: InboxSms[] };
      for (const m of data.messages ?? []) {
        if (notBefore !== undefined && Date.parse(m.receivedAt) < notBefore) continue;
        if (opts.from && !m.from.toLowerCase().includes(opts.from.toLowerCase())) continue;
        if (pattern) {
          const hit = m.text.match(pattern);
          if (!hit) continue;
          return { message: m, value: hit[1] ?? hit[0] };
        }
        return { message: m, value: m.text };
      }
    } catch (err) {
      const msg = errorMessage(err);
      connectionError = /fetch failed|ECONNREFUSED|ECONNRESET|HTTP 5/i.test(msg);
      if (!connectionError) throw err;
    }
    await sleep(200);
  }
  if (connectionError) throw inboxUnreachable(url);
  const filters = [opts.from ? `from "${opts.from}"` : '', opts.regex ? `regex /${opts.regex}/` : ''].filter(Boolean).join(', ');
  throw new Error(`No matching SMS arrived within ${timeoutMs} ms${filters ? ` (${filters})` : ''}.`);
}
