import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { test as base, expect } from '@playwright/test';
import { createPrismaClient } from '../../../backend/src/lib/prismaClient';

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

/** Only these literal hosts are local targets. */
const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'];
/** The two disposable databases the suite is allowed to touch. */
const DISPOSABLE_DATABASES = ['pto', 'pto_test'];

/** A DNS name such as `127.example.com` is not a loopback address. */
function assertLoopbackHost(hostname: string, label: string): void {
  const host = hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
  if (!LOOPBACK_HOSTS.includes(host)) {
    throw new Error(`${label} must name a literal loopback host.`);
  }
}

/**
 * The fixture may only write to the designated disposable database, and only
 * when the environment names it explicitly. There is no fallback, and the URL
 * is never echoed because it can carry credentials.
 */
function approvedDatabaseUrl(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') {
    throw new Error('DATABASE_URL is required; the PTO fixture refuses to guess a database.');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('DATABASE_URL must be an absolute URL.');
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error('DATABASE_URL must use the postgres or postgresql scheme.');
  }
  assertLoopbackHost(url.hostname, 'DATABASE_URL');
  let database: string;
  try {
    database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  } catch {
    throw new Error('DATABASE_URL must name a disposable database.');
  }
  if (!DISPOSABLE_DATABASES.includes(database)) {
    throw new Error('DATABASE_URL must target the disposable /pto or /pto_test database.');
  }
  const parameters = [...url.searchParams];
  const onlyPublicSchema =
    parameters.length === 0 ||
    (parameters.length === 1 && parameters[0]?.[0] === 'schema' && parameters[0]?.[1] === 'public');
  if (!onlyPublicSchema) {
    throw new Error(
      'DATABASE_URL may only carry ?schema=public; host and port overrides are refused.',
    );
  }
  return raw;
}

/**
 * A browser or API target must be named explicitly and stay on a local HTTP
 * origin. No path, query, fragment or URL credentials are accepted.
 */
function localHttpOrigin(raw: string | undefined, label: string): string {
  if (raw === undefined || raw.trim() === '') {
    throw new Error(`${label} is required; the PTO fixture refuses to guess a target.`);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} must be an absolute URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must use http or https.`);
  }
  assertLoopbackHost(url.hostname, label);
  if (url.username !== '' || url.password !== '') {
    throw new Error(`${label} must not carry URL credentials.`);
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error(`${label} must be an origin without a path, query or fragment.`);
  }
  return url.origin;
}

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
 */
export const test = base.extend<DisposablePtoFixtures>({
  disposablePtoMember: async ({ baseURL }, provide) => {
    // Guard the targets before the first write, then keep one client for the
    // member's lifetime so teardown can run even when the test fails.
    const databaseUrl = approvedDatabaseUrl(process.env.DATABASE_URL);
    localHttpOrigin(baseURL, 'baseURL');
    localHttpOrigin(process.env.VITE_API_BASE_URL, 'VITE_API_BASE_URL');
    const prisma = createPrismaClient(databaseUrl);
    const token = randomUUID();
    const member: DisposablePtoMember = {
      id: '',
      name: `${NAME_PREFIX} ${token.slice(0, 12)}`,
      email: `${EMAIL_PREFIX}${token}@example.com`,
      password: PASSWORD,
    };
    try {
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
    } finally {
      try {
        if (member.id !== '') await deleteDisposableMember(prisma, member);
      } finally {
        await prisma.$disconnect();
      }
    }
  },
});

export { expect };
