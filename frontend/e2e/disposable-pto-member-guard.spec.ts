import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { expect, test } from '@playwright/test';
import {
  canonicalDatabaseUrl,
  checkedHttpOrigin,
  createRequestOriginGuardShutdown,
  installRequestOriginGuard,
  type RequestOriginGuard,
  type RequestOriginGuardClose,
} from './fixtures/disposable-pto-targets';

interface LocalServer {
  origin: string;
  close: () => Promise<void>;
}

type GuardedWindow = Window & {
  __ready?: boolean;
  __results?: { allowed?: string; blocked?: string };
  __sw?: string;
};

async function startServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<LocalServer> {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The local test server did not expose a TCP port.');
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

async function closeConfirmed(guard: RequestOriginGuard): Promise<void> {
  const result = await guard.close();
  expect(result.closed, 'the guarded context was not confirmed closed').toBe(true);
  if (!result.closed) throw result.error;
  expect(result.failure, 'the request guard reported an unexpected failure').toBeUndefined();
}

test.describe('browser request origin guard', () => {
  test.use({ serviceWorkers: 'block' });

  let ui: LocalServer;
  let allowedApi: LocalServer;
  let blocked: LocalServer;
  let allowedHits = 0;
  let blockedHits = 0;
  let redirectHits = 0;
  let delayedStarted = Promise.resolve();
  let delayedStartedResolve: (() => void) | undefined;
  let releaseDelayed = Promise.resolve();
  let releaseDelayedResolve: (() => void) | undefined;

  test.beforeAll(async () => {
    allowedApi = await startServer((request, response) => {
      if (request.url !== '/allowed') {
        response.statusCode = 404;
        response.end();
        return;
      }
      allowedHits += 1;
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Content-Type', 'text/plain');
      response.end('allowed');
    });
    blocked = await startServer((_request, response) => {
      blockedHits += 1;
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Content-Type', 'text/plain');
      response.end('blocked');
    });
    ui = await startServer((request, response) => {
      if (request.url === '/favicon.ico') {
        response.statusCode = 204;
        response.end();
        return;
      }
      if (request.url === '/redirect') {
        redirectHits += 1;
        response.statusCode = 302;
        response.setHeader('Location', `${blocked.origin}/redirect-target`);
        response.end();
        return;
      }
      if (request.url === '/sw.js') {
        response.setHeader('Content-Type', 'application/javascript');
        response.end("self.addEventListener('fetch', () => {});");
        return;
      }
      if (request.url === '/sw-register') {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(`<!doctype html><html><body><script>
          navigator.serviceWorker.register('/sw.js')
            .then(() => { window.__sw = 'settled'; })
            .catch(() => { window.__sw = 'settled'; });
        </script></body></html>`);
        return;
      }
      if (request.url === '/delayed-redirect') {
        delayedStartedResolve?.();
        void releaseDelayed.then(() => {
          if (!response.writableEnded && !response.destroyed) {
            response.statusCode = 302;
            response.setHeader('Location', `${blocked.origin}/shutdown-redirect`);
            response.end();
          }
        });
        return;
      }
      if (request.url === '/slow') {
        setTimeout(() => {
          if (!response.writableEnded && !response.destroyed) response.end('slow');
        }, 150);
        return;
      }
      if (request.url === '/final') {
        response.setHeader('Content-Type', 'text/plain');
        response.end('final');
        return;
      }
      if (request.url === '/abort') {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(`<!doctype html><html><body><script>
          const controller = new AbortController();
          window.fetch('/slow', { signal: controller.signal }).catch(() => {});
          controller.abort();
          window.setTimeout(() => { window.location.href = '/final'; }, 25);
        </script></body></html>`);
        return;
      }
      if (request.url !== '/') {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(`<!doctype html><html><body><script>
        window.__results = {};
        const allowedRequest = window.fetch(${JSON.stringify(`${allowedApi.origin}/allowed`)})
          .then((response) => response.text())
          .then((text) => { window.__results.allowed = text; })
          .catch(() => { window.__results.allowed = 'error'; });
        const blockedRequest = window.fetch(${JSON.stringify(`${blocked.origin}/should-not-arrive`)})
          .then((response) => response.text())
          .then((text) => { window.__results.blocked = text; })
          .catch(() => { window.__results.blocked = 'error'; });
        Promise.allSettled([allowedRequest, blockedRequest]).then(() => { window.__ready = true; });
      </script></body></html>`);
    });
  });

  test.afterAll(async () => {
    await Promise.all(
      [ui, allowedApi, blocked].map((server) => server?.close() ?? Promise.resolve()),
    );
  });

  test.beforeEach(() => {
    allowedHits = 0;
    blockedHits = 0;
    redirectHits = 0;
    delayedStarted = new Promise((resolve) => {
      delayedStartedResolve = resolve;
    });
    releaseDelayed = new Promise((resolve) => {
      releaseDelayedResolve = resolve;
    });
  });

  const teardownTest = test.extend<{ teardownGuard: true }>({
    teardownGuard: [
      async ({ page }, provide) => {
        const guard = await installRequestOriginGuard(page, [
          checkedHttpOrigin(ui.origin, 'test UI origin'),
        ]);
        let failed = false;
        let failure: unknown;
        let closeFailure: unknown;
        let closeResult: RequestOriginGuardClose | undefined;
        try {
          await provide(true);
        } catch (error) {
          failed = true;
          failure = error;
        } finally {
          try {
            const closing = guard.close();
            releaseDelayedResolve?.();
            closeResult = await closing;
          } catch (error) {
            closeFailure = error;
          } finally {
            releaseDelayedResolve?.();
          }
        }
        if (failed) throw failure;
        if (closeFailure !== undefined) throw closeFailure;
        if (closeResult === undefined)
          throw new Error('The guarded context close result is missing.');
        if (!closeResult.closed) throw closeResult.error;
        if (closeResult.failure) throw closeResult.failure;
        if (!page.isClosed() || blockedHits !== 0) {
          throw new Error('The guarded context did not close before the delayed redirect.');
        }
      },
      { auto: false },
    ],
  });

  teardownTest(
    'closes the guarded context from fixture teardown before a delayed redirect',
    async ({ page, teardownGuard }) => {
      void teardownGuard;
      await page.goto(`${ui.origin}/`);
      await page.evaluate(() => {
        void window.fetch('/delayed-redirect').catch(() => {});
      });
      await delayedStarted;
    },
  );

  test('allows checked UI and API origins and blocks an unchecked runtime API origin', async ({
    page,
    browser,
  }) => {
    const guard = await installRequestOriginGuard(page, [
      checkedHttpOrigin(ui.origin, 'test UI origin'),
      checkedHttpOrigin(allowedApi.origin, 'test API origin'),
    ]);
    try {
      await page.goto(`${ui.origin}/`);
      await page.waitForFunction(() => (window as GuardedWindow).__ready === true);
      const results = await page.evaluate(() => (window as GuardedWindow).__results);
      expect(results).toEqual({ allowed: 'allowed', blocked: 'error' });
      expect(allowedHits).toBe(1);
      expect(blockedHits).toBe(0);
    } finally {
      await closeConfirmed(guard);
    }

    expect(page.isClosed()).toBe(true);
    expect(blockedHits).toBe(0);

    const control = await browser.newContext();
    try {
      const controlPage = await control.newPage();
      await controlPage.goto(`${blocked.origin}/after-close`);
      expect(blockedHits).toBeGreaterThan(0);
    } finally {
      await control.close();
    }
  });

  test('blocks an unchecked cross-origin UI redirect before its target is reached', async ({
    page,
    browser,
  }) => {
    const guard = await installRequestOriginGuard(page, [
      checkedHttpOrigin(ui.origin, 'test UI origin'),
    ]);
    let navigationError: unknown;
    try {
      await page.goto(`${ui.origin}/redirect`);
    } catch (error) {
      navigationError = error;
    } finally {
      await closeConfirmed(guard);
    }
    expect(navigationError).toBeDefined();
    expect(redirectHits).toBe(1);
    expect(blockedHits).toBe(0);
    expect(page.isClosed()).toBe(true);

    const control = await browser.newContext();
    try {
      const controlPage = await control.newPage();
      await controlPage.goto(`${ui.origin}/redirect`);
      expect(blockedHits).toBeGreaterThan(0);
    } finally {
      await control.close();
    }
  });

  test('keeps the guard engaged while the guarded context closes during a delayed redirect', async ({
    page,
    browser,
  }) => {
    const guard = await installRequestOriginGuard(page, [
      checkedHttpOrigin(ui.origin, 'test UI origin'),
    ]);
    try {
      await page.goto(`${ui.origin}/`);
      await page.evaluate(() => {
        void window.fetch('/delayed-redirect').catch(() => {});
      });
      await delayedStarted;
      const closing = guard.close();
      releaseDelayedResolve?.();
      await closing;
    } finally {
      releaseDelayedResolve?.();
      await closeConfirmed(guard);
    }

    expect(page.isClosed()).toBe(true);
    expect(blockedHits).toBe(0);

    const control = await browser.newContext();
    try {
      const controlPage = await control.newPage();
      await controlPage.goto(`${ui.origin}/delayed-redirect`);
      expect(blockedHits).toBeGreaterThan(0);
    } finally {
      await control.close();
    }
  });

  test('writing contexts block service worker registration before the page starts', async ({
    page,
    context,
  }) => {
    await page.goto(`${ui.origin}/sw-register`);
    await page.waitForFunction(() => (window as GuardedWindow).__sw !== undefined);
    expect(await page.evaluate(() => navigator.serviceWorker.getRegistrations())).toHaveLength(0);
    expect(context.serviceWorkers()).toHaveLength(0);
  });

  test('tolerates requests the page cancels without failing closed', async ({ page }) => {
    const guard = await installRequestOriginGuard(page, [
      checkedHttpOrigin(ui.origin, 'test UI origin'),
    ]);
    try {
      await page.goto(`${ui.origin}/abort`);
      await page.waitForURL(`${ui.origin}/final`);
      await expect(page.locator('body')).toHaveText('final');
    } finally {
      await closeConfirmed(guard);
    }
    expect(page.isClosed()).toBe(true);
  });
});

test.describe('guard shutdown ordering', () => {
  test('joins one close and authorizes cleanup only after definitive page closure', async () => {
    let closeCalls = 0;
    let immediateSecondCloseCalls = 0;
    let resolveFirstClose!: () => void;
    const firstClose = new Promise<void>((resolve) => {
      resolveFirstClose = resolve;
    });
    let resolvePageClose!: () => void;
    const pageClosed = new Promise<void>((resolve) => {
      resolvePageClose = resolve;
    });
    const failureState: { value?: Error } = {};
    const shutdown = createRequestOriginGuardShutdown({
      closeContext: () => {
        closeCalls += 1;
        if (closeCalls > 1) {
          immediateSecondCloseCalls += 1;
          // Models Playwright's isClosed()-short-circuited second close.
          return Promise.resolve();
        }
        return firstClose;
      },
      pageClosed,
      pendingSettled: async () => undefined,
      getFailure: () => failureState.value,
    });

    const unexpectedSessionClose = shutdown.run();
    const fixtureClose = shutdown.run();
    expect(unexpectedSessionClose).toBe(fixtureClose);

    let cleaned = false;
    let reported: Error | undefined;
    void fixtureClose.then((result) => {
      if (result.closed) {
        cleaned = true;
        if (result.failure) reported = result.failure;
      }
    });

    await Promise.resolve();
    expect(closeCalls).toBe(1);
    expect(immediateSecondCloseCalls).toBe(0);
    expect(cleaned).toBe(false);
    expect(reported).toBeUndefined();

    const simulatedFailure = new Error('simulated guard failure');
    failureState.value = simulatedFailure;
    resolveFirstClose();
    await Promise.resolve();
    expect(cleaned).toBe(false);
    expect(reported).toBeUndefined();

    resolvePageClose();
    const result = await unexpectedSessionClose;
    await Promise.resolve();
    expect(result.closed).toBe(true);
    if (result.closed) expect(result.failure).toBe(simulatedFailure);
    expect(cleaned).toBe(true);
    expect(reported).toBe(simulatedFailure);
    expect(closeCalls).toBe(1);
    expect(immediateSecondCloseCalls).toBe(0);
  });

  test('rejected context shutdown never authorizes cleanup', async () => {
    let closeCalls = 0;
    let cleaned = false;
    let reported: Error | undefined;
    const shutdown = createRequestOriginGuardShutdown({
      closeContext: async () => {
        closeCalls += 1;
        throw new Error('simulated close rejection');
      },
      pageClosed: new Promise<void>(() => {}),
      pendingSettled: async () => undefined,
      getFailure: () => undefined,
    });

    const result = await shutdown.run();
    if (result.closed) cleaned = true;
    else reported = result.error;

    expect(result.closed).toBe(false);
    expect(cleaned).toBe(false);
    expect(reported).toBeInstanceOf(Error);
    expect(reported?.message).toMatch(/could not confirm/i);
    expect(closeCalls).toBe(1);
  });
});

test.describe('local target guards', () => {
  test('accept clean local forms and reject encoded or normalization variants', () => {
    expect(canonicalDatabaseUrl('postgresql://pto:pto@127.0.0.1:38181/pto?schema=public')).toBe(
      'postgresql://pto:pto@127.0.0.1:38181/pto?schema=public',
    );
    expect(canonicalDatabaseUrl('postgres://pto:pto@localhost:5432/pto_test?schema=public')).toBe(
      'postgresql://pto:pto@localhost:5432/pto_test?schema=public',
    );
    expect(canonicalDatabaseUrl('postgresql://pto:pto@[::1]:5432/pto_test?schema=public')).toBe(
      'postgresql://pto:pto@[::1]:5432/pto_test?schema=public',
    );
    expect(canonicalDatabaseUrl('postgresql://pto:pto@127.0.0.1:5432/pto')).toBe(
      'postgresql://pto:pto@127.0.0.1:5432/pto',
    );
    expect(canonicalDatabaseUrl('postgresql://127.0.0.1:5432/pto_test?schema=public')).toBe(
      'postgresql://127.0.0.1:5432/pto_test?schema=public',
    );
    expect(checkedHttpOrigin('http://127.0.0.1:5173', 'test UI origin')).toBe(
      'http://127.0.0.1:5173',
    );
    expect(checkedHttpOrigin('http://[::1]:5173', 'test UI origin')).toBe('http://[::1]:5173');
    expect(checkedHttpOrigin('https://localhost:3000/', 'test API origin')).toBe(
      'https://localhost:3000',
    );

    const rejectedDatabaseUrls = [
      undefined,
      '',
      'mysql://pto:pto@127.0.0.1:5432/pto_test',
      'postgresql:///pto_test',
      'postgresql://pto:pto@localhost/pto_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:/pto_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/%70to_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test%20?schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/pto%2Ftest?schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?schema%3Dpublic',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public%20',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public#fragment',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public&host=evil',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public&schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?Schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?',
      'postgresql://pto:pto@127.0.0.1:5432/foo/../pto_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:5432//pto_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test/',
      'postgresql://pto:pto@localhost.evil.com:5432/pto_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public\n',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public ',
      'postgresql://pto:p%40to@127.0.0.1:5432/pto_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public\\',
      'postgresql://pto:pto@127.0.0.1:0/pto_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:05432/pto_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:70000/pto_test?schema=public',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?sslmode=disable',
      'postgresql://pto:pto@127.0.0.1:5432/pto_test?options=-csearch_path%3Dpublic',
      'POSTGRESQL://pto:pto@127.0.0.1:5432/pto_test?schema=public',
      'postgresql://pto:pto@LOCALHOST:5432/pto_test?schema=public',
    ] as const;
    for (const raw of rejectedDatabaseUrls) {
      expect(() => canonicalDatabaseUrl(raw)).toThrow();
    }

    const rejectedOrigins = [
      undefined,
      'http://localhost:5173/path',
      'http://localhost:5173?x=1',
      'http://localhost:5173?',
      'http://localhost:5173#fragment',
      'http://user:pass@localhost:5173',
      'http://localhost.evil.com:5173',
      'http://127.0.0.1.evil.com:5173',
      'http://localhost:5173\n',
      'http://%6cocalhost:5173',
      'ftp://localhost:5173',
    ] as const;
    for (const raw of rejectedOrigins) {
      expect(() => checkedHttpOrigin(raw, 'test target')).toThrow();
    }
  });
});
