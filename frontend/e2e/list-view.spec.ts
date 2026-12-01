import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/disposable-pto-member';

function formatWeekday(date: Date): { iso: string; label: string } {
  return {
    iso: date.toISOString().slice(0, 10),
    label: date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }),
  };
}

function nextWeekdayFromToday(offsetDays: number): { iso: string; label: string } {
  const now = new Date();
  const candidate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays),
  );
  while (candidate.getUTCDay() === 0 || candidate.getUTCDay() === 6) {
    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }
  return formatWeekday(candidate);
}

/**
 * The edit always lands on a weekday at least `days` after the create date.
 * This stays strictly later when the create offset rolls over a weekend, and
 * both dates remain inside the 90-day list window.
 */
function weekdayAtLeastDaysAfter(startIso: string, days: number): { iso: string; label: string } {
  const candidate = new Date(`${startIso}T00:00:00Z`);
  candidate.setUTCDate(candidate.getUTCDate() + days);
  while (candidate.getUTCDay() === 0 || candidate.getUTCDay() === 6) {
    candidate.setUTCDate(candidate.getUTCDate() + 1);
  }
  return formatWeekday(candidate);
}

async function login(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: /calendar/i })).toBeVisible();
}

test.use({ serviceWorkers: 'block' });

test.describe('Sprint 4 — list view', () => {
  test.describe.configure({ retries: 0 });
  test('switching to list shows upcoming PTOs, clicking a row opens the modal, editing updates the row', async ({
    page,
    disposablePtoMember,
  }) => {
    await login(page, disposablePtoMember.email, disposablePtoMember.password);
    const day = nextWeekdayFromToday(20);
    const newDay = weekdayAtLeastDaysAfter(day.iso, 5);

    await page.getByRole('button', { name: /^add pto$/i }).click();
    await page.getByLabel(/start date/i).fill(day.iso);
    await page.getByLabel(/end date/i).fill(day.iso);
    await page.getByLabel(/day part/i).selectOption('morning');
    await page.getByRole('button', { name: /save pto/i }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();

    await page.getByTestId('view-option-list').click();
    await expect(page.getByRole('radio', { name: /show upcoming pto list/i })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    const row = page
      .locator('[data-testid^="upcoming-row-"]')
      .filter({ hasText: day.label })
      .filter({ hasText: disposablePtoMember.name });
    await expect(row).toBeVisible();
    await row.locator('button').first().click();
    const viewModal = page.getByRole('dialog', { name: /pto details/i });
    await expect(viewModal).toBeVisible();

    await viewModal.getByRole('button', { name: /^edit$/i }).click();
    await expect(page.getByText(/edit pto/i)).toBeVisible();
    await page.getByLabel(/start date/i).fill(newDay.iso);
    await page.getByLabel(/end date/i).fill(newDay.iso);
    await page.getByRole('button', { name: /save pto/i }).click();
    await expect(page.getByText(/pto updated/i)).toBeVisible();

    await expect(
      page
        .locator('[data-testid^="upcoming-row-"]')
        .filter({ hasText: newDay.label })
        .filter({ hasText: disposablePtoMember.name }),
    ).toBeVisible();
  });
});
