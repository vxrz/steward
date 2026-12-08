import { logger } from '../log.js';
import { loadZaehlwerk, storedProfile } from './state.js';
import { exclusiveAnalytics } from './instance.js';

/**
 * The job `analytics` (ADR 0043): Zählwerk's rollup, day close and retention (`jobs: 'manual'`), under the stored
 * profile – the one the data was collected under. Collection stops when the module is off, not offered or pinned to
 * another profile; clean-up does not, so the job runs then too (jobs/registry.ts `whileModuleOff`). With no profile
 * stored there is nothing to clean up. It runs alone (`exclusiveAnalytics`): a day is not closed with the real clock while
 * the demo history (demo.ts) records and closes days with its own.
 */
export async function runAnalyticsJob(): Promise<string> {
  const profile = storedProfile();
  if (!profile) return 'no profile stored: nothing to do';
  if (!(await loadZaehlwerk())) {
    logger.warn(
      'usage analytics: data is stored, but the package "zaehlwerk" is missing – day close and retention cannot run (Settings → Modules → Delete analytics data)',
    );
    return 'package "zaehlwerk" missing: clean-up cannot run';
  }
  const report = await exclusiveAnalytics(async ({ open }) => (await open(profile)).runJobs());
  const part = (name: string, r: { ran: boolean }): string => `${name} ${r.ran ? 'ran' : 'skipped'}`;
  return [part('rollup', report.rollup), part('day close', report.dayClose), part('retention', report.retention)].join(', ');
}
