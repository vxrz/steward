import { db } from '../db.js';
import { moduleEnabled } from '../modules/registry.js';
import { logger } from '../log.js';
import { readSetting, writeSetting } from '../settings.js';
import { analyticsInstance, personContext } from './instance.js';
import type { AnalyticsEvent } from './vocabulary.js';

/**
 * Records an event. A no-op while the module is off (the instance stays open then, so the module switch is checked
 * here). It never throws and is not waited for: a failure only logs a warning, so the action it follows is neither
 * slowed nor failed. `person`: the user name of whoever caused it, so Zählwerk counts the people behind it (only as
 * the day's visitor hash; a name that is no user's counts nobody, never the current request's user); without one the
 * event belongs to nobody and stays hidden below k – unless it is an event no
 * person causes (vocabulary.ts).
 */
export function trackEvent(name: AnalyticsEvent, props?: Record<string, unknown>, person?: string): void {
  try {
    const zw = analyticsInstance();
    if (!zw || !moduleEnabled('analytics')) return;
    zw.track(name, props, person === undefined ? undefined : personContext(person)).catch((err: unknown) =>
      logger.warn({ err, event: name }, 'usage analytics: an event could not be recorded'),
    );
  } catch (err) {
    logger.warn({ err, event: name }, 'usage analytics: an event could not be recorded');
  }
}

const STEPS_KEY = 'analytics.setupSteps';

/**
 * Records a set-up step once. The steps are facts about the instance, so "once" has to hold across restarts and
 * across a deleted-and-recreated platform: the step is written to a setting (`analytics.setupSteps`) when it is
 * recorded, and never again after that. Zählwerk does not de-duplicate events. The marker is written before the event
 * is sent: this is deliberately "once", not "at least once" – a failed send loses the step rather than risking a duplicate.
 *
 * `firstOf` names the table of what the step is about (platforms, processes, SSO providers): the step counts only when
 * that action made its first row, so a platform added long after the switch-on is not "the first platform". The check
 * runs after the insert and only while the module is on.
 */
export function trackSetupStep(name: Exclude<AnalyticsEvent, 'process.run_started'>, firstOf?: 'platforms' | 'processes' | 'identity_providers'): void {
  try {
    if (!analyticsInstance() || !moduleEnabled('analytics')) return;
    if (firstOf && (db().get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${firstOf}`)?.n ?? 0) !== 1) return;
    const done = readSetting<string[]>(STEPS_KEY, []);
    if (done.includes(name)) return;
    writeSetting(STEPS_KEY, [...done, name]);
    trackEvent(name);
  } catch (err) {
    logger.warn({ err, event: name }, 'usage analytics: a set-up step could not be recorded');
  }
}

/** Forgets which set-up steps were recorded: _Delete analytics data_ empties the events, so the steps count again. */
export function forgetSetupSteps(): void {
  writeSetting(STEPS_KEY, null);
}
