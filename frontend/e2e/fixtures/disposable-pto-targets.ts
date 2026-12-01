import { Client } from 'pg';
import type { CDPSession, Page } from '@playwright/test';

/** Only these literal hosts are local targets. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const DISPOSABLE_DATABASES = new Set(['pto', 'pto_test']);

/**
 * The only accepted database URL shape. The path is literal, the host is one
 * of the three loopback spellings, the port is explicit so PGPORT cannot
 * redirect the target, and the query is either absent or exactly
 * `schema=public`. Percent-encoding, extra parameters, fragments and whitespace
 * are refused before URL normalization can reinterpret them.
 */
const DATABASE_URL_PATTERN =
  /^postgres(?:ql)?:\/\/(?:[A-Za-z0-9._~-]+(?::[A-Za-z0-9._~-]+)?@)?(?:localhost|127\.0\.0\.1|\[::1\])(?::[1-9][0-9]{0,4})\/(?:pto|pto_test)(?:\?schema=public)?$/;

function hasRawControl(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || (code >= 0x7f && code <= 0x9f))) return true;
  }
  return false;
}

function assertPlainTargetText(raw: string, label: string): void {
  if (hasRawControl(raw) || /\s/.test(raw)) {
    throw new Error(`${label} must not contain raw control characters or whitespace.`);
  }
  if (raw.includes('%') || raw.includes('#') || raw.includes('\\')) {
    throw new Error(`${label} must not use percent encoding, a fragment or a backslash.`);
  }
}

function loopbackHostname(hostname: string, label: string): string {
  const host = hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`${label} must name a literal loopback host.`);
  }
  return host;
}

/**
 * Validates the raw URL before normalization and returns a new canonical URL
 * built from the parsed target. pg's connection-string parser is then used to
 * prove that the canonical form resolves to the same literal host and
 * database. The Client is never connected.
 */
export function canonicalDatabaseUrl(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') {
    throw new Error('DATABASE_URL is required; the PTO fixture refuses to guess a database.');
  }
  assertPlainTargetText(raw, 'DATABASE_URL');
  if (!DATABASE_URL_PATTERN.test(raw)) {
    throw new Error(
      'DATABASE_URL must name /pto or /pto_test on a literal loopback host with an explicit port.',
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('DATABASE_URL must be an absolute URL.');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the postgres or postgresql scheme.');
  }
  const host = loopbackHostname(url.hostname, 'DATABASE_URL');
  const database = url.pathname.slice(1);
  if (!DISPOSABLE_DATABASES.has(database)) {
    throw new Error('DATABASE_URL must target the disposable /pto or /pto_test database.');
  }
  if (url.search !== '' && url.search !== '?schema=public') {
    throw new Error('DATABASE_URL may only carry ?schema=public.');
  }
  if (url.hash !== '') {
    throw new Error('DATABASE_URL must not carry a fragment.');
  }
  const expectedPort = Number(url.port);
  if (!Number.isInteger(expectedPort) || expectedPort < 1 || expectedPort > 65535) {
    throw new Error('DATABASE_URL must name a valid port.');
  }

  const auth =
    url.username === '' ? '' : `${url.username}${url.password === '' ? '' : `:${url.password}`}@`;
  const canonicalHost = host === '::1' ? '[::1]' : host;
  const port = `:${url.port}`;
  const schema = url.search === '?schema=public' ? '?schema=public' : '';
  const canonicalUrl = `postgresql://${auth}${canonicalHost}${port}/${database}${schema}`;

  let client: Client;
  try {
    client = new Client({ connectionString: canonicalUrl });
  } catch {
    throw new Error('DATABASE_URL did not resolve to an approved local database target.');
  }
  if (client.host !== host || client.port !== expectedPort || client.database !== database) {
    throw new Error('DATABASE_URL did not resolve to an approved local database target.');
  }
  if (url.username !== '' && client.user !== url.username) {
    throw new Error('DATABASE_URL did not resolve to an approved local database target.');
  }
  return canonicalUrl;
}

