/**
 * Thin HTTP client for the massive.com REST API.
 *
 * KEY HANDLING. massive.com accepts the key as a bearer token, so the key goes in the
 * `Authorization` header and never in a URL. Errors carry the endpoint PATH and the HTTP
 * status only; nothing from an upstream body is copied into a message.
 *
 * PAGINATION. List endpoints return `next_url` (without the key, CONTRACT trap #5);
 * `getAll` follows it to the end, up to `maxPages`.
 */
import { RateLimitedError, UpstreamTimeoutError, UpstreamUnauthorizedError } from '../provider/errors';

export type FetchLike = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>;

export interface MassiveLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

export interface MassiveClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: FetchLike;
  /** Injectable so backoff tests do not wait. */
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** Retries after the first attempt, on 429 only. */
  maxRetries?: number;
  /** First backoff; doubles each retry. */
  backoffMs?: number;
  log?: MassiveLogger;
}

/** 5xx, unparseable body, network failure. Maps to UPSTREAM_ERROR. */
export class MassiveUpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MassiveUpstreamError';
  }
}

const MAX_RETRY_AFTER_SECONDS = 30;
const noopLog: MassiveLogger = { warn: () => undefined };
const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class MassiveClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly backoffMs: number;
  private readonly log: MassiveLogger;

  constructor(opts: MassiveClientOptions) {
    if (!opts.apiKey) throw new Error('massive.com API key is required');
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? 'https://api.massive.com').replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
    this.sleep = opts.sleep ?? realSleep;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.maxRetries = opts.maxRetries ?? 4;
    this.backoffMs = opts.backoffMs ?? 1_000;
    this.log = opts.log ?? noopLog;
  }

  /** GET `path` (for example `/v3/reference/options/contracts`) with `params`; the parsed JSON body. */
  getJson(path: string, params: Record<string, string | number> = {}): Promise<unknown> {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) query.set(k, String(v));
    const qs = query.toString();
    return this.request(`${this.baseUrl}${path}${qs ? `?${qs}` : ''}`, path);
  }

  /** Every `results` item of a list endpoint, following `next_url` up to `maxPages` pages. */
  async getAll(path: string, params: Record<string, string | number>, maxPages = 20): Promise<unknown[]> {
    const out: unknown[] = [];
    let body = await this.getJson(path, params);
    for (let page = 1; ; page++) {
      const rec = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
      if (Array.isArray(rec['results'])) out.push(...(rec['results'] as unknown[]));
      const next = rec['next_url'];
      if (typeof next !== 'string' || page >= maxPages) return out;
      // next_url must stay on our host: the bearer key goes with it.
      if (!next.startsWith(`${this.baseUrl}/`)) throw new MassiveUpstreamError(`massive.com ${path} returned a foreign next_url`);
      body = await this.request(next, path);
    }
  }

  private async request(url: string, path: string): Promise<unknown> {
    const headers = { accept: 'application/json', authorization: `Bearer ${this.apiKey}` };
    let delayMs = this.backoffMs;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs), headers });
      } catch (err) {
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw new UpstreamTimeoutError();
        this.log.warn({ path, cause: err instanceof Error ? err.name : 'unknown' }, 'massive request failed');
        throw new MassiveUpstreamError(`massive.com request to ${path} failed`);
      }

      if (res.status === 429) {
        const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
        const waitMs = retryAfter !== undefined ? retryAfter * 1000 : delayMs;
        if (attempt >= this.maxRetries) throw new RateLimitedError(Math.max(1, Math.ceil(waitMs / 1000)));
        this.log.warn({ path, attempt: attempt + 1, waitMs }, 'massive rate limited, backing off');
        await this.sleep(waitMs);
        delayMs *= 2;
        continue;
      }
      if (res.status === 401 || res.status === 403) throw new UpstreamUnauthorizedError();
      if (!res.ok) {
        this.log.warn({ path, status: res.status }, 'massive upstream error');
        throw new MassiveUpstreamError(`massive.com ${path} returned HTTP ${res.status}`);
      }
      try {
        return await res.json();
      } catch {
        throw new MassiveUpstreamError(`massive.com ${path} returned an unparseable body`);
      }
    }
  }
}

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
}
