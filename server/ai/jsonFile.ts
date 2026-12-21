/**
 * One JSON value in one file, written atomically (a temp file, then a rename), one write at a
 * time. The learning data (feedback, outcomes, learned rules) uses it. No database: the files
 * are small and live in the gitignored data folder.
 */
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { nodeWorkspaceFs } from '../workspace/store';
import type { WorkspaceFs } from '../workspace/store';

export interface JsonFile<T> {
  get(): T;
  /** Replaces the value and writes it. */
  set(value: T): Promise<void>;
}

export interface JsonFileOptions {
  fs?: WorkspaceFs;
  newId?: () => string;
  warn?: (message: string) => void;
}

/** A value in memory only, for tests. */
export function memoryJsonFile<T>(initial: T): JsonFile<T> {
  let value = initial;
  return {
    get: () => value,
    set: async (v) => {
      value = v;
    },
  };
}

/**
 * Opens the file. A missing file, a file of another `version`, or a file that is not JSON gives
 * `empty` (the last one with a warning).
 */
export async function openJsonFile<T>(filePath: string, version: number, empty: T, opts: JsonFileOptions = {}): Promise<JsonFile<T>> {
  const fs = opts.fs ?? nodeWorkspaceFs;
  const newId = opts.newId ?? (() => randomUUID());
  const dir = dirname(filePath);
  await fs.mkdir(dir);
  let value = empty;
  const text = await fs.readFile(filePath);
  if (text !== null) {
    try {
      const parsed = JSON.parse(text) as { version?: number; value?: T };
      if (parsed.version === version && parsed.value !== undefined) value = parsed.value;
    } catch {
      (opts.warn ?? console.warn)(`${filePath} is not valid JSON. It starts empty.`);
    }
  }
  let queue = Promise.resolve();
  return {
    get: () => value,
    set(v) {
      value = v;
      const write = queue.then(async () => {
        const tmp = join(dir, `.${newId()}.tmp`);
        try {
          await fs.writeFileSynced(tmp, `${JSON.stringify({ version, value })}\n`);
          await fs.rename(tmp, filePath);
        } catch (err) {
          await fs.rm(tmp).catch(() => undefined);
          throw err;
        }
      });
      queue = write.catch(() => undefined);
      return write;
    },
  };
}
