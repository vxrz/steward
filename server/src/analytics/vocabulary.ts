/**
 * What usage analytics records besides page views (ADR 0043). The names and the property allow-list are the whole
 * vocabulary: Zählwerk drops any other event and any other property, so no process, platform or user name can leave.
 */
export const ANALYTICS_EVENTS = [
  'process.run_started',
  'process.run_started_automatically',
  'setup.vault_unlocked',
  'setup.sso_configured',
  'setup.first_platform',
  'setup.first_process',
] as const;
export const ANALYTICS_PROPS: Record<string, readonly string[]> = {
  'process.run_started': ['trigger', 'via'],
  'process.run_started_automatically': ['trigger'],
};

/**
 * The triggers of a run no person starts: Steward's own schedules and monitors, and webhooks, which another system
 * calls. Their starts are `process.run_started_automatically`; every other start is `process.run_started`.
 */
export const AUTOMATIC_TRIGGERS: ReadonlySet<string> = new Set(['schedule', 'monitor', 'webhook']);

/**
 * Events no person causes (Zählwerk's `eventsWithoutPerson`): recorded without a visitor and counted exactly, even
 * below the profile's minimum of k. Only a name no person can set off belongs here – never a run a user starts.
 */
export const ANALYTICS_EVENTS_WITHOUT_PERSON = ['process.run_started_automatically'] as const;

export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];
