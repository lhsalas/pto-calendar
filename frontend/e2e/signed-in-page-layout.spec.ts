/**
 * Issue #319 — the shared signed-in page layout: the banner, the body and
 * a primary section share the reference gutters (16/24/32 px at
 * 360/768/1440 px) and the document never scrolls sideways, in light and
 * dark mode, with empty and populated lists and with long data.
 *
 * The narrow case is about reach, not about geometry only: every long-row
 * action is scrolled into the whole viewport and trial-clicked, so the
 * browser must be able to target and act on it, and the long token opens
 * its scoped confirmation, which Cancel and Escape dismiss without a
 * delete.
 *
 * Pure layout: every read is answered from a fixture and the two
 * setup-link writes from synthetic strings, so the spec never reaches a
 * database. Any other request is refused, recorded, and fails the test.
 */
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import type { Locator, Page, Request, Route } from '@playwright/test';
import type { TokenMetadata, User } from '../src/types/api';

test.describe.configure({ retries: 0 });

function account(id: string, name: string, email: string, role: User['role']): User {
  return { id, name, email, role, colorCode: '#3B82F6' };
}

const LEAD = account(
  '11111111-1111-1111-1111-111111111111',
  'Team Lead',
  'lead@example.com',
  'team_lead',
);
/** The schema allows 120 characters: this name is exactly that long. */
const LONG_NAME = 'Bartholomewkonstantinopolouswhitfieldvandenberghe'.repeat(3).slice(0, 120);
/**
 * The schema allows 254 characters. A realistic address stays within the
 * 64-character local-part and 63-character DNS-label limits, so this fixture
 * uses exactly 254 characters without an impossible local part.
 */
const LONG_EMAIL_LOCAL_PART = 'e2e.layout.long.address.probe.member.with.a.really.long.name'.padEnd(
  64,
  'x',
);
const LONG_EMAIL_DOMAIN = [
  'e2e-layout-subdomain-probe-0001'.padEnd(40, 'a'),
  'e2e-layout-subdomain-probe-0002'.padEnd(40, 'b'),
  'e2e-layout-subdomain-probe-0003'.padEnd(40, 'c'),
  'e2e-layout-subdomain-probe-0004'.padEnd(40, 'd'),
  'e2e-layout-probe-tld-0001',
].join('.');
const LONG_EMAIL = `${LONG_EMAIL_LOCAL_PART}@${LONG_EMAIL_DOMAIN}`;
const MEMBER = account('22222222-2222-2222-2222-222222222222', LONG_NAME, LONG_EMAIL, 'member');
const TOKEN_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
/** The schema allows 120 code points: this token name is exactly that long. */
const TOKEN_NAME = 'E2ELayoutTokenNameThatNeverBreaks'.repeat(4).slice(0, 120);
const TOKEN: TokenMetadata = {
  id: TOKEN_ID,
  name: TOKEN_NAME,
  displayPrefix: `pto_pat_${TOKEN_ID}`,
  scopes: ['pto:read'],
  createdAt: '2026-06-01T10:00:00.000Z',
  expiresAt: '2027-06-01T10:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
  status: 'active',
};
const EXPIRES = '2027-01-01T00:00:00.000Z';
const VIEWPORTS = [
  { width: 360, gutter: 16 },
  { width: 768, gutter: 24 },
  { width: 1440, gutter: 32 },
] as const;
/** The narrow widths the long-content acceptance names. */
const NARROW = [
  { width: 360, gutter: 16 },
  { width: 768, gutter: 24 },
] as const;
const ROUTES = [
  { path: '/calendar', heading: /^calendar$/i, section: 'main > div' },
  { path: '/admin/holidays', heading: /^holidays$/i, section: 'main section' },
  { path: '/admin/users', heading: /^manage users$/i, section: 'main section' },
  { path: '/settings/tokens', heading: /^personal access tokens$/i, section: 'main section' },
] as const;
const USERS = ROUTES[2];
const TOKENS = ROUTES[3];

type Fixture = { users: User[]; tokens: TokenMetadata[] };
const POPULATED: Fixture = { users: [LEAD, MEMBER], tokens: [TOKEN] };

/** The synthetic answer for one request, or null when it is not allowed. */
function respond(method: string, path: string, fixture: Fixture): [number, unknown] | null {
  if (method === 'OPTIONS') return [204, null];
  if (method === 'GET') {
    if (path === '/auth/me') return [200, LEAD];
    if (path === '/users') return [200, fixture.users];
    if (path === '/auth/tokens') return [200, { tokens: fixture.tokens }];
    if (path === '/holidays' || path === '/holidays/all' || path === '/pto') return [200, []];
  }
  if (method === 'POST' && path === '/users') {
    const setupToken = `e2e-layout-${'s'.repeat(60)}`;
    return [201, { user: { ...LEAD, email: LONG_EMAIL }, setupToken, expiresAt: EXPIRES }];
  }
  // Only the fixture member may be reset, and only on its own exact route.
  if (method === 'POST' && path === `/users/${MEMBER.id}/reset-password`) {
    return [200, { setupToken: `e2e-layout-${'r'.repeat(60)}`, expiresAt: EXPIRES }];
  }
  return null;
}

