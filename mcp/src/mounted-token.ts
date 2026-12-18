import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from 'node:fs';

import { AgentAuthError, type AgentAuthEnvironment } from '@pto-calendar/agent-auth';

const target = '/etc/pto/api-token';

/**
 * Bind the check to the open descriptor. A read-only container root, file
 * permissions, or a writable mount hiding another mount are not sufficient.
 */
function isSecretMount(fd: number): boolean {
  const info = readFileSync('/proc/self/fdinfo/' + fd, 'utf8');
  const id = /^mnt_id:\s+(\d+)$/m.exec(info)?.[1];
  return readFileSync('/proc/self/mountinfo', 'utf8')
    .split('\n')
    .some((line) => {
      const fields = line.split(' ');
      return fields[0] === id && fields[4] === target && fields[5]?.split(',').includes('ro');
    });
}

function readMountedToken(): string {
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const buffer = Buffer.alloc(256);
    if (!stat.isFile() || stat.size < 1 || stat.size >= buffer.length || !isSecretMount(fd))
      throw new Error();
    const count = readSync(fd, buffer);
    if (count !== stat.size) throw new Error();
    // The existing origin-bound resolver validates the exact PAT grammar.
    return buffer.toString('utf8', 0, count).replace(/\r?\n$/, '');
  } finally {
    closeSync(fd);
  }
}

/** Only resolve the file on an authenticated call. Never modify process.env. */
export function mountedEnvironment(
  env: NodeJS.ProcessEnv,
  profile: string | undefined,
  signal: AbortSignal,
): AgentAuthEnvironment {
  if (signal.aborted) throw new AgentAuthError('INPUT_CANCELLED');
  if (profile !== undefined || Object.hasOwn(env, 'PTO_API_TOKEN'))
    throw new AgentAuthError('AMBIGUOUS_CREDENTIALS');
  if (
    env['PTO_API_TOKEN_FILE'] !== target ||
    !Object.hasOwn(env, 'PTO_API_ORIGIN') ||
    !env['PTO_API_ORIGIN']
  )
    throw new AgentAuthError('INVALID_OPTIONS');
  try {
    return { PTO_API_ORIGIN: env['PTO_API_ORIGIN'], PTO_API_TOKEN: readMountedToken() };
  } catch {
    // Never expose the file path, data or underlying OS diagnostics.
    throw new AgentAuthError('CREDENTIAL_MISSING');
  }
}
