// Reading another tool's SQLite store without touching it. The `sqlite3` that
// ships with macOS does the reading, in read-only mode, so nothing here can
// write to a store, hold a lock on it for long, or leave a file beside it.

import { execFileSync } from 'node:child_process'

/**
 * Rows of a query, or null when the store cannot be read just now (missing,
 * busy, or `sqlite3` is not installed). Callers keep their last reading.
 *
 * `isImmutable` reads the file as it stands and nothing else. It is for a
 * store in write-ahead mode that has no shared-memory file beside it, which a
 * read-only connection cannot open any other way.
 *
 * @param {string} db
 * @param {string} sql
 * @param {{ isImmutable?: boolean }} [opts]
 * @returns {Record<string, unknown>[] | null}
 */
export function rows(db, sql, opts = {}) {
  const uri = `file:${db.split('/').map(encodeURIComponent).join('/')}?immutable=1`
  const args = opts.isImmutable ? ['-json', uri, sql] : ['-readonly', '-json', db, sql]
  try {
    const out = execFileSync('sqlite3', args, {
      encoding: 'utf8',
      timeout: 2500,
      maxBuffer: 8 << 20,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const text = out.trim()
    return text === '' ? [] : JSON.parse(text)
  } catch {
    return null
  }
}