/** The origin the browser may read an answer from. */
function corsHeaders(request: Request, url: URL): Record<string, string> {
  const headers = request.headers();
  // A cross-origin request carries its own `Origin`; the `Referer` names
  // the page either way, so both setups are accepted.
  let origin = headers['origin'];
  if (!origin && headers['referer']) origin = new URL(headers['referer']).origin;
  return {
    'content-type': 'application/json',
    'access-control-allow-origin': origin ?? url.origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type, If-Match',
  };
}

/**
 * Answers the allowed API calls from the fixture and refuses the rest.
 * The returned list holds the refusals, so a request the layout does not
 * need fails the test instead of reaching a server.
 */
async function stubApi(page: Page, fixture: Fixture): Promise<string[]> {
  const refused: string[] = [];
  await page.route('**/*', async (route: Route) => {
    const request = route.request();
    if (request.resourceType() !== 'fetch' && request.resourceType() !== 'xhr') {
      // The document and the app assets are not API traffic.
      await route.continue();
      return;
    }
    const url = new URL(request.url());
    const headers = corsHeaders(request, url);
    const method = request.method();
    const path = url.pathname;
    const answer = respond(method, path, fixture);
    if (!answer) {
      refused.push(`${method} ${path}`);
      await route.abort('blockedbyclient');
      return;
    }
    await route.fulfill({
      status: answer[0],
      headers,
      body: answer[1] === null ? undefined : JSON.stringify(answer[1]),
    });
  });
  return refused;
}

type Box = { left: number; right: number };

/**
 * Asserts the shared geometry of the current route: the banner, the body
 * and a primary section start and end at the reference gutter, and the
 * document has no horizontal overflow. The page width is the content
 * width, so a visible scrollbar does not move the gutter.
 */
async function expectGutters(page: Page, section: string, gutter: number): Promise<void> {
  const layout = await page.evaluate((selector) => {
    const doc = document.documentElement;
    const main = doc.querySelector('main');
    if (!main) throw new Error('the route has no <main> landmark');
    const edges = [doc.querySelector('header'), main, main.querySelector(selector)];
    return {
      clientWidth: doc.clientWidth,
      scrollWidth: doc.scrollWidth,
      edges: edges.map((element) => {
        const rect = element?.getBoundingClientRect();
        return rect ? { left: rect.left, right: rect.right } : null;
      }),
    };
  }, section);
  const boxes = layout.edges.filter((box): box is Box => box !== null);
  expect(boxes, 'the route renders a banner, a body and a primary section').toHaveLength(3);
  const names = ['the banner', 'the body', 'the primary section'];
  boxes.forEach((box, index) => {
    expect(
      Math.abs(box.left - gutter),
      `${names[index]} left edge is the gutter`,
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(layout.clientWidth - box.right - gutter),
      `${names[index]} right edge is the gutter`,
    ).toBeLessThanOrEqual(1);
  });
  expect(layout.scrollWidth, 'the document has no horizontal overflow').toBeLessThanOrEqual(
    layout.clientWidth + 1,
  );
}

/**
 * Asserts that a control is genuinely reachable, not merely rendered: it
 * has a non-empty box inside the page, it scrolls into the whole viewport
 * (so neither the viewport edge nor a clipping ancestor can hide it), and
 * the browser can hit it. The trial click runs the same hit-target and
 * actionability checks as a real click without firing the action.
 */
async function expectReachable(locator: Locator, what: string): Promise<void> {
  const count = await locator.count();
  expect(count, `${what} is rendered`).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) {
    const control = locator.nth(index);
    await expect(control, `${what} is visible`).toBeVisible();
    // The horizontal page bounds and the non-empty box, measured before the
    // vertical reach step scrolls anything.
    const box = await control.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        area: rect.width * rect.height,
        width: document.documentElement.clientWidth,
      };
    });
    expect(box.area, `${what} has a box`).toBeGreaterThan(0);
    expect(box.left, `${what} starts inside the page`).toBeGreaterThanOrEqual(0);
    expect(box.right, `${what} ends inside the page`).toBeLessThanOrEqual(box.width + 1);
    // The control is scrolled into the whole viewport, not merely rendered.
    await control.evaluate((element) =>
      element.scrollIntoView({ block: 'center', inline: 'nearest' }),
    );
    await expect(control, `${what} is fully in the viewport`).toBeInViewport({ ratio: 1 });
    // A trial click proves the browser can target and act on the control.
    await control.click({ trial: true });
  }
}

