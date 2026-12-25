/**
 * Proxy server entry point. Keep this file thin: boot, plugins, route registration,
 * listen. Logic lives in `server/provider/`, `server/routes/` and `server/cache/`.
 */
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { BarsCache } from './cache/barsCache';
import { env, redact } from './env';
import type { MarketEngine } from './market/types';
import { selectEngine } from './provider/engine';
import { NO_FAULTS, createFaultInjector, faultsFromEnv } from './provider/faults';
import type { FaultConfig } from './provider/faults';
import { MarketService } from './provider/service';
import { registerApiRoutes } from './routes';
import { registerFundamentalsRoutes } from './routes/fundamentals';
import { registerQuotesRoutes } from './routes/quotes';
import { registerWorkspaceRoutes } from './routes/workspace';
import { registerAlertsRoutes } from './routes/alerts';
import { registerOptionsRoutes } from './routes/options';
import { MassiveClient } from './massive/client';
import { PutSkewService } from './options/service';
import { openAlertsStore } from './alerts/store';
import type { AlertsStore } from './alerts/store';
import { AlertScheduler } from './alerts/scheduler';
import { serviceAlertSource } from './alerts/source';
import { QuotesCache } from './cache/quotesCache';
import { UNAVAILABLE_FUNDAMENTALS, createFundamentalsProvider } from './fundamentals';
import type { FundamentalsProvider } from './fundamentals';
import { createWorkspaceStore } from './workspace';
import { DeepSeekClient } from './ai/deepseek';
import type { ChatClient, ThinkingLevel } from './ai/deepseek';
import type { SkillName } from './ai/skills';
import { registerAiRoutes } from './routes/ai';
import { openAnalysesStore } from './ai/analyses';
import type { AnalysesStore } from './ai/analyses';
import type { WorkspaceStore } from './workspace';
import { registerSocialRoutes } from './routes/social';
import { SocialScanner } from './social/scan';
import { FmpClient } from './market/fmp/client';
import { openSocialCache } from './social/cache';
import { RedditClient } from './social/reddit';
import { openLessonsStore } from './social/lessons';
import type { LessonsStore } from './social/lessons';
import { registerLearningRoutes } from './routes/learning';
import { feedbackStore } from './ai/feedback';
import type { FeedbackStore, StoredFeedback } from './ai/feedback';
import { openLearnedStore, withLearnedRules } from './ai/learned';
import type { LearnedStore } from './ai/learned';
import { outcomeStore } from './ai/outcomes';
import type { OutcomeStore } from './ai/outcomes';
import { openJsonFile } from './ai/jsonFile';
import type { AiOutcome } from '@shared/types';
import { loadSkill } from './ai/skills';
import { dirname, join } from 'node:path';

export interface BuildServerOptions {
  /** The engine to serve from. Required: selection is async, see `createServer`. */
  engine: MarketEngine;
  /** Fault injection. Defaults to none — a caller-supplied engine is not the synthetic provider. */
  faults?: FaultConfig;
  /** Provider label for `/api/capabilities`. Diagnostics only. */
  provider?: string;
  cache?: BarsCache;
  now?: () => number;
  /** Cap on bars per response; tests shrink it to exercise truncation cheaply. */
  maxBars?: number;
  /** Test seams for fault injection. */
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Phase 5. Defaults to a provider that serves nothing. */
  fundamentals?: FundamentalsProvider;
  /** Phase 5. Null means the workspace routes answer "not implemented". */
  workspace?: WorkspaceStore | null;
  /** Null means the alerts routes answer "not implemented". */
  alerts?: AlertsStore | null;
  /**
   * Run the alert checker. Off unless given: tests that only need the routes start no timers.
   * `budgetPerMinute` null means no cap (the synthetic provider).
   */
  alertChecks?: { budgetPerMinute: number | null; tickMs?: number };
  /** The AI helper. Omitted or a null client: the AI endpoints answer "not configured". */
  /** Put skew from massive.com options. Null or omitted: the route answers "not configured". */
  putSkew?: PutSkewService | null;
  ai?: { client: ChatClient | null; dailyLimit: number; analyses?: AnalysesStore | null; thinking?: Partial<Record<SkillName, ThinkingLevel>> };
  /** The social scan (docs/SOCIAL_SCAN_PLAN.md). Null or omitted: the routes answer "not configured". */
  social?: SocialScanner | null;
  /** The ticker lessons of the social scan. */
  lessons?: LessonsStore | null;
  /** AI learning (docs/AI_LEARNING_PLAN.md). Omitted: the learning routes answer "not configured". */
  learning?: { feedback: FeedbackStore; outcomes: OutcomeStore; learned: LearnedStore; reviewDays: number } | null;
}

