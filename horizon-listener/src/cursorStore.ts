import { promises as fs } from 'fs';
import * as path from 'path';

/**
 * Persists the polling cursor between listener restarts.
 *
 * The listener calls `load()` once at startup (to resume where it left off)
 * and `save(cursor)` after each processed page. Implementations should be
 * durable enough that a crash between pages does not lose progress; the
 * listener guarantees at-least-once delivery, so a cursor that lags behind
 * the last processed page may cause events to be replayed.
 */
export interface CursorStore {
  /**
   * Returns the last saved cursor, or `undefined` if none has been saved yet.
   */
  load(): Promise<string | undefined>;

  /**
   * Persists the given cursor. Called after each processed page.
   */
  save(cursor: string): Promise<void>;
}

/**
 * A {@link CursorStore} that persists the cursor to a file on disk.
 *
 * Writes are atomic: the cursor is written to a temporary file in the same
 * directory and then renamed over the target file, so a crash mid-write
 * leaves either the previous cursor or the new one, never a partial value.
 * Parent directories are created on demand.
 */
export class FileCursorStore implements CursorStore {
  private readonly filePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    if (!filePath) {
      throw new Error('FileCursorStore requires a non-empty file path');
    }
    this.filePath = path.resolve(filePath);
  }

  async load(): Promise<string | undefined> {
    try {
      const contents = await fs.readFile(this.filePath, 'utf8');
      const trimmed = contents.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    } catch (err) {
      if (isNotFound(err)) {
        return undefined;
      }
      throw err;
    }
  }

  async save(cursor: string): Promise<void> {
    // Serialize writes so concurrent saves cannot interleave temp files or
    // rename out of order.
    const next = this.writeQueue.then(() => this.writeAtomically(cursor));
    // Keep the queue alive even if this write fails.
    this.writeQueue = next.catch(() => undefined);
    return next;
  }

  private async writeAtomically(cursor: string): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });

    const tempPath = path.join(
      dir,
      `.${path.basename(this.filePath)}.${process.pid}.${Date.now()}.${Math.random()
        .toString(36)
        .slice(2)}.tmp`,
    );

    try {
      await fs.writeFile(tempPath, cursor, 'utf8');
      await fs.rename(tempPath, this.filePath);
    } catch (err) {
      // Best-effort cleanup of the temp file; ignore cleanup failures.
      await fs.unlink(tempPath).catch(() => undefined);
      throw err;
    }
  }
}

function isNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as NodeJS.ErrnoException).code === 'ENOENT'
  );
}