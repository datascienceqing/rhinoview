/**
 * Environment loading and validation.
 *
 * ORCHESTRATOR-OWNED — do not edit.
 *
 * `DATA_PROVIDER` selects where market data comes from. `synthetic` is the default
 * and needs no credentials; `massive` requires a key and is not implemented yet.
 * This is the only place the API keys are read (market data, fundamentals, DeepSeek, X, and Reddit). It must never be logged, echoed in an
 * error message, returned in a response body, or interpolated into a URL that could
 * reach a log line.
 */
import 'dotenv/config';
import { z } from 'zod';

/**
 * Treat an empty env var as absent. `.env` files conventionally carry placeholder
 * keys like `MASSIVE_API_KEY=`, and an empty string must not read as "provided".
 */
const optional = <T extends z.ZodTypeAny>(inner: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), inner);

const schema = z
  .object({
    DATA_PROVIDER: z.enum(['synthetic', 'massive', 'fmp']).default('synthetic'),

    /** Required only when DATA_PROVIDER=fmp. */
    FMP_API_KEY: optional(z.string().min(1).optional()),

    /** Required only when DATA_PROVIDER=massive. */
    MASSIVE_API_KEY: optional(z.string().min(1).optional()),
    MASSIVE_BASE_URL: optional(z.string().url().default('https://api.massive.com')),

    SERVER_PORT: z.coerce.number().int().positive().default(8787),

    /** The AI helper (docs/AI_HELPER_PLAN.md). Without a key, the AI endpoints are off. */
    DEEPSEEK_API_KEY: optional(z.string().min(1).optional()),
    DEEPSEEK_BASE_URL: optional(z.string().url().default('https://api.deepseek.com')),
    DEEPSEEK_MODEL: optional(z.string().min(1).default('deepseek-flash')),
    /**
     * Thinking effort for the analysis (the long `trade-check` answer) and for the explanation
     * of a fired alert (a short answer with a fixed format). `off` gives the first word soonest.
     */
    DEEPSEEK_THINKING: optional(z.enum(['off', 'low', 'high', 'max']).default('high')),
    DEEPSEEK_THINKING_EXPLAIN: optional(z.enum(['off', 'low', 'high', 'max']).default('off')),
    /** DeepSeek calls a day (New York day), for all users of this server together. */
    AI_DAILY_CALL_LIMIT: z.coerce.number().int().min(1).max(10_000).default(50),
    /** Where the facts behind the AI alerts are saved, for their explanation. Gitignored. */
    AI_ANALYSES_FILE: optional(z.string().min(1).default('data/ai-analyses.json')),

    /**
     * The social scan (docs/SOCIAL_SCAN_PLAN.md). It needs DEEPSEEK_API_KEY, and X or Reddit.
     * X: an API v2 bearer token. Reddit: a script app (client credentials).
     */
    TWITTER_BEARER_TOKEN: optional(z.string().min(1).optional()),
    REDDIT_CLIENT_ID: optional(z.string().min(1).optional()),
    REDDIT_CLIENT_SECRET: optional(z.string().min(1).optional()),
    REDDIT_USER_AGENT: optional(z.string().min(1).default('RhinoView/1.0')),
    /** Scans that reach X, Reddit, or DeepSeek, per New York day. Cache hits do not count. */
    SOCIAL_DAILY_SCAN_LIMIT: z.coerce.number().int().min(1).max(1_000).default(20),
    /** The newest scan of each symbol. Gitignored. */
    SOCIAL_CACHE_FILE: optional(z.string().min(1).default('data/social-cache.json')),
    /** Learned search lessons for each ticker. Gitignored. */
    SOCIAL_LESSONS_FILE: optional(z.string().min(1).default('data/social-lessons.json')),

    /**
     * AI learning (docs/AI_LEARNING_PLAN.md): feedback, plan outcomes, and learned skill rules.
     * A gitignored folder, so approved rules never change the worktree.
     */
    AI_LEARNING_DIR: optional(z.string().min(1).default('data')),
    /** Days between the weekly skill reviews; 0 turns them off. A review only proposes. */
    AI_REVIEW_DAYS: z.coerce.number().int().min(0).max(90).default(7),

    /** Where the workspace (named layouts and watchlists) is saved. Gitignored. */
    WORKSPACE_FILE: optional(z.string().min(1).default('data/workspace.json')),

    /** Where the alerts and the alert event log are saved. Gitignored. */
    ALERTS_FILE: optional(z.string().min(1).default('data/alerts.json')),
    /** Upstream calls a minute for the alert checker (not used with the synthetic provider). */
    ALERT_CALL_BUDGET: z.coerce.number().int().min(1).max(1_000).default(150),

    /**
     * Synthetic-provider fault injection, so the client's error and loading states
     * are reachable in development rather than theoretical. All default to off.
     */
    SYNTHETIC_LATENCY_MS: z.coerce.number().int().min(0).max(10_000).default(0),
    /** Fraction of requests answered with RATE_LIMITED, 0..1. */
    SYNTHETIC_RATE_LIMIT_RATE: z.coerce.number().min(0).max(1).default(0),
    /** Fraction of requests answered with UPSTREAM_ERROR, 0..1. */
    SYNTHETIC_ERROR_RATE: z.coerce.number().min(0).max(1).default(0),
    /** Report synthetic data as delayed, exercising the UI's delayed badge. */
    SYNTHETIC_DELAYED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .refine((v) => v.DATA_PROVIDER !== 'massive' || Boolean(v.MASSIVE_API_KEY), {
    message: 'MASSIVE_API_KEY is required when DATA_PROVIDER=massive',
    path: ['MASSIVE_API_KEY'],
  })
  .refine((v) => v.DATA_PROVIDER !== 'fmp' || Boolean(v.FMP_API_KEY), {
    message: 'FMP_API_KEY is required when DATA_PROVIDER=fmp',
    path: ['FMP_API_KEY'],
  });

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  // Print field names and messages only. Never print values — one of them is the key.
  const issues = parsed.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
  const message = `Invalid environment:\n${issues}`;

  // A misconfiguration is operator error, not a crash: print the fix and exit. The
  // throw would otherwise surface as a stack trace through this module's import,
  // which no caller can catch — ESM imports are hoisted above any try/catch.
  // Under vitest we throw instead, so the validation stays assertable.
  if (process.env.VITEST) {
    throw new Error(message);
  }
  process.stderr.write(`\n${message}\n\nSee .env.example for the expected values.\n\n`);
  process.exit(1);
}

export const env = parsed.data;

/**
 * Redact the API key from any string before it reaches a log or an error message.
 * A no-op when no key is configured, which is the normal synthetic-provider case.
 */
export function redact(text: string): string {
  let out = text;
  for (const key of [env.MASSIVE_API_KEY, env.FMP_API_KEY, env.DEEPSEEK_API_KEY, env.TWITTER_BEARER_TOKEN, env.REDDIT_CLIENT_SECRET]) {
    if (key) out = out.split(key).join('[REDACTED]');
  }
  return out;
}