/** The element shows its whole content instead of clipping it. */
async function expectNotClipped(locator: Locator, what: string): Promise<void> {
  const box = await locator.first().evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  expect(box.scrollWidth, `${what} is not clipped sideways`).toBeLessThanOrEqual(
    box.clientWidth + 1,
  );
  expect(box.scrollHeight, `${what} is not clipped vertically`).toBeLessThanOrEqual(
    box.clientHeight + 1,
  );
}

/** Opens a route and waits until the lead and the route's data are rendered. */
async function openRoute(page: Page, route: (typeof ROUTES)[number]): Promise<void> {
  await page.goto(route.path);
  await expect(page.getByRole('heading', { level: 1, name: route.heading })).toBeVisible();
  await expect(page.getByTestId('signed-in-user')).toContainText(LEAD.name);
  if (route.path === '/admin/users') {
    await expect(page.getByRole('listitem').filter({ hasText: LONG_NAME })).toBeVisible();
  } else if (route.path === '/settings/tokens') {
    await expect(page.getByTestId(`token-card-${TOKEN_ID}`)).toBeVisible();
  } else if (route.path === '/admin/holidays') {
    await expect(page.getByText(/no holidays yet/i)).toBeVisible();
  } else {
    await expect(page.getByTestId('range-label')).toBeVisible();
  }
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.getByTestId(`theme-option-${theme}`).click();
  const html = page.locator('html');
  if (theme === 'dark') await expect(html).toHaveClass(/dark/);
  else await expect(html).not.toHaveClass(/dark/);
}

for (const viewport of VIEWPORTS) {
  test(`the ${viewport.width}px routes keep the ${viewport.gutter}px gutters`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: 900 });
    const refused = await stubApi(page, POPULATED);
    for (const route of ROUTES) {
      await openRoute(page, route);
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await expectGutters(page, route.section, viewport.gutter);
      }
    }
    expect(refused, 'the layout check reached a request that writes').toEqual([]);
  });
}

for (const narrow of NARROW) {
  test(`the long rows keep their actions reachable at ${narrow.width}px`, async ({ page }) => {
    await page.setViewportSize({ width: narrow.width, height: 800 });
    const refused = await stubApi(page, POPULATED);
    for (const theme of ['light', 'dark'] as const) {
      await openRoute(page, USERS);
      await setTheme(page, theme);
      const row = page.getByRole('listitem').filter({ hasText: LONG_NAME });
      await expectNotClipped(row.getByText(LONG_NAME), 'the long member name');
      await expectNotClipped(row.getByText(LONG_EMAIL), 'the long address');
      await expectReachable(
        row.getByRole('button', { name: /reset password/i }),
        'the reset action',
      );
      await expectGutters(page, 'main section', narrow.gutter);

      await openRoute(page, TOKENS);
      await setTheme(page, theme);
      const card = page.getByTestId(`token-card-${TOKEN_ID}`);
      await expectReachable(card.getByRole('button', { name: /^revoke/i }), 'the revoke action');
      await expectGutters(page, 'main section', narrow.gutter);
    }
    expect(refused, 'the narrow check reached a request that writes').toEqual([]);
  });
}

test('the setup link fields and Copy controls stay reachable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const refused = await stubApi(page, POPULATED);
  await openRoute(page, USERS);
  await page.getByLabel(/name/i).fill('E2E Layout Probe');
  await page.getByLabel(/email/i).fill(LONG_EMAIL);
  await page.getByRole('button', { name: /create user/i }).click();
  const fields = page.getByTestId('setup-url-input');
  await expect(fields).toHaveCount(1);
  await expect(page.getByRole('heading', { name: /setup link for/i })).toBeVisible();
  // The reset is the fixture member's own route, never the lead's.
  const member = page.getByRole('listitem').filter({ hasText: LONG_NAME });
  await member.getByRole('button', { name: /reset password/i }).click();
  await expect(page.getByRole('heading', { name: /new password setup link/i })).toBeVisible();
  await expect(fields).toHaveCount(2);

  for (const narrow of NARROW) {
    await page.setViewportSize({ width: narrow.width, height: 800 });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await expectReachable(fields, 'the setup link fields');
      await expectReachable(page.getByTestId('copy-setup-url-button'), 'the copy controls');
      await expectGutters(page, 'main section', narrow.gutter);
    }
  }
  expect(refused, 'the setup-link check reached a request that writes').toEqual([]);
});

