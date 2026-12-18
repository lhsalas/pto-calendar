/** macOS and Windows have no Linux procfs descriptor paths. Use a per-owner
 * SQLite transaction for exclusion and crash recovery. Store the same bounded
 * HMAC record as on Linux, never the PAT, note or request body. */
import { lstatSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, parse } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CreateIntentError, type CreateIntent, type CreateIntentLease } from './create-intent.js';

export function desktopPath(path: string): string[] | null {
  if (
    !isAbsolute(path) ||
    path === parse(path).root ||
    path.includes('\0') ||
    normalize(path) !== path ||
    path.length > 4096 ||
    (process.platform === 'win32' && !/^[a-z]:\\/i.test(path))
  )
    return null;
  return [path];
}

function local<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    throw new CreateIntentError(
      (error as { errcode?: number }).errcode === 5 ? 'BUSY' : 'UNAVAILABLE',
    );
  }
}

function connect(directory: string, owner: string): DatabaseSync {
  return local(() => {
    // Reject symlinks and junctions, allowing Windows short names.
    for (let part = dirname(directory); part !== dirname(part); part = dirname(part)) {
      if (lstatSync(part, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error();
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const dir = lstatSync(directory);
    const path = join(directory, owner + '.sqlite');
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (
      !dir.isDirectory() ||
      (process.platform !== 'win32' &&
        (dir.uid !== process.getuid!() || (dir.mode & 0o077) !== 0)) ||
      (file && (!file.isFile() || file.nlink !== 1))
    )
      throw new Error();
    return new DatabaseSync(path, { timeout: 0 });
  });
}

export async function desktopIntent<T>(
  directory: string,
  owner: string,
  admit: (stored: string | null) => { intent: CreateIntent; text: string },
  signal: AbortSignal | undefined,
  act: (lease: CreateIntentLease) => Promise<T>,
): Promise<T> {
  const db = connect(directory, owner);
  let active = true;
  try {
    const read = () => db.prepare('SELECT body FROM pending WHERE id = 1').get()?.['body'];
    const stored = local(() => {
      db.exec(`PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL) STRICT;`);
      const body = read();
      if (body === undefined) return null;
      if (typeof body !== 'string' || body.length > 2048) throw new Error();
      return body;
    });
    const { intent, text } = admit(stored);
    if (stored === null) {
      // Commit before dispatch. Reacquire the lock and check our exact row in
      // case a concurrent recovery completed in the intervening window.
      signal?.throwIfAborted();
      local(() => db.prepare('INSERT INTO pending VALUES (1, ?)').run(text));
      try {
        db.exec('COMMIT; BEGIN IMMEDIATE');
        if (read() !== text) throw new Error();
        if (signal?.aborted) db.exec('DELETE FROM pending WHERE id = 1; COMMIT');
      } catch {
        throw new CreateIntentError('UNAVAILABLE', {
          operationId: intent.operationId,
          expiresAt: intent.expiresAt,
        });
      }
    }
    signal?.throwIfAborted();
    let completed = false;
    return await act(
      Object.freeze({
        intent,
        complete() {
          if (completed) return;
          try {
            if (!active) throw new Error();
            db.exec('DELETE FROM pending WHERE id = 1; COMMIT');
            completed = true;
          } catch {
            throw new CreateIntentError('UNAVAILABLE', {
              operationId: intent.operationId,
              expiresAt: intent.expiresAt,
            });
          }
        },
      }),
    );
  } finally {
    active = false;
    // Closing rolls back the open transaction and keeps an unconfirmed intent.
    try {
      db.close();
    } catch {
      /* Never mask the dispatch result. */
    }
  }
}