/** A UI or API target must be an explicit, literal loopback HTTP origin. */
export function checkedHttpOrigin(raw: string | undefined, label: string): string {
  if (raw === undefined || raw.trim() === '') {
    throw new Error(`${label} is required; the PTO fixture refuses to guess a target.`);
  }
  assertPlainTargetText(raw, label);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} must be an absolute URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must use http or https.`);
  }
  if (raw.includes('?')) {
    throw new Error(`${label} must not carry a query.`);
  }
  loopbackHostname(url.hostname, label);
  if (url.username !== '' || url.password !== '') {
    throw new Error(`${label} must not carry URL credentials.`);
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error(`${label} must be an origin without a path, query or fragment.`);
  }
  return url.origin;
}

export interface RequestOriginGuard {
  /**
   * Closes the one guarded browser context. Fetch interception stays enabled
   * until the target closes; this guard never detaches or releases a live page.
   */
  close(): Promise<void>;
}

function normalizedOrigins(origins: readonly string[]): Set<string> {
  const allowed = new Set<string>();
  for (const origin of origins) {
    const checked = checkedHttpOrigin(origin, 'The request guard origin');
    if (checked !== origin) {
      throw new Error('The request guard requires checked, canonical HTTP origins.');
    }
    allowed.add(checked);
  }
  if (allowed.size === 0) {
    throw new Error('The request guard requires at least one checked HTTP origin.');
  }
  return allowed;
}

/**
 * Enforces the allow-list on every Chromium network request for one page.
 * Fetch pauses each hop at Request stage, so an allowed request is continued
 * unchanged (cookies, headers, CORS and redirects keep their native behavior)
 * and an off-list hop, including a redirect target, is failed before it leaves
 * the browser.
 *
 * The only supported shutdown is closing the guarded context itself. Fetch is
 * never disabled, the session is never detached and the paused-request
 * listener is never removed while the context can still issue requests. An
 * unexpected session or command failure closes the same context fail-closed.
 */
export async function installRequestOriginGuard(
  page: Page,
  origins: readonly string[],
): Promise<RequestOriginGuard> {
  const allowedOrigins = normalizedOrigins(origins);
  let session: CDPSession;
  try {
    session = await page.context().newCDPSession(page);
  } catch {
    void page
      .context()
      .close()
      .catch(() => {});
    throw new Error('The disposable PTO browser guard could not attach to the page.');
  }

  let closing = false;
  let sessionClosed = false;
  let failure: Error | undefined;
  let resolveClosed: (() => void) | undefined;
  const pending = new Set<Promise<void>>();

  const closed = new Promise<void>((resolve) => {
    if (sessionClosed) resolve();
    else resolveClosed = resolve;
  });

  const failClosed = (): void => {
    if (failure) return;
    failure = new Error('The disposable PTO browser guard stopped enforcing request origins.');
    // Keep Fetch enabled, but end the one guarded context so a lost session
    // can never leave a live page issuing unchecked requests.
    void page
      .context()
      .close()
      .catch(() => {});
  };

  const requestIsGone = (error: unknown): boolean =>
    String(error).includes('Invalid InterceptionId');
  const terminal = (): boolean => closing || page.isClosed();

  const failRequest = async (requestId: string): Promise<void> => {
    if (terminal()) return;
    try {
      await session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    } catch (error) {
      // A request the page already cancelled has no interception left to fail.
      if (!requestIsGone(error) && !terminal()) failClosed();
    }
  };

  const handleRequest = async (requestId: string, requestUrl: string): Promise<void> => {
    if (terminal()) return;
    if (failure) {
      await failRequest(requestId);
      return;
    }
    let allowed = false;
    try {
      const url = new URL(requestUrl);
      allowed =
        (url.protocol === 'http:' || url.protocol === 'https:') && allowedOrigins.has(url.origin);
    } catch {
      allowed = false;
    }
    if (!allowed) {
      await failRequest(requestId);
      return;
    }
    try {
      await session.send('Fetch.continueRequest', { requestId });
    } catch (error) {
      if (!requestIsGone(error) && !terminal()) {
        failClosed();
        await failRequest(requestId);
      }
    }
  };

  const onRequestPaused = (event: { requestId: string; request: { url: string } }): void => {
    const task = handleRequest(event.requestId, event.request.url)
      .catch(() => {
        if (!terminal()) failClosed();
      })
      .finally(() => pending.delete(task));
    pending.add(task);
  };
  const onClose = (): void => {
    sessionClosed = true;
    resolveClosed?.();
    resolveClosed = undefined;
    if (!closing && !page.isClosed()) failClosed();
  };

  session.on('Fetch.requestPaused', onRequestPaused);
  session.on('close', onClose);
  try {
    await session.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', requestStage: 'Request' }],
    });
  } catch {
    // The guard never became active. End the context rather than leaving a
    // half-attached session; no target can issue traffic after closure.
    void page
      .context()
      .close()
      .catch(() => {});
    throw new Error('The disposable PTO browser guard could not start.');
  }

  return {
    async close(): Promise<void> {
      if (closing) {
        if (failure) throw failure;
        return;
      }
      closing = true;
      let closeError: unknown;
      try {
        await page.context().close();
      } catch (error) {
        closeError = error;
      }
      if (closeError !== undefined && !page.isClosed() && !sessionClosed) {
        failClosed();
      }
      if (page.isClosed() || sessionClosed) {
        await closed;
        await Promise.allSettled([...pending]);
      }
      if (!page.isClosed()) {
        failClosed();
      }
      if (failure) throw failure;
    },
  };
}