test('the long token opens its confirmation and dismisses it without a delete', async ({
  page,
}) => {
  const refused = await stubApi(page, POPULATED);
  // No DELETE is allowed by the fixture, so any attempt is both recorded
  // here and refused before it can reach a server.
  const deletes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'DELETE') deletes.push(new URL(request.url()).pathname);
  });

  for (const narrow of NARROW) {
    await page.setViewportSize({ width: narrow.width, height: 800 });
    for (const theme of ['light', 'dark'] as const) {
      await openRoute(page, TOKENS);
      await setTheme(page, theme);
      const card = page.getByTestId(`token-card-${TOKEN_ID}`);
      const revoke = card.getByRole('button', { name: /^revoke/i });
      await expectReachable(revoke, 'the revoke action');
      await revoke.click();

      const dialog = page.getByRole('dialog', { name: /^revoke token$/i });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(TOKEN_NAME);
      await expect(dialog.getByRole('button', { name: /^confirm revocation$/i })).toBeVisible();
      const cancel = dialog.getByRole('button', { name: /^cancel$/i });
      await expectReachable(cancel, 'the cancel action');
      await cancel.click();
      await expect(dialog).toHaveCount(0);
      // The token was only dismissed from the confirmation, not revoked.
      await expect(card.getByTestId('token-status')).toHaveText(/^active$/i);
    }
  }

  // The keyboard dismiss path closes the scoped confirmation too.
  await page.setViewportSize({ width: 360, height: 800 });
  await openRoute(page, TOKENS);
  const card = page.getByTestId(`token-card-${TOKEN_ID}`);
  await card.getByRole('button', { name: /^revoke/i }).click();
  const dialog = page.getByRole('dialog', { name: /^revoke token$/i });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(TOKEN_NAME);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(card.getByTestId('token-status')).toHaveText(/^active$/i);

  expect(deletes, 'dismissing the confirmation issued a delete').toEqual([]);
  // A delete would also have been refused by the fixture and recorded here.
  expect(refused, 'the revoke check reached a request that writes').toEqual([]);
});

test('empty user and token lists keep the gutters', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const refused = await stubApi(page, { users: [], tokens: [] });
  await page.goto('/admin/users');
  await expect(page.getByRole('heading', { level: 1, name: /^manage users$/i })).toBeVisible();
  const userList = page.getByRole('main').locator('ul');
  await expect(userList).toHaveCount(1);
  await expect(userList.getByRole('listitem')).toHaveCount(0);
  await expectGutters(page, 'main section', 16);

  await page.goto('/settings/tokens');
  await expect(page.getByTestId('tokens-empty')).toBeVisible();
  await expectGutters(page, 'main section', 16);
  expect(refused, 'the empty-state check reached a request that writes').toEqual([]);
});

test('the CLI setup jump link still lands on its section', async ({ page }) => {
  const refused = await stubApi(page, POPULATED);
  await openRoute(page, TOKENS);
  await page.getByRole('link', { name: /cli and local mcp setup/i }).click();
  await expect(page).toHaveURL(/#cli-setup$/);
  await expect(page.locator('#cli-setup')).toBeInViewport();
  expect(refused, 'the jump check reached a request that writes').toEqual([]);
});

test('the CLI setup copies the documented prompt for each client without account data', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const refused = await stubApi(page, POPULATED);
  await openRoute(page, TOKENS);
  const setup = page.getByRole('region', { name: 'CLI and local MCP setup' });
  const both = setup.getByRole('radio', { name: 'Both' });
  await expect(both).toBeChecked();
  await both.press('ArrowRight');
  const guides = {
    'Docker MCP': 'docs/mcp-docker.md',
    CLI: 'cli/README.md',
    MCP: 'mcp/README.md',
    Both: 'README.md',
  };
  for (const [client, guide] of Object.entries(guides)) {
    const choice = setup.getByRole('radio', { name: client, exact: true });
    await expect(choice).toBeChecked();
    const doc = readFileSync(new URL(`../../${guide}`, import.meta.url), 'utf8').replaceAll(
      '\r\n',
      '\n',
    );
    const prompt = doc.split('```text\n')[1]?.split('\n```')[0];
    if (!prompt) throw new Error(`No installation prompt found in ${guide}`);
    await expect(setup.getByRole('textbox')).toHaveValue(prompt);
    await expectGutters(page, TOKENS.section, 16);
    await setup.getByRole('button', { name: 'Copy prompt' }).click();
    await expect(setup.getByRole('status')).toHaveText('Prompt copied.');
    // Return only the comparison result so even a failed copy never logs the clipboard.
    expect(
      await page.evaluate(
        async (expected) => (await navigator.clipboard.readText()) === expected,
        prompt,
      ),
    ).toBe(true);
    await choice.press('ArrowRight');
  }
  expect(refused).toEqual([]);
});
