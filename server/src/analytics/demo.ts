import { PAGE_ROUTES } from '@sm/shared';
import { logger } from '../log.js';
import { moduleEnabled } from '../modules/registry.js';
import { exclusiveAnalytics, zaehlwerkDatabase, zaehlwerkOptions } from './instance.js';
import { loadZaehlwerk, storedProfile } from './state.js';

/**
 * Demo history for usage analytics (ADR 0043, #341). Under `internal-betrvg` Zählwerk shows daily figures for closed
 * days only and hides every row below k = 5 distinct visitors, so a fresh demo would show an empty dashboard.
 * When the demo data is loaded while the module is on, this records a few weeks of invented use up to yesterday:
 *
 *   - a separate, temporary Zählwerk instance on the same database, with the live options (`zaehlwerkOptions`) and a
 *     clock of its own (`now`), so the live instance and its real clock are untouched and nothing is back-dated by
 *     editing a table;
 *   - invented people only. Live, Zählwerk counts a person by the user id (`identify`, instance.ts); here `identify`
 *     returns an invented id (`demo-person-01` …) carried on the request, so no user of the installation is counted;
 *   - a run started by a schedule, a webhook or a monitor is `process.run_started_automatically`, with no person, as
 *     live (runs.ts): Zählwerk counts it exactly, whatever k is;
 *   - each day is closed with `runJobs` right after it, like the live job does, so the daily rollups exist and the raw
 *     events and the day's salt are gone;
 *   - seeded: the same figures every time.
 *
 * It runs alone (`exclusiveAnalytics`): switching the module, deleting the data and the job `analytics` (job.ts) wait for
 * it, so no day is closed with the real clock while the history is recorded with its own.
 *
 * Loading twice is safe: a closed day has no salt and never gets one again, so Zählwerk refuses its events
 * (`day_closed`) and the day is skipped. A day the live job already closed (it moves its marker to yesterday as soon as
 * it runs) cannot be filled in either – that is Zählwerk's rule, not worked around here. A load that fails part-way
 * leaves the days it closed and the day it was recording open with part of its events; loading again would add to
 * that day, so delete the analytics data and load again.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const GRACE_MS = 5 * 60_000; // Zählwerk closes a day this long after its end
/** How many days of history, ending yesterday. */
export const DEMO_HISTORY_DAYS = 28;

/** The invented person a request of the demo history stands for (read by the temporary instance's `identify`). */
const DEMO_PERSON = Symbol('steward.analytics.demoPerson');
interface DemoRequest {
  [DEMO_PERSON]: string;
}
const demoPerson = (request: unknown): string | null =>
  request && typeof request === 'object' && DEMO_PERSON in request ? (request as DemoRequest)[DEMO_PERSON] : null;

/** Ten invented people: an invented id and an invented user agent each. */
const PEOPLE: readonly { id: string; ua: string }[] = Array.from({ length: 10 }, (_, i) => ({
  id: `demo-person-${String(i + 1).padStart(2, '0')}`,
  ua: `DemoBrowser/1.${i} (invented)`,
}));

/** The share of the visitors that open the page on a working day. Pages not listed are never opened. */
const PAGES: readonly (readonly [route: string, share: number, views: number])[] = [
  ['/', 0.95, 2],
  ['/processes', 0.9, 2],
  ['/runs', 0.9, 2],
  ['/runs/:id', 0.85, 3],
  ['/platforms', 0.8, 1],
  ['/monitors', 0.7, 2],
  ['/dashboards', 0.65, 1],
  ['/schedules', 0.6, 1],
  // around k: shown on some days, hidden on others
  ['/audit', 0.45, 1],
  ['/services', 0.4, 1],
  ['/costs', 0.35, 1],
  // opened now and then, by too few people to show
  ['/data-products', 0.1, 1],
  ['/plant/map', 0.08, 1],
  ['/compliance/soa', 0.06, 1],
];

/** Runs a person starts: the way, with the share of the people starting one on a working day, and how many each. */
const PERSON_STARTS: readonly (readonly [via: string, share: number, perDay: number])[] = [
  ['ui', 0.8, 3],
  ['api', 0.55, 2],
  // few people a day: below k, hidden
  ['mcp', 0.2, 1],
];
/** Runs that start on their own, per day (working days and weekends): no person, counted exactly. */
const AUTOMATIC_STARTS: readonly (readonly [trigger: string, perDay: number])[] = [
  ['schedule', 6],
  ['webhook', 3],
  ['monitor', 2],
];

