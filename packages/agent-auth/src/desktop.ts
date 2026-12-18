/** Windows and macOS. The only disk record is the non-secret origin binding. */
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AsyncEntry } from '@napi-rs/keyring';

import { AgentAuthError } from './errors.js';
import type { KeyringPort, ProfileFilesPort } from './profiles.js';
import { requireProfileName, validateStoredProfile } from './validation.js';

declare const PTO_BUNDLED: boolean;

function nativeEntry(
  account: string,
): Pick<AsyncEntry, 'getPassword' | 'setPassword' | 'deleteCredential'> {
  // Load just the verified binding. The generic loader accepts an environment override.
  const suffix = process.platform === 'win32' ? '-msvc' : '';
  const name = `@napi-rs/keyring-${process.platform}-${process.arch}${suffix}`;
  const module =
    typeof PTO_BUNDLED !== 'undefined' && PTO_BUNDLED
      ? fileURLToPath(new URL('../libexec/keyring.node', import.meta.url))
      : name;
  const binding = createRequire(import.meta.url)(module) as { AsyncEntry: typeof AsyncEntry };
  return new binding.AsyncEntry('org.pto-calendar.agent-auth', account);
}

export function desktopKeyring(open = nativeEntry): KeyringPort {
  async function access<T>(
    profile: string,
    origin: string,
    action: (entry: ReturnType<typeof open>) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const account = createHash('sha256')
      .update(JSON.stringify([profile, origin]))
      .digest('hex');
    try {
      return await action(open(account));
    } catch {
      throw new AgentAuthError(signal?.aborted ? 'INPUT_CANCELLED' : 'KEYRING_FAILED');
    }
  }
  return {
    get: (profile, origin, signal) =>
      access(profile, origin, (entry) => entry.getPassword(signal), signal),
    set: (profile, origin, token) => access(profile, origin, (entry) => entry.setPassword(token)),
    remove: (profile, origin) => access(profile, origin, (entry) => entry.deleteCredential()),
  };
}

function local<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof AgentAuthError) throw error;
    throw new AgentAuthError(
      (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'FILE_BUSY' : 'FILE_UNAVAILABLE',
    );
  }
}

export function desktopFiles(directory: string): ProfileFilesPort {
  return {
    async withProfile(profile, create, action) {
      const name = 'profile-' + requireProfileName(profile); // Avoid Windows device names.
      const path = join(directory, name + '.json');
      const lock = join(directory, name + '.lock');
      const locked = local(() => {
        if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
        const dir = lstatSync(directory, { throwIfNoEntry: false });
        if (!dir) return false;
        if (
          !dir.isDirectory() ||
          relative(directory, realpathSync.native(directory)) !== '' ||
          (process.platform !== 'win32' &&
            (dir.uid !== process.getuid!() || (dir.mode & 0o077) !== 0))
        ) {
          throw new AgentAuthError('FILE_UNSAFE');
        }
        mkdirSync(lock, { mode: 0o700 });
        return true;
      });

      // Hold the profile lock across the asynchronous OS operation. Bindings are
      // immutable until removal, including when a token is rotated at the same site.
      const read = () =>
        local(() => {
          if (!locked) return null;
          const stat = lstatSync(path, { throwIfNoEntry: false });
          if (!stat) return null;
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096)
            throw new AgentAuthError('FILE_UNSAFE');
          try {
            const record = validateStoredProfile(JSON.parse(readFileSync(path, 'utf8')), profile);
            if (record.storage === 'keyring') return record;
          } catch {
            // Never expose a malformed record, OS error or path.
          }
          throw new AgentAuthError('PROFILE_CORRUPT');
        });
      try {
        return await action({
          read: async () => read(),
          async write(record) {
            if (!locked || record.storage !== 'keyring') throw new AgentAuthError('FILE_UNSAFE');
            if (!read())
              local(() =>
                writeFileSync(path, JSON.stringify(record), {
                  mode: 0o600,
                  flag: 'wx',
                  flush: true,
                }),
              );
          },
          async remove() {
            if (!read()) return false;
            local(() => unlinkSync(path));
            return true;
          },
        });
      } finally {
        if (locked) local(() => rmdirSync(lock));
      }
    },
  };
}
