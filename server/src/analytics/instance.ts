import crypto from 'node:crypto';
import { PAGE_ROUTES, type AnalyticsProfile } from '@sm/shared';
import type { AccessEntry, Action, SyncExecutor, TrackOptions, Zaehlwerk, ZaehlwerkConfig } from 'zaehlwerk';
import { db, type Synchronous } from '../db.js';
import { audit } from '../audit.js';
import { logger } from '../log.js';
import { currentUser } from '../auth/context.js';
import { findUserByName } from '../auth/users.js';
import { HttpError } from '../util.js';
import { loadZaehlwerk } from './state.js';
import { ANALYTICS_EVENTS, ANALYTICS_EVENTS_WITHOUT_PERSON, ANALYTICS_PROPS } from './vocabulary.js';

/**
 * The Zählwerk instance of usage analytics (ADR 0043). Created at the first switch-on – which runs Zählwerk's own
 * migrations (its `zw_` tables) – and at start-up whenever a profile is stored. It stays open while the module is off,
 * so the data stored keeps being cleaned up (job.ts); deleting the data closes it (delete.ts).
 */

/** Where Zählwerk's handler answers; Steward's own routes forward the full URL (routes.ts). */
export const BASE_PATH = '/api/analytics';

/**
 * Page views per signed-in session and minute: 60, Zählwerk's default for one client. The limit is keyed by the
 * session (rateLimitKey), so people behind one address (an office NAT or proxy) do not share a bucket. The key is a
 * hash of the session id (itself a hash of the cookie), never the id, the cookie or the user id; Zählwerk holds it in
 * memory only. Behind a shared address the whole office still has a bucket of its own: 600 views per address and minute
 * (rateLimitPerAddress). Steward leaves Zählwerk's trustProxy unset, so X-Forwarded-For is ignored (the address is
 * Fastify's, handed over by routes.ts). The limits guard against a flood from one client; the figures are not meant to
 * be exact to the view.
 */
const COLLECT_RATE_LIMIT = 60;
const COLLECT_RATE_LIMIT_PER_ADDRESS = 600;

/** The rate-limit key of the current request: the signed-in session's reference, or none (the address alone). */
export function collectRateLimitKey(): string | null {
  const session = currentUser()?.session;
  return session ? crypto.createHash('sha256').update(`steward-analytics-rate-limit\n${session.id}`).digest('hex').slice(0, 16) : null;
}

const PERSON = Symbol('steward.analytics.person');
interface PersonMarker {
  [PERSON]: string;
}

/**
 * What trackEvent hands Zählwerk for an event a person caused (a run they started): the user name the event belongs
 * to, and nothing of a request – no address, no browser. Zählwerk passes it to `identify` (identifyVisitor).
 */
export const personContext = (username: string): TrackOptions => ({ request: { request: { [PERSON]: username } satisfies PersonMarker } });

/**
 * Who a page view or an event belongs to (Zählwerk's `identify`): the user's id. A page view comes in the signed-in
 * request, an event with the user name its run was started by (personContext). Zählwerk uses the id only for the visitor
 * hash, salted per day; it never stores it. Without it, people behind one address with the same browser would count as
 * one person a day. An event without a person (vocabulary.ts) never reaches it.
 */
export function identifyVisitor(request: unknown): string | null {
  if (request && typeof request === 'object' && PERSON in request) return findUserByName((request as PersonMarker)[PERSON])?.id ?? null;
  return currentUser()?.id ?? null;
}

/** Zählwerk's synchronous executor over Steward's database: `?` placeholders on both dialects (db.ts translates). */
const executor: SyncExecutor = {
  run: (sql, params = []) => ({ changes: db().run(sql, ...params).changes }),
  get: <T>(sql: string, params: readonly unknown[] = []) => db().get<T>(sql, ...params),
  all: <T>(sql: string, params: readonly unknown[] = []) => db().all<T>(sql, ...params),
  // Zählwerk's callbacks are synchronous (a promise would be refused by db().tx)
  tx: <T>(fn: () => T): T => db().tx(fn as () => Synchronous<T>),
};

/**
 * Who may ask what: instance roles only, never team roles. `view` and `admin` – an administrator; `audit` (the
 * access log) – an auditor or an administrator. The routes declare the same (routes.ts); this answers Zählwerk's
 * own checks.
 */
export function authorizeAnalytics(action: Action): boolean {
  const roles = currentUser()?.roles ?? [];
  if (action === 'audit') return roles.includes('auditor') || roles.includes('admin');
  return roles.includes('admin');
}

const FILTER_KEYS = new Set(['actor', 'outcome']);

/**
 * What the audit entry of a query holds: the metrics, dimensions, period and the names of the filters – never a
 * filter's value, never the answer.
 */
