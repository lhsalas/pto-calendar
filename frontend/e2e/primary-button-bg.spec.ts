import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/disposable-pto-member';

interface LoginCredentials {
  email: string;
  password: string;
}

/** Month is zero-based, matching Date.UTC and the application calendar. */
interface MonthContext {
  year: number;
  month: number;
}

interface FakeCellOptions {
  chips?: number;
  overflow?: boolean;
  holiday?: boolean;
}

/** The hover-only journey does not write, so the seeded member is enough. */
const SEED = { email: 'dev1@example.com', password: 'dev1-dev-password' };

const FIXED_MONTH: MonthContext = { year: 2026, month: 1 };

async function login(page: Page, credentials: LoginCredentials): Promise<void> {
  await page.goto('/');
  await page.getByLabel(/email/i).fill(credentials.email);
  await page.getByLabel(/password/i).fill(credentials.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: /calendar/i })).toBeVisible();
}

function currentUtcMonth(): MonthContext {
  const now = new Date();
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() };
}

function monthPrefix(month: MonthContext): string {
  return `${month.year}-${String(month.month + 1).padStart(2, '0')}-`;
}

function monthLabel(month: MonthContext): string {
  return new Date(Date.UTC(month.year, month.month, 1)).toLocaleString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function holidayDatesFromPayload(payload: unknown): Set<string> {
  if (!Array.isArray(payload)) {
    throw new Error(
      'The calendar holiday response was not a list; no holiday-free primary-button date can be selected.',
    );
  }
  const dates = new Set<string>();
  for (const entry of payload) {
    if (typeof entry !== 'object' || entry === null || !('date' in entry)) {
      throw new Error(
        'The calendar holiday response contained an unexpected entry; no holiday-free primary-button date can be selected.',
      );
    }
    const date = (entry as { date?: unknown }).date;
    if (!isIsoDate(date)) {
      throw new Error(
        'The calendar holiday response contained an unexpected date; no holiday-free primary-button date can be selected.',
      );
    }
    dates.add(date);
  }
  return dates;
}

/**
 * Logs in for real, then waits for the requests that populate the current
 * month grid and for the rendered grid itself. No sleep and no extra request
 * are used: the promises listen to the application's existing PTO and holiday
 * loads, and the grid/header/loading assertions confirm its rendered state.
 */
async function loginAndWaitForLoadedGrid(
  page: Page,
  credentials: LoginCredentials,
): Promise<{ holidayDates: Set<string>; month: MonthContext }> {
  const month = currentUtcMonth();
  const ptoResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/pto' && response.request().method() === 'GET';
  });
  const holidayResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/holidays' && response.request().method() === 'GET';
  });

  await login(page, credentials);

  const [pto, holidays] = await Promise.all([ptoResponse, holidayResponse]);
  if (!pto.ok()) {
    throw new Error('The calendar PTO request failed; no primary-button date can be selected.');
  }
  if (!holidays.ok()) {
    throw new Error(
      'The calendar holiday request failed; no holiday-free primary-button date can be selected.',
    );
  }
  let payload: unknown;
  try {
    payload = await holidays.json();
  } catch {
    throw new Error(
      'The calendar holiday response was not JSON; no holiday-free primary-button date can be selected.',
    );
  }
  const holidayDates = holidayDatesFromPayload(payload);

  const grid = page.getByRole('grid', { name: /^month grid$/i });
  await expect(grid).toBeVisible();
  await expect(page.getByRole('status', { name: /loading calendar/i })).toHaveCount(0);
  await expect(page.getByTestId('header-label')).toHaveText(monthLabel(month));

  return { holidayDates, month };
}

/**
 * Picks the first empty in-month weekday in the already-rendered current-month
 * grid. Empty means no PTO chips, no overflow indicator and no holiday badge,
 * so one created chip cannot be clipped by the DayCell three-chip limit or
 * hidden by unrelated PTO ordering. The holiday response dates are also
 * excluded in case its React update lands after the grid.
 */
async function chooseEmptyWeekday(
  page: Page,
  holidayDates: ReadonlySet<string>,
  month: MonthContext,
): Promise<string> {
  const prefix = monthPrefix(month);
  const cells = page
    .getByRole('grid', { name: /^month grid$/i })
    .locator('[data-testid^="day-cell-"]');
  const count = await cells.count();

  for (let index = 0; index < count; index += 1) {
    const cell = cells.nth(index);
    const testId = await cell.getAttribute('data-testid');
    if (!testId?.startsWith('day-cell-')) continue;
    const iso = testId.slice('day-cell-'.length);
    if (!isIsoDate(iso) || !iso.startsWith(prefix)) continue;
    const dayOfWeek = new Date(`${iso}T00:00:00Z`).getUTCDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) continue;
    if (holidayDates.has(iso)) continue;

    const chips = await cell.locator('button').count();
    const overflow = await cell
      .locator('span')
      .filter({ hasText: /^\+\d+ more$/ })
      .count();
    const holidays = await cell.locator('[data-testid^="holiday-badge-"]').count();
    if (chips === 0 && overflow === 0 && holidays === 0) return iso;
  }

  throw new Error(
    `No empty current-month weekday is available for ${prefix.slice(0, 7)}; every in-month weekday has PTO or holiday content.`,
  );
}

function fakeCell(iso: string, options: FakeCellOptions = {}): string {
  const chips = Array.from(
    { length: options.chips ?? 0 },
    (_, index) => `<button type="button">PTO ${index + 1}</button>`,
  ).join('');
  const overflow = options.overflow ? '<span>+1 more</span>' : '';
  const holiday = options.holiday
    ? `<span data-testid="holiday-badge-${iso}-US">Holiday</span>`
    : '';
  return `<div data-testid="day-cell-${iso}">${chips}${overflow}${holiday}</div>`;
}