/** mulberry32: a small seeded generator, so the history is the same on every load. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DemoHistoryResult {
  /** Days recorded and closed. */
  days: number;
  /** Days skipped because they were closed already (loaded before, or closed by the live job). */
  skipped: number;
  views: number;
  events: number;
}

/**
 * Loads the demo history, or does nothing: the module is off, no profile is stored or the package is missing.
 * `today` (integer ms UTC) is for tests.
 */
export function loadAnalyticsDemoHistory(today = Date.now()): Promise<DemoHistoryResult | null> {
  return exclusiveAnalytics(() => load(today));
}

async function load(today: number): Promise<DemoHistoryResult | null> {
  const profile = storedProfile();
  if (!profile || !moduleEnabled('analytics')) return null;
  const zaehlwerk = await loadZaehlwerk();
  if (!zaehlwerk) return null;

  let clock = 0;
  const zw = zaehlwerk.createZaehlwerk({
    ...zaehlwerkOptions(profile),
    database: zaehlwerkDatabase(),
    // the live options record page views from the web app's beacon only; this instance records them itself
    views: () => true,
    identify: demoPerson,
    now: () => clock,
  });
  const result: DemoHistoryResult = { days: 0, skipped: 0, views: 0, events: 0 };
  try {
    await zw.ready;
    const routes = new Set(PAGE_ROUTES);
    const rand = seeded(341);
    // the newest day that can be closed now: yesterday, or the day before in the first minutes after midnight
    const lastDay = Math.floor((today - GRACE_MS) / DAY_MS) * DAY_MS - DAY_MS;
    const firstDay = lastDay - (DEMO_HISTORY_DAYS - 1) * DAY_MS;
    for (let d = 0; d < DEMO_HISTORY_DAYS; d++) {
      const dayStart = firstDay + d * DAY_MS;
      const weekend = [0, 6].includes(new Date(dayStart).getUTCDay());
      // a working day: most of the people; a weekend: too few to reach k
      const active = PEOPLE.filter(() => rand() < (weekend ? 0.3 : 0.9));
      // someone opens the home page every day: Zählwerk refuses that view on a closed day, which tells the loader to
      // skip the day (an event without a person is not refused – it reads no salt – so it cannot tell)
      if (active.length === 0) active.push(PEOPLE[d % PEOPLE.length]!);
      const at = () => dayStart + 8 * HOUR_MS + Math.floor(rand() * 9 * HOUR_MS);
      let open = true;
      let views = 0;
      let events = 0;
      for (const p of active) {
        const headers = { 'user-agent': p.ua };
        const request = { [DEMO_PERSON]: p.id } satisfies DemoRequest;
        for (const [route, share, count] of PAGES) {
          const first = p === active[0] && route === '/';
          if (!routes.has(route) || (!first && rand() >= (weekend ? share / 3 : share))) continue;
          for (let i = 0; i < count && open; i++) {
            clock = at();
            const r = await zw.record({ method: 'GET', route, status: 200, headers, request, at: clock });
            if (r.recorded) views++;
            // a closed day gets no salt: nothing more is recorded for it
            else if (r.reason === 'day_closed') open = false;
          }
        }
      }
      if (open && !weekend) {
        for (const [via, share, perDay] of PERSON_STARTS) {
          for (const p of active) {
            if (rand() >= share) continue;
            for (let i = 0; i < perDay; i++) {
              clock = at();
              await zw.track('process.run_started', { trigger: 'manual', via }, { request: { request: { [DEMO_PERSON]: p.id } satisfies DemoRequest } });
              events++;
            }
          }
        }
      }
      if (open) {
        for (const [trigger, perDay] of AUTOMATIC_STARTS) {
          for (let i = 0; i < perDay; i++) {
            clock = dayStart + Math.floor(rand() * DAY_MS);
            await zw.track('process.run_started_automatically', { trigger });
            events++;
          }
        }
        result.days++;
        result.views += views;
        result.events += events;
      } else result.skipped++;
      // close the day as the live job does (no later than the real now: lastDay above)
      clock = dayStart + DAY_MS + GRACE_MS;
      await zw.runJobs(clock);
    }
  } catch (err) {
    // the days closed so far stay closed (a closed day takes no event): say how far the load got
    logger.warn({ ...result, err: (err as Error).message }, 'usage analytics: demo history loaded in part');
    throw err;
  } finally {
    // a failure while closing the temporary instance has nothing to add to the load (or to the error that ended it)
    await zw.close().catch(() => undefined);
  }
  logger.info(result, 'usage analytics: demo history loaded');
  return result;
}