export function queryShape(entry: Pick<AccessEntry, 'action' | 'question' | 'outcome'>): Record<string, unknown> {
  const q = (entry.question ?? {}) as Record<string, unknown>;
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  if (entry.action === 'access_log') {
    return {
      action: 'access_log',
      format: q.format === 'csv' ? 'csv' : 'json',
      filters: Object.keys(q).filter((k) => FILTER_KEYS.has(k) && q[k] !== undefined),
      outcome: entry.outcome,
    };
  }
  const period = (q.period ?? {}) as Record<string, unknown>;
  const day = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  return {
    action: 'stats',
    metrics: strings(q.metrics),
    dimensions: strings(q.dimensions),
    period: { from: day(period.from), to: day(period.to) },
    ...(typeof q.granularity === 'string' ? { granularity: q.granularity === 'hour' ? 'hour' : 'day' } : {}),
    filters: q.filters && typeof q.filters === 'object' ? Object.keys(q.filters) : [],
    outcome: entry.outcome,
  };
}

/** Every query is written to the audit chain (Zählwerk's onAccess, inside the request). */
function auditQuery(entry: AccessEntry): void {
  audit({
    action: 'analytics.query',
    entityType: 'module',
    entityId: 'analytics',
    summary: entry.action === 'access_log' ? 'Usage analytics: access log read' : 'Usage analytics: figures queried',
    details: queryShape(entry),
  });
}

let current: { zw: Zaehlwerk; profile: AnalyticsProfile } | null = null;
// opening, closing, the switch and deleting run one after the other: the job, a request and the switch can all open
// the instance
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  // the caller gets the failure from `run`; the queue only waits for it to settle
  queue = run.catch(() => undefined);
  return run;
}

/** The open instance, if any. */
export const analyticsInstance = (): Zaehlwerk | null => current?.zw ?? null;

async function closeNow(): Promise<void> {
  const c = current;
  current = null;
  if (c) await c.zw.close();
}

/**
 * Everything Steward configures in Zählwerk except the database: the one source for the instance (openNow) and for the
 * works-agreement annex generated from Zählwerk's compliance export (cli/analytics-annex.ts), so the annex describes
 * exactly what runs. Steward passes the profile and nothing that weakens it: Zählwerk refuses weakening configuration.
 */
export function zaehlwerkOptions(profile: AnalyticsProfile) {
  return {
    profile,
    app: 'steward',
    basePath: BASE_PATH,
    jobs: 'manual',
    // page views arrive from the web app's beacon only (POST /api/analytics/collect, routes.ts); Steward's own routes
    // are never recorded as views. Only the route templates of the web app are accepted: no address, name or id.
    views: 'none',
    collector: {
      routes: PAGE_ROUTES,
      rateLimit: COLLECT_RATE_LIMIT,
      rateLimitPerAddress: COLLECT_RATE_LIMIT_PER_ADDRESS,
      rateLimitKey: collectRateLimitKey,
    },
    accessLog: true,
    // the vocabulary of what is recorded (track.ts): any other event or property is dropped by Zählwerk
    events: ANALYTICS_EVENTS,
    eventsWithoutPerson: ANALYTICS_EVENTS_WITHOUT_PERSON,
    props: ANALYTICS_PROPS,
    identify: identifyVisitor,
    authorize: (_request: unknown, action: Action) => authorizeAnalytics(action),
    onAccess: auditQuery,
    onWarning: (w: { code: string; message: string; error?: unknown }) => logger.warn({ code: w.code, err: w.error }, `usage analytics: ${w.message}`),
  } as const satisfies Omit<ZaehlwerkConfig, 'database'>;
}

/** Steward's database for Zählwerk: the live instance and the temporary one that loads the demo history (demo.ts). */
export function zaehlwerkDatabase(): ZaehlwerkConfig['database'] {
  return db().dialect === 'postgres' ? { sync: executor, dialect: 'postgres' } : { sync: executor };
}

/**
 * Opens the instance under `profile` (or returns the open one), migrating Zählwerk's tables. Steward passes the
 * profile and nothing that weakens it: Zählwerk refuses weakening configuration itself.
 */
async function openNow(profile: AnalyticsProfile): Promise<Zaehlwerk> {
  if (current?.profile === profile) return current.zw;
  await closeNow();
  const zaehlwerk = await loadZaehlwerk();
  if (!zaehlwerk) throw new HttpError(409, 'Usage analytics needs the optional package "zaehlwerk"', 'ANALYTICS_NOT_OFFERED', { reason: 'packageMissing' });
  const zw = zaehlwerk.createZaehlwerk({ ...zaehlwerkOptions(profile), database: zaehlwerkDatabase() });
  try {
    await zw.ready;
  } catch (err) {
    // the start failed already (thrown below); closing a half-started instance has nothing more to report
    await zw.close().catch(() => undefined);
    throw err;
  }
  current = { zw, profile };
  return zw;
}

export function openAnalytics(profile: AnalyticsProfile): Promise<Zaehlwerk> {
  return serial(() => openNow(profile));
}

/** Closes the instance (shut-down; tests). The database stays open. */
export function closeAnalytics(): Promise<void> {
  return serial(closeNow);
}

/**
 * Runs `fn` alone: no open, close or other exclusive run comes in between (the switch, deleting the data). It opens and
 * closes the instance through its argument – openAnalytics and closeAnalytics would wait for `fn` and never run.
 */
export function exclusiveAnalytics<T>(fn: (instance: { open: typeof openNow; close: typeof closeNow }) => Promise<T>): Promise<T> {
  return serial(() => fn({ open: openNow, close: closeNow }));
}