function fakeGrid(cells: string[]): string {
  return `<div role="grid" aria-label="Month grid">${cells.join('')}</div>`;
}

async function setTheme(page: Page, mode: 'light' | 'dark'): Promise<void> {
  const testId = mode === 'dark' ? 'theme-option-dark' : 'theme-option-light';
  await page.getByTestId(testId).click();
  if (mode === 'dark') {
    await expect(page.locator('html')).toHaveClass(/dark/);
  } else {
    await expect(page.locator('html')).not.toHaveClass(/dark/);
  }
}

async function backgroundOf(page: Page, locator: ReturnType<Page['locator']>): Promise<string> {
  return locator.evaluate((el: Element) => window.getComputedStyle(el).backgroundColor);
}

test.describe('Issue #53 — primary button + today-bg have a visible terracotta fill', () => {
  test.describe.configure({ retries: 0 });

  test.describe('writing target isolation', () => {
    test.use({ serviceWorkers: 'block' });

    test('Add PTO / Save PTO / Edit / today badge render with #b5533a background in light + dark', async ({
      page,
      disposablePtoMember,
    }) => {
      const { holidayDates, month } = await loginAndWaitForLoadedGrid(page, disposablePtoMember);
      const day = await chooseEmptyWeekday(page, holidayDates, month);

      await page.getByRole('button', { name: /^add pto$/i }).click();
      await page.getByLabel(/start date/i).fill(day);
      await page.getByLabel(/end date/i).fill(day);
      await page.getByLabel(/day part/i).selectOption('morning');
      await page.getByRole('button', { name: /save pto/i }).click();
      await expect(page.getByRole('dialog', { name: /add pto/i })).not.toBeVisible();

      const TERRACOTTA = 'rgb(181, 83, 58)';

      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);

        const addBtn = page.getByRole('button', { name: /^add pto$/i });
        await expect(addBtn, `Add PTO visible (${theme})`).toBeVisible();
        expect(await backgroundOf(page, addBtn), `Add PTO bg (${theme})`).toBe(TERRACOTTA);

        await addBtn.click();
        const saveBtn = page.getByRole('button', { name: /save pto/i });
        await expect(saveBtn, `Save PTO visible (${theme})`).toBeVisible();
        expect(await backgroundOf(page, saveBtn), `Save PTO bg (${theme})`).toBe(TERRACOTTA);
        await page.getByRole('button', { name: /cancel/i }).click();

        const chip = page
          .getByTestId(`day-cell-${day}`)
          .getByRole('button', { name: disposablePtoMember.name });
        await expect(chip, `chip visible (${theme})`).toBeVisible();
        await chip.click();
        const editBtn = page.getByRole('button', { name: /^edit$/i });
        await expect(editBtn, `Edit visible (${theme})`).toBeVisible();
        expect(await backgroundOf(page, editBtn), `Edit bg (${theme})`).toBe(TERRACOTTA);
        await page.getByRole('button', { name: /^close$/i }).click();

        const todayBadge = page.locator('.bg-accent.rounded-full').first();
        await expect(todayBadge, `today badge visible (${theme})`).toBeVisible();
        expect(await backgroundOf(page, todayBadge), `today badge bg (${theme})`).toBe(TERRACOTTA);
      }
    });
  });

  test('Add PTO button darkens to #a04c32 on hover (accent-hover token is wired)', async ({
    page,
  }) => {
    await login(page, SEED);
    const addBtn = page.getByRole('button', { name: /^add pto$/i });
    await expect(addBtn).toBeVisible();
    await addBtn.hover();
    const HOVER_TERRACOTTA = 'rgb(160, 76, 50)';
    await expect
      .poll(() => addBtn.evaluate((el: Element) => window.getComputedStyle(el).backgroundColor), {
        timeout: 1_000,
      })
      .toBe(HOVER_TERRACOTTA);
  });
});

test.describe('primary button date selection', () => {
  test('chooses a later empty weekday when earlier in-month weekdays are saturated', async ({
    page,
  }) => {
    await page.setContent(
      fakeGrid([
        fakeCell('2026-01-30'),
        fakeCell('2026-02-02', { chips: 3, overflow: true }),
        fakeCell('2026-02-03', { holiday: true }),
        fakeCell('2026-02-04', { chips: 2 }),
        fakeCell('2026-02-05', { chips: 3 }),
        fakeCell('2026-02-06'),
        fakeCell('2026-02-07'),
      ]),
    );

    expect(await chooseEmptyWeekday(page, new Set(['2026-02-03']), FIXED_MONTH)).toBe('2026-02-06');
  });

  test('fails with a clear diagnostic when no empty current-month weekday exists', async ({
    page,
  }) => {
    await page.setContent(
      fakeGrid([
        fakeCell('2026-02-02', { chips: 3, overflow: true }),
        fakeCell('2026-02-03', { chips: 3 }),
        fakeCell('2026-02-04', { chips: 3 }),
        fakeCell('2026-02-05', { chips: 3 }),
        fakeCell('2026-02-06', { chips: 3 }),
        fakeCell('2026-02-07'),
      ]),
    );

    let error: unknown;
    try {
      await chooseEmptyWeekday(page, new Set(), FIXED_MONTH);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(
      /No empty current-month weekday is available for 2026-02/,
    );
  });
});
