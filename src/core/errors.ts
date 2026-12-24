/** Shared error helpers for diagnosis, reproduction and bug clustering. */

/** Full normalized error text (colors and extra whitespace removed). */
export function errorSignature(err: string | undefined): string {
  return String(err ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((s) => s.replace(/[ \t]+/g, ' ').trim())
    .filter((s) => s !== '')
    .join('\n');
}

/** First non-empty line of an error, cleaned for short labels. */
export function firstErrorLine(err: string | undefined): string {
  return (
    String(err ?? '')
      .replace(/\u001b\[[0-9;]*m/g, '')
      .split(/\r?\n/)
      .map((s) => s.replace(/[ \t]+/g, ' ').trim())
      .find((s) => s !== '') ?? ''
  );
}

/** Browser, launch and network failures are environment problems, not product bugs. */
export function isInfrastructureError(err: string | undefined): boolean {
  const text = String(err ?? '');
  return (
    /\btarget closed\b|\btarget (?:page|browser|context)[^\n]{0,50}closed\b/i.test(text) ||
    /\bbrowser(?: has been| was| is)? closed\b|\bbrowser[^\n]{0,30}disconnected\b/i.test(text) ||
    /\b(?:page|context)(?: has been| was| is)? closed\b/i.test(text) ||
    /\b(?:page|browser|renderer) (?:crashed|crash)\b/i.test(text) ||
    /execution context was destroyed|frame was detached|protocol error|session closed|connection closed/i.test(text) ||
    /net::ERR_|NS_ERROR_|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|getaddrinfo|fetch failed|unable to connect/i.test(text) ||
    /browser failed to start|failed to launch|could not start the app|browserType\.launch/i.test(text) ||
    /playwright[^\n]{0,80}(?:not installed|not found|does not exist)/i.test(text) ||
    /executable[^\n]{0,80}does not exist|spawn ENOENT/i.test(text) ||
    /\b(?:page|frame)\.(?:goto|waitForNavigation):[^\n]{0,120}(?:timeout|err_)/i.test(text) ||
    /navigation (?:timeout|failed)|timeout[^\n]{0,40}navigation/i.test(text)
  );
}