export function buildServer(opts: BuildServerOptions): FastifyInstance {
  const app = Fastify({
    logger: {
      level: process.env.NODE_ENV === 'test' ? 'silent' : 'info',
      // Belt-and-braces: even if a URL carrying the key reaches the logger, redact it.
      serializers: {
        req: (req) => ({ method: req.method, url: redact(req.url) }),
      },
    },
  });

  const service = new MarketService({
    engine: opts.engine,
    ...(opts.provider ? { provider: opts.provider } : {}),
    faults: createFaultInjector(opts.faults ?? NO_FAULTS, opts.random, opts.sleep),
    ...(opts.cache ? { cache: opts.cache } : {}),
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.maxBars ? { maxBars: opts.maxBars } : {}),
    log: app.log,
  });

  app.get('/api/health', async () => ({ ok: true as const, data: { status: 'up' } }));
  const fundamentals = opts.fundamentals ?? UNAVAILABLE_FUNDAMENTALS;
  registerApiRoutes(app, service, { fundamentalsAvailable: fundamentals.available, aiAvailable: Boolean(opts.ai?.client), socialAvailable: Boolean(opts.social) });
  // One quote cache for the watchlist and the alert checker: a symbol in both costs one call.
  const quotesCache = new QuotesCache();
  registerQuotesRoutes(app, { service, cache: quotesCache });
  registerFundamentalsRoutes(app, { fundamentals });
  registerWorkspaceRoutes(app, { store: opts.workspace ?? null });
  registerOptionsRoutes(app, { putSkew: opts.putSkew ?? null });
  registerAiRoutes(app, {
    service,
    fundamentals,
    now: opts.now ?? (() => Math.floor(Date.now() / 1000)),
    provider: service.capabilities().provider,
    client: opts.ai?.client ?? null,
    dailyLimit: opts.ai?.dailyLimit ?? 0,
    alerts: opts.alerts ?? null,
    analyses: opts.ai?.analyses ?? null,
    thinking: opts.ai?.thinking ?? {},
    social: opts.social ?? null,
    learned: opts.learning?.learned ?? null,
    outcomes: opts.learning?.outcomes ?? null,
  });
  registerLearningRoutes(app, opts.learning
    ? { ...opts.learning, client: opts.ai?.client ?? null, service, now: opts.now ?? (() => Math.floor(Date.now() / 1000)) }
    : null);
  registerSocialRoutes(app, { scanner: opts.social ?? null, lessons: opts.lessons ?? null });
  let scheduler: AlertScheduler | null = null;
  if (opts.alerts && opts.alertChecks) {
    const checker = new AlertScheduler({
      store: opts.alerts,
      source: serviceAlertSource(service, quotesCache),
      now: opts.now ?? (() => Math.floor(Date.now() / 1000)),
      budgetPerMinute: opts.alertChecks.budgetPerMinute,
      warn: (m) => app.log.warn(m),
      notify: (m) => opts.alerts?.publish(m),
    });
    checker.start(opts.alertChecks.tickMs);
    const store = opts.alerts;
    app.addHook('onClose', async () => {
      checker.stop();
      // A clean stop saves the state-only changes that still wait for their write.
      await store.flush(true);
    });
    scheduler = checker;
  }
  registerAlertsRoutes(app, {
    store: opts.alerts ?? null,
    ...(scheduler ? { checkIntervalSeconds: () => (scheduler as AlertScheduler).checkIntervalSeconds() } : {}),
  });

  return app;
}

