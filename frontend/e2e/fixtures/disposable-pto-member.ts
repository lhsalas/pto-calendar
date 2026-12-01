import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { test as base, expect } from '@playwright/test';
import { createPrismaClient } from '../../../backend/src/lib/prismaClient';
import {
  canonicalDatabaseUrl,
  checkedHttpOrigin,
  installRequestOriginGuard,
  type RequestOriginGuardClose,
} from './disposable-pto-targets';

export interface DisposablePtoMember {
  id: string;
  name: string;
  email: string;
  password: string;
}

type TestPrismaClient = ReturnType<typeof createPrismaClient>;
type DisposablePtoFixtures = { disposablePtoMember: DisposablePtoMember };

const EMAIL_PREFIX = 'e2e-pto-member-';
const NAME_PREFIX = 'E2E PTO Member';
const PASSWORD = 'e2e-pto-member-password';
const DISPLAY_COLOR = '#0EA5E9';

/**
 * Exact owner/actor scoped teardown: only rows that belong to this member.
 * Audit rows reference the user without a cascade, so they go first; the
 * remaining deletes are safe even when a journey never created those rows.
 */
async function deleteDisposableMember(
  prisma: TestPrismaClient,
  member: DisposablePtoMember,
): Promise<void> {
  await prisma.$transaction([
    prisma.personalAccessToken.deleteMany({ where: { ownerId: member.id } }),
    prisma.holiday.deleteMany({ where: { createdById: member.id } }),
    prisma.auditLog.deleteMany({ where: { actorUserId: member.id } }),
    prisma.pTORequest.deleteMany({ where: { userId: member.id } }),
    prisma.ptoCreateReplay.deleteMany({ where: { ownerId: member.id } }),
    prisma.user.deleteMany({ where: { id: member.id } }),
  ]);
}

/**
 * Issue #327: one fresh synthetic member per test. Two journeys can then write
 * PTO on the same date without colliding with each other or with a seeded
 * member, and the teardown removes exactly the rows this member owns.
 *
 * Writing journeys also set `serviceWorkers: 'block'` in their describe. The
 * request guard attaches to the one page the journey uses before the first
 * database write or navigation, so an origin that differs from the checked UI
 * or API target cannot receive traffic. The guard is closed only by closing
 * that guarded context; Fetch is never disabled or detached while it can issue
 * requests. Member rows are removed only after the guard confirms that the
 * page/context actually closed; an unconfirmed shutdown disconnects without
 * deleting rows and reports a generic actionable error.
 */
export const test = base.extend<DisposablePtoFixtures>({
  disposablePtoMember: async ({ page, baseURL }, provide) => {
    const databaseUrl = canonicalDatabaseUrl(process.env.DATABASE_URL);
    const uiOrigin = checkedHttpOrigin(baseURL, 'baseURL');
    const apiOrigin = checkedHttpOrigin(process.env.VITE_API_BASE_URL, 'VITE_API_BASE_URL');
    const guard = await installRequestOriginGuard(page, [uiOrigin, apiOrigin]);
    const token = randomUUID();
    const member: DisposablePtoMember = {
      id: '',
      name: `${NAME_PREFIX} ${token.slice(0, 12)}`,
      email: `${EMAIL_PREFIX}${token}@example.com`,
      password: PASSWORD,
    };
    let prisma: TestPrismaClient | undefined;
    let completed = false;
    let teardownFailed = false;
    let teardownError: unknown;
    try {
      try {
        prisma = createPrismaClient(databaseUrl);
      } catch {
        throw new Error('The PTO fixture could not create its database client.');
      }
      const passwordHash = await bcrypt.hash(PASSWORD, 4);
      const created = await prisma.user.create({
        data: {
          name: member.name,
          email: member.email,
          role: 'member',
          colorCode: DISPLAY_COLOR,
          passwordHash,
        },
        select: { id: true },
      });
      member.id = created.id;
      await provide(member);
      completed = true;
    } finally {
      let closeResult: RequestOriginGuardClose | undefined;
      try {
        closeResult = await guard.close();
      } catch {
        closeResult = {
          closed: false,
          error: new Error(
            'The guarded browser context could not be confirmed closed; member rows were not deleted.',
          ),
        };
      }
      if (closeResult.closed) {
        if (closeResult.failure) {
          teardownFailed = true;
          teardownError ??= closeResult.failure;
        }
        try {
          if (prisma && member.id !== '') await deleteDisposableMember(prisma, member);
        } catch (error) {
          teardownFailed = true;
          teardownError ??= error;
        }
      } else {
        teardownFailed = true;
        teardownError ??= new Error(
          'The guarded browser context could not be confirmed closed; member rows were not deleted.',
        );
      }
      try {
        await prisma?.$disconnect();
      } catch (error) {
        teardownFailed = true;
        teardownError ??= error;
      }
    }
    if (completed && teardownFailed) throw teardownError;
  },
});

export { expect };
