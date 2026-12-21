/**
 * The social scan cache (docs/SOCIAL_SCAN_PLAN.md, section 6): the newest scan of each symbol,
 * at most MAX_SCANS symbols. One JSON file, written atomically like the analyses file. No
 * database: the file is small, and a lost file only costs a new scan.
 */
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { SocialScan } from '@shared/types';
import { nodeWorkspaceFs } from '../workspace/store';
import type { WorkspaceFs } from '../workspace/store';

export const MAX_SCANS = 200;
/** 2: the brief format (source counts, bottom line). An older file starts empty. */
const VERSION = 2;

export interface SocialCache {
  get(symbol: string): SocialScan | null;
  save(scan: SocialScan): Promise<void>;
}

export interface SocialCacheOptions {
  fs?: WorkspaceFs;
  newId?: () => string;
  warn?: (message: string) => void;
}

/** A cache in memory only, for tests and for a server without a file. */
export function memorySocialCache(initial: readonly SocialScan[] = []): SocialCache {
  const map = new Map(initial.map((s) => [s.symbol, s]));
  return {
    get: (symbol) => map.get(symbol.toUpperCase()) ?? null,
    save: async (scan) => {
      map.set(scan.symbol, scan);
    },
  };
}

export async function openSocialCache(filePath: string, opts: SocialCacheOptions = {}): Promise<SocialCache> {
  const fs = opts.fs ?? nodeWorkspaceFs;
  const newId = opts.newId ?? (() => randomUUID());
  const dir = dirname(filePath);
  await fs.mkdir(dir);
  let list: SocialScan[] = [];
  const text = await fs.readFile(filePath);
  if (text !== null) {
    try {
      const parsed = JSON.parse(text) as { version?: number; scans?: SocialScan[] };
      if (parsed.version === VERSION && Array.isArray(parsed.scans)) list = parsed.scans;
    } catch {
      (opts.warn ?? console.warn)(`Social cache file ${filePath} is not valid JSON. It starts empty.`);
    }
  }
  let queue = Promise.resolve();

  async function persist(): Promise<void> {
    const tmp = join(dir, `.${newId()}.tmp`);
    try {
      await fs.writeFileSynced(tmp, `${JSON.stringify({ version: VERSION, scans: list })}\n`);
      await fs.rename(tmp, filePath);
    } catch (err) {
      await fs.rm(tmp).catch(() => undefined);
      throw err;
    }
  }

  return {
    get(symbol) {
      const s = symbol.toUpperCase();
      return list.find((x) => x.symbol === s) ?? null;
    },
    async save(scan) {
      list = [scan, ...list.filter((x) => x.symbol !== scan.symbol)].slice(0, MAX_SCANS);
      const write = queue.then(persist);
      queue = write.catch(() => undefined);
      await write;
    },
  };
}
