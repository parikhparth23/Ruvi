import { errorMessage, sleep } from '../drivers/util.js';
import {
  inboxUrl,
  parseEmail,
  waitForEmail,
  waitForSms,
  type InboxEmail,
  type InboxSms,
  type InboxSms as SmsMessage,
  type WaitEmailOptions,
  type WaitEmailResult,
  type WaitSmsOptions,
  type WaitSmsResult,
} from './inbox.js';

/**
 * Email and SMS providers for the `email` and `sms` steps.
 *
 * Default (local): the RUVI inbox from `ruvi inbox` (or your own webhook
 * receiver, see POST /api/messages and POST /api/sms on that server).
 *
 * Real providers (set in .env):
 * - Email, IMAP mailbox:  RUVI_EMAIL_PROVIDER=imap
 *     RUVI_IMAP_HOST, RUVI_IMAP_PORT (default 993), RUVI_IMAP_USER,
 *     RUVI_IMAP_PASS, RUVI_IMAP_TLS (true/false), RUVI_IMAP_MAILBOX (default INBOX)
 * - Email, MailSlurp:     RUVI_EMAIL_PROVIDER=mailslurp
 *     RUVI_MAILSLURP_API_KEY, RUVI_MAILSLURP_INBOX_ID
 *     (optional RUVI_MAILSLURP_BASE_URL, default https://api.mailslurp.com)
 * - SMS, Twilio:          RUVI_SMS_PROVIDER=twilio
 *     RUVI_TWILIO_ACCOUNT_SID, RUVI_TWILIO_AUTH_TOKEN
 *     (optional RUVI_TWILIO_TO = your Twilio number that receives the SMS)
 */

export type EmailProviderName = 'local' | 'imap' | 'mailslurp';
export type SmsProviderName = 'local' | 'twilio';

export function emailProvider(): EmailProviderName {
  const v = (process.env.RUVI_EMAIL_PROVIDER || 'local').trim().toLowerCase();
  return v === 'imap' || v === 'mailslurp' ? v : 'local';
}

export function smsProvider(): SmsProviderName {
  return (process.env.RUVI_SMS_PROVIDER || 'local').trim().toLowerCase() === 'twilio' ? 'twilio' : 'local';
}

/** Human-readable provider state for `ruvi doctor`. */
export function providerStatus(): { email: string; sms: string; missing: string[] } {
  const missing: string[] = [];
  const ep = emailProvider();
  const sp = smsProvider();
  let email = `local inbox (${inboxUrl()})`;
  if (ep === 'mailslurp') {
    const need = ['RUVI_MAILSLURP_API_KEY', 'RUVI_MAILSLURP_INBOX_ID'].filter((k) => !process.env[k]);
    missing.push(...need);
    email = `MailSlurp inbox ${process.env.RUVI_MAILSLURP_INBOX_ID ?? '(no inbox id)'}`;
  } else if (ep === 'imap') {
    const need = ['RUVI_IMAP_HOST', 'RUVI_IMAP_USER', 'RUVI_IMAP_PASS'].filter((k) => !process.env[k]);
    missing.push(...need);
    email = `IMAP ${process.env.RUVI_IMAP_USER ?? '(no user)'} at ${process.env.RUVI_IMAP_HOST ?? '(no host)'}`;
  }
  let sms = `local inbox (${inboxUrl()})`;
  if (sp === 'twilio') {
    const need = ['RUVI_TWILIO_ACCOUNT_SID', 'RUVI_TWILIO_AUTH_TOKEN'].filter((k) => !process.env[k]);
    missing.push(...need);
    sms = `Twilio account ${process.env.RUVI_TWILIO_ACCOUNT_SID ?? '(no account sid)'}`;
  }
  return { email, sms, missing };
}