/** Production wiring: engine and fault injection both chosen from `env`. */
export async function createServer(): Promise<FastifyInstance> {
  const engine = await selectEngine(); // throws for DATA_PROVIDER=massive — fail at boot, not per request
  const fundamentals = await createFundamentalsProvider();
  const workspace = await createWorkspaceStore(env.WORKSPACE_FILE);
  const alerts = await openAlertsStore(env.ALERTS_FILE);
  // The client exists before the server, so the log target comes later.
  let warn: (data: object, message: string) => void = () => undefined;
  const now = () => Math.floor(Date.now() / 1000);
  const deepseek = env.DEEPSEEK_API_KEY
    ? new DeepSeekClient({
        apiKey: env.DEEPSEEK_API_KEY, baseUrl: env.DEEPSEEK_BASE_URL, model: env.DEEPSEEK_MODEL,
        onFailure: (f) => warn({ status: f.status, retried: f.retried, model: env.DEEPSEEK_MODEL, detail: redact(f.detail) }, 'deepseek request failed'),
      })
    : null;
  const reddit = env.REDDIT_CLIENT_ID && env.REDDIT_CLIENT_SECRET
    ? new RedditClient({ clientId: env.REDDIT_CLIENT_ID, clientSecret: env.REDDIT_CLIENT_SECRET, userAgent: env.REDDIT_USER_AGENT, fetch: (u, i) => fetch(u, i), now })
    : null;
  const lessons = await openLessonsStore(env.SOCIAL_LESSONS_FILE, { now });
  const learning = {
    feedback: feedbackStore(await openJsonFile<StoredFeedback[]>(join(env.AI_LEARNING_DIR, 'ai-feedback.json'), 1, [])),
    outcomes: outcomeStore(await openJsonFile<AiOutcome[]>(join(env.AI_LEARNING_DIR, 'ai-outcomes.json'), 1, [])),
    learned: await openLearnedStore(join(env.AI_LEARNING_DIR, 'skills')),
    reviewDays: env.AI_REVIEW_DAYS,
  };
  const social = deepseek && (env.TWITTER_BEARER_TOKEN || reddit)
    ? new SocialScanner({
        xToken: env.TWITTER_BEARER_TOKEN ?? null, reddit, client: deepseek, fundamentals,
        // FMP's analyst rating history. Without a key the analyst items are off; news still comes from fundamentals.
        grades: env.FMP_API_KEY ? new FmpClient({ apiKey: env.FMP_API_KEY }) : null,
        cache: await openSocialCache(env.SOCIAL_CACHE_FILE), lessons, fetch: (u, i) => fetch(u, i), now,
        skill: async (name) => withLearnedRules(await loadSkill(name), learning.learned.active(name)),
        dailyLimit: env.SOCIAL_DAILY_SCAN_LIMIT, warn: (d, m) => warn(d, m),
      })
    : null;
  const app = buildServer({ engine, provider: env.DATA_PROVIDER, faults: faultsFromEnv(), fundamentals,
    workspace,
    alerts,
    // Options data comes from massive.com whatever DATA_PROVIDER is; computed days sit next to the workspace file.
    putSkew: env.MASSIVE_API_KEY
      ? new PutSkewService({
          client: new MassiveClient({ apiKey: env.MASSIVE_API_KEY, baseUrl: env.MASSIVE_BASE_URL, log: { warn: (o, m) => warn(o, m) } }),
          cacheFile: join(dirname(env.WORKSPACE_FILE), 'putskew-cache.json'),
          log: { warn: (o, m) => warn(o, m) },
        })
      : null,
    alertChecks: { budgetPerMinute: env.DATA_PROVIDER === 'synthetic' ? null : env.ALERT_CALL_BUDGET },
    ai: {
      client: deepseek,
      dailyLimit: env.AI_DAILY_CALL_LIMIT,
      analyses: await openAnalysesStore(env.AI_ANALYSES_FILE),
      thinking: { 'trade-check': env.DEEPSEEK_THINKING, 'alert-explain': env.DEEPSEEK_THINKING_EXPLAIN },
    },
    social,
    lessons,
    learning,
  });
  warn = (data, message) => app.log.warn(data, message);
  return app;
}

// Only listen when run directly, so tests can import buildServer() without binding a port.
const isDirectRun = process.argv[1]?.endsWith('server/index.ts') ?? false;
if (isDirectRun) {
  try {
    const app = await createServer();
    await app.listen({ port: env.SERVER_PORT, host: '127.0.0.1' });
  } catch (err: unknown) {
    // One clear line, not a stack trace: the usual cause is a configuration problem.
    console.error(`Failed to start: ${redact(err instanceof Error ? err.message : String(err))}`);
    process.exit(1);
  }
}
