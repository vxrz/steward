import { on } from '../events.js';
import { trackEvent } from './track.js';

let subscribed = false;

/**
 * Subscribes to `run.started` (idempotent) and records `process.run_started` with the trigger and the way the run was
 * started (`via`: ui, api or mcp, when the start says so). Debug runs, test runs and dry runs are no runs of a process
 * here, and a run that resumes after a restart or a wait is not a start. Neither a process, a platform nor a person
 * leaves with the event: the allow-list holds `trigger` and `via` only (vocabulary.ts).
 */
export function initRunAnalytics(): void {
  if (subscribed) return;
  subscribed = true;
  on('run.started', (e) => {
    if (e.debug || e.dryRun || (e.mode && e.mode !== 'live') || e.resumed) return;
    trackEvent('process.run_started', { trigger: e.trigger, ...(e.via ? { via: e.via } : {}) });
  });
}