function matchEmail(mail: InboxEmail, opts: WaitEmailOptions, pattern?: RegExp): string | undefined {
  // Ignore old messages: an OTP step must wait for a message that arrives after the step starts.
  if (opts.since !== undefined) {
    const at = Date.parse(mail.receivedAt);
    if (Number.isFinite(at) && at < opts.since - 2000) return undefined;
  }
  if (opts.to && !mail.to.some((t) => t.toLowerCase().includes(opts.to!.toLowerCase()))) return undefined;
  if (opts.from && !mail.from.toLowerCase().includes(opts.from.toLowerCase())) return undefined;
  if (opts.subject && !mail.subject.toLowerCase().includes(opts.subject.toLowerCase())) return undefined;
  if (pattern) {
    const hit = mail.text.match(pattern);
    return hit ? hit[1] ?? hit[0] : undefined;
  }
  return mail.text;
}

function parsePattern(regex: string | undefined, what: string): RegExp | undefined {
  if (!regex) return undefined;
  try {
    return new RegExp(regex);
  } catch {
    throw new Error(`Invalid ${what} regex: ${regex}`);
  }
}

function asAddress(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return String(o.address ?? o.emailAddress ?? o.email ?? o.value ?? '');
  }
  return '';
}

async function waitForMailSlurp(opts: WaitEmailOptions): Promise<WaitEmailResult> {
  const key = (process.env.RUVI_MAILSLURP_API_KEY || '').trim();
  const inboxId = (process.env.RUVI_MAILSLURP_INBOX_ID || '').trim();
  if (!key || !inboxId) {
    throw new Error(
      'RUVI_EMAIL_PROVIDER=mailslurp needs RUVI_MAILSLURP_API_KEY and RUVI_MAILSLURP_INBOX_ID. Set them in .env (see .env.example).',
    );
  }
  const base = (process.env.RUVI_MAILSLURP_BASE_URL || 'https://api.mailslurp.com').replace(/\/+$/, '');
  const headers = { 'x-api-key': key };
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const deadline = Date.now() + timeoutMs;
  const pattern = parsePattern(opts.regex, 'email');
  const cache = new Map<string, InboxEmail>();
  while (Date.now() < deadline) {
    const res = await fetch(`${base}/api/v1/inboxes/${encodeURIComponent(inboxId)}/emails?size=20&sort=DESC`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`MailSlurp answered HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}. Check RUVI_MAILSLURP_API_KEY and RUVI_MAILSLURP_INBOX_ID.`);
    }
    const data = (await res.json().catch(() => ({}))) as unknown;
    const list: Array<Record<string, unknown>> = Array.isArray(data)
      ? (data as Array<Record<string, unknown>>)
      : Array.isArray((data as { content?: unknown }).content)
        ? ((data as { content: Array<Record<string, unknown>> }).content)
        : [];
    for (const summary of list) {
      const id = String(summary.id ?? '');
      if (!id) continue;
      let mail = cache.get(id);
      if (!mail) {
        let full: Record<string, unknown> = summary;
        try {
          const fullRes = await fetch(`${base}/api/v1/emails/${encodeURIComponent(id)}?decode=true`, {
            headers,
            signal: AbortSignal.timeout(10_000),
          });
          if (fullRes.ok) full = { ...summary, ...((await fullRes.json()) as Record<string, unknown>) };
        } catch {
          // fall back to the summary fields
        }
        const toRaw = full.to ?? summary.to ?? [];
        const to = (Array.isArray(toRaw) ? toRaw : [toRaw]).map(asAddress).filter(Boolean);
        mail = {
          id,
          from: asAddress(full.from ?? summary.from),
          to,
          subject: String(full.subject ?? summary.subject ?? ''),
          text: String(full.text ?? full.body ?? ''),
          html: String(full.html ?? ''),
          receivedAt: String(full.createdAt ?? summary.createdAt ?? new Date().toISOString()),
          raw: JSON.stringify(full),
        };
        cache.set(id, mail);
      }
      const value = matchEmail(mail, opts, pattern);
      if (value !== undefined) return { message: mail, value };
    }
    await sleep(1000);
  }
  throw new Error(`No matching email arrived in MailSlurp inbox ${inboxId} within ${timeoutMs} ms.`);
}

