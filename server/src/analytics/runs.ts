import { on } from '../events.js';
import { trackEvent } from './track.js';
import { AUTOMATIC_TRIGGERS } from './vocabulary.js';

let subscribed = false;

/**
 * Subscribes to `run.started` (idempotent). A start by a schedule, a monitor or a webhook is
 * `process.run_started_automatically` with its trigger: no person is behind it, so Zählwerk counts it exactly. One a
 * person set off – _Run now_ on a schedule, a webhook's test call from the web app – says so with `via`, and is theirs. Every other
 * start is `process.run_started` with the trigger and the way the run was started (`via`: ui, api or mcp, when the
 * start says so), counted with the user who started it (the run's actor) as its visitor. Debug runs, test runs and dry
 * runs are no runs of a process here, a run that resumes after a restart or a wait is not a start, and neither is a
 * sub-process: the run that started it is counted (its actor is that run's, so it would otherwise count a schedule's
 * owner as a person starting runs). Neither a
 * process, a platform nor a name leaves with the event: the allow-list holds `trigger` and `via` only (vocabulary.ts).
 */
export function initRunAnalytics(): void {
  if (subscribed) return;
  subscribed = true;
  on('run.started', (e) => {
    // a sub-process is part of the run that started it, which is counted already – as a person's or an automatic start
    if (e.debug || e.dryRun || (e.mode && e.mode !== 'live') || e.resumed || e.trigger === 'subprocess') return;
    if (AUTOMATIC_TRIGGERS.has(e.trigger) && !e.via) trackEvent('process.run_started_automatically', { trigger: e.trigger });
    else trackEvent('process.run_started', { trigger: e.trigger, ...(e.via ? { via: e.via } : {}) }, e.actor);
  });
}
