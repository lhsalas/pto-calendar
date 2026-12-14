import { test, expect, type CDPSession, type Locator, type Page } from '@playwright/test';

// Motion 15 makes an exiting element `inert`, which also removes it from hit
// testing while it is still visible. These specs press a real pointer on the
// rendered bounds of a departing dialog or toast. The browser's animation
// timeline is held through CDP, so "during the exit" is a state, not a race.
// PTO reads are stubbed: nothing here writes to the database.

const SEED = { email: 'lead@example.com', password: 'lead-dev-password' };

interface Point {
  x: number;
  y: number;
}

async function login(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel(/email/i).fill(SEED.email);
  await page.getByLabel(/password/i).fill(SEED.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: /^calendar$/i })).toBeVisible();
}

async function stubPtoList(page: Page, outcome: 'empty' | 'error'): Promise<void> {
  await page.route('**/pto?**', (route) =>
    outcome === 'empty'
      ? route.fulfill({ json: [] })
      : route.fulfill({
          status: 500,
          json: { error: { code: 'INTERNAL', message: 'server down' } },
        }),
  );
}

/** Records `METHOD /path` for every request the page sends. */
function recordRequests(page: Page): string[] {
  const requests: string[] = [];
  page.on('request', (request) => {
    requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return requests;
}

async function animationTimeline(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  return cdp;
}

async function hold(timeline: CDPSession): Promise<void> {
  await timeline.send('Animation.setPlaybackRate', { playbackRate: 0 });
}

async function release(timeline: CDPSession): Promise<void> {
  await timeline.send('Animation.setPlaybackRate', { playbackRate: 1 });
}

/** Waits until the enter animation is over, so holding time affects only the exit. */
async function expectSettled(locator: Locator): Promise<void> {
  await expect(locator).toHaveCSS('opacity', '1');
  await expect
    .poll(() => locator.evaluate((el) => el.getAnimations({ subtree: true }).length))
    .toBe(0);
}

async function centerOf(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('the element is not rendered');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Whether the point hits the element, one of its descendants, or neither. */
async function hits(locator: Locator, point: Point): Promise<boolean> {
  return locator.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point);
}

test.describe('Issue #361 — a departing dialog or toast keeps its pointer footprint', () => {
  test('PTO form: repeated clicks on Cancel and on the backdrop reach nothing underneath', async ({
    page,
  }) => {
    await stubPtoList(page, 'empty');
    const requests = recordRequests(page);
    await login(page);
    const timeline = await animationTimeline(page);
    const addPto = page.getByRole('button', { name: /^add pto$/i });
    const dialog = page.getByRole('dialog');

    await addPto.click();
    await expectSettled(dialog);
    const cancel = await centerOf(dialog.getByRole('button', { name: 'Cancel' }));
    const save = await centerOf(dialog.getByRole('button', { name: 'Save PTO' }));
    const covered = await centerOf(addPto);
    const cellId = await page.evaluate(
      ({ x, y }) =>
        document
          .elementsFromPoint(x, y)
          .find((el) => el.matches('[data-testid^="day-cell-"][role="button"]'))
          ?.getAttribute('data-testid') ?? null,
      cancel,
    );
    if (!cellId) throw new Error('no activatable day cell sits underneath Cancel');
    const cell = page.getByTestId(cellId);

    await hold(timeline);
    await page.mouse.click(cancel.x, cancel.y);
    await expect(dialog).toHaveAttribute('inert', '');
    for (const point of [cancel, save, covered]) {
      await page.mouse.click(point.x, point.y);
      // A click that reached the calendar would have reopened the form.
      expect(await dialog.getAttribute('inert'), 'the form must still be exiting').toBe('');
    }
    expect(await hits(cell, cancel), 'the day cell must stay covered').toBe(false);
    expect(await hits(addPto, covered), 'Add PTO must stay covered').toBe(false);

    await release(timeline);
    await expect(dialog).toHaveCount(0);
    expect(requests).not.toContain('POST /pto');

    // Nothing is left behind: the covered day cell works at the same point.
    expect(await hits(cell, cancel)).toBe(true);
    await page.mouse.click(cancel.x, cancel.y);
    await expect(page.getByRole('dialog', { name: /add pto/i })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    test(`toast: clicks inside its footprint cannot sign out or retry (reduced motion: ${reducedMotion})`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await stubPtoList(page, 'error');
      const requests = recordRequests(page);
      await login(page);
      const timeline = await animationTimeline(page);
      const toast = page.locator('[data-toast-id]');
      const signOut = page.getByRole('button', { name: /sign out/i });
      await expect(toast).toHaveCount(1);
      await expectSettled(toast);

      const dismiss = await centerOf(toast.getByTestId('toast-dismiss'));
      const retry = await centerOf(toast.getByTestId('toast-action'));
      const signOutBox = await signOut.boundingBox();
      const toastBox = await toast.boundingBox();
      if (!signOutBox || !toastBox) throw new Error('Sign out or the toast is not rendered');
      // Dismiss is painted over Sign out, so a double click is enough to hit it.
      expect(dismiss.x).toBeGreaterThan(signOutBox.x);
      expect(dismiss.x).toBeLessThan(signOutBox.x + signOutBox.width);
      expect(dismiss.y).toBeGreaterThan(signOutBox.y);
      expect(dismiss.y).toBeLessThan(signOutBox.y + signOutBox.height);

      await hold(timeline);
      await page.mouse.click(dismiss.x, dismiss.y);
      await expect(toast).toHaveAttribute('inert', '');
      const before = requests.length;
      await page.mouse.click(dismiss.x, dismiss.y);
      await page.mouse.click(retry.x, retry.y);
      expect(requests.slice(before), 'no sign-out and no retry').toEqual([]);
      expect(await hits(signOut, dismiss), 'Sign out must stay covered').toBe(false);
      await expect(toast).toHaveAttribute('inert', '');

      // Only the footprint is covered: just outside it the page is hit.
      const viewport = page.getByTestId('toast-viewport');
      const middle = toastBox.y + toastBox.height / 2;
      const center = toastBox.x + toastBox.width / 2;
      expect(await hits(viewport, { x: center, y: middle })).toBe(true);
      expect(await hits(viewport, { x: toastBox.x - 2, y: middle })).toBe(false);
      expect(await hits(viewport, { x: center, y: toastBox.y + toastBox.height + 2 })).toBe(false);
      await page.getByRole('button', { name: /^add pto$/i }).click();
      await expect(page.getByRole('dialog', { name: /add pto/i })).toBeVisible();

      await release(timeline);
      await expect(toast).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // Nothing is left behind: the same point now signs out.
      await page.mouse.click(dismiss.x, dismiss.y);
      await expect(page).toHaveURL(/\/login/);
      expect(requests).toContain('POST /auth/logout');
    });
  }
});