interface ImapFlowLike {
  connect(): Promise<void>;
  getMailboxLock(mailbox: string): Promise<{ release(): void }>;
  search(query: Record<string, unknown>, opts: { uid: boolean }): Promise<number[] | false>;
  fetch(range: string, query: Record<string, unknown>, opts: { uid: boolean }): AsyncIterable<{ source?: Buffer }>;
  logout(): Promise<void>;
  close?(): void;
}

async function waitForImap(opts: WaitEmailOptions): Promise<WaitEmailResult> {
  const host = (process.env.RUVI_IMAP_HOST || '').trim();
  const user = (process.env.RUVI_IMAP_USER || '').trim();
  const pass = process.env.RUVI_IMAP_PASS || '';
  if (!host || !user || !pass) {
    throw new Error(
      'RUVI_EMAIL_PROVIDER=imap needs RUVI_IMAP_HOST, RUVI_IMAP_USER, and RUVI_IMAP_PASS (an app password works for Gmail and many providers). Set them in .env.',
    );
  }
  const port = Number(process.env.RUVI_IMAP_PORT || '993');
  const secure = process.env.RUVI_IMAP_TLS ? process.env.RUVI_IMAP_TLS !== 'false' : port === 993;
  const mailbox = (process.env.RUVI_IMAP_MAILBOX || 'INBOX').trim() || 'INBOX';
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const deadline = Date.now() + timeoutMs;
  const pattern = parsePattern(opts.regex, 'email');
  let ImapFlowCtor: new (config: Record<string, unknown>) => ImapFlowLike;
  try {
    const mod = (await import('imapflow')) as unknown as { ImapFlow?: ImapFlowLike extends never ? never : new (c: Record<string, unknown>) => ImapFlowLike };
    if (typeof mod.ImapFlow !== 'function') throw new Error('missing export');
    ImapFlowCtor = mod.ImapFlow;
  } catch {
    throw new Error('IMAP email needs the "imapflow" package. Run: npm install imapflow');
  }

  while (Date.now() < deadline) {
    const client = new ImapFlowCtor({
      host,
      port,
      secure,
      auth: { user, pass },
      logger: false,
      socketTimeout: 20_000,
      greetingTimeout: 15_000,
      connectionTimeout: 15_000,
    });
    try {
      await client.connect();
    } catch (err) {
      const text = errorMessage(err);
      await Promise.resolve(client.close?.()).catch?.(() => {});
      if (/auth|login|credential|password|AUTHENTICATIONFAILED/i.test(text)) {
        throw new Error(`IMAP login failed for ${user}@${host}: ${text}. For Gmail, use an app password with IMAP enabled.`);
      }
      throw new Error(`Cannot connect to the IMAP server ${host}:${port} for ${user}: ${text}`);
    }
    let found: WaitEmailResult | undefined;
    try {
      const lock = await client.getMailboxLock(mailbox);
      try {
        const since = new Date(Date.now() - 24 * 3600 * 1000);
        const uids = await client.search({ since }, { uid: true });
        const range = Array.isArray(uids) && uids.length > 0 ? uids.slice(-40).join(',') : '';
        if (range) {
          const messages: InboxEmail[] = [];
          for await (const msg of client.fetch(range, { source: true }, { uid: true })) {
            const raw = msg.source ? msg.source.toString('utf8') : '';
            if (!raw) continue;
            const mail = parseEmail(raw);
            mail.receivedAt = mail.receivedAt || new Date().toISOString();
            messages.push(mail);
          }
          messages.reverse(); // newest first for UID fetch order
          for (const mail of messages) {
            const value = matchEmail(mail, opts, pattern);
            if (value !== undefined) {
              found = { message: mail, value };
              break;
            }
          }
        }
      } finally {
        lock.release();
      }
    } catch (err) {
      throw new Error(`IMAP ${mailbox} on ${host} failed: ${errorMessage(err)}`);
    } finally {
      await client.logout().catch(() => {});
      try {
        client.close?.();
      } catch {
        // ignore
      }
    }
    if (found) return found;
    await sleep(2000);
  }
  throw new Error(`No matching email arrived in IMAP mailbox "${mailbox}" (${user}@${host}) within ${timeoutMs} ms.`);
}

/** Wait for an email from the configured provider (local inbox by default). */
export async function fetchEmail(opts: WaitEmailOptions = {}): Promise<WaitEmailResult> {
  opts = { ...opts, since: opts.since ?? Date.now() };
  switch (emailProvider()) {
    case 'mailslurp':
      return await waitForMailSlurp(opts);
    case 'imap':
      return await waitForImap(opts);
    default:
      return await waitForEmail(opts);
  }
}

async function waitForTwilio(opts: WaitSmsOptions): Promise<WaitSmsResult> {
  const sid = (process.env.RUVI_TWILIO_ACCOUNT_SID || '').trim();
  const token = (process.env.RUVI_TWILIO_AUTH_TOKEN || '').trim();
  if (!sid || !token) {
    throw new Error('RUVI_SMS_PROVIDER=twilio needs RUVI_TWILIO_ACCOUNT_SID and RUVI_TWILIO_AUTH_TOKEN. Set them in .env.');
  }
  const base = (process.env.RUVI_TWILIO_API_BASE || 'https://api.twilio.com').replace(/\/+$/, '');
  const auth = `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const deadline = Date.now() + timeoutMs;
  const pattern = parsePattern(opts.regex, 'SMS');
  while (Date.now() < deadline) {
    const u = new URL(`${base}/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`);
    u.searchParams.set('PageSize', '50');
    if (process.env.RUVI_TWILIO_TO) u.searchParams.set('To', process.env.RUVI_TWILIO_TO);
    const res = await fetch(u, { headers: { Authorization: auth }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Twilio answered HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}. Check RUVI_TWILIO_ACCOUNT_SID and RUVI_TWILIO_AUTH_TOKEN.`);
    }
    const data = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ sid?: string; from?: string; to?: string; body?: string; date_created?: string }>;
    };
    const createdAt = (value: unknown): number => {
      const t = Date.parse(String(value ?? ''));
      return Number.isFinite(t) ? t : 0;
    };
    const list = [...(data.messages ?? [])].sort((a, b) => createdAt(b.date_created) - createdAt(a.date_created));
    for (const m of list) {
      if (opts.since !== undefined) {
        const at = Date.parse(String(m.date_created ?? ''));
        if (Number.isFinite(at) && at < opts.since - 2000) continue;
      }
      if (opts.from && !String(m.from ?? '').toLowerCase().includes(opts.from.toLowerCase())) continue;
      const text = String(m.body ?? '');
      const message: SmsMessage = {
        id: String(m.sid ?? ''),
        from: String(m.from ?? ''),
        to: String(m.to ?? ''),
        text,
        receivedAt: String(m.date_created ?? ''),
      };
      if (pattern) {
        const hit = text.match(pattern);
        if (!hit) continue;
        return { message, value: hit[1] ?? hit[0] };
      }
      return { message, value: text };
    }
    await sleep(1500);
  }
  throw new Error(`No matching SMS found in Twilio within ${timeoutMs} ms${opts.from ? ` (from ${opts.from})` : ''}.`);
}

/** Wait for an SMS from the configured provider (local inbox by default). */
export async function fetchSms(opts: WaitSmsOptions = {}): Promise<WaitSmsResult> {
  opts = { ...opts, since: opts.since ?? Date.now() };
  if (smsProvider() === 'twilio') return await waitForTwilio(opts);
  return await waitForSms(opts);
}
